// The pure parts of the real orchestration: sequences, how a planned call is made, the person's
// row from the backend's, and commands done once.
import { describe, expect, it } from "vitest";
import { CallError, runCall, sentenceOf } from "../../src/page/calls.ts";
import { sequenceClock, type Viewer } from "../../src/page/viewer.ts";
import { createThreadRows } from "@bb-box/agents-client/threadRows";
import { createPersonHubs, type ThreadEvents } from "../../src/page/hub.ts";
import type { ThreadEvent, ThreadSummary } from "@bb-box/agents-protocol";
import {
  emptyState,
  summaryOf,
  T0,
  text,
  THREAD,
  userMessage,
} from "./harness.ts";

describe("sequences", () => {
  it("rise strictly, also within one millisecond, and follow the clock", () => {
    const next = sequenceClock();
    const before = Date.now() * 1000;
    const taken = Array.from({ length: 2000 }, next);
    expect(
      taken.every((value, index) => index === 0 || value > taken[index - 1]!),
    ).toBe(true);
    expect(taken[0]).toBeGreaterThanOrEqual(before);
    expect(Number.isSafeInteger(taken.at(-1))).toBe(true);
  });
});

/**
 * A thread's events as a test says them: `say` hands one to every stream open on the thread,
 * `open` counts the streams open, and a stream ends when its follower lets go.
 */
function stream(first?: ThreadEvent) {
  const listeners = new Set<(event: ThreadEvent) => void>();
  const counts = { open: 0 };
  const events: ThreadEvents = async (_viewer, _threadId, signal) => {
    counts.open++;
    const held: ThreadEvent[] = first === undefined ? [] : [first];
    let wake: (() => void) | undefined;
    const hear = (event: ThreadEvent) => {
      held.push(event);
      wake?.();
    };
    listeners.add(hear);
    return (async function* () {
      try {
        while (!signal.aborted) {
          while (held.length > 0) yield held.shift()!;
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      } finally {
        listeners.delete(hear);
        counts.open--;
      }
    })();
  };
  return {
    events,
    counts,
    say: (event: ThreadEvent) => void listeners.forEach((hear) => hear(event)),
    opened: () => listeners.size > 0,
  };
}

describe("making a planned call", () => {
  it("calls the operation by its name with its input", async () => {
    const made: unknown[] = [];
    const viewer = {
      call: async (op: string, input: unknown) => {
        made.push({ op, input });
        return { ok: true };
      },
    } as unknown as Viewer;
    expect(
      await runCall(viewer, {
        op: "threads.queueEdit",
        input: { threadId: "t", queuedId: "q", text: "x" },
      }),
    ).toEqual({ ok: true });
    expect(made).toEqual([
      {
        op: "threads.queueEdit",
        input: { threadId: "t", queuedId: "q", text: "x" },
      },
    ]);
  });

  it("turns a refusal into a sentence, the backend's own when it gave one", async () => {
    expect(sentenceOf(403, "Only the owner may archive this.")).toBe(
      "Only the owner may archive this.",
    );
    expect(sentenceOf(404, undefined)).toMatch(/no longer there/);
    expect(sentenceOf(500, " ")).toMatch(/status 500/);
    const viewer = {
      call: async (op: string) => {
        throw new CallError(op, 404, "No such thread", "NotFound");
      },
    } as unknown as Viewer;
    const error = await runCall(viewer, {
      op: "threads.stop",
      input: {},
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CallError);
    expect((error as CallError).message).toBe("No such thread");
    expect((error as CallError).status).toBe(404);
    const ok = { call: async () => ({ ok: true }) } as unknown as Viewer;
    expect(await runCall(ok, { op: "threads.stop", input: {} })).toEqual({
      ok: true,
    });
  });
});

describe("a thread's model", () => {
  /** A gateway of one person that keeps threads as the backend's summaries. */
  const gateway = () => {
    const threads = new Map<string, ThreadSummary>();
    const calls: { op: string; input: Record<string, unknown> }[] = [];
    const answer = (op: string, input: Record<string, unknown>): unknown => {
      const id = String(input.threadId ?? input.id ?? "");
      if (op === "threads.list")
        return {
          threads: input.archived === true ? [] : [...threads.values()],
        };
      if (op === "threads.create") {
        const { id: _id, requestId: _requestId, ...settings } = input;
        threads.set(
          id,
          summaryOf({ id, ...(settings as Partial<ThreadSummary>) }),
        );
        return threads.get(id);
      }
      if (op === "threads.configure") {
        const { threadId: _threadId, ...settings } = input;
        threads.set(id, {
          ...threads.get(id)!,
          ...(settings as Partial<ThreadSummary>),
        });
        return { ok: true };
      }
      if (op === "threads.get") return threads.get(id);
      if (op === "threads.state") return emptyState();
      return { ok: true };
    };
    const viewer = {
      user: { id: "user_1" },
      call: async (op: string, input: Record<string, unknown>) => {
        calls.push({ op, input });
        const body = answer(op, input);
        if (body === undefined)
          throw new CallError(op, 404, "No such thread", "NotFound");
        return body;
      },
    } as unknown as Viewer;
    // The page's rows, which the front reads its summaries from.
    const rows = createThreadRows({
      me: "user_1",
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
      pollMs: 60_000,
    });
    const backend = createPersonHubs({
      pollMs: 60_000,
      lingerMs: 0,
      rows: () => rows,
    });
    /** The rows the page keeps. */
    const shell = async () => {
      await rows.listed();
      return [...rows.state().rows.values()];
    };
    const written = () =>
      calls.filter(
        (made) =>
          made.op === "threads.create" || made.op === "threads.configure",
      );
    return { written, shell, calls, commands: backend.commands(viewer) };
  };
  const launch = {
    threadId: "thr_new",
    model: { model: "anthropic/claude", thinking: "high" as const },
    messageId: "msg_1",
    text: "Plan it",
    attachments: [],
  };

  it("are given to the backend at the launch and read back from its summary", async () => {
    const { commands, written, shell } = gateway();
    await commands.launch(launch);
    expect(written()).toEqual([
      {
        op: "threads.create",
        input: {
          id: "thr_new",
          model: "anthropic/claude",
          thinking: "high",
          requestId: expect.any(String),
          private: false,
        },
      },
    ]);
    expect(await shell()).toMatchObject([{ id: "thr_new", thinking: "high" }]);
  });

  it("are changed by a message with another, and the row says what the summary then says", async () => {
    const { commands, written, shell } = gateway();
    await commands.launch(launch);
    await commands.send({
      threadId: "thr_new",
      messageId: "msg_2",
      text: "Go on",
      attachments: [],
      delivery: "auto",
      model: { model: "acme/thinker" },
    });
    expect(written().slice(1)).toEqual([
      {
        op: "threads.configure",
        input: { threadId: "thr_new", model: "acme/thinker" },
      },
    ]);
    expect(await shell()).toMatchObject([
      { id: "thr_new", model: "acme/thinker" },
    ]);
  });
});

describe("answering a request", () => {
  const question = {
    id: "q1",
    plugin: "ask",
    kind: "question",
    title: "Which colour?",
    actions: [
      { id: "0", label: "Red" },
      { id: "1", label: "Blue" },
    ],
    answer: "ask.answer",
    createdAt: T0,
  };
  /**
   * A thread whose question is pending, and a stream of it that is behind: it was opened as
   * the question was raised, said a snapshot without it, and has said nothing since.
   */
  const gateway = () => {
    const calls: { op: string; input: Record<string, unknown> }[] = [];
    const { events } = stream({ type: "snapshot", state: emptyState() });
    const viewer = {
      user: { id: "user_1" },
      call: async (op: string, input: Record<string, unknown>) => {
        calls.push({ op, input });
        if (op === "threads.list")
          return { threads: input.archived === true ? [] : [summaryOf()] };
        if (op === "threads.get") return summaryOf();
        if (op === "threads.state")
          return { ...emptyState(), requests: [question] };
        return { ok: true };
      },
    } as unknown as Viewer;
    const backend = createPersonHubs({
      pollMs: 60_000,
      lingerMs: 0,
      threadEvents: events,
    });
    return {
      commands: backend.commands(viewer),
      calls,
      views: backend.views(viewer),
    };
  };

  it("asks the thread itself before refusing one that its subscription has not heard of", async () => {
    const { commands, calls, views } = gateway();
    let status = "";
    const stop = views.follow(
      THREAD,
      (thread) => void (status = thread.status),
    );
    try {
      // The page has the thread's snapshot: what it holds of the thread has no request.
      await expect.poll(() => status).toBe("live");
      await commands.answer({
        threadId: THREAD,
        requestId: "q1",
        answer: { answers: { answer: "1" } },
      });
      expect(calls.filter((made) => made.op === "ask.answer")).toEqual([
        {
          op: "ask.answer",
          input: { threadId: THREAD, requestId: "q1", action: "1" },
        },
      ]);
    } finally {
      stop();
    }
  });
});

describe("a thread nobody follows any more", () => {
  /**
   * One person's gateway with one thread at rest: nothing changes in the sidebar and the
   * thread's event stream says nothing, as when a person closes the page of a finished thread.
   */
  const atRest = () => {
    const mine = {
      role: "owner",
      inboxAt: T0,
      visitedAt: T0,
      pinnedAt: null,
      settledAt: null,
      snoozedUntil: null,
    } as never;
    const thread = summaryOf({ id: "thr_rest", viewer: mine });
    const { events, counts } = stream();
    const open = {
      get events() {
        return counts.open;
      },
      members: 0,
    };
    const viewer = {
      user: { id: "user_1" },
      call: async (op: string, input: Record<string, unknown>) => {
        if (op === "threads.list")
          return { threads: input.archived === true ? [] : [thread] };
        if (op === "threads.get") return thread;
        return { ok: true };
      },
    } as unknown as Viewer;
    const views = createPersonHubs({
      pollMs: 60_000,
      lingerMs: 0,
      threadEvents: events,
      followMember: async () => {
        open.members++;
        return () => void open.members--;
      },
    }).views(viewer);
    return { views, open };
  };

  it("closes the thread's event stream though the thread says nothing more, once nothing follows it", async () => {
    const { views, open } = atRest();
    const streams = [1, 2, 3].map(() => views.follow("thr_rest", () => {}));
    // Followed three times, it is heard once.
    await expect.poll(() => open.events).toBe(1);
    for (const end of streams.slice(0, 2)) end();
    expect(open.events).toBe(1);
    streams[2]!();
    await expect.poll(() => open.events, { timeout: 2_000 }).toBe(0);
    await expect.poll(() => open.members, { timeout: 2_000 }).toBe(0);
  });
});

describe("a message that begins a run", () => {
  /**
   * One person's gateway with one thread whose event stream says what the test says, when the
   * test says it, and every item its subscription is sent with the time it was sent at.
   */
  const told = async (runBeginsWithinMs?: number) => {
    const mine = {
      role: "owner",
      inboxAt: T0,
      visitedAt: T0,
      pinnedAt: null,
      settledAt: null,
      snoozedUntil: null,
    } as never;
    const thread = summaryOf({ id: "thr_send", viewer: mine });
    const told = stream();
    const say = (event: unknown) => told.say(event as ThreadEvent);
    const viewer = {
      user: { id: "user_1" },
      call: async (op: string, input: Record<string, unknown>) => {
        if (op === "threads.list")
          return { threads: input.archived === true ? [] : [thread] };
        if (op === "threads.get") return thread;
        return { ok: true };
      },
    } as unknown as Viewer;
    const views = createPersonHubs({
      pollMs: 60_000,
      lingerMs: 0,
      threadEvents: told.events,
      followMember: async () => () => {},
      ...(runBeginsWithinMs === undefined ? {} : { runBeginsWithinMs }),
    }).views(viewer);
    type Shown = {
      runs: readonly { id: string; status: string }[];
      messages: readonly { id: string }[];
    };
    /** Each moment of the thread the page was given to draw, with the time it was given. */
    const sent: { at: number; projection: Shown }[] = [];
    let drawn: unknown;
    const end = views.follow("thr_send", (thread) => {
      if (thread.state === undefined || thread.state === drawn) return;
      drawn = thread.state;
      const projection: Shown = {
        runs: thread.runs?.runs ?? [],
        messages: thread.state.messages.map((message) => ({
          id: message.clientId ?? message.id,
        })),
      };
      sent.push({ at: performance.now(), projection });
    });
    await expect.poll(() => told.opened()).toBe(true);
    // A thread at rest with one run that was answered.
    say({
      type: "snapshot",
      state: {
        ...emptyState(),
        messages: [
          {
            id: "entry_m1",
            clientId: "m1",
            role: "user",
            parts: [text("first")],
            status: "done",
            createdAt: T0,
          },
          {
            id: "a1",
            role: "assistant",
            parts: [text("You said: first")],
            status: "done",
            createdAt: T0 + 1,
            endedAt: T0 + 2,
          },
        ],
      },
    });
    await expect.poll(() => sent.length).toBe(1);
    /** What was drawn of the run a message began: each status it was drawn with, in order. */
    const runOf = (messageId: string) => {
      const out: { at: number; status: string }[] = [];
      let last: string | undefined;
      for (const { at, projection } of sent) {
        const run = projection.runs.find(
          (one) => one.id === `run:${messageId}`,
        );
        if (run !== undefined && run.status !== last)
          out.push({ at, status: run.status });
        last = run?.status;
      }
      return out;
    };
    const messageAt = (messageId: string) =>
      sent.find(({ projection }) =>
        projection.messages.some((one) => one.id === messageId),
      )?.at;
    return { say, sent, runOf, messageAt, end };
  };
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  it("is said together with its run, however long after the message the thread says it is at work", async () => {
    const thread = await told();
    thread.say(userMessage("m2", "second", T0 + 10, { intent: "start" }));
    // A tenth of a second passes before the thread says the run, which is how long the
    // deployment drew the thread at rest for: nothing is said of the message meanwhile.
    await pause(100);
    expect(thread.sent.length).toBe(1);
    thread.say({ type: "busy", busy: true });
    await expect.poll(() => thread.runOf("m2").length).toBeGreaterThan(0);
    // The run was never said as anything but at work, and the message went with it.
    expect(thread.runOf("m2").map((run) => run.status)).toEqual(["running"]);
    expect(thread.messageAt("m2")).toBeDefined();
    expect(
      Math.abs(thread.messageAt("m2")! - thread.runOf("m2")[0]!.at),
    ).toBeLessThan(50);
    thread.end();
  });

  it("is said together with its run when the two are heard at once, after a while in which nothing was said", async () => {
    const thread = await told();
    // Past the time in which a projection waits for the next one. On this machine a send
    // changes the thread's row a moment before its message is heard, and what was said of the
    // row made the message wait until the run was heard too; where the message is heard later
    // than that, it was said by itself, with a run that was over.
    await pause(100);
    thread.say(userMessage("m2", "second", T0 + 10, { intent: "start" }));
    thread.say({ type: "busy", busy: true });
    await expect.poll(() => thread.runOf("m2").length).toBeGreaterThan(0);
    await pause(50);
    expect(thread.runOf("m2").map((run) => run.status)).toEqual(["running"]);
    thread.end();
  });

  it("is said with what the thread says after it, when that is its answer and not the run", async () => {
    const thread = await told();
    // A reader that fell behind is told the message and its whole answer at once, the run over.
    thread.say(userMessage("m2", "second", T0 + 10, { intent: "start" }));
    thread.say({
      type: "message",
      message: {
        id: "a2",
        role: "assistant",
        parts: [text("You said: second")],
        status: "done",
        createdAt: T0 + 11,
        endedAt: T0 + 12,
      },
    });
    await expect
      .poll(() => thread.runOf("m2").map((run) => run.status))
      .toEqual(["completed"]);
    thread.end();
  });

  it("is said as it is once the wait is over, of a thread that never says it is at work", async () => {
    const thread = await told(150);
    const began = performance.now();
    thread.say(userMessage("m2", "second", T0 + 10, { intent: "start" }));
    await expect
      .poll(() => thread.runOf("m2").map((run) => run.status))
      .toEqual(["completed"]);
    expect(thread.runOf("m2")[0]!.at - began).toBeGreaterThanOrEqual(140);
    thread.end();
  });

  it("is said at once when it joins a run that is going", async () => {
    const thread = await told();
    thread.say(userMessage("m2", "second", T0 + 10, { intent: "start" }));
    thread.say({ type: "busy", busy: true });
    await expect
      .poll(() => thread.runOf("m2").map((run) => run.status))
      .toEqual(["running"]);
    const began = performance.now();
    thread.say(userMessage("m3", "and this", T0 + 20, { intent: "steer" }));
    await expect.poll(() => thread.messageAt("m3")).toBeDefined();
    // Not kept back as a message that begins a run is: that wait is two seconds.
    expect(thread.messageAt("m3")! - began).toBeLessThan(1_000);
    thread.end();
  });
});

describe("a thread the person may not read", () => {
  /**
   * One person's gateway whose list does not have `thr_other`: its row is refused (404), and its
   * events too where `followRefused`. The list is answered once the thread's following was
   * answered, so what the page knows of that is known before the list is.
   */
  const notTheirs = (followRefused: boolean) => {
    const asked: string[] = [];
    let followed!: () => void;
    const followAnswered = new Promise<void>((done) => (followed = done));
    const viewer = {
      user: { id: "user_1" },
      call: async (op: string) => {
        asked.push(op);
        if (op === "threads.list") {
          await followAnswered;
          return { threads: [] };
        }
        if (op === "threads.get")
          throw new CallError("Not found", 404, "NotFound");
        return { ok: true };
      },
    } as unknown as Viewer;
    const events: ThreadEvents = async () => {
      // Answered on the next turn, as a refusal or as a stream that says nothing.
      await Promise.resolve();
      setTimeout(followed, 0);
      if (followRefused) return { status: 403 };
      // A stream that says nothing: it never ends.
      const silent: AsyncIterable<ThreadEvent> = {
        [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
      };
      return silent;
    };
    const views = createPersonHubs({
      pollMs: 60_000,
      lingerMs: 0,
      threadEvents: events,
      followMember: async () => () => {},
    }).views(viewer);
    const gets = () => asked.filter((op) => op === "threads.get").length;
    return { views, gets };
  };
  /** Every turn the page could still take to ask, taken. */
  const settled = async () => {
    for (let turns = 0; turns < 5; turns++)
      await new Promise((done) => setTimeout(done, 0));
  };

  it("is asked for once, though nothing had refused it yet", async () => {
    const { views, gets } = notTheirs(false);
    const stop = views.follow("thr_other", () => {});
    await expect.poll(gets).toBe(1);
    await settled();
    expect(gets()).toBe(1);
    stop();
  });

  it("is not asked for once its following was refused: that refusal says so", async () => {
    const { views, gets } = notTheirs(true);
    let status = "";
    const stop = views.follow("thr_other", (view) => (status = view.status));
    await expect.poll(() => status).toBe("deleted");
    await settled();
    expect(gets()).toBe(0);
    stop();
  });
});
