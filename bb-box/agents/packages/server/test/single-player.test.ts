import {
  contract,
  definePlugin,
  op,
  type ServerApi,
  SYSTEM_CALLER,
  threads,
  Type,
  users,
} from "@bb-box/agents-plugin";
import { MAX_KEPT_BYTES, MAX_KEPT_VALUE_BYTES } from "@bb-box/agents-plugin";
import type { ThreadSummary } from "@bb-box/agents-protocol";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NodeActorNamespace } from "@bb-box/agents-runtime/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeMember } from "../src/app/access.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * What only the creator of a thread may have, where the platform's own tests cannot reach: a
 * picture on the creator's machine, what a page keeps against a removal and its limits when two
 * writes cross, and a thread whose creator is no longer a member. Sawyer and Cy create threads,
 * Maya reads them, and Jon is the server's owner.
 */

/** A machine with one picture on it as it is now, and as the thread kept it when it was shown. */
const pictures = contract("machines", {
  readMedia: op({
    scope: "thread",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
      kept: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({
      data: Type.Union([Type.String(), Type.Null()]),
      mimeType: Type.Optional(Type.String()),
    }),
  }),
});
const machine = definePlugin({
  manifest: { id: "machines", name: "Machines", core: true },
  server(bb: ServerApi) {
    bb.implement(pictures.readMedia, async ({ kept }) => ({
      data: btoa(
        kept === true ? "as it was shown" : "as it is now on the machine",
      ),
      mimeType: "image/png",
    }));
  },
});

/** A plugin's word coming back to a thread with a note for its agent, as a command's end does. */
const word = contract("word", {
  back: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({ threadId: Type.String(), key: Type.String() }),
    output: Type.Object({}),
  }),
});
const wordPlugin = definePlugin({
  manifest: { id: "word", name: "Word", core: true },
  contracts: [word],
  server(bb: ServerApi) {
    bb.implement(word.back, async ({ key }) => {
      await bb.thread!.report({
        kind: "word.back",
        data: {},
        note: "Something you started has ended.",
        key,
      });
      return {};
    });
  },
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(
  what: () => boolean | Promise<boolean>,
  ms = 15_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await sleep(10);
  }
}

let bb: TestDeployment;
beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [machine] });
  await bb.person("jon", "Jon", "owner");
  for (const id of ["sawyer", "maya", "cy"]) await bb.person(id);
});
afterAll(async () => {
  await bb.close();
});

const rested = (state: { busy: boolean; status: string }) =>
  !state.busy && state.status === "idle";

describe("a picture a reply showed from the creator's machine", () => {
  it("is what the thread kept of it to a reader, and read from the machine only for its creator", async () => {
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "shoot it",
      },
    );
    const served = async (who: string) => {
      const { url } = await bb.op<{ url: string }>(who, "pages.link", {
        kind: "media",
        threadId: thread.id,
        id: "/home/sawyer/shots/one.png",
      });
      const answer = await bb.request(null, "GET", url);
      expect(answer.status).toBe(200);
      return await answer.text();
    };
    expect(await served("maya")).toBe("as it was shown");
    expect(await served("jon")).toBe("as it was shown");
    expect(await served("sawyer")).toBe("as it is now on the machine");
  });
});

describe("what a page keeps", () => {
  const caller = (user: string) => ({
    user,
    role: "member" as const,
    door: "app" as const,
    thread: null,
    person: true,
    via: [],
  });
  const keptOf = async (user: string) =>
    (await bb.app.call(caller(user), users.kept, {})) as {
      items: { key: string }[];
    };

  it("takes one of two writes that cross when only one fits, and keeps within its limit", async () => {
    const value = "x".repeat(MAX_KEPT_VALUE_BYTES);
    const fits = Math.floor(MAX_KEPT_BYTES / MAX_KEPT_VALUE_BYTES);
    for (let at = 0; at < fits - 1; at++) {
      await bb.op("maya", "users.keep", { key: `full-${at}`, value });
    }
    const crossing = await Promise.allSettled(
      ["one", "two"].map((key) => bb.op("maya", "users.keep", { key, value })),
    );
    expect(crossing.map((one) => one.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      (
        crossing.find(
          (one) => one.status === "rejected",
        ) as PromiseRejectedResult
      ).reason,
    ).toMatchObject({ message: "That is more than a page keeps in all." });
    expect((await keptOf("maya")).items).toHaveLength(fits);
  });

  it("is not written for someone removed while their write was on its way", async () => {
    await bb.op("cy", "users.keep", { key: "draft", value: "before" });
    await bb.remove("cy");
    // A write the platform let through before the removal, arriving after it.
    await expect(
      bb.app.call(caller("cy"), users.keep, { key: "draft", value: "after" }),
    ).rejects.toMatchObject({ message: "You are no longer a member here." });
    expect((await keptOf("cy")).items).toEqual([]);
  });
});

describe("a thread whose creator is no longer a member", () => {
  it("does not run, nor start anything under it, and says why", async () => {
    await bb.person("ann");
    const thread = await bb.api<ThreadSummary>(
      "ann",
      "POST",
      "/api/v1/threads",
      {
        text: "first words",
      },
    );
    await bb.follow("ann", thread.id, rested);
    await bb.remove("ann");
    // The app's own work in it, which runs as its creator, as everything in it does.
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.send, {
        threadId: thread.id,
        text: "carry on",
        requestId: "after-removal",
      }),
    ).rejects.toMatchObject({
      message:
        "Ann created this thread and is no longer a member here, so it cannot run.",
    });
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.create, {
        parentId: thread.id,
        text: "a sub-thread",
      }),
    ).rejects.toMatchObject({
      message: "Ann is no longer a member here, so nothing more runs as them.",
    });
    const state = await bb.follow("maya", thread.id, rested);
    expect(state.messages.map((one) => one.role)).toEqual([
      "user",
      "assistant",
    ]);
  });
});

describe("a tree of threads", () => {
  it("has its top's audience: what it starts is as shared or private as it is, and changed only there", async () => {
    const top = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "first words",
        private: false,
      },
    );
    await bb.follow("sawyer", top.id, rested);
    // Started under it, asked to be private: it is shared, as its top is.
    const child = (await bb.app.call(SYSTEM_CALLER, threads.create, {
      parentId: top.id,
      private: true,
    })) as ThreadSummary;
    expect(child.private).toBe(false);
    // Made private by itself it would be listed, and its requests copied, by a shared thread.
    const narrowed = await bb.request(
      "sawyer",
      "PATCH",
      `/api/v1/threads/${child.id}`,
      {
        private: true,
      },
    );
    expect(narrowed.status).toBe(409);
    expect(JSON.stringify(await narrowed.json())).toContain(
      "This thread is shared or private as the thread that started it is. Change that one.",
    );
    // Changed at its top, it changes all through.
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${top.id}`, {
      private: true,
    });
    const below = (await bb.app.call(SYSTEM_CALLER, threads.get, {
      threadId: child.id,
    })) as ThreadSummary;
    expect(below.private).toBe(true);
    const later = (await bb.app.call(SYSTEM_CALLER, threads.create, {
      parentId: top.id,
      private: false,
    })) as ThreadSummary;
    expect(later.private).toBe(true);
  });

  it("makes nothing under a thread that is not there, and never as anyone else", async () => {
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.create, {
        parentId: "thr_notthere000",
        kind: "schedule",
        text: "a run",
      }),
    ).rejects.toMatchObject({
      message: "The thread this would be started under is not here any more.",
    });
    const top = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "first words",
        private: false,
      },
    );
    await bb.follow("sawyer", top.id, rested);
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${top.id}`);
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.create, {
        parentId: top.id,
        kind: "schedule",
      }),
    ).rejects.toMatchObject({
      message: "The thread this would be started under is not here any more.",
    });
  });
});

describe("a thread deleted while something is made under it", () => {
  /** The deployment, and the thread whose delete has a run made under it on the way. */
  let racing: TestDeployment;
  let underway: string | null = null;
  /** Made under the thread as its own store is let go, before its row is: a schedule's run. */
  const madeOnTheWay = definePlugin({
    manifest: { id: "on-the-way", name: "On the way", core: true },
    server(bb: ServerApi) {
      if (bb.realm !== "thread") return;
      bb.on(threads.destroy, async (input, next) => {
        if (input.threadId === underway) {
          underway = null;
          await racing.app.call(SYSTEM_CALLER, threads.create, {
            parentId: input.threadId,
            kind: "schedule",
          });
        }
        return next();
      });
    },
  });
  beforeAll(async () => {
    racing = await createTestDeployment({ plugins: [madeOnTheWay] });
    await racing.person("sawyer");
  });
  afterAll(async () => {
    await racing.close();
  });

  it("takes that with it too", async () => {
    const top = await racing.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "first words",
      },
    );
    await racing.follow("sawyer", top.id, rested);
    underway = top.id;
    await racing.api("sawyer", "DELETE", `/api/v1/threads/${top.id}`);
    expect(underway).toBeNull();
    expect(
      await racing.platform.db.all(
        "SELECT id FROM agents_threads WHERE parent_id = ?",
        top.id,
      ),
    ).toEqual([]);
    expect(
      await racing.platform.db.all("SELECT id FROM agents_threads"),
    ).toEqual([]);
  });
});

/**
 * Between the platform's word that someone was removed and the stop of what they had under way,
 * and after it for whatever the stop did not reach, the thread asks itself: work of a creator
 * who is gone is not taken up again, by anything. The removal is written down here as the
 * platform's word is, and nothing is stopped, so that only the thread's own question is tried.
 */
describe("work of a creator who is gone", () => {
  let here: TestDeployment;
  beforeAll(async () => {
    here = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "dc-gone-")),
      plugins: [wordPlugin],
    });
    await here.person("jon", "Jon", "owner");
    await here.person("ann");
    await here.person("bo");
  });
  afterAll(async () => {
    await here.close();
  });

  it("is not taken up again when the thread is read, nor when it wakes, nor queued", async () => {
    const faux = here.platform.models.faux!;
    const before = faux.state.callCount;
    const thread = await here.api<ThreadSummary>(
      "ann",
      "POST",
      "/api/v1/threads",
      {
        text: "/fail 529 overloaded",
        private: false,
      },
    );
    // The first try failed, and the next one sleeps for its backoff.
    await until(() => faux.state.callCount > before);
    await sleep(100);
    const tries = faux.state.callCount;
    const due = (here.platform.threads as NodeActorNamespace).alarmAt(
      thread.id,
    )!;
    expect(due).toBeGreaterThan(Date.now());
    expect(await here.evictThread(thread.id)).toBe(true);
    await removeMember(here.platform.db, "ann");

    // Jon reads it, which opens it; and something the app sends it is refused before it waits.
    await here.api("jon", "GET", `/api/v1/threads/${thread.id}/state`);
    await expect(
      here.app.call(SYSTEM_CALLER, threads.send, {
        threadId: thread.id,
        text: "later",
        requestId: "queued-after-removal",
        delivery: "queue",
      }),
    ).rejects.toMatchObject({
      message:
        "Ann created this thread and is no longer a member here, so it cannot run.",
    });
    // Past the end of the backoff, and the wake-up that was set for it: no second try.
    await sleep(Math.max(0, due - Date.now()) + 1_500);
    expect(faux.state.callCount).toBe(tries);
    expect(
      (here.platform.threads as NodeActorNamespace).alarmAt(thread.id),
    ).toBeNull();
    const state = await here.api<{ queued: unknown[] }>(
      "jon",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    expect(state.queued).toEqual([]);
  }, 30_000);

  it("is given no turn by a plugin's word coming back", async () => {
    const thread = await here.api<ThreadSummary>(
      "bo",
      "POST",
      "/api/v1/threads",
      {
        text: "first words",
        private: false,
      },
    );
    await here.follow("bo", thread.id, rested);
    const faux = here.platform.models.faux!;
    const tries = faux.state.callCount;
    await removeMember(here.platform.db, "bo");
    await here.app.call(SYSTEM_CALLER, word.back, {
      threadId: thread.id,
      key: "ended",
    });
    await sleep(500);
    expect(faux.state.callCount).toBe(tries);
    const state = await here.follow("jon", thread.id, rested);
    expect(state.messages.map((one) => one.role)).toEqual([
      "user",
      "assistant",
    ]);
  });
});
