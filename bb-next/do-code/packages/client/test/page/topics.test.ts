// A thread followed on its topic (topics.ts): every item carries where it stands (`at`, numbered by
// the backend), and the page places each one against the state it read (`placeThreadItem`),
// wherever it fell around the read; a `reread`, a gap or a new generation reads again; a read the
// backend cannot answer yet (`Unavailable`) is made again quietly; and a busy thread that goes
// quiet is taken to be away, without asking.
import { describe, expect, it, vi } from "vitest";
import type { ThreadEvent, ThreadState } from "@do-code/protocol";
import { CallError, Unreached } from "../../src/page/calls.ts";
import type { PageHost, TopicHandlers } from "../../src/page/host.ts";
import { followWorkspaceByTopic, threadEventsByTopic } from "../../src/page/topics.ts";
import type { Viewer } from "../../src/page/viewer.ts";
import { emptyState, THREAD } from "./harness.ts";

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A backend with one thread: its state as of an item, and the topic's handlers once subscribed. */
const backend = () => {
  let state: ThreadState = emptyState();
  let generation = "g1";
  let seq = 100;
  /** How many reads to answer `Unavailable` first. */
  let unavailable = 0;
  let handlers: TopicHandlers | undefined;
  /** Each read waits for this to be resolved, where it is set. */
  let gate: Promise<void> | undefined;
  let away = false;
  /** Told once subscribed, before the state is read. */
  let onSubscribed = () => {};
  const reads: number[] = [];
  const viewer: Viewer = {
    user: { id: "user_1", name: "Ada", email: "ada@example.com" },
    call: async (op) => {
      if (away) throw new Unreached(op, "Do Code's server cannot be reached.");
      if (op === "users.current") return { id: "user_1" };
      if (op !== "threads.state") throw new Error(op);
      if (unavailable > 0) {
        unavailable--;
        throw new CallError(op, 422, "Starting.", "Unavailable");
      }
      // The state as it is when the read is made, answered once `gate` lets it.
      const at = { ...state, at: { generation, seq } };
      reads.push(seq);
      await gate;
      return at;
    },
  };
  const host = {
    me: viewer.user,
    workspace: "ws_1",
    call: viewer.call,
    subscribe: async (_topic: string, _key: string, given: TopicHandlers) => {
      handlers = given;
      onSubscribed();
      return () => {
        handlers = undefined;
      };
    },
  } as PageHost;
  return {
    viewer,
    host,
    reads,
    /** Something happens in the thread: the state has it, and the topic carries it. */
    happen(event: ThreadEvent, publish = true) {
      if (event.type === "busy") state = { ...state, busy: event.busy };
      if (event.type === "status") state = { ...state, status: event.status };
      seq += 1;
      if (publish) handlers?.event({ ...event, at: { generation, seq } });
      return seq;
    },
    /** An item of the topic, as of the item `seq` (the last numbered, where left out). */
    say: (type: string, at = seq, of = generation) =>
      handlers?.event({ type, at: { generation: of, seq: at } }),
    /** The thread's actor is loaded again (a restart): a new generation, counted from 1. */
    restart() {
      generation = `g${Number(generation.slice(1)) + 1}`;
      seq = 0;
    },
    unavailable: (times: number) => void (unavailable = times),
    hold() {
      let open!: () => void;
      gate = new Promise((resolve) => (open = resolve));
      return () => {
        gate = undefined;
        open();
      };
    },
    away: (now: boolean) => void (away = now),
    whenSubscribed: (then: () => void) => void (onSubscribed = then),
    subscribed: () => handlers !== undefined,
  };
};

/** Everything the follow hands out until it has nothing more for now. */
const drain = async (events: AsyncIterator<ThreadEvent>, count: number) => {
  const out: ThreadEvent[] = [];
  for (let index = 0; index < count; index++) {
    const next = await events.next();
    if (next.done === true) break;
    out.push(next.value);
  }
  return out;
};

const kinds = (events: ThreadEvent[]) =>
  events.map((event) =>
    event.type === "snapshot"
      ? `snapshot busy=${event.state.busy}`
      : event.type === "busy"
        ? `busy ${event.busy}`
        : event.type === "status"
          ? `status ${event.status}`
          : event.type,
  );

describe("a thread followed on its topic", () => {
  it("applies only what came after the state it read, whether it arrived before the answer or after", async () => {
    const thread = backend();
    // Heard once subscribed, before the state is read: the state has it.
    thread.whenSubscribed(() => thread.happen({ type: "busy", busy: true }));
    const open = thread.hold();
    const opening = threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    await turn();
    // Heard while the read is on its way, after the state it answers with: applied.
    thread.happen({ type: "status", status: "working" });
    open();
    const followed = await opening;
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    // And after the read was answered: applied.
    thread.happen({ type: "status", status: "idle" });
    expect(kinds(await drain(events, 3))).toEqual([
      "snapshot busy=true",
      "status working",
      "status idle",
    ]);
    await events.return?.();
  });

  it("reads again on reread, and keeps what came after the new read", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    // One too large to publish: the state has it, the topic says to read it.
    thread.happen({ type: "busy", busy: true }, false);
    const open = thread.hold();
    const reread = thread.happen({ type: "status", status: "working" }, false);
    thread.say("reread", reread);
    await turn();
    // Published while the read is on its way, after the state it answers with.
    const late = thread.happen({ type: "status", status: "idle" });
    open();
    expect(kinds(await drain(events, 2))).toEqual(["snapshot busy=true", "status idle"]);
    expect(thread.reads.at(-1)).toBe(late - 1);
    // A reread the state read already holds asks for nothing.
    const reads = thread.reads.length;
    thread.say("reread", reread);
    await turn();
    expect(thread.reads).toHaveLength(reads);
    // An item that never came (a gap): read again.
    thread.happen({ type: "busy", busy: false }, false);
    thread.happen({ type: "status", status: "working" });
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    expect(thread.reads).toHaveLength(reads + 1);
    await events.return?.();
  });

  it("reads again, quietly, while the backend cannot answer yet", async () => {
    const thread = backend();
    let unreached = 0;
    thread.unavailable(2);
    const followed = await threadEventsByTopic(thread.host, {
      unreachable: () => void unreached++,
    })(thread.viewer, THREAD, new AbortController().signal);
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    expect(thread.reads).toHaveLength(1);
    expect(unreached).toBe(0);
    await events.return?.();
  });

  it("takes the backend to be away when a thread at work goes quiet, without asking, and hears it back", async () => {
    // On the page's own times (alive each second, away after 3.5 s), on a clock of the test's.
    vi.useFakeTimers();
    try {
      const thread = backend();
      let unreached = 0;
      const followed = await threadEventsByTopic(thread.host, {
        unreachable: () => void unreached++,
      })(thread.viewer, THREAD, new AbortController().signal);
      if ("status" in followed) throw new Error("refused");
      const events = followed[Symbol.asyncIterator]();
      thread.happen({ type: "busy", busy: true });
      expect(kinds(await drain(events, 2))).toEqual(["snapshot busy=false", "busy true"]);
      // At work for a minute, and saying it is alive each second: nothing is said.
      const reads0 = thread.reads.length;
      for (let beat = 0; beat < 60; beat++) {
        await vi.advanceTimersByTimeAsync(1_000);
        thread.say("alive");
      }
      // Not an item: nothing read again, nothing handed out.
      expect(unreached).toBe(0);
      expect(thread.reads).toHaveLength(reads0);
      // Quiet: away once 3.5 s have passed, said once however long it lasts, with nothing asked
      // of the backend.
      thread.away(true);
      const reads = thread.reads.length;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(unreached).toBe(0);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(unreached).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(unreached).toBe(1);
      expect(thread.reads).toHaveLength(reads);
      // Started again, of a new generation, the backend says to read: the follow carries on
      // from a fresh read.
      thread.away(false);
      thread.restart();
      const back = thread.happen({ type: "busy", busy: false }, false);
      thread.say("reread", back);
      expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
      expect(thread.subscribed()).toBe(true);
      await events.return?.();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the member's topic", () => {
  it("lets go and is followed again from a fresh list when the backend says to read again", async () => {
    const thread = backend();
    let handlers: TopicHandlers | undefined;
    let stopped = 0;
    const host = {
      ...thread.host,
      subscribe: async (_topic: string, _key: string, given: TopicHandlers) => {
        handlers = given;
        return () => void stopped++;
      },
    } as PageHost;
    const heard: string[] = [];
    let closed = 0;
    await followWorkspaceByTopic(host)(thread.viewer, "ws_1", {
      event: (event) => heard.push(event.type),
      closed: () => void closed++,
    });
    handlers?.event({ type: "thread.deleted", threadId: "thr_1" });
    handlers?.event({ type: "reread" });
    handlers?.event({ type: "thread.deleted", threadId: "thr_2" });
    expect(heard).toEqual(["thread.deleted"]);
    expect(closed).toBe(1);
    expect(stopped).toBe(1);
  });
});
