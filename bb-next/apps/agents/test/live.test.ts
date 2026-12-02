/**
 * Publishing, against a store and a stand-in for the platform's `/bb/publish` that can fail, hang
 * or be slow. A reader who applies what was published always ends with what the store holds.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { waitUntil } from "../../../platform/test/platform.ts";
import { type LiveOptions, makeLive, messageEvent, type Publish } from "../src/live.ts";
import { type Message, Store } from "../src/store.ts";
import { apply } from "./helpers.ts";

const message = (text: string): Message => ({
  id: "m-1",
  thread: "t-1",
  seq: 1,
  author: { kind: "member", id: "u-1", name: "Ada" },
  text,
  state: "done",
  rev: 1,
  createdAt: new Date(0).toISOString(),
});

test("a message event that fits is sent whole", () => {
  expect(messageEvent(message("hello"))).toEqual({ type: "message", message: message("hello") });
});

test("a message too long for one event is cut to fit and marked cut", () => {
  // 20,000 characters of four bytes each, the longest a member may send: 80 KB.
  const long = "🙂".repeat(20_000);
  const event = messageEvent(message(long));
  expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(60_000);
  expect(event).toMatchObject({ type: "message", cut: true, message: { id: "m-1", rev: 1 } });
  expect(long.startsWith(event.message.text)).toBe(true);
  expect(event.message.text.length).toBeGreaterThan(20_000);
});

/** Promises that failed with no handler during a test: there must be none. */
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => void unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  return () => {
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
  };
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ada = { id: "u-ada", name: "Ada" };
let requests = 0;
const request = () => ({ id: `r-many-${++requests}`, input: "" });

/** The store, with `failures[name]` calls of each named method failing first. */
const failing = (store: Store, failures: Record<string, number>) => {
  const wrapped = Object.create(store) as Record<string, unknown>;
  for (const name of Object.keys(failures)) {
    wrapped[name] = (...args: unknown[]) => {
      if (failures[name]! > 0) {
        failures[name]!--;
        throw new Error(`injected: ${name} failed (database is locked)`);
      }
      return (store as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!.apply(
        store,
        args,
      );
    };
  }
  return wrapped as unknown as Store;
};

interface Sent {
  readonly topic: string;
  readonly key: string | undefined;
  readonly event: Record<string, any>;
  readonly at: number;
}

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/**
 * A store with one thread, and publishing to `platform`, which may throw or wait. What the
 * platform took is in `sent`; every try, taken or not, is in `tries`.
 */
const setUp = (
  platform: (event: Record<string, any>, signal: AbortSignal) => Promise<void> | void = () => {},
  options: Partial<LiveOptions> = {},
  /** What publishing sees of the store, as when a test makes it fail. */
  wrap: (store: Store) => LiveOptions["store"] = (store) => store,
) => {
  const dir = mkdtempSync(join(tmpdir(), "bb-next-agents-live-"));
  const store = new Store(join(dir, "agents.sqlite"));
  const sent: Sent[] = [];
  const tries: Sent[] = [];
  const publish: Publish = async (topic, key, event, signal) => {
    const at = { topic, key, event, at: Date.now() };
    tries.push(at);
    await platform(event, signal);
    sent.push(at);
  };
  const live = makeLive({ store: wrap(store), publish, retryMs: 20, ...options });
  closers.push(async () => {
    await live.close();
    if (store.db.isOpen) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const by = { id: "u-ada", name: "Ada" };
  const thread = store.createThread({
    title: "Live",
    by,
    request: { id: "r-thread", input: "" },
    now: 1,
  }).id;
  let requests = 0;
  /** Stores a member's message and publishes it, as the handler does. */
  const send = (text: string) => {
    const added = store.addMemberMessage({
      thread,
      by,
      text,
      request: { id: `r-${++requests}`, input: "" },
      now: 2,
    });
    live.message(thread, added.message.id);
    live.changed(thread);
    return added.message;
  };
  /** Starts a reply to `to` and publishes it, as the worker does. */
  const startReply = (to: string) => {
    const started = store.startReply(thread, to, 3).message;
    live.message(thread, started.id);
    return started;
  };
  const append = (id: string, piece: string) => {
    const { seq, rev } = store.appendText(id, piece);
    live.text(thread, id, seq, rev, piece);
  };
  const finish = (to: string, text: string) => {
    const finished = store.finishReply({ thread, replyTo: to, state: "done", text, now: 4 });
    live.message(thread, finished.message.id);
    live.changed(thread);
    return finished.message;
  };
  const onThread = () => sent.filter((s) => s.topic === "thread").map((s) => s.event);
  /** What is still marked unpublished: messages of the thread, and thread headers. */
  const marks = () => ({
    messages: store.unpublishedMessages(thread, 10),
    threads: store.unpublishedThreads(10),
  });
  return {
    dir,
    store,
    live,
    thread,
    sent,
    tries,
    send,
    startReply,
    append,
    finish,
    onThread,
    marks,
  };
};

test("a final message the platform does not take is published again, a little later each time, until it is", async () => {
  let refusals = 3;
  const t = setUp((event) => {
    if (event["type"] === "message" && event["message"].state === "done" && refusals-- > 0) {
      throw new Error("503 Service Unavailable");
    }
  });
  const sent = t.send("hello");
  await waitUntil(() => t.marks().messages.length === 0);
  const tries = t.tries.filter((s) => s.event["message"]?.id === sent.id).map((s) => s.at);
  expect(tries).toHaveLength(4);
  const delays = tries.slice(1).map((at, i) => at - tries[i]!);
  expect(delays[0]).toBeGreaterThanOrEqual(15);
  expect(delays[2]).toBeGreaterThan(delays[0]!);
  expect(t.onThread()).toEqual([{ type: "message", message: sent }]);
  await waitUntil(() => t.marks().threads.length === 0);
});

test("a reader whose last event was refused still ends with the reply done", async () => {
  // The reviewer's case: a 503 on only the final message event of a reply.
  let refused = false;
  const t = setUp((event) => {
    if (event["type"] === "message" && event["message"].state === "done" && !refused) {
      refused = true;
      throw new Error("503 Service Unavailable");
    }
  });
  const sent = t.send("hi");
  const reply = t.startReply(sent.id);
  for (const piece of ["You ", "said", ": hi"]) t.append(reply.id, piece);
  const done = t.finish(sent.id, "You said: hi");
  await waitUntil(() => t.marks().messages.length === 0);
  expect(refused).toBe(true);
  expect(await apply([], t.onThread())).toEqual([sent, done]);
});

test("a publish that does not answer is cut off at the deadline, and the address goes on", async () => {
  let hung: AbortSignal | undefined;
  const t = setUp(
    (_, signal) => {
      if (hung !== undefined) return;
      hung = signal;
      return new Promise<void>((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    },
    { deadlineMs: 100 },
  );
  const started = Date.now();
  const first = t.send("first");
  const second = t.send("second");
  await waitUntil(() => t.onThread().length === 2);
  expect(hung?.aborted).toBe(true);
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(t.onThread().map((e) => e["message"].id)).toEqual([first.id, second.id]);
});

test("pieces are dropped when they fail or the address falls behind, and the next event for that message is the whole message", async () => {
  // A slow platform, which also refuses one piece.
  const t = setUp(
    async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (event["type"] === "text" && event["rev"] === 3) throw new Error("503");
    },
    { maxQueued: 10 },
  );
  const sent = t.send("count");
  const reply = t.startReply(sent.id);
  const went = (rev: number) =>
    waitUntil(() =>
      t.tries.some(
        (s) =>
          (s.event["message"]?.id ?? s.event["id"]) === reply.id &&
          (s.event["message"]?.rev ?? s.event["rev"]) === rev,
      ),
    );
  await went(1);
  t.append(reply.id, "1");
  await went(2);
  t.append(reply.id, "2");
  await went(3);
  t.append(reply.id, "3");
  await went(4);
  // 500 pieces at once: far more than may wait.
  for (let i = 4; i <= 503; i++) t.append(reply.id, ` ${i}`);
  const done = t.finish(sent.id, t.store.message(reply.id)!.text);
  await waitUntil(() => t.marks().messages.length === 0);

  const events = t.onThread();
  // Far fewer than 500 went out, and never a piece that does not follow what was sent.
  expect(events.length).toBeLessThan(40);
  expect(events).toContainEqual({ type: "text", id: reply.id, seq: reply.seq, rev: 2, text: "1" });
  // The piece at rev 3 was refused, so the next went out as the whole message.
  expect(events.find((e) => e["message"]?.rev === 4)).toMatchObject({
    type: "message",
    message: { id: reply.id, text: "123", state: "writing" },
  });
  expect(await apply([], events)).toEqual([sent, done]);
});

test("a piece whose event would be too big for the platform goes out as the whole message, cut", async () => {
  const t = setUp();
  const sent = t.send("control characters");
  const reply = t.startReply(sent.id);
  // 20,000 bytes of text, but six bytes each once JSON escapes them: 120 KB.
  const piece = "\u0001".repeat(20_000);
  expect(Buffer.byteLength(piece)).toBeLessThan(30_000);
  t.append(reply.id, piece);
  await waitUntil(() => t.onThread().some((e) => e["message"]?.rev === 2));
  const events = t.onThread();
  for (const event of events)
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(60_000);
  expect(events[events.length - 1]).toMatchObject({
    type: "message",
    cut: true,
    message: { id: reply.id, rev: 2 },
  });
});

test("the store failing under publishing (a read, clearing a mark) is tried again like a failed publish, and the address goes on", async () => {
  const failures = { outgoing: 1, messagePublished: 1, threadPublished: 1 };
  const t = setUp(
    () => {},
    {},
    (store) => failing(store, failures),
  );
  const first = t.send("first");
  await waitUntil(() => t.marks().messages.length === 0 && t.marks().threads.length === 0);
  expect(failures).toEqual({ outgoing: 0, messagePublished: 0, threadPublished: 0 });
  // The same address goes on: a later message is published, and its mark cleared.
  const second = t.send("second");
  await waitUntil(() => t.marks().messages.length === 0 && t.marks().threads.length === 0);
  expect(await apply([], t.onThread())).toEqual([first, second]);
  expect(t.live.held()).toEqual({ events: 0, draining: 0, waiting: 0 });
});

test("a promise that fails with no handler ends the backend with 1, and says so", () => {
  const code = `
    const { exitOnUnhandledRejection } = await import(${JSON.stringify(new URL("../src/last-resort.ts", import.meta.url).href)});
    exitOnUnhandledRejection();
    Promise.reject(new Error("a bug"));
    setTimeout(() => console.log("still serving"), 1000);
  `;
  let failure: { status: number; stderr: string; stdout: string } | undefined;
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", code], { stdio: "pipe" });
  } catch (error) {
    const { status, stderr, stdout } = error as { status: number; stderr: Buffer; stdout: Buffer };
    failure = { status, stderr: String(stderr), stdout: String(stdout) };
  }
  expect(failure?.status).toBe(1);
  expect(failure?.stderr).toMatch(/nothing to handle it[^]*a bug/);
  expect(failure?.stdout).toBe("");
});

test("closing aborts the publish on the wire and waits for it; the store is not touched after, and what was marked goes out at the next start", async () => {
  let wire: AbortSignal | undefined;
  const t = setUp(
    (_, signal) =>
      new Promise<void>((_resolve, reject) => {
        wire = signal;
        // Gives up a little after the abort, as a request does.
        signal.addEventListener("abort", () => setTimeout(() => reject(signal.reason), 50));
      }),
    { deadlineMs: 60_000 },
  );
  const sent = t.send("on the wire");
  await waitUntil(() => wire !== undefined);
  const started = Date.now();
  await t.live.close();
  expect(wire!.aborted).toBe(true);
  expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  expect(t.marks()).toEqual({ messages: [sent.id], threads: [t.thread] });
  // A real stop: the store closes; nothing publishing touches it after (that would throw here).
  t.store.close();
  await sleep(100);

  const store = new Store(join(t.dir, "agents.sqlite"));
  const published: Array<Record<string, any>> = [];
  const again = makeLive({
    store,
    publish: async (_topic, _key, event) => void published.push(event),
  });
  closers.push(async () => {
    await again.close();
    store.close();
  });
  await again.recover();
  await waitUntil(
    () =>
      store.unpublishedMessages(t.thread, 10).length === 0 &&
      store.unpublishedThreads(10).length === 0,
  );
  expect(published).toEqual(
    expect.arrayContaining([
      { type: "message", message: sent },
      { type: "changed", thread: t.thread },
    ]),
  );
});

test("while the platform is away, memory holds no backlog: a few addresses at a time, a few events each; the store holds the rest, and it all goes out once, when the platform is back", async () => {
  let away = true;
  let onWire = 0;
  let most = 0;
  const t = setUp(
    async (event) => {
      const counted = event["type"] !== "changed";
      if (counted) most = Math.max(most, ++onWire);
      try {
        await sleep(2);
        if (away) throw new Error("the platform is away");
      } finally {
        if (counted) onWire--;
      }
    },
    { maxDraining: 2, maxQueued: 5, maxRetryMs: 100 },
  );
  const threads = [t.thread];
  for (let i = 0; i < 9; i++) {
    threads.push(t.store.createThread({ title: `T${i}`, by: ada, request: request(), now: 1 }).id);
  }
  const ids: string[] = [];
  const held = { events: 0, draining: 0, waiting: 0 };
  const measure = () => {
    const now = t.live.held();
    for (const key of ["events", "draining", "waiting"] as const) {
      held[key] = Math.max(held[key], now[key]);
    }
  };
  for (let round = 0; round < 30; round++) {
    for (const thread of threads) {
      const message = t.store.addMemberMessage({
        thread,
        by: ada,
        text: `${round}`,
        request: request(),
        now: 2,
      }).message;
      ids.push(message.id);
      t.live.message(thread, message.id);
      t.live.changed(thread);
      measure();
    }
    await sleep(5);
    measure();
  }
  // 300 messages and 300 changes waiting; held in memory: at most 2 addresses with 5 events
  // each, 5 changes, and a wake-up per thread.
  expect(held.draining).toBeLessThanOrEqual(2);
  expect(held.events).toBeLessThanOrEqual(2 * 5 + 5);
  expect(held.waiting).toBeLessThanOrEqual(threads.length);
  expect(t.sent).toEqual([]);

  away = false;
  await waitUntil(
    () => t.store.threadsUnpublished("", 10).length === 0 && t.marks().threads.length === 0,
  );
  const published = t.sent.filter((s) => s.topic === "thread").map((s) => s.event["message"].id);
  expect(published.sort()).toEqual([...ids].sort());
  expect(most).toBeLessThanOrEqual(2);
  await waitUntil(() => t.live.held().draining === 0);
  expect(t.live.held()).toEqual({ events: 0, draining: 0, waiting: 0 });
});

test("at start, marks are read a page at a time, and only a few threads are sent to at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-next-agents-live-"));
  const store = new Store(join(dir, "agents.sqlite"));
  // 150 threads with a message each, and one with 250: all stored, none published.
  const ids: string[] = [];
  const add = (thread: string) =>
    ids.push(
      store.addMemberMessage({ thread, by: ada, text: "left", request: request(), now: 2 }).message
        .id,
    );
  for (let i = 0; i < 150; i++) {
    add(store.createThread({ title: `T${i}`, by: ada, request: request(), now: 1 }).id);
  }
  const long = store.createThread({ title: "Long", by: ada, request: request(), now: 1 }).id;
  for (let i = 0; i < 250; i++) add(long);

  const reads: Array<{ name: string; rows: number }> = [];
  const reading = Object.create(store) as Store;
  for (const name of ["threadsUnpublished", "unpublishedMessages", "unpublishedThreads"] as const) {
    (reading as any)[name] = (...args: any[]) => {
      const rows = (store as any)[name](...args) as unknown[];
      reads.push({ name, rows: rows.length });
      return rows;
    };
  }
  let onWire = 0;
  let most = 0;
  const published: string[] = [];
  const live = makeLive({
    store: reading,
    maxDraining: 3,
    publish: async (topic, _key, event) => {
      if (topic === "threads") return;
      most = Math.max(most, ++onWire);
      await sleep(1);
      onWire--;
      published.push((event["message"] as Message).id);
    },
  });
  closers.push(async () => {
    await live.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await live.recover();
  await waitUntil(
    () =>
      store.threadsUnpublished("", 10).length === 0 && store.unpublishedThreads(10).length === 0,
    20_000,
  );
  expect(published.sort()).toEqual(ids.sort());
  expect(most).toBeLessThanOrEqual(3);
  expect(Math.max(...reads.map((read) => read.rows))).toBeLessThanOrEqual(100);
  expect(reads.filter((read) => read.name === "threadsUnpublished").length).toBeGreaterThan(2);
  expect(reads.filter((read) => read.name === "unpublishedThreads").length).toBeGreaterThan(2);
});
