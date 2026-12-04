/**
 * Threads are single player, through a real platform: only the person who created a thread
 * changes it or makes it act. A shared thread is read by every member, live, and a reader keeps
 * their own marks on it; a private one is its creator's alone, and nobody else learns that it is
 * there. Ada is the server's owner, Bea a member.
 *
 * Every operation the page may call is asked here, by its contract: each one that changes a
 * thread or makes it act is refused to a reader in words that name the creator, and each one on
 * a private thread answers anyone else as if it were not there. A reader who loses a thread (it
 * is made private) stops hearing it at once, however slow the platform is to end their
 * subscription (the backend's `endFollowing`, which ends it with the platform's `Live.revoke`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Op, threadNeed } from "@do-code/plugin";
import type { Plan, ThreadState, ThreadSummary } from "@do-code/protocol";
import { Value } from "typebox/value";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { servedOperations } from "../src/api.ts";
import {
  API,
  Client,
  doCodeApps,
  echoEnv,
  requestId,
  settled,
  Told,
  type View,
} from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "bbx-do-code-single-"));
/**
 * While this file is there, the backend's revokes are answered late, or refused, as it says
 * (`DOCODE_REVOKE_FAULT`); each one asked adds a line to `<file>.tries`.
 */
const fault = join(folder, "revoke");
const tries = () =>
  existsSync(`${fault}.tries`) ? readFileSync(`${fault}.tries`, "utf8").split("\n").length - 1 : 0;

let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;
let people: { ada: Person; bea: Person };

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: doCodeApps(),
    env: { ...echoEnv, DOCODE_REVOKE_FAULT: fault },
  }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
  rmSync(folder, { recursive: true, force: true });
});

/** Whether a reply that says this is in the thread. */
const replied = (text: string) => (state: Parameters<typeof settled>[0]) =>
  settled(state) && JSON.stringify(state.messages).includes(`You said: ${text}`);

/** A thread of the client's, answered once: shared, unless it says private. */
async function threadOf(client: Client, options: { private?: boolean } = {}) {
  const made = (await client.ok("threads.create", {
    text: "first words",
    requestId: requestId(),
    ...options,
  })) as ThreadSummary;
  await (await client.follow(made.id)).until(settled);
  return made.id;
}

/** Inputs a schema cannot make up by itself: a string that must match a pattern. */
const GIVEN: Record<string, Record<string, unknown>> = {
  "threads.reorder": { shelf: "pinned", orderKey: "m" },
  "resources.track": { kind: "note", title: "A note" },
  "panels.page": { panelId: "status" },
  "panels.close": { panelId: "status" },
};

/**
 * Every operation the page may call that can name a thread (`threadId`, required or not), with
 * an input its contract takes for that thread. Each says what it needs of the caller there
 * (`thread`): one that says nothing fails here, so that nothing is let through by default. What
 * a write would change does not exist (an empty id): a refusal comes first.
 */
const onThread = (threadId: string) => {
  const ops = servedOperations();
  return ops.flatMap((op: Op) => {
    const { name } = op;
    const schema = op.input as { properties?: Record<string, unknown> };
    if (!("threadId" in (schema.properties ?? {}))) return [];
    expect(op.thread, `${name} says what it needs of the caller in the thread`).toBeDefined();
    const input = {
      ...(name in GIVEN ? {} : (Value.Create(op.input as never) as object)),
      ...GIVEN[name],
      threadId,
    };
    expect(Value.Check(op.input as never, input), `${name} ${JSON.stringify(input)}`).toBe(true);
    return [{ name, need: threadNeed(op), input }];
  });
};

/** What a call answered: its status, and the name and words of a refusal. */
const answer = async (client: Client, op: string, input: unknown) => {
  const { status, body } = await client.call(op, input);
  return { status, name: body?.error?.name as string | undefined, message: body?.error?.message };
};

describe("a shared thread", () => {
  test("is read by every member, and everything that changes it or makes it act is its creator's, refused to anyone else in words", async () => {
    const threadId = await threadOf(ada);
    const ops = onThread(threadId);
    // Each kind of operation is here: reading, writing, looking at its machine and deleting.
    expect(new Set(ops.map((one) => one.need))).toEqual(
      new Set(["read", "write", "look", "manage"]),
    );
    const only = {
      write: "Only Ada, who created this thread, can write in it.",
      manage: "Only Ada, who created this thread, can write in it.",
      look: "Only Ada, who created this thread, can look at its machine.",
    };
    for (const { name, need, input } of ops) {
      const got = await answer(bea, name, input);
      if (need === "read") {
        expect(got.name, `${name}: ${JSON.stringify(got)}`).not.toBe("Denied");
      } else {
        expect(got, name).toEqual({ status: 422, name: "Denied", message: only[need] });
      }
    }
    // She read it all along, and it is as Ada left it: nothing she asked was done.
    const state = (await bea.ok("threads.state", { threadId })) as { messages: unknown[] };
    expect(state.messages).toHaveLength(2);
    expect(await bea.ok("threads.access", { threadId })).toMatchObject({ writes: false });
    expect(await ada.ok("threads.access", { threadId })).toMatchObject({ writes: true });
    const listed = (await bea.ok("threads.list", { scope: "all" })) as { threads: ThreadSummary[] };
    expect(listed.threads.find((one) => one.id === threadId)).toMatchObject({
      ownerId: expect.any(String),
      archivedAt: null,
    });
  });

  test("is the server's owner's to read and delete, and no more", async () => {
    const threadId = await threadOf(bea);
    for (const { name, need, input } of onThread(threadId)) {
      if (need === "read" || name === "threads.delete") continue;
      expect(await answer(ada, name, input), name).toEqual({
        status: 422,
        name: "Denied",
        message:
          need === "look"
            ? "Only Bea, who created this thread, can look at its machine."
            : "Only Bea, who created this thread, can write in it.",
      });
    }
    expect(await ada.ok("threads.delete", { threadId })).toEqual({ ok: true });
    expect((await answer(bea, "threads.state", { threadId })).name).toBe("NotFound");
  });

  test("keeps a reader's own marks on it to herself: read and unread, pin, snooze, settle, watch", async () => {
    const threadId = await threadOf(ada);
    const mine = async (client: Client) =>
      (await client.ok("threads.get", { threadId })) as ThreadSummary;
    await bea.ok("threads.watch", { threadId, watching: true });
    expect((await mine(bea)).viewer).toMatchObject({ role: "watcher" });
    await bea.ok("threads.pin", { threadId, pinned: true });
    expect((await mine(bea)).viewer).toMatchObject({ pinnedAt: expect.any(Number) });
    await bea.ok("threads.snooze", { threadId, until: Date.now() + 3_600_000 });
    expect((await mine(bea)).viewer!.snoozedUntil).toBeGreaterThan(Date.now());
    await bea.ok("threads.settle", { threadId, settled: true });
    await bea.ok("threads.markUnread", { threadId });
    expect(await mine(bea)).toMatchObject({
      unread: true,
      viewer: { settledAt: expect.any(Number) },
    });
    // Ada's are as they were, and so is the thread.
    expect(await mine(ada)).toMatchObject({
      settledAt: null,
      viewer: { role: "owner", pinnedAt: null, settledAt: null, snoozedUntil: null },
    });
    await bea.ok("threads.watch", { threadId, watching: false });
    expect((await mine(bea)).viewer!.role).toBeNull();
  });
});

describe("plan mode", () => {
  test("is the thread's, set by its creator and kept from message to message until a plan is carried out; a reader sees it and the plan, and does neither", async () => {
    const threadId = await threadOf(ada);
    await ada.ok("threads.configure", { threadId, interactionMode: "plan" });
    const view = await ada.follow(threadId);
    // A message says nothing of the mode: the thread is still planning when the plan comes.
    const markdown = "# Cache the pricing client\n\n1. Keep answers for a minute.";
    await ada.ok("threads.send", {
      threadId,
      text: `/tool plan ${JSON.stringify({ title: "Cache the pricing client", markdown })}`,
      requestId: requestId(),
    });
    const proposed = (one: ThreadState) =>
      one.plans.find(
        (plan): plan is Extract<Plan, { kind: "proposed" }> => plan.kind === "proposed",
      );
    const state = await view.until(
      (one: ThreadState) => settled(one) && proposed(one) !== undefined,
    );
    const plan = proposed(state)!;
    expect([state.info.interactionMode, plan.status, plan.markdown]).toEqual([
      "plan",
      "active",
      markdown,
    ]);
    // Bea reads the thread: that it plans, and the plan, in its state and its row.
    const hers = (await bea.ok("threads.state", { threadId })) as ThreadState;
    expect([hers.info.interactionMode, proposed(hers)]).toEqual(["plan", plan]);
    const rows = (await bea.ok("threads.list", {})) as { threads: ThreadSummary[] };
    expect(rows.threads.find((one) => one.id === threadId)).toMatchObject({
      interactionMode: "plan",
    });
    // She neither switches it nor carries the plan out.
    const only = "Only Ada, who created this thread, can write in it.";
    for (const [op, input] of [
      ["threads.configure", { interactionMode: "default" }],
      ["threads.send", { text: "Go ahead", planId: plan.id, requestId: requestId() }],
    ] as const) {
      expect(await answer(bea, op, { threadId, ...input }), op).toEqual({
        status: 422,
        name: "Denied",
        message: only,
      });
    }
    // Ada carries it out with her message: the plan is done and the thread does again.
    await ada.ok("threads.send", {
      threadId,
      text: "Go ahead",
      planId: plan.id,
      requestId: requestId(),
    });
    await view.until(
      (one: ThreadState) =>
        settled(one) &&
        proposed(one)?.status === "completed" &&
        one.info.interactionMode === "default",
    );
    expect(((await bea.ok("threads.state", { threadId })) as ThreadState).info).toMatchObject({
      interactionMode: "default",
    });
  });
});

describe("a private thread", () => {
  test("is its creator's alone: every operation on it answers anyone else, the server's owner too, as if it were not there", async () => {
    const threadId = await threadOf(bea, { private: true });
    const none = "thr_nosuchthread";
    for (const { name, input } of onThread(threadId)) {
      // Exactly what the same call answers for a thread that is not there at all.
      const nothing = await answer(ada, name, { ...input, threadId: none });
      expect(nothing.name, name).toBe("NotFound");
      const got = await answer(ada, name, input);
      expect(JSON.stringify(got).replaceAll(threadId, none), name).toBe(JSON.stringify(nothing));
      expect(JSON.stringify(got), name).not.toContain(threadId);
    }
    for (const archived of [false, true]) {
      const listed = (await ada.ok("threads.list", { scope: "all", archived })) as {
        threads: ThreadSummary[];
      };
      expect(listed.threads.map((one) => one.id)).not.toContain(threadId);
    }
    const events = await ada.events();
    expect((await ada.subscribe(events, `thread/${threadId}`)).status).toBe(403);
    // Bea does everything in it.
    await bea.ok("threads.update", { threadId, title: "Mine" });
    expect(await bea.ok("threads.access", { threadId })).toMatchObject({ writes: true });
  });
});

describe("a reader who loses a thread", () => {
  test("stops hearing it when it is made private, and may not read it", async () => {
    const threadId = await threadOf(ada);
    const [mine, theirs] = await Promise.all([ada.follow(threadId), bea.follow(threadId)]);
    await ada.ok("threads.send", { threadId, text: "before", requestId: requestId() });
    await mine.until(replied("before"));
    await theirs.until(replied("before"));

    await ada.ok("threads.update", { threadId, private: true });
    // Her subscription to the thread's topic ends, with the backend's reason.
    const topic = `${API}/thread/${threadId}`;
    await ended(theirs);
    expect(
      theirs.events.messages.find(
        (message) => message["type"] === "ended" && message["topic"] === topic,
      ),
    ).toMatchObject({ error: { name: "Forbidden" } });
    /** The thread's items Bea's connection carried (the `ended` frame has its topic, no event). */
    const heard = () =>
      theirs.events.messages.filter(
        (message) => message["topic"] === topic && message["event"] !== undefined,
      ).length;
    const heardBefore = heard();

    // What is said after reaches Ada, and not Bea.
    await ada.ok("threads.send", { threadId, text: "after", requestId: requestId() });
    await mine.until(replied("after"));
    expect(heard()).toBe(heardBefore);
    expect(JSON.stringify(theirs.events.messages)).not.toContain("You said: after");

    // She may not read it, nor subscribe to it again.
    expect((await answer(bea, "threads.state", { threadId })).name).toBe("NotFound");
    expect((await bea.subscribe(theirs.events, `thread/${threadId}`)).status).toBe(403);
    // Her connection itself carries on: only the thread's subscription ended.
    expect(theirs.events.ended()).toBe(false);
  });

  test("is not told a title given in the same call that makes the thread private", async () => {
    const threadId = await threadOf(ada);
    const [theirs, mine] = [await Told.open(bea), await Told.open(ada)];
    const [them, me] = [theirs.mark(), mine.mark()];
    const secret = `Renamed-${requestId()}`;
    await ada.ok("threads.update", { threadId, title: secret, private: true });
    // She is told it is gone from her list, and nothing of what it is called now.
    await theirs.next(them, (event) => event.type === "thread.deleted");
    expect(JSON.stringify(theirs.since(them))).not.toContain(secret);
    // Ada, who reads it, is told the new title.
    await mine.next(
      me,
      (event) =>
        event.type === "thread" && event.thread.id === threadId && event.thread.title === secret,
    );
  });

  test("hears nothing it says while the platform is slow to end her subscription", async () => {
    const { threadId, mine, theirs } = await together();
    writeFileSync(fault, "late");
    try {
      const hiding = ada.ok("threads.update", { threadId, private: true });
      // Made private and its revoke asked for; the platform has not answered it.
      await waitUntil(() => tries() > 0, 60_000);
      await ada.ok("threads.send", { threadId, text: "harbourmaster", requestId: requestId() });
      await answered(threadId, "harbourmaster");
      rmSync(fault);
      await hiding;
    } finally {
      rmSync(fault, { force: true });
      rmSync(`${fault}.tries`, { force: true });
    }
    await ended(theirs);
    await mine.until(replied("harbourmaster"));
    expect(JSON.stringify(theirs.events.messages)).not.toContain("harbourmaster");
  });

  test("hears nothing more while the platform refuses to end her subscription, and its creator hears everything after", async () => {
    const { threadId, mine, theirs } = await together();
    writeFileSync(fault, "refuse");
    try {
      await ada.ok("threads.update", { threadId, private: true });
      await ada.ok("threads.send", { threadId, text: "lighthouse", requestId: requestId() });
      await answered(threadId, "lighthouse");
      // Refused more often than a few tries would ask: it is asked again, without end.
      await waitUntil(() => tries() > 4, 60_000);
      expect(JSON.stringify(theirs.events.messages)).not.toContain("lighthouse");
      rmSync(fault);
    } finally {
      rmSync(fault, { force: true });
      rmSync(`${fault}.tries`, { force: true });
    }
    await ended(theirs);
    await mine.until(replied("lighthouse"), 60_000);
    expect(JSON.stringify(theirs.events.messages)).not.toContain("lighthouse");
  });
});

/** Ada's shared thread, both following it, and a first reply seen by both. */
async function together(): Promise<{ threadId: string; mine: View; theirs: View }> {
  const threadId = await threadOf(ada);
  const [mine, theirs] = await Promise.all([ada.follow(threadId), bea.follow(threadId)]);
  await ada.ok("threads.send", { threadId, text: "before", requestId: requestId() });
  await mine.until(replied("before"));
  await theirs.until(replied("before"));
  return { threadId, mine, theirs };
}

/** Ada's reply to this has been written, as `threads.state` says, whatever her page has heard. */
const answered = (threadId: string, text: string) =>
  waitUntil(async () => {
    const { status, body } = await ada.call("threads.state", { threadId });
    return status === 200 && replied(text)(body);
  }, 60_000);

/** Bea's subscription to the thread's topic has ended. */
const ended = (theirs: View) =>
  theirs.events.waitFor(
    (messages) =>
      messages.some(
        (message) =>
          message["type"] === "ended" && message["topic"] === `${API}/thread/${theirs.threadId}`,
      ),
    60_000,
  );
