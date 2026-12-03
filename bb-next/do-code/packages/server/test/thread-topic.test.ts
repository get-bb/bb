import { definePlugin, type ServerApi } from "@do-code/plugin";
import {
  placeThreadItem,
  reduceThread,
  THREAD_ALIVE_MS,
  THREAD_AWAY_MS,
  THREAD_QUIET_MS,
  type ThreadEvent,
  type ThreadMark,
  type ThreadState,
  type ThreadStateAt,
  type ThreadSummary,
  type ThreadTopicItem,
} from "@do-code/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";
import {
  MAX_EVENT_BYTES,
  MAX_PENDING_EVENTS,
  PublisherStopped,
  ThreadPublisher,
} from "../src/thread/publish.ts";

/**
 * A thread's events are published on its topic (bb next's `thread`, keyed by its id) from the
 * view of it the thread's followers share, each item numbered (`ThreadMark`), and `threads.state`
 * says which item it is as of: a page that subscribes, reads, and applies what came after misses
 * nothing and applies nothing twice, whatever the platform does with an item. The actor can be
 * unloaded under it: the next one publishes `reread` first, of a new generation.
 */
const U = "sawyer";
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

async function resting(
  text = "hi",
  body: object = {},
  env: Record<string, string> = {},
): Promise<string> {
  bb = await createTestDeployment({ env });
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
    const { at, ...now } = await read(threadId);
    // The state read now is the state as of the last item published, numbered one after another.
    const heard = bb!.published(threadId).slice(before);
    expect(at).toEqual(heard.at(-1)!.event.at);
    for (const [index, { event: item }] of heard.entries()) {
      expect(item.at.seq).toBe(heard[0]!.event.at.seq + index);
    }
    expect(texts(now)).toEqual(texts(followed));
    // What was said went out as events, small enough for the platform, after the first read.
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
    // Nothing is said on what the new actor never held: it begins by saying to read again, as a
    // new generation, whose first item is 1.
    const first = bb!.published(threadId)[before]!.event;
    expect(first).toEqual({ at: { generation: first.at.generation, seq: 1 }, type: "reread" });
    expect(first.at.generation).not.toBe(bb!.published(threadId)[before - 1]!.event.at.generation);
  });

  /**
   * A page on the topic in this process, subscribed from now: it reads when `read` is called,
   * places each item it hears after (`placeThreadItem`), and keeps every state it shows.
   */
  function page(threadId: string) {
    let from = bb!.published(threadId).length;
    let state: ThreadState | undefined;
    let held: ThreadMark | undefined;
    const shown: ThreadState[] = [];
    const read = async () => {
      const { at, ...rest } = await read_(threadId);
      state = rest;
      held = at!;
      shown.push(rest);
    };
    return {
      shown,
      read,
      async until(done: (state: ThreadState) => boolean, timeoutMs = 10_000) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const list = bb!.published(threadId);
          while (from < list.length && held !== undefined) {
            const { event: item } = list[from++]!;
            const place = placeThreadItem(held, item);
            if (place === "reread") await read();
            else if (place === "apply") {
              state = reduceThread(state, item as ThreadEvent);
              held = item.at;
              shown.push(state!);
            }
          }
          if (state !== undefined && done(state)) return state;
          if (Date.now() > deadline)
            throw new Error(`Not there: ${JSON.stringify(state)?.slice(0, 800)}`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
    };
  }
  const read_ = read;
  const answered = (state: ThreadState) =>
    !state.busy &&
    state.status === "idle" &&
    state.messages.at(-1)?.role === "assistant" &&
    state.messages.at(-1)?.status === "done";

  it("shows an item the platform took but answered late for once, to a page that read after", async () => {
    // A reply written slowly enough to come in many pieces: a partial reply is written once a
    // second, so one of a few seconds has several, and a delta between them.
    const threadId = await resting("hi", {}, { DOCODE_ECHO_TOKENS_PER_SECOND: "20" });
    const reply = "Every word of it comes back, a piece at a time. ".repeat(8).trim();
    const viewer = page(threadId);
    let release!: () => void;
    const held = new Promise((resolve) => (release = () => resolve(undefined)));
    let holding!: () => void;
    const holds = new Promise<void>((resolve) => (holding = resolve));
    let deltas = 0;
    let after = false;
    bb!.faults.thread = (_id, item) => {
      // The first delta reaches the page, but the answer to the backend is late; the item after
      // it waits until the page has read.
      if (after) {
        after = false;
        holding();
        return { hold: held };
      }
      if (item.type === "delta" && ++deltas === 1) {
        after = true;
        return "late";
      }
      return undefined;
    };
    await send(threadId, `go on\n/reply ${reply}`);
    await holds;
    await viewer.read();
    release();
    const end = await viewer.until(answered, 20_000);
    const final = texts(end).at(-1)!;
    expect(final).toBe(texts(await read(threadId)).at(-1));
    expect(final).toBe(reply);
    expect(deltas).toBeGreaterThan(0);
    // Every state the page showed on the way holds a beginning of the reply, never a part twice.
    for (const state of viewer.shown) {
      const text = texts(state).at(-1)!;
      if (state.messages.length === 4) expect(final.startsWith(text)).toBe(true);
    }
  }, 40_000);

  it("tells a page to read again when the last items did not go, with nothing else happening", async () => {
    const threadId = await resting();
    const viewer = page(threadId);
    await viewer.read();
    let failingUntil = 0;
    bb!.faults.thread = (_id, item) => {
      // From the end of the reply on, the platform is away for a moment.
      if (item.type === "busy" && item.busy === false) failingUntil = Date.now() + 150;
      return Date.now() < failingUntil ? "fail" : undefined;
    };
    await send(threadId, "again");
    const end = await viewer.until((state) => answered(state) && state.messages.length === 4, 5000);
    expect(texts(end).at(-1)).toContain("again");
  });

  it("answers the read a reread caused with the state as of the reread at least", async () => {
    const threadId = await resting();
    const viewer = page(threadId);
    await viewer.read();
    let release!: () => void;
    const late = new Promise((resolve) => (release = () => resolve(undefined)));
    bb!.faults.thread = (_id, item) => {
      // The reread said for a message too large: the page hears it before the backend has the
      // platform's answer.
      if (item.type === "reread") {
        bb!.faults.thread = undefined;
        setTimeout(release, 300);
        return { answerAfter: late };
      }
      return undefined;
    };
    const big = `${"x".repeat(MAX_EVENT_BYTES)}\n/reply ok`;
    await send(threadId, big);
    const end = await viewer.until((state) => answered(state) && state.messages.length === 4);
    expect(texts(end)[2]).toBe(big);
    expect(texts(end)[3]).toBe("ok");
  });

  it("says a change made while the snapshot is read after it, not never", async () => {
    const threadId = await resting();
    await unload(threadId);
    const before = bb!.published(threadId).length;
    let release!: () => void;
    const held = new Promise((resolve) => (release = () => resolve(undefined)));
    let holding!: () => void;
    const holds = new Promise<void>((resolve) => (holding = resolve));
    bb!.faults.thread = (_id, item) => {
      if (item.at.seq !== 1) return undefined;
      // The new actor's publisher has read its snapshot and says reread; the platform is slow.
      bb!.faults.thread = undefined;
      holding();
      return { hold: held };
    };
    // Loading the actor starts its publisher.
    await bb!.op(U, "threads.flight", { threadId });
    await holds;
    // A run begins while the first item is on its way.
    await send(threadId, `go\n/reply done`);
    release();
    await bb!.follow(U, threadId, (state) => answered(state) && state.messages.length === 4);
    const said = bb!
      .published(threadId)
      .slice(before)
      .map(({ event: { at: _at, ...event } }) => event);
    expect(said).toContainEqual({ type: "status", status: "working" });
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
  const message = (text: string) => ({
    type: "message" as const,
    message: { id: "m1", role: "assistant", status: "streaming", parts: [{ type: "text", text }] },
  });
  const delta = (text: string): ThreadEvent => ({ type: "delta", messageId: "m1", index: 0, text });
  const textOf = (state: ThreadState | undefined) =>
    (state?.messages[0]?.parts[0] as { text?: string } | undefined)?.text;

  /** A page: it reads the publisher's state, then places each item it hears after. */
  class Page {
    state: ThreadState | undefined;
    held: ThreadMark | undefined;
    rereads = 0;
    constructor(readonly publisher: ThreadPublisher) {}
    async read() {
      const { state, at } = await this.publisher.state();
      this.state = state;
      this.held = at;
    }
    async hear(item: ThreadTopicItem) {
      const place = placeThreadItem(this.held!, item);
      if (place === "reread") {
        this.rereads++;
        await this.read();
      } else if (place === "apply") {
        this.state = reduceThread(this.state, item as ThreadEvent);
        this.held = item.at;
      }
    }
  }

  /** A platform that holds every item a test says it gets, and answers as the test says. */
  function platform() {
    const items: ThreadTopicItem[] = [];
    const answers: ((ok: boolean) => void)[] = [];
    let answer: "now" | "held" | "fail" = "now";
    const publish = (item: ThreadTopicItem) => {
      if (answer === "fail") return Promise.reject(new Error("The platform is away."));
      items.push(item);
      if (answer === "now") return Promise.resolve();
      return new Promise<void>((resolve, reject) =>
        answers.push((ok) => (ok ? resolve() : reject(new Error("The answer was late.")))),
      );
    };
    return {
      items,
      publish,
      set: (next: typeof answer) => (answer = next),
      /** Answer every held publish: taken, or failed though the item went out (late). */
      answer: (ok: boolean) => {
        for (const one of answers.splice(0)) one(ok);
      },
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("numbers its items, says reread for what is too large, and its state is as of the last", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await settle();
    const generation = publisher.generation;
    expect(topic.items).toEqual([{ at: { generation, seq: 1 }, type: "reread" }]);
    expect(await publisher.state()).toEqual({ state: snapshot, at: { generation, seq: 1 } });
    await publisher.emit({ type: "busy", busy: true });
    await settle();
    expect(await publisher.state()).toMatchObject({ state: { busy: true }, at: { seq: 2 } });
    const big = {
      id: "m9",
      role: "user",
      parts: [{ type: "text", text: "x".repeat(MAX_EVENT_BYTES) }],
    };
    await publisher.emit({ type: "message", message: big as never });
    await settle();
    expect(topic.items.at(-1)).toEqual({ at: { generation, seq: 3 }, type: "reread" });
    expect(await publisher.state()).toMatchObject({ state: { messages: [big] }, at: { seq: 3 } });
  });

  it("is read as of every item numbered, so a page skips an item whose answer was late", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await publisher.emit(message("He"));
    await settle();
    // The platform takes the next delta and tells every page, but its answer comes too late.
    topic.set("held");
    await publisher.emit(delta("llo"));
    await settle();
    const page = new Page(publisher);
    await page.read();
    topic.answer(false);
    topic.set("now");
    await settle();
    for (const item of topic.items) await page.hear(item);
    // Read while it was on its way, the page has it once: the item it then hears is skipped.
    expect(textOf(page.state)).toBe("Hello");
    // A page that had it before the failure says reread after it: it reads, and has it once too.
    const before = new Page(publisher);
    before.state = reduceThread(reduceThread(snapshot, message("He") as never), delta("llo"));
    before.held = topic.items.find((item) => item.type === "delta")!.at;
    for (const item of topic.items) await before.hear(item);
    expect(textOf(before.state)).toBe("Hello");
  });

  it("tries the reread again on its own when the last item did not go", async () => {
    const topic = platform();
    const reports: unknown[] = [];
    const publisher = new ThreadPublisher(topic.publish, (error) => reports.push(error));
    await publisher.emit({ type: "snapshot", state: snapshot });
    await settle();
    const page = new Page(publisher);
    await page.read();
    topic.set("fail");
    await publisher.emit({ type: "status", status: "working" });
    await settle();
    // Nothing else happens in the thread; the platform comes back.
    topic.set("now");
    // The status went nowhere (2); the reread after it (3) goes once the platform takes it.
    await vi.waitFor(() => expect(topic.items.at(-1)).toMatchObject({ at: { seq: 3 } }), {
      timeout: 3000,
    });
    expect(topic.items.at(-1)!.type).toBe("reread");
    for (const item of topic.items) await page.hear(item);
    expect(page.state?.status).toBe("working");
    expect(reports).toHaveLength(1);
    expect(publisher.acked).toBe(topic.items.at(-1)!.at.seq);
  });

  it("answers a read a reread caused with a state at least as new as the reread", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await settle();
    const page = new Page(publisher);
    await page.read();
    // An item too large: the platform delivers the reread said for it before it answers.
    topic.set("held");
    const big = {
      id: "m9",
      role: "user",
      parts: [{ type: "text", text: "x".repeat(MAX_EVENT_BYTES) }],
    };
    await publisher.emit({ type: "message", message: big as never });
    await settle();
    await page.hear(topic.items.at(-1)!);
    expect(page.rereads).toBe(1);
    expect(page.state?.messages).toEqual([big]);
    topic.answer(true);
  });

  it("folds what piles up while the platform is slow into one reread", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await publisher.emit(message(""));
    await settle();
    topic.set("held");
    await publisher.emit(delta("a"));
    await settle();
    const page = new Page(publisher);
    await page.read();
    for (let n = 0; n < MAX_PENDING_EVENTS * 4; n++) {
      await publisher.emit(delta("b"));
      expect(publisher.pending).toBeLessThanOrEqual(MAX_PENDING_EVENTS);
    }
    const sentBefore = topic.items.length;
    topic.set("now");
    topic.answer(true);
    await vi.waitFor(() => expect(publisher.pending).toBe(0));
    await settle();
    // A thousand deltas went out as one reread, not a thousand publishes.
    expect(topic.items.length - sentBefore).toBe(1);
    expect(topic.items.at(-1)!.type).toBe("reread");
    for (const item of topic.items) await page.hear(item);
    expect(textOf(page.state)).toBe(`a${"b".repeat(MAX_PENDING_EVENTS * 4)}`);
  });

  it("says it is alive while busy and quiet, with the last mark, and not while at rest", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await settle();
    await new Promise((resolve) => setTimeout(resolve, THREAD_ALIVE_MS * 2.5));
    expect(topic.items.map((one) => one.type)).toEqual(["reread"]);
    await publisher.emit({ type: "busy", busy: true });
    await settle();
    await new Promise((resolve) => setTimeout(resolve, THREAD_ALIVE_MS * 2.5));
    const alive = topic.items.filter((one) => one.type === "alive");
    expect(alive.length).toBeGreaterThan(0);
    // It takes no number: the mark of the last item, which a page that has it skips.
    const { generation } = publisher;
    for (const one of alive) expect(one.at).toEqual({ generation, seq: 2 });
    expect(await publisher.state()).toMatchObject({ at: { seq: 2 } });
    expect(placeThreadItem({ generation, seq: 2 }, alive[0]!)).toBe("skip");
    publisher.stop();
  });

  it("says it is alive while an item waits on a slow platform, so a page does not take it to be away", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    await publisher.emit({ type: "snapshot", state: snapshot });
    await publisher.emit({ type: "busy", busy: true });
    await settle();
    // The platform takes the next item, and is slow to answer for it.
    topic.set("held");
    await publisher.emit(message("Working on it"));
    await settle();
    const waiting = topic.items.length;
    await vi.waitFor(
      () => expect(topic.items.slice(waiting).some((one) => one.type === "alive")).toBe(true),
      { timeout: 30_000 },
    );
    topic.answer(true);
    publisher.stop();
    // A page waits longer than a well backend is ever quiet: the two numbers are one.
    expect(THREAD_QUIET_MS).toBeGreaterThanOrEqual(THREAD_ALIVE_MS);
    expect(THREAD_AWAY_MS).toBeGreaterThan(THREAD_QUIET_MS);
  }, 60_000);

  it("says nothing while held, not even alive, and one reread with all of it after", async () => {
    const topic = platform();
    let hold: Promise<void> | undefined;
    const publisher = new ThreadPublisher(
      topic.publish,
      () => {},
      () => hold,
    );
    await publisher.emit({ type: "snapshot", state: snapshot });
    await publisher.emit({ type: "busy", busy: true });
    await publisher.emit(message(""));
    await settle();
    const page = new Page(publisher);
    await page.read();
    const before = topic.items.length;
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    for (const piece of ["The ", "plan ", "is ", "held"]) await publisher.emit(delta(piece));
    await new Promise((resolve) => setTimeout(resolve, THREAD_ALIVE_MS * 2.5));
    expect(topic.items.length).toBe(before);
    hold = undefined;
    release();
    await vi.waitFor(() => expect(topic.items.length).toBe(before + 1));
    expect(topic.items.at(-1)!.type).toBe("reread");
    for (const item of topic.items.slice(before)) await page.hear(item);
    expect(textOf(page.state)).toBe("The plan is held");
    publisher.stop();
  });

  it("is not read once it stopped: the actor that takes over is", async () => {
    const topic = platform();
    const publisher = new ThreadPublisher(topic.publish, () => {});
    const reading = publisher.state();
    publisher.stop();
    await expect(reading).rejects.toBeInstanceOf(PublisherStopped);
  });
});

describe("the page's rule", () => {
  const at = (seq: number, generation = "g"): ThreadMark => ({ generation, seq });
  const item = (seq: number, type = "busy", generation = "g") =>
    ({ at: at(seq, generation), type, busy: true }) as ThreadTopicItem;
  it("skips what it has, applies the next, and reads again on a gap, a reread or a new generation", () => {
    expect(placeThreadItem(at(5), item(4))).toBe("skip");
    expect(placeThreadItem(at(5), item(5))).toBe("skip");
    expect(placeThreadItem(at(5), item(6))).toBe("apply");
    expect(placeThreadItem(at(5), item(7))).toBe("reread");
    expect(placeThreadItem(at(5), item(6, "reread"))).toBe("reread");
    expect(placeThreadItem(at(5), item(1, "busy", "h"))).toBe("reread");
  });
  it("never places alive: it neither reads again nor opens a gap", () => {
    expect(placeThreadItem(at(5), item(5, "alive"))).toBe("skip");
    expect(placeThreadItem(at(5), item(6, "alive"))).toBe("skip");
    expect(placeThreadItem(at(5), item(9, "alive", "h"))).toBe("skip");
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
