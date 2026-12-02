/**
 * Publishing, against a store and a stand-in for the platform's `/bb/publish` that can fail, hang
 * or be slow. A reader who applies what was published always ends with what the store holds.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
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

interface Sent {
  readonly topic: string;
  readonly key: string | undefined;
  readonly event: Record<string, any>;
  readonly at: number;
}

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/**
 * A store with one thread, and publishing to `platform`, which may throw or wait. What the
 * platform took is in `sent`; every try, taken or not, is in `tries`.
 */
const setUp = (
  platform: (event: Record<string, any>, signal: AbortSignal) => Promise<void> | void = () => {},
  options: Partial<LiveOptions> = {},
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
  const live = makeLive({ store, publish, retryMs: 20, ...options });
  closers.push(() => {
    live.close();
    store.close();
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
  return { store, live, thread, sent, tries, send, startReply, append, finish, onThread };
};

test("a final message the platform does not take is published again, a little later each time, until it is", async () => {
  let refusals = 3;
  const t = setUp((event) => {
    if (event["type"] === "message" && event["message"].state === "done" && refusals-- > 0) {
      throw new Error("503 Service Unavailable");
    }
  });
  const sent = t.send("hello");
  await waitUntil(() => t.store.unpublishedMessages("", 10).length === 0);
  const tries = t.tries.filter((s) => s.event["message"]?.id === sent.id).map((s) => s.at);
  expect(tries).toHaveLength(4);
  const delays = tries.slice(1).map((at, i) => at - tries[i]!);
  expect(delays[0]).toBeGreaterThanOrEqual(15);
  expect(delays[2]).toBeGreaterThan(delays[0]!);
  expect(t.onThread()).toEqual([{ type: "message", message: sent }]);
  await waitUntil(() => t.store.unpublishedThreads("", 10).length === 0);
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
  await waitUntil(() => t.store.unpublishedMessages("", 10).length === 0);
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
  await waitUntil(() => t.store.unpublishedMessages("", 10).length === 0);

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

test("what was stored but not published when the backend stopped is published at the next start", async () => {
  const t = setUp(() => {
    throw new Error("the platform is away");
  });
  const sent = t.send("while away");
  await waitUntil(() => t.tries.length >= 2);
  t.live.close();
  expect(t.sent).toEqual([]);
  expect(t.store.unpublishedMessages("", 10)).toEqual([{ id: sent.id, thread: t.thread }]);
  expect(t.store.unpublishedThreads("", 10)).toEqual([t.thread]);

  const published: Array<Record<string, any>> = [];
  const again = makeLive({
    store: t.store,
    publish: async (_topic, _key, event) => void published.push(event),
  });
  closers.push(() => again.close());
  again.recover();
  await waitUntil(() => t.store.unpublishedThreads("", 10).length === 0);
  await waitUntil(() => t.store.unpublishedMessages("", 10).length === 0);
  expect(published).toEqual(
    expect.arrayContaining([
      { type: "message", message: sent },
      { type: "changed", thread: t.thread },
    ]),
  );
});
