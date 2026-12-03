// A thread followed on its topic (topics.ts): every item carries where it stands (`at`, numbered by
// the backend), and the page places each one against the state it read (`placeThreadItem`),
// wherever it fell around the read; a `reread`, a gap or a new generation reads again; a read the
// backend cannot answer yet (`Unavailable`) is made again quietly; and a busy thread that goes
// quiet is taken to be away, without asking.
import { describe, expect, it, vi } from "vitest";
import { THREAD_AWAY_MS, type ThreadEvent, type ThreadState } from "@do-code/protocol";
import { CallError, Unreached } from "../../src/page/calls.ts";
import type { PageHost, TopicHandlers } from "../../src/page/host.ts";
import { followWorkspaceByTopic, threadEventsByTopic, WAITING_MAX } from "../../src/page/topics.ts";
import type { Viewer } from "../../src/page/viewer.ts";
import { createThreadRows } from "../../src/threadRows.ts";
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
  /** Subscribing waits for this, where it is set. */
  let subscribing: Promise<void> | undefined;
  let stops = 0;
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
      await subscribing;
      handlers = given;
      onSubscribed();
      return () => {
        stops += 1;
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
    /** The platform ends the subscription for good, with this refusal. */
    refuse: (error: Error) => handlers?.refused(error),
    /** Subscribing waits until the function returned is called. */
    holdSubscribe() {
      let open!: () => void;
      subscribing = new Promise((resolve) => (open = resolve));
      return () => {
        subscribing = undefined;
        open();
      };
    },
    stops: () => stops,
    /** An item of the thread, numbered `seq`, carried on the topic without changing the state. */
    item: (event: ThreadEvent, at: number) =>
      handlers?.event({ ...event, at: { generation, seq: at } }),
    seq: () => seq,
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
    // On the protocol's times (alive each second, away after THREAD_AWAY_MS), on a clock of the
    // test's.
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
      // Quiet: away once THREAD_AWAY_MS have passed, said once however long it lasts, with
      // nothing asked of the backend.
      thread.away(true);
      const reads = thread.reads.length;
      await vi.advanceTimersByTimeAsync(THREAD_AWAY_MS - 1_000);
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
  it("takes an alive said while an item is on its way, with that item's mark, as only alive", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    const last = thread.happen({ type: "status", status: "working" });
    expect(kinds(await drain(events, 1))).toEqual(["status working"]);
    const reads = thread.reads.length;
    // The backend's alive carries the mark of the item it is sending, ahead of that item.
    thread.say("alive", last + 1);
    thread.say("alive", last + 1);
    expect(thread.happen({ type: "status", status: "idle" })).toBe(last + 1);
    // Nothing placed for it, nothing read again: the item after it is handed out as it comes.
    expect(kinds(await drain(events, 1))).toEqual(["status idle"]);
    expect(thread.reads).toHaveLength(reads);
    await events.return?.();
  });

  it("reads again when an item of a new generation comes, with no reread said", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    const reads = thread.reads.length;
    // Loaded again (a restart): its first item is numbered 1 of a new generation, below the
    // number held, and it is not a reread.
    thread.restart();
    thread.happen({ type: "busy", busy: true });
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=true"]);
    expect(thread.reads).toHaveLength(reads + 1);
    await events.return?.();
  });
});

describe("a thread the person may no longer read", () => {
  it("ends with one closed event: what waited for a read, and the read on its way, are not handed out", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    // A read on its way, and what the topic says meanwhile waiting for it.
    const open = thread.hold();
    thread.say("reread", thread.happen({ type: "busy", busy: true }, false));
    thread.happen({ type: "status", status: "working" });
    // Ada takes Bea out of her private thread: the platform ends Bea's subscription.
    thread.refuse(new CallError("thread", 403, "Your access to this has ended.", "Forbidden"));
    open();
    await turn();
    expect(kinds(await drain(events, 5))).toEqual(["closed"]);
    expect((await events.next()).done).toBe(true);
  });

  it("is told by a read refused as gone after a reread, the same way", async () => {
    const thread = backend();
    let gone = false;
    const host = {
      ...thread.host,
      call: async (op: string, input: unknown) => {
        if (gone) throw new CallError(op, 404, "That thread is no longer there.", "NotFound");
        return thread.viewer.call(op, input);
      },
    } as PageHost;
    const viewer = { ...thread.viewer, call: host.call };
    const followed = await threadEventsByTopic(host)(viewer, THREAD, new AbortController().signal);
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    gone = true;
    thread.say("reread", thread.happen({ type: "busy", busy: true }, false));
    expect(kinds(await drain(events, 5))).toEqual(["closed"]);
  });

  it("is not lost when the platform cannot be reached: the follow ends to be opened again", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    thread.refuse(new Unreached("thread", "Do Code's server cannot be reached."));
    expect(kinds(await drain(events, 5))).toEqual([]);
  });

  it("refused on opening as not theirs says so, and takes no read", async () => {
    const thread = backend();
    const host = {
      ...thread.host,
      call: async (op: string) => {
        throw new CallError(op, 403, "Not yours.", "Denied");
      },
    } as PageHost;
    const followed = await threadEventsByTopic(host)(
      { ...thread.viewer, call: host.call },
      THREAD,
      new AbortController().signal,
    );
    expect(followed).toEqual({ status: 403 });
    expect(thread.stops()).toBe(1);
  });
});

describe("a thread's follow, let go of or flooded", () => {
  it("let go of while it subscribes: the subscription is let go of, and nothing is read", async () => {
    const thread = backend();
    const opened = thread.holdSubscribe();
    const abort = new AbortController();
    const opening = threadEventsByTopic(thread.host)(thread.viewer, THREAD, abort.signal);
    await turn();
    abort.abort();
    opened();
    const followed = await opening;
    expect("status" in followed).toBe(true);
    expect(thread.reads).toHaveLength(0);
    expect(thread.stops()).toBe(1);
  });

  it("let go of while the first read is on its way: its answer is not handed out", async () => {
    const thread = backend();
    const open = thread.hold();
    const abort = new AbortController();
    const opening = threadEventsByTopic(thread.host)(thread.viewer, THREAD, abort.signal);
    await turn();
    abort.abort();
    open();
    const followed = await opening;
    if (!("status" in followed)) {
      const events = followed[Symbol.asyncIterator]();
      expect(kinds(await drain(events, 1))).toEqual([]);
    }
    expect(thread.stops()).toBe(1);
  });

  it("keeps at most WAITING_MAX items while it reads; past that, lets them go and reads once more", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    const open = thread.hold();
    thread.say("reread", thread.happen({ type: "busy", busy: true }, false));
    const reads = thread.reads.length;
    for (let index = 0; index <= WAITING_MAX; index++)
      thread.happen({ type: "status", status: index % 2 === 0 ? "idle" : "working" });
    open();
    // The read on its way, then one more, which holds all that was let go: nothing placed.
    expect(kinds(await drain(events, 2))).toEqual(["snapshot busy=true", "snapshot busy=true"]);
    expect(thread.reads).toHaveLength(reads + 1);
    await events.return?.();
  });

  it("stops placing what waited at the first item that asks for a read, and reads once", async () => {
    const thread = backend();
    const followed = await threadEventsByTopic(thread.host)(
      thread.viewer,
      THREAD,
      new AbortController().signal,
    );
    if ("status" in followed) throw new Error("refused");
    const events = followed[Symbol.asyncIterator]();
    expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
    const open = thread.hold();
    thread.say("reread", thread.happen({ type: "busy", busy: true }, false));
    const reads = thread.reads.length;
    // Waiting: the next item, then one after an item that never came, then the one after it.
    thread.happen({ type: "status", status: "working" });
    thread.happen({ type: "status", status: "idle" }, false);
    thread.happen({ type: "status", status: "working" });
    thread.happen({ type: "status", status: "idle" });
    open();
    expect(kinds(await drain(events, 3))).toEqual([
      "snapshot busy=true",
      "status working",
      "snapshot busy=true",
    ]);
    // One read for the gap, not one for each item after it.
    await turn();
    expect(thread.reads).toHaveLength(reads + 1);
    await events.return?.();
  });

  it("gives up reading again after a few tries while the backend cannot be reached, and ends", async () => {
    vi.useFakeTimers();
    try {
      const thread = backend();
      let unreached = 0;
      const followed = await threadEventsByTopic(thread.host, {
        unreachable: () => void unreached++,
      })(thread.viewer, THREAD, new AbortController().signal);
      if ("status" in followed) throw new Error("refused");
      const events = followed[Symbol.asyncIterator]();
      expect(kinds(await drain(events, 1))).toEqual(["snapshot busy=false"]);
      thread.away(true);
      thread.say("reread", thread.happen({ type: "busy", busy: true }, false));
      const ended = events.next();
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await ended).done).toBe(true);
      expect(unreached).toBeGreaterThan(1);
      expect(unreached).toBeLessThan(10);
      expect(thread.stops()).toBe(1);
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
    let subscribed = 0;
    const lists: number[] = [];
    const host = {
      ...thread.host,
      subscribe: async (_topic: string, _key: string, given: TopicHandlers) => {
        subscribed += 1;
        handlers = given;
        return () => void stopped++;
      },
    } as PageHost;
    const rows = createThreadRows({
      me: "user_1",
      workspace: "ws_1",
      pollMs: 60_000,
      call: async (op) => {
        if (op === "workspaces.list") return { workspaces: [{ id: "ws_1" }] };
        if (op === "threads.list") {
          lists.push(subscribed);
          return { threads: [] };
        }
        throw new Error(op);
      },
      statusOf: () => undefined,
      follow: (workspaceId, given) =>
        followWorkspaceByTopic(host)(thread.viewer, workspaceId, given),
    });
    await rows.listed();
    const heard: string[] = [];
    rows.onPut((threadId) => void heard.push(threadId));
    // Read with the first subscription in place (one list for each of archived and not).
    expect(lists).toEqual([1, 1]);
    handlers?.event({ type: "reread" });
    expect(stopped).toBe(1);
    // Followed again, and then the list read again: nothing falls between the two.
    await expect.poll(() => lists, { timeout: 5_000 }).toEqual([1, 1, 2, 2]);
    rows.close();
  });
});
