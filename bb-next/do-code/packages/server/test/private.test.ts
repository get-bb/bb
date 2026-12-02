import type { StoredAuditRecord } from "@do-code/plugin";
import type { Presence, ThreadState, ThreadSummary, WorkspaceEvent } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readableFrom, readersOfThread, threadAccess } from "../src/app/teams.ts";
import { createTestDeployment, TEST_USER_HEADER, type TestDeployment } from "../src/testing.ts";

/**
 * A private thread is its owner's and its collaborators'. Here a team of three has one: Sawyer
 * owns it, Maya is invited to it, and Jon, an admin of the team, is not. Every way the server
 * tells a member of a workspace about its threads is asked what Jon learns of it.
 */

let bb: TestDeployment;
let team: { id: string };

const rested = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant";

const start = async (who: string, text: string, more: Record<string, unknown> = {}) => {
  const thread = await bb.api<ThreadSummary>(who, "POST", "/api/v1/threads", {
    workspaceId: team.id,
    text,
    ...more,
  });
  await bb.follow(who, thread.id, rested);
  return thread;
};
const status = async (who: string, method: string, path: string, body?: unknown) =>
  (await bb.request(who, method, path, body)).status;
const list = async (who: string, query: string) =>
  (await bb.api<{ threads: ThreadSummary[] }>(who, "GET", `/api/v1/threads?${query}`)).threads;
const ids = (found: ThreadSummary[]) => found.map((thread) => thread.id);
/** Every list a person has of the team's threads, together. */
const everyList = async (who: string) => [
  ...(await list(who, `workspaceId=${team.id}`)),
  ...(await list(who, `workspaceId=${team.id}&archived=true`)),
  ...(await list(who, "scope=inbox")),
  ...(await list(who, "scope=inbox&archived=true")),
  ...(await list(who, `scope=inbox&workspaceId=${team.id}`)),
];

type Tab = {
  frames: WorkspaceEvent[];
  /** Everything this tab was sent, as one text to look for something in. */
  heard(): string;
  /** Who is here, as this tab was last told. */
  here(): Presence[];
  say(update: { threadId: string | null; typing?: boolean }): void;
  close(): void;
};

/** An open tab of the team's, as the app holds one: a socket to the workspace. */
async function tab(who: string): Promise<Tab> {
  const admitted = await bb.admitToWorkspace(
    new Request(`http://docode.test/api/v1/workspaces/${team.id}/socket`, {
      headers: { [TEST_USER_HEADER]: who, upgrade: "websocket", origin: "http://docode.test" },
    }),
  );
  if (admitted === undefined) throw new Error(`${who} was not let into the workspace`);
  const frames: WorkspaceEvent[] = [];
  const listeners: { event: string; listener: (...args: never[]) => void }[] = [];
  const emit = (event: string, ...args: unknown[]) => {
    for (const one of listeners) if (one.event === event) one.listener(...(args as never[]));
  };
  let state = 1;
  await bb.connectWorkspace(
    admitted.workspaceId,
    {
      get readyState() {
        return state;
      },
      send: (data: string) => void frames.push(JSON.parse(data) as WorkspaceEvent),
      close: () => {
        state = 3;
      },
      on: (event: string, listener: (...args: never[]) => void) =>
        listeners.push({ event, listener }),
    },
    admitted.request,
  );
  return {
    frames,
    heard: () => JSON.stringify(frames),
    here: () =>
      frames.findLast(
        (frame): frame is Extract<WorkspaceEvent, { type: "presence" }> =>
          frame.type === "presence",
      )?.here ?? [],
    say: (update) => emit("message", JSON.stringify(update), false),
    close: () => {
      state = 3;
      emit("close", 1000, "");
    },
  };
}

const whereIs = (seen: Presence[], userId: string) =>
  seen.filter((one) => one.userId === userId).map(({ threadId, typing }) => ({ threadId, typing }));

let sawyer: Tab;
let maya: Tab;
let jon: Tab;

beforeAll(async () => {
  bb = await createTestDeployment();
  for (const id of ["sawyer", "maya", "jon"]) await bb.person(id);
  team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" });
  const sent = await bb.api<{ invitations: { link: string }[] }>(
    "sawyer",
    "POST",
    `/api/v1/workspaces/${team.id}/invitations`,
    { who: ["maya@example.com", "jon@example.com"] },
  );
  for (const [index, who] of ["maya", "jon"].entries()) {
    const key = sent.invitations[index]!.link.split("/").at(-1)!;
    await bb.api(who, "POST", `/api/v1/workspaces/invitation/${key}/accept`);
  }
  await bb.api("sawyer", "PATCH", `/api/v1/workspaces/${team.id}/members/jon`, { role: "admin" });
  sawyer = await tab("sawyer");
  maya = await tab("maya");
  jon = await tab("jon");
});
afterAll(async () => {
  for (const one of [sawyer, maya, jon]) one?.close();
  await bb.close();
});

describe("a private thread, to a member who is not in it", () => {
  let secret: ThreadSummary;

  it("is not told to their open tabs: not its id, its title, its status or its facts", async () => {
    secret = await start("sawyer", "the merger is on for March", { private: true });
    await bb.api("sawyer", "POST", `/api/v1/threads/${secret.id}/collaborators`, {
      userId: "maya",
    });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${secret.id}`, { title: "Project Kestrel" });
    await bb.api("maya", "POST", `/api/v1/threads/${secret.id}/visit`, { at: Date.now() });

    const told = (one: Tab) =>
      one.frames.filter((frame) => frame.type === "thread" && frame.thread.id === secret.id);
    await vi.waitFor(() => {
      expect(told(maya).at(-1)).toMatchObject({ thread: { title: "Project Kestrel" } });
    });
    expect(told(sawyer).at(-1)).toMatchObject({
      thread: { title: "Project Kestrel", private: true },
    });
    expect(jon.heard()).not.toContain(secret.id);
    expect(jon.heard()).not.toContain("Project Kestrel");
    // What is one person's own row goes to that person's tabs.
    expect(sawyer.heard()).toContain('"thread.viewer"');
    expect(jon.heard()).not.toContain('"thread.viewer"');
  });

  it("is in none of their lists, and cannot be read, followed or watched by its id", async () => {
    for (const who of ["sawyer", "maya"]) {
      expect(ids(await list(who, `workspaceId=${team.id}`))).toContain(secret.id);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}`)).toBe(200);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}/state`)).toBe(200);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}/collaborators`)).toBe(200);
    }
    expect(ids(await list("sawyer", "scope=inbox"))).toContain(secret.id);
    expect(JSON.stringify(await everyList("jon"))).not.toContain(secret.id);
    for (const path of ["", "/state", "/collaborators", "/events"]) {
      const answer = await bb.request("jon", "GET", `/api/v1/threads/${secret.id}${path}`);
      expect(answer.status).toBe(404);
      expect(await answer.text()).not.toContain("Kestrel");
    }
    // An id that names no thread is answered the same way: nothing says this one is there.
    expect(await status("jon", "GET", "/api/v1/threads/thr_nosuchthread")).toBe(404);
    for (const door of ["watch", "visit", "pin", "settle"]) {
      const body = { watching: true, at: 1, pinned: true, settled: true };
      expect(await status("jon", "POST", `/api/v1/threads/${secret.id}/${door}`, body)).toBe(404);
    }
    expect(
      await status("jon", "POST", `/api/v1/threads/${secret.id}/messages`, { text: "let me in" }),
    ).toBe(404);
    expect(
      await bb.platform.db.all(
        "SELECT user_id FROM docode_thread_users WHERE thread_id = ? AND user_id = 'jon'",
        secret.id,
      ),
    ).toEqual([]);
    expect(await threadAccess(bb.platform.db, "jon", secret.id)).toBeUndefined();
    expect((await readersOfThread(bb.platform.db, secret.id))?.only?.toSorted()).toEqual([
      "maya",
      "sawyer",
    ]);
  });

  it("is not where anyone is shown to be: they are here, and that is all", async () => {
    sawyer.say({ threadId: secret.id, typing: true });
    await vi.waitFor(() => {
      expect(whereIs(maya.here(), "sawyer")).toEqual([{ threadId: secret.id, typing: true }]);
    });
    expect(whereIs(sawyer.here(), "sawyer")).toEqual([{ threadId: secret.id, typing: true }]);
    expect(whereIs(jon.here(), "sawyer")).toEqual([{ threadId: null, typing: false }]);
    expect(jon.heard()).not.toContain(secret.id);

    // Asked for, it is the same answer as the one that was sent.
    const asked = async (who: string) =>
      (await bb.api<{ here: Presence[] }>(who, "GET", `/api/v1/workspaces/${team.id}/presence`))
        .here;
    expect(whereIs(await asked("maya"), "sawyer")).toEqual([{ threadId: secret.id, typing: true }]);
    expect(whereIs(await asked("jon"), "sawyer")).toEqual([{ threadId: null, typing: false }]);
    expect(JSON.stringify(await asked("jon"))).not.toContain(secret.id);

    // Saying one is in a thread one may not read puts nobody in it, for anyone.
    jon.say({ threadId: secret.id, typing: true });
    maya.say({ threadId: secret.id });
    await vi.waitFor(() => {
      expect(whereIs(sawyer.here(), "maya")).toEqual([{ threadId: secret.id, typing: false }]);
    });
    for (const one of [sawyer, maya, jon]) {
      expect(whereIs(one.here(), "jon")).toEqual([{ threadId: null, typing: false }]);
    }
    // Nor does naming a thread of another workspace, or one that is not there.
    const elsewhere = await bb.api<ThreadSummary>("jon", "POST", "/api/v1/threads", {});
    jon.say({ threadId: elsewhere.id });
    sawyer.say({ threadId: null });
    await vi.waitFor(() => {
      expect(whereIs(maya.here(), "sawyer")).toEqual([{ threadId: null, typing: false }]);
    });
    expect(sawyer.heard()).not.toContain(elsewhere.id);
    expect(whereIs(sawyer.here(), "jon")).toEqual([{ threadId: null, typing: false }]);
  });

  it("is shown in a thread everyone reads as before", async () => {
    const open = await start("maya", "lunch at one");
    maya.say({ threadId: open.id, typing: true });
    await vi.waitFor(() => {
      expect(whereIs(jon.here(), "maya")).toEqual([{ threadId: open.id, typing: true }]);
    });
    expect(jon.frames.some((frame) => frame.type === "thread" && frame.thread.id === open.id)).toBe(
      true,
    );
  });

  it("stops being theirs to see when a thread they watch is made private, with what it started", async () => {
    const plan = await start("sawyer", "the offsite, before it is announced");
    await bb.api("jon", "POST", `/api/v1/threads/${plan.id}/watch`, { watching: true });
    await bb.api("jon", "POST", `/api/v1/threads/${plan.id}/pin`, { pinned: true });
    // A thread that one started, as a sub-agent's is: it keeps no people of its own.
    await bb.platform.db.run(
      `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, owner_id,
         parent_id, model, thinking, created_at, updated_at)
       VALUES ('thr_offsite_child', ?, 'sub', 'Book the lighthouse', 'idle', 0, NULL, 'sawyer', ?, 'echo',
         'off', 1, 1)`,
      team.id,
      plan.id,
    );
    expect(ids(await list("jon", "scope=inbox"))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );
    jon.say({ threadId: plan.id, typing: true });
    await vi.waitFor(() => {
      expect(whereIs(sawyer.here(), "jon")).toEqual([{ threadId: plan.id, typing: true }]);
    });

    // Under a private thread a thread is private, even where its own row has not been told.
    await bb.platform.db.run("UPDATE docode_threads SET private = 1 WHERE id = ?", plan.id);
    expect(await threadAccess(bb.platform.db, "jon", "thr_offsite_child")).toBeUndefined();
    expect(await threadAccess(bb.platform.db, "sawyer", "thr_offsite_child")).toMatchObject({
      private: true,
      part: "owner",
    });
    expect(JSON.stringify(await everyList("jon"))).not.toContain("thr_offsite");
    expect(ids(await list("sawyer", `workspaceId=${team.id}`))).toContain("thr_offsite_child");
    await bb.platform.db.run("UPDATE docode_threads SET private = 0 WHERE id = ?", plan.id);

    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { private: true });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { title: "Offsite in Lisbon" });
    const lists = JSON.stringify(await everyList("jon"));
    expect(lists).not.toContain(plan.id);
    expect(lists).not.toContain("thr_offsite_child");
    expect(await status("jon", "GET", `/api/v1/threads/${plan.id}`)).toBe(404);
    expect(await status("jon", "GET", "/api/v1/threads/thr_offsite_child")).toBe(404);
    expect(await status("jon", "GET", "/api/v1/threads/thr_offsite_child/state")).toBe(404);
    expect(
      await bb.platform.db.get("SELECT private FROM docode_threads WHERE id = 'thr_offsite_child'"),
    ).toEqual({ private: 1 });
    // He was told it is gone from his list, and nothing of it since. He is no longer in it.
    await vi.waitFor(() => {
      expect(whereIs(sawyer.here(), "jon")).toEqual([{ threadId: null, typing: false }]);
    });
    expect(jon.frames).toContainEqual({ type: "thread.deleted", threadId: plan.id });
    expect(jon.heard()).not.toContain("Lisbon");
    // Its owner still has both, and so does whoever is invited from here on.
    expect(ids(await list("sawyer", "scope=inbox"))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );
    await bb.api("sawyer", "POST", `/api/v1/threads/${plan.id}/collaborators`, { userId: "maya" });
    expect(await status("maya", "GET", "/api/v1/threads/thr_offsite_child")).toBe(200);
    expect(ids(await list("maya", `workspaceId=${team.id}`))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );

    // Made open again, it is his to watch as before: his row was kept.
    await bb.platform.db.run("DELETE FROM docode_threads WHERE id = 'thr_offsite_child'");
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { private: false });
    expect(ids(await list("jon", "scope=inbox"))).toContain(plan.id);
  });

  it("may be named in another thread only if everyone who reads that one reads it", async () => {
    const db = bb.platform.db;
    const open = await start("jon", "anyone may read this");
    const mayas = await start("maya", "maya alone", { private: true });
    expect(await readableFrom(db, open.id, secret.id)).toBe(true);
    // Sawyer reads the open thread, and so does Jon: the private one is not carried into it.
    expect(await readableFrom(db, secret.id, open.id)).toBe(false);
    // Maya reads both private threads, but Sawyer reads only the first.
    expect(await readableFrom(db, mayas.id, secret.id)).toBe(false);
    expect(await readableFrom(db, secret.id, mayas.id)).toBe(true);
    expect(await readableFrom(db, secret.id, secret.id)).toBe(true);
    expect(await readableFrom(db, "thr_nosuchthread", open.id)).toBe(false);
  });

  it("is not read by an admin through the audit log", async () => {
    const audit = async (who: string, query = "") =>
      (
        await bb.api<{ records: StoredAuditRecord[] }>(
          who,
          "GET",
          `/api/v1/audit?workspaceId=${team.id}&limit=500${query}`,
        )
      ).records;
    // The log is written a moment after what it records.
    await vi.waitFor(async () => {
      expect(JSON.stringify(await audit("sawyer"))).toContain("the merger is on for March");
    });
    const mine = await audit("sawyer");
    expect(mine.some((record) => record.caller.thread === secret.id)).toBe(true);
    expect(await audit("sawyer", `&threadId=${secret.id}`)).not.toEqual([]);

    const his = await audit("jon");
    expect(his.length).toBe(mine.length);
    expect(JSON.stringify(his)).not.toContain(secret.id);
    expect(JSON.stringify(his)).not.toContain("the merger is on for March");
    expect(JSON.stringify(his)).not.toContain("Project Kestrel");
    expect(JSON.stringify(his)).toContain("lunch at one");
    expect(
      await status("jon", "GET", `/api/v1/audit?workspaceId=${team.id}&threadId=${secret.id}`),
    ).toBe(404);
  });

  it("ends without their tabs hearing that there was one", async () => {
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${secret.id}`);
    await vi.waitFor(() => {
      expect(maya.frames).toContainEqual({ type: "thread.deleted", threadId: secret.id });
    });
    expect(sawyer.frames).toContainEqual({ type: "thread.deleted", threadId: secret.id });
    // What the plugins were told of it reaches every tab after it: wait for something that does.
    const open = await start("maya", "after the end");
    await vi.waitFor(() => {
      expect(jon.heard()).toContain(open.id);
    });
    expect(jon.heard()).not.toContain(secret.id);
    expect(jon.heard()).not.toContain("Kestrel");
    expect(jon.heard()).not.toContain("merger");
  });
});
