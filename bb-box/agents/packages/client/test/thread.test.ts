// The threads a page has open (`createThreads`): each one's state from its socket, a thread that
// is not there, the socket opened again, its past read a page at a time, what is kept between
// visits, a thread read before it is opened, and Stop.
import type {
  ChatMessage,
  ThreadEvent,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import {
  createThreads,
  hasPast,
  type ThreadStorage,
  type ThreadView,
} from "../src/thread.ts";

const T0 = 1_700_000_000_000;

const message = (
  id: string,
  role: ChatMessage["role"],
  text: string,
  patch: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
  status: "done",
  createdAt: T0,
  ...patch,
});
const compaction = (id: string): ChatMessage => ({
  id,
  role: "notice",
  parts: [
    {
      type: "notice",
      kind: "compaction",
      text: "Earlier messages were summarized.",
    },
  ],
  status: "done",
  createdAt: T0,
});

function stateOf(patch: Partial<ThreadState> = {}): ThreadState {
  return {
    messages: [],
    busy: false,
    queued: [],
    info: { id: "thr_1" } as ThreadState["info"],
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
    ...patch,
  } as ThreadState;
}

/** A socket the test speaks on, opened as often as the store opens it. */
function gateway(
  options: {
    refuse?: number;
    history?: { messages: ChatMessage[]; before: string | null }[];
  } = {},
) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const sockets: {
    say(event: ThreadEvent): void;
    end(): void;
    signal: AbortSignal;
  }[] = [];
  const history = [...(options.history ?? [])];
  const threads = (storage?: ThreadStorage) =>
    createThreads({
      call: async (op, input) => {
        calls.push({ op, input });
        if (op === "threads.state")
          return stateOf({ messages: [message("m1", "user", "read before")] });
        if (op === "threads.history")
          return history.shift() ?? { messages: [], before: null };
        return { ok: true };
      },
      statusOf: () => undefined,
      retryMinMs: 5,
      retryMaxMs: 20,
      keepMs: 50,
      ...(storage === undefined ? {} : { storage }),
      events: async (_threadId, signal) => {
        if (options.refuse !== undefined) return { status: options.refuse };
        const held: ThreadEvent[] = [];
        let wake: (() => void) | undefined;
        let over = false;
        const socket = {
          signal,
          say(event: ThreadEvent) {
            held.push(event);
            wake?.();
          },
          end() {
            over = true;
            wake?.();
          },
        };
        signal.addEventListener("abort", () => socket.end());
        sockets.push(socket);
        return (async function* () {
          for (;;) {
            while (held.length > 0) yield held.shift()!;
            if (over) return;
            await new Promise<void>((resolve) => (wake = resolve));
          }
        })();
      },
    });
  return { calls, sockets, threads };
}

const views = () => {
  const seen: ThreadView[] = [];
  return {
    seen,
    listener: (view: ThreadView) => void seen.push(view),
    last: () => seen.at(-1)!,
  };
};

describe("a thread the page follows", () => {
  it("is its socket's snapshot and every event after it, live once the snapshot came", async () => {
    const { sockets, threads } = gateway();
    const store = threads();
    const seen = views();
    const stop = store.follow("thr_1", seen.listener);
    expect(seen.last().status).toBe("empty");
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ messages: [message("m1", "user", "hello")] }),
    });
    await expect.poll(() => seen.last().status).toBe("live");
    sockets[0]!.say({ type: "busy", busy: true });
    sockets[0]!.say({
      type: "message",
      message: message("a1", "assistant", "hi", { status: "streaming" }),
    });
    await expect
      .poll(() => seen.last().state?.messages.map((one) => one.id))
      .toEqual(["m1", "a1"]);
    expect(seen.last().state?.busy).toBe(true);
    stop();
    // Let go of: its socket is closed.
    expect(sockets[0]!.signal.aborted).toBe(true);
    store.close();
  });

  it("is gone where the thread is not there or not theirs", async () => {
    const { threads } = gateway({ refuse: 404 });
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => seen.last().status).toBe("gone");
    store.close();
  });

  it("is heard again from a fresh snapshot when its socket ends, and stays live meanwhile", async () => {
    const { sockets, threads } = gateway();
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ messages: [message("m1", "user", "hello")] }),
    });
    await expect.poll(() => seen.last().status).toBe("live");
    sockets[0]!.end();
    await expect.poll(() => sockets.length).toBe(2);
    expect(seen.last().status).toBe("live");
    sockets[1]!.say({
      type: "snapshot",
      state: stateOf({
        messages: [
          message("m1", "user", "hello"),
          message("a1", "assistant", "back"),
        ],
      }),
    });
    await expect.poll(() => seen.last().state?.messages.length).toBe(2);
    store.close();
  });

  it("keeps nothing of a thread the person may no longer read, tells the page once, and does not open it again", async () => {
    const lost: string[] = [];
    const { sockets } = gateway();
    const seen = views();
    const store = createThreads({
      call: async () => ({}),
      statusOf: () => undefined,
      lost: (threadId) => void lost.push(threadId),
      retryMinMs: 10,
      events: async (_threadId, signal) => {
        const events: ThreadEvent[] = [
          {
            type: "snapshot",
            state: stateOf({ messages: [message("m1", "user", "secret")] }),
          },
          { type: "closed", reason: "access" },
        ];
        sockets.push({ say() {}, end() {}, signal });
        return (async function* () {
          yield* events;
        })();
      },
    });
    store.follow("thr_1", seen.listener);
    await expect.poll(() => lost).toEqual(["thr_1"]);
    expect(seen.last().status).toBe("gone");
    expect(seen.last().state).toBeUndefined();
    expect(store.view("thr_1")?.state).toBeUndefined();
    // Not opened again: a thread taken away stays away until it is opened anew.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sockets).toHaveLength(1);
    store.close();
  });

  it("refused as not theirs on opening again, after it was heard: nothing of it stays", async () => {
    const lost: string[] = [];
    let opens = 0;
    const seen = views();
    const store = createThreads({
      call: async () => ({}),
      statusOf: () => undefined,
      lost: (threadId) => void lost.push(threadId),
      retryMinMs: 10,
      events: async () => {
        opens += 1;
        if (opens > 1) return { status: 403 };
        return (async function* () {
          yield {
            type: "snapshot",
            state: stateOf({ messages: [message("m1", "user", "secret")] }),
          } as ThreadEvent;
        })();
      },
    });
    store.follow("thr_1", seen.listener);
    await expect.poll(() => lost).toEqual(["thr_1"]);
    expect(seen.last().state).toBeUndefined();
    expect(seen.last().status).toBe("gone");
    store.close();
  });
});

describe("a thread's past", () => {
  it("is there to read where the state begins with a compaction, and read page by page, newest first", async () => {
    const { calls, sockets, threads } = gateway({
      history: [
        // The newest page holds what the state holds too: read on.
        {
          messages: [compaction("n1"), message("m5", "user", "kept")],
          before: "c1",
        },
        {
          messages: [
            message("m3", "user", "third"),
            message("m4", "assistant", "fourth"),
          ],
          before: "c2",
        },
        {
          messages: [
            message("m1", "user", "first"),
            message("m2", "assistant", "second"),
          ],
          before: null,
        },
      ],
    });
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({
        messages: [compaction("n1"), message("m5", "user", "kept")],
      }),
    });
    await expect.poll(() => seen.last().past.more).toBe(true);
    expect(hasPast(seen.last().state!)).toBe(true);
    expect(await store.loadPast("thr_1")).toBe("loaded");
    expect(
      seen.last().past.pages.map((page) => page.map((one) => one.id)),
    ).toEqual([["m3", "m4"]]);
    expect(
      calls
        .filter((call) => call.op === "threads.history")
        .map((call) => call.input.before),
    ).toEqual([undefined, "c1"]);
    expect(await store.loadPast("thr_1")).toBe("loaded");
    expect(
      seen.last().past.pages.map((page) => page.map((one) => one.id)),
    ).toEqual([
      ["m1", "m2"],
      ["m3", "m4"],
    ]);
    expect(seen.last().past.more).toBe(false);
    expect(await store.loadPast("thr_1")).toBe("noop");
    store.close();
  });

  it("keeps the rest of the thread when a compaction sends a snapshot of its chat alone", async () => {
    const { sockets, threads } = gateway();
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => sockets.length).toBe(1);
    const asked = {
      id: "r1",
      plugin: "ask",
      kind: "question",
      title: "Which?",
      createdAt: T0,
    };
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({
        messages: [message("m1", "user", "hello")],
        requests: [asked],
      }),
    });
    await expect.poll(() => seen.last().status).toBe("live");
    sockets[0]!.say({
      type: "snapshot",
      state: {
        messages: [compaction("n1")],
        busy: false,
        queued: [],
        usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
      },
    });
    await expect.poll(() => seen.last().state?.messages[0]?.id).toBe("n1");
    expect(seen.last().state?.requests).toEqual([asked]);
    expect(seen.last().past.more).toBe(true);
    store.close();
  });

  it("starts over when the thread is compacted again", async () => {
    const { sockets, threads } = gateway({
      history: [{ messages: [message("m1", "user", "first")], before: null }],
    });
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({
        messages: [compaction("n1"), message("m5", "user", "kept")],
      }),
    });
    await expect.poll(() => seen.last().status).toBe("live");
    await store.loadPast("thr_1");
    expect(seen.last().past.pages).toHaveLength(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({
        messages: [compaction("n2"), message("m9", "user", "later")],
      }),
    });
    await expect.poll(() => seen.last().state?.messages[0]?.id).toBe("n2");
    expect(seen.last().past).toEqual({
      pages: [],
      more: true,
      loading: false,
      error: null,
    });
    store.close();
  });

  it("is not there to read for a thread never compacted", async () => {
    const { sockets, threads } = gateway();
    const store = threads();
    const seen = views();
    store.follow("thr_1", seen.listener);
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ messages: [message("m1", "user", "hello")] }),
    });
    await expect.poll(() => seen.last().status).toBe("live");
    expect(seen.last().past.more).toBe(false);
    expect(await store.loadPast("thr_1")).toBe("noop");
    store.close();
  });
});

describe("what is kept of a thread", () => {
  const memory = () => {
    const kept = new Map<string, ThreadState>();
    const storage: ThreadStorage = {
      load: async (threadId) => kept.get(threadId),
      save: (threadId, state) => void kept.set(threadId, state),
      remove: (threadId) => void kept.delete(threadId),
    };
    return { kept, storage };
  };

  it("is a thread at rest, drawn from storage at once when it is opened again, then from its socket", async () => {
    const { kept, storage } = memory();
    const { sockets, threads } = gateway();
    const store = threads(storage);
    const stop = store.follow("thr_1", () => {});
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ messages: [message("m1", "user", "hello")] }),
    });
    await expect.poll(() => store.view("thr_1")?.status).toBe("live");
    stop();
    // Let go of a moment after it changed: kept now.
    expect(kept.get("thr_1")?.messages.map((one) => one.id)).toEqual(["m1"]);
    store.close();

    const again = threads(storage);
    const seen = views();
    again.follow("thr_1", seen.listener);
    await expect.poll(() => seen.last().status).toBe("cached");
    expect(seen.last().state?.messages.map((one) => one.id)).toEqual(["m1"]);
    again.close();
  });

  it("is not a thread at work, and goes when the thread does", async () => {
    const { kept, storage } = memory();
    kept.set("thr_1", stateOf());
    const { sockets, threads } = gateway();
    const store = threads(storage);
    const stop = store.follow("thr_1", () => {});
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({
        busy: true,
        messages: [message("m1", "user", "hello")],
      }),
    });
    await expect.poll(() => store.view("thr_1")?.status).toBe("live");
    stop();
    expect(kept.get("thr_1")?.messages).toEqual([]);
    store.close();

    const gone = gateway({ refuse: 403 }).threads(storage);
    const seen = views();
    gone.follow("thr_1", seen.listener);
    await expect.poll(() => seen.last().status).toBe("gone");
    expect(kept.has("thr_1")).toBe(false);
    gone.close();
  });

  it("is a thread read before it was opened, shown at once when it is", async () => {
    const { calls, sockets, threads } = gateway();
    const store = threads();
    expect(await store.prefetch("thr_1")).toBe("kept");
    expect(await store.prefetch("thr_1")).toBe("skipped");
    expect(calls.filter((call) => call.op === "threads.state")).toHaveLength(1);
    const seen = views();
    store.follow("thr_1", seen.listener);
    expect(seen.seen[0]?.status).toBe("cached");
    expect(seen.seen[0]?.state?.messages.map((one) => one.id)).toEqual(["m1"]);
    await expect.poll(() => sockets.length).toBe(1);
    store.close();
  });
});

describe("Stop", () => {
  const running = (jobId: string) => ({
    id: `cmd_${jobId}`,
    kind: "command",
    ownership: "owned" as const,
    title: "npm run dev",
    data: { jobId },
    state: { status: "running" },
    addedBy: { type: "agent" as const },
    addedAt: T0,
  });

  it("ends the run of a thread at work, and leaves its background commands running", async () => {
    const { calls, sockets, threads } = gateway();
    const store = threads();
    store.follow("thr_1", () => {});
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ busy: true, resources: [running("j1")] }),
    });
    await expect.poll(() => store.view("thr_1")?.status).toBe("live");
    await store.stop("thr_1");
    expect(calls.filter((call) => call.op !== "threads.state")).toEqual([
      { op: "threads.stop", input: { threadId: "thr_1", holdQueue: true } },
    ]);
    store.close();
  });

  it("ends what a thread at rest left running, and does nothing to one with nothing running", async () => {
    const { calls, sockets, threads } = gateway();
    const store = threads();
    store.follow("thr_1", () => {});
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0]!.say({
      type: "snapshot",
      state: stateOf({ resources: [running("j1")] }),
    });
    await expect.poll(() => store.view("thr_1")?.status).toBe("live");
    await store.stop("thr_1");
    expect(calls).toEqual([
      { op: "commands.stop", input: { threadId: "thr_1", jobId: "j1" } },
      { op: "threads.stop", input: { threadId: "thr_1", holdQueue: true } },
    ]);
    sockets[0]!.say({ type: "resources", resources: [] });
    await expect.poll(() => store.view("thr_1")?.state?.resources).toEqual([]);
    await store.stop("thr_1");
    expect(calls).toHaveLength(2);
    store.close();
  });
});
