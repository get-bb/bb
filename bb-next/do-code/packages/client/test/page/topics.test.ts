// A thread followed on its topic (topics.ts): the page is not given the platform's positions, so
// it applies only the events whose `seq` is past the state it read, wherever they fell around the
// read; a `reread` reads again; and a busy thread that goes quiet asks whether the backend is
// there, and says so when it is not.
import { describe, expect, it } from "vitest";
import type { ThreadEvent, ThreadState } from "@do-code/protocol";
import { Unreached } from "../../src/page/calls.ts";
import type { PageHost, TopicHandlers } from "../../src/page/host.ts";
import { threadEventsByTopic } from "../../src/page/topics.ts";
import type { Viewer } from "../../src/page/viewer.ts";
import { emptyState, THREAD } from "./harness.ts";

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A backend with one thread: its state at a `seq`, and the topic's handlers once subscribed. */
const backend = () => {
  let state: ThreadState = emptyState();
  let seq = 100;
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
      // The state as it is when the read is made, answered once `gate` lets it.
      const at = { ...state, position: "p", seq };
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
      if (publish) handlers?.event({ ...event, seq });
      return seq;
    },
    say: (event: unknown) => handlers?.event(event),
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
    thread.say({ type: "reread", seq: reread });
    await turn();
    // Published while the read is on its way, after the state it answers with.
    const late = thread.happen({ type: "status", status: "idle" });
    open();
    expect(kinds(await drain(events, 2))).toEqual(["snapshot busy=true", "status idle"]);
    expect(thread.reads.at(-1)).toBe(late - 1);
    // A reread the state read already holds asks for nothing.
    const reads = thread.reads.length;
    thread.say({ type: "reread", seq: reread });
    await turn();
    expect(thread.reads).toHaveLength(reads);
    await events.return?.();
  });

  it("takes the backend to be away when a thread at work goes quiet, without asking, and hears it back", async () => {
    const thread = backend();
    let unreached = 0;
    const followed = await threadEventsByTopic(thread.host, {
      quietMs: 40,
      unreachable: () => void unreached++,
    })(thread.viewer, THREAD, new AbortController().signal);
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    thread.happen({ type: "busy", busy: true });
    expect(kinds(await drain(events, 2))).toEqual(["snapshot busy=false", "busy true"]);
    // At work, and saying it is alive: nothing is said.
    for (let beat = 0; beat < 6; beat++) {
      thread.say({
        type: "alive",
        seq: thread.happen({ type: "status", status: "working" }, false),
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(unreached).toBe(0);
    // Quiet: away, said once, with nothing asked of the backend.
    thread.away(true);
    const reads = thread.reads.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(unreached).toBe(1);
    expect(thread.reads).toHaveLength(reads);
    // Started again, the backend says to read: the follow carries on from a fresh read.
    thread.away(false);
    const back = thread.happen({ type: "busy", busy: false }, false);
    thread.say({ type: "reread", seq: back });
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    expect(thread.subscribed()).toBe(true);
    await events.return?.();
  });
});
