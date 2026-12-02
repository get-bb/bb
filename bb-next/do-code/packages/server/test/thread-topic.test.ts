import { definePlugin, type ServerApi } from "@do-code/plugin";
import type { ThreadState, ThreadStateAt, ThreadSummary } from "@do-code/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";
import { MAX_EVENT_BYTES, ThreadPublisher } from "../src/thread/publish.ts";

/**
 * A thread's events are published on its topic (bb next's `thread`, keyed by its id) from the
 * view of it the thread's followers share, and `threads.state` says the position it is as of: a
 * page that subscribes, reads, and applies what came after misses nothing and applies nothing
 * twice. The actor can be unloaded under it: the next one publishes `reread` first.
 */
let bb: TestDeployment | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

const send = (threadId: string, text: string) =>
  bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
  });
const texts = (state: ThreadState | undefined) =>
  (state?.messages ?? []).map((message) =>
    message.parts.map((part) => (part.type === "text" ? part.text : "")).join(""),
  );
const read = async (threadId: string) =>
  bb!.api<ThreadStateAt>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);

/** Unload the thread's actor, as a runtime may when nothing is asked of it. */
const unload = (threadId: string) =>
  vi.waitFor(async () => expect(await bb!.evictThread(threadId)).toBe(true));

async function resting(text = "hi", body: object = {}): Promise<string> {
  bb = await createTestDeployment();
  await bb.person("sawyer");
  const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    text,
    ...body,
  });
  await bb.follow("sawyer", thread.id, (state) => !state.busy && state.messages.length >= 2);
  return thread.id;
}

describe("a thread's topic", () => {
  it("carries what changes, and threads.state says where on it the state is", async () => {
    const threadId = await resting();
    const before = bb!.published(threadId).length;
    await send(threadId, "again");
    const followed = await bb!.follow(
      "sawyer",
      threadId,
      (state) => !state.busy && state.messages.length >= 4,
    );
    const { position, ...now } = await read(threadId);
    // The state read now is the state as of the last event published.
    expect(position).toBe(bb!.published(threadId).at(-1)!.position);
    expect(texts(now)).toEqual(texts(followed));
    // What was said went out as events, small enough for the platform, after the first read.
    const heard = bb!.published(threadId).slice(before);
    expect(heard.map(({ event }) => event.type)).toEqual(
      expect.arrayContaining(["message", "busy"]),
    );
    for (const { event } of heard) {
      expect(new TextEncoder().encode(JSON.stringify(event)).length).toBeLessThanOrEqual(
        MAX_EVENT_BYTES,
      );
    }
  });

  it("goes on after the actor is unloaded: the next one says to read again first", async () => {
    const threadId = await resting();
    await unload(threadId);
    const before = bb!.published(threadId).length;
    await send(threadId, "after");
    const state = await bb!.follow(
      "sawyer",
      threadId,
      (now) => !now.busy && texts(now).filter((text) => text.includes("after")).length === 2,
    );
    expect(state.messages).toHaveLength(4);
    // Nothing is said on what the new actor never held: it begins by saying to read again.
    expect(bb!.published(threadId)[before]?.event).toMatchObject({ type: "reread" });
  });

  it("is not followed by someone who may not read the thread", async () => {
    const threadId = await resting("hi", { private: true });
    const mallory = await bb!.person("mallory");
    expect(await bb!.mayRead(mallory, threadId)).toBe(false);
    expect(await bb!.mayRead(bb!.member("sawyer")!, threadId)).toBe(true);
    expect(await bb!.mayRead(bb!.member("sawyer")!, "no-such-thread")).toBe(false);
  });
});

describe("a thread's publisher", () => {
  const snapshot: ThreadState = {
    messages: [],
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: { id: "t" } as ThreadState["info"],
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
  };

  it("publishes in order, a reread for what is too large, and a reread after what did not go", async () => {
    const sent: { type: string }[] = [];
    const seqs: number[] = [];
    let failing = false;
    const publisher = new ThreadPublisher(
      async ({ seq, ...event }) => {
        seqs.push(seq);
        if (failing) throw new Error("The platform is away.");
        sent.push(event);
        return `p${sent.length}`;
      },
      () => {},
    );
    await publisher.emit({ type: "snapshot", state: snapshot });
    expect(sent).toEqual([{ type: "reread" }]);
    expect(await publisher.state()).toEqual({ state: snapshot, position: "p1", seq: seqs[0] });
    await publisher.emit({ type: "busy", busy: true });
    expect(await publisher.state()).toMatchObject({ state: { busy: true }, position: "p2" });
    // Too large for one event: the state has it, the topic says to read it.
    const big = {
      id: "m1",
      role: "user",
      parts: [{ type: "text", text: "x".repeat(MAX_EVENT_BYTES) }],
    };
    await publisher.emit({ type: "message", message: big as never });
    expect(sent.at(-1)).toEqual({ type: "reread" });
    expect(await publisher.state()).toMatchObject({ state: { messages: [big] }, position: "p3" });
    // One that could not be published is in the state at the position before it...
    failing = true;
    await publisher.emit({ type: "busy", busy: false });
    expect(await publisher.state()).toMatchObject({ state: { busy: false }, position: "p3" });
    // ...and the next that goes out says to read again, for whoever missed it.
    failing = false;
    await publisher.emit({ type: "status", status: "working" });
    expect(sent.at(-1)).toEqual({ type: "reread" });
    expect(await publisher.state()).toMatchObject({ state: { status: "working" }, position: "p4" });
    await publisher.emit({ type: "status", status: "idle" });
    expect(sent.at(-1)).toEqual({ type: "status", status: "idle" });
    // Each event's seq is larger than the one before, the one that did not go too, and the
    // state says the last.
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect((await publisher.state()).seq).toBe(seqs.at(-1));
  });
});

describe("a plugin's work that runs somewhere else", () => {
  const far = { working: false, next: null as number | null };
  const plugin = definePlugin({
    manifest: { id: "far", name: "far", core: true },
    server(api: ServerApi) {
      if (api.realm !== "thread") return;
      api.wake({ tick: () => {}, working: () => far.working, next: () => far.next });
    },
  });
  const alarms: (number | null)[] = [];

  async function thread(): Promise<string> {
    alarms.length = 0;
    bb = await createTestDeployment({
      plugins: [plugin],
      threadHost: (host) => ({
        ...host,
        setAlarm: async (at) => {
          alarms.push(at);
          await host.setAlarm(at);
        },
      }),
    });
    await bb.person("sawyer");
    const made = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text: "hi" });
    await bb.follow("sawyer", made.id, (state) => !state.busy && state.messages.length >= 2);
    return made.id;
  }
  const look = (threadId: string) => bb!.api("sawyer", "GET", `/api/v1/threads/${threadId}/state`);

  it("wakes the thread when the plugin next wants to look, and not every few seconds", async () => {
    far.working = false;
    far.next = null;
    const threadId = await thread();
    far.working = true;
    far.next = Date.now() + 10 * 60_000;
    alarms.length = 0;
    await look(threadId);
    await vi.waitFor(() => expect(alarms.at(-1)).toBe(far.next));
    expect(alarms.every((at) => at === far.next)).toBe(true);
  });

  it("keeps the thread awake for a plugin that is at work and names no time", async () => {
    far.working = false;
    far.next = null;
    const threadId = await thread();
    far.working = true;
    alarms.length = 0;
    const asked = Date.now();
    await look(threadId);
    await vi.waitFor(() => expect(alarms.length).toBeGreaterThan(0));
    expect(alarms.at(-1)).toBeGreaterThanOrEqual(asked);
    expect(alarms.at(-1)).toBeLessThanOrEqual(Date.now() + 20_000);
  });
});
