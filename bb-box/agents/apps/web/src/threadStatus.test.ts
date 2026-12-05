// agents: how a thread's work stands, read from its own state (threadStatus.ts), is what its
// projection said: what Agents' client derived from it (`deriveLatestThreadRun`,
// `deriveThreadRuntime`, ... in client-runtime's threadExecution, deleted with step 2.3 part
// three) is the EXPECTED table, and each case's snapshot holds the runs it names with their times,
// the commands it left running and a sub-thread's own work as the projection said them
// (`projectThread`, deleted with step 2.3), case for case.
import {
  createIdAliases,
  aliasOf,
  threadRunsOfAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  PendingRequest,
  Plan,
  QueuedInput,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { presentBackgroundWork, threadWorkOf } from "./threadStatus";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const user = (
  id: string,
  s: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: id }],
  status: "done",
  createdAt: at(s),
  ...extra,
});
const reply = (
  id: string,
  s: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "Done." }],
  status: "done",
  createdAt: at(s),
  endedAt: at(s + 2),
  ...extra,
});
const tool = (
  id: string,
  name: string,
  status: "running" | "done" | "error",
  args: object = {},
) => ({
  type: "tool" as const,
  toolCallId: id,
  name,
  args: args as never,
  status,
});
const errorNotice = (
  id: string,
  s: number,
  text: string,
  errorClass?: ChatMessage["errorClass"],
): ChatMessage => ({
  id,
  role: "notice",
  parts: [{ type: "notice", kind: "error", text }],
  status: "done",
  createdAt: at(s),
  ...(errorClass === undefined ? {} : { errorClass }),
});
const queued = (
  id: string,
  s: number,
  extra: Partial<QueuedInput> = {},
): QueuedInput => ({
  id,
  mode: "followUp",
  text: id,
  createdAt: at(s),
  position: 0,
  ...extra,
});
const subthreadStart = (call: string, child: string, s: number): ChatMessage =>
  reply(`start_${call}`, s, {
    parts: [
      {
        ...tool(call, "subthread", "done", {
          action: "start",
          title: child,
          task: "go",
        }),
        details: { childId: child, title: child },
      },
      { type: "text", text: "Started." },
    ],
  });
const reported = (child: string, s: number): ChatMessage => ({
  id: `report_${child}`,
  role: "notice",
  parts: [
    {
      type: "row",
      kind: "subthreads.reported",
      title: `${child} reported`,
      data: { childId: child, outcome: "reported", text: "ok", at: at(s) },
    },
  ],
  status: "done",
  createdAt: at(s),
});

type Case = {
  messages: ChatMessage[];
  busy?: boolean;
  status?: ThreadState["status"];
  queue?: QueuedInput[];
  requests?: PendingRequest[];
  plans?: Plan[];
  parentId?: string | null;
  /** Queued messages the page showed that are no longer queued (by id). */
  shown?: QueuedInput[];
  resources?: unknown[];
};

const stateOf = (c: Case): ThreadState =>
  ({
    messages: c.messages,
    busy: c.busy ?? false,
    queued: c.queue ?? [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: c.status ?? (c.busy ? "working" : "idle"),
    resources: c.resources ?? [],
    requests: c.requests ?? [],
    plans: c.plans ?? [],
    panels: [],
  }) as unknown as ThreadState;

const summaryOf = (c: Case) =>
  ({
    id: "thr_1",
    createdAt: T0,
    updatedAt: T0,
    model: "echo/echo-1",
    thinking: "medium",
    title: "t",
    parentId: c.parentId ?? null,
    createdBy: "u",
  }) as never;

function both(c: Case) {
  const state = stateOf(c);
  const summary = summaryOf(c);
  const aliases = createIdAliases();
  for (const one of c.shown ?? []) {
    aliases.queued.set(one.id, one);
    aliases.shownQueued.add(one.id);
  }
  const runs = threadRunsOfAliases(state, summary, aliases);
  const work = threadWorkOf(state, summary, runs, (id) => aliasOf(aliases, id));
  return { work };
}

const CASES: Record<string, Case> = {
  "a thread that never ran": { messages: [] },
  "a run that finished": { messages: [user("u1", 1), reply("a1", 2)] },
  "a run at work": {
    messages: [
      user("u1", 1),
      reply("a1", 2, { status: "streaming", endedAt: undefined as never }),
    ],
    busy: true,
  },
  "a run at work before its reply": { messages: [user("u1", 1)], busy: true },
  "a reply mid tool round": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        parts: [{ type: "text", text: "x" }, tool("c1", "read", "running")],
      }),
    ],
    busy: true,
  },
  "a run that failed with a notice": {
    messages: [user("u1", 1), reply("a1", 2), errorNotice("n1", 5, "Boom")],
  },
  "a run whose reply failed": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        status: "error",
        error: "Provider down",
        errorClass: "provider_error",
      }),
    ],
  },
  "a run whose reply failed with nothing said": {
    messages: [user("u1", 1), reply("a1", 2, { status: "error" })],
  },
  "a usage limit, then a queued message": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        status: "error",
        error: "Limit hit",
        errorClass: "usage_limit",
      }),
    ],
    queue: [queued("q1", 9)],
  },
  "a usage limit as the latest run": {
    messages: [
      user("u1", 1),
      reply("a1", 2),
      errorNotice("n1", 4, "Limit", "usage_limit"),
    ],
  },
  "a stopped run": {
    messages: [
      user("u1", 1),
      reply("a1", 2, { status: "aborted", endedAt: at(3) }),
    ],
  },
  "two runs, the second at work, a message queued": {
    messages: [
      user("u1", 1),
      reply("a1", 2),
      user("u2", 10),
      reply("a2", 11, { status: "streaming", endedAt: undefined as never }),
    ],
    busy: true,
    queue: [queued("q1", 12), queued("q2", 13)],
  },
  "a held queue at rest": {
    messages: [user("u1", 1), reply("a1", 2)],
    queue: [queued("q1", 5, { held: true } as never)],
  },
  "a steer waiting for the run at work": {
    messages: [
      user("u1", 1),
      reply("a1", 2, { status: "streaming", endedAt: undefined as never }),
    ],
    busy: true,
    queue: [queued("s1", 3, { mode: "steer" })],
  },
  "a message taken out of the queue": {
    messages: [user("u1", 1), reply("a1", 2)],
    shown: [queued("q9", 1.5)],
  },
  "a wake after a finished run": {
    messages: [user("u1", 1), reply("a1", 2), reply("w1", 20, { wake: true })],
  },
  "a run that started a sub-thread still at work": {
    messages: [user("u1", 1), subthreadStart("c1", "thr_child", 2)],
  },
  "a run whose sub-thread reported": {
    messages: [
      user("u1", 1),
      subthreadStart("c1", "thr_child", 2),
      reported("thr_child", 9),
    ],
  },
  "a run whose sub-thread waits on a person": {
    messages: [user("u1", 1), subthreadStart("c1", "thr_child", 2)],
    requests: [
      {
        id: "r1",
        plugin: "ask",
        kind: "question",
        title: "?",
        threadId: "thr_child",
        createdAt: at(3),
      },
    ],
  },
  "a failed run whose sub-thread is at work": {
    messages: [
      user("u1", 1),
      subthreadStart("c1", "thr_child", 2),
      errorNotice("n1", 4, "Boom"),
    ],
  },
  "a call left running after its run": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        parts: [tool("c1", "visual", "running"), { type: "text", text: "x" }],
      }),
    ],
  },
  "a persistent call left running": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        parts: [
          tool("c1", "monitor", "running", { persistent: true }),
          { type: "text", text: "x" },
        ],
      }),
    ],
  },
  "a command left running": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        parts: [
          tool("c1", "bash", "running", { command: "sleep" }),
          { type: "text", text: "x" },
        ],
      }),
    ],
  },
  "commands and calls left running": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        parts: [
          tool("c1", "bash", "running", { command: "  npm run dev " }),
          tool("c2", "read", "running", { path: "a.ts" }),
          tool("c3", "ls", "running"),
          tool("c4", "grep", "running"),
          tool("c5", "plan", "running"),
          tool("c6", "todo", "running"),
          tool("c7", "my_plugin__do-thing", "running"),
          tool("c8", "bash", "running", { command: " " }),
          { type: "text", text: "x" },
        ],
      }),
    ],
    resources: [
      {
        id: "r1",
        kind: "command",
        ownership: "owned",
        title: "sleep 100",
        data: { jobId: "j1" },
        state: { status: "running" },
        addedBy: { type: "agent" },
        addedAt: 0,
      },
      {
        id: "r2",
        kind: "command",
        ownership: "owned",
        title: "x",
        data: { jobId: "j2", description: "Watching   the build" },
        state: { status: "running" },
        addedBy: { type: "agent" },
        addedAt: 0,
      },
      {
        id: "r3",
        kind: "command",
        ownership: "owned",
        title: "y",
        data: { jobId: "j3" },
        state: { status: "ended" },
        addedBy: { type: "agent" },
        addedAt: 0,
      },
    ],
  },
  "commands left running while a run is at work": {
    messages: [
      user("u1", 1),
      reply("a1", 2, { status: "streaming", endedAt: undefined as never }),
    ],
    busy: true,
    resources: [
      {
        id: "r1",
        kind: "command",
        ownership: "owned",
        title: "sleep 100",
        data: { jobId: "j1" },
        state: { status: "running" },
        addedBy: { type: "agent" },
        addedAt: 0,
      },
    ],
  },
  "calls of a stopped reply": {
    messages: [
      user("u1", 1),
      reply("a1", 2, {
        status: "aborted",
        parts: [tool("c1", "visual", "running"), { type: "text", text: "x" }],
      }),
    ],
  },
  "a sub-thread at work": {
    messages: [
      user("u1", 1),
      reply("a1", 2, { status: "streaming", endedAt: undefined as never }),
    ],
    busy: true,
    parentId: "thr_parent",
  },
  "a sub-thread that has not begun": { messages: [], parentId: "thr_parent" },
  "a sub-thread waiting on a person": {
    messages: [user("u1", 1), reply("a1", 2)],
    status: "waiting",
    parentId: "thr_parent",
  },
  "a sub-thread at rest": {
    messages: [user("u1", 1), reply("a1", 2)],
    parentId: "thr_parent",
  },
  "a sub-thread that failed": {
    messages: [user("u1", 1), reply("a1", 2, { status: "error", error: "x" })],
    parentId: "thr_parent",
  },
};

/**
 * What Agents' client derived from each case's projection: the latest run's id and status, the
 * run at work's status, the thread's status, error and its class, a sub-thread's own status,
 * whether a sub-thread is at work, the run "Continue" picks up, a held queue, and what was left
 * going (kind: description).
 */
const EXPECTED: Record<string, readonly unknown[]> = {
  "a thread that never ran": [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run that finished": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run at work": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run at work before its reply": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a reply mid tool round": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run that failed with a notice": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "Boom",
    "unknown",
    null,
    false,
    null,
    false,
    [],
  ],
  "a run whose reply failed": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "Provider down",
    "provider_error",
    null,
    false,
    null,
    false,
    [],
  ],
  "a run whose reply failed with nothing said": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "The run failed.",
    "unknown",
    null,
    false,
    null,
    false,
    [],
  ],
  "a usage limit, then a queued message": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "Limit hit",
    "usage_limit",
    null,
    false,
    "run:u1",
    false,
    [],
  ],
  "a usage limit as the latest run": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "Limit",
    "usage_limit",
    null,
    false,
    "run:u1",
    false,
    [],
  ],
  "a stopped run": [
    "run:u1",
    "interrupted",
    "interrupted",
    "interrupted",
    null,
    null,
    null,
    false,
    "run:u1",
    false,
    [],
  ],
  "two runs, the second at work, a message queued": [
    "run:q2",
    "queued",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a held queue at rest": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    true,
    [],
  ],
  "a steer waiting for the run at work": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a message taken out of the queue": [
    "run:q9",
    "cancelled",
    "cancelled",
    "cancelled",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a wake after a finished run": [
    "run:w1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run that started a sub-thread still at work": [
    "run:u1",
    "completed",
    "completed",
    "idle",
    null,
    null,
    null,
    false,
    null,
    false,
    ["subagent:thr_child"],
  ],
  "a run whose sub-thread reported": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a run whose sub-thread waits on a person": [
    "run:u1",
    "completed",
    "completed",
    "idle",
    null,
    null,
    null,
    false,
    null,
    false,
    ["subagent:thr_child"],
  ],
  "a failed run whose sub-thread is at work": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "Boom",
    "unknown",
    null,
    false,
    null,
    false,
    ["subagent:thr_child"],
  ],
  "a call left running after its run": [
    "run:u1",
    "completed",
    "completed",
    "idle",
    null,
    null,
    null,
    false,
    null,
    false,
    ["background_task:Visual"],
  ],
  "a persistent call left running": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "a command left running": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    null,
    false,
    null,
    false,
    ["command:sleep"],
  ],
  "commands and calls left running": [
    "run:u1",
    "completed",
    "completed",
    "idle",
    null,
    null,
    null,
    false,
    null,
    false,
    [
      "command:sleep 100",
      "command:Watching the build",
      "command:npm run dev",
      "background_task:Read a.ts",
      "background_task:List a folder",
      "background_task:Plan",
      "background_task:My plugin: Do thing",
      "command:",
    ],
  ],
  "commands left running while a run is at work": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    null,
    false,
    null,
    false,
    [],
  ],
  "calls of a stopped reply": [
    "run:u1",
    "interrupted",
    "interrupted",
    "interrupted",
    null,
    null,
    null,
    false,
    "run:u1",
    false,
    [],
  ],
  "a sub-thread at work": [
    "run:u1",
    "running",
    "running",
    "running",
    null,
    null,
    "running",
    true,
    null,
    false,
    [],
  ],
  "a sub-thread that has not begun": [
    null,
    null,
    null,
    null,
    null,
    null,
    "pending",
    true,
    null,
    false,
    [],
  ],
  "a sub-thread waiting on a person": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    "waiting",
    true,
    null,
    false,
    [],
  ],
  "a sub-thread at rest": [
    "run:u1",
    "completed",
    "completed",
    "completed",
    null,
    null,
    "completed",
    false,
    null,
    false,
    [],
  ],
  "a sub-thread that failed": [
    "run:u1",
    "failed",
    "failed",
    "failed",
    "x",
    "unknown",
    "failed",
    false,
    null,
    false,
    [],
  ],
};

describe("how a thread's work stands", () => {
  for (const [name, c] of Object.entries(CASES)) {
    it(`is what its projection said: ${name}`, () => {
      const { work } = both(c);
      expect([
        work.latestRun?.runId ?? null,
        work.latestRun?.status ?? null,
        work.activityRun?.status ?? null,
        work.runtime?.status ?? null,
        work.runtime?.lastError ?? null,
        work.runtime?.lastErrorClass ?? null,
        work.subthread?.status ?? null,
        work.runlessWorkStartedAt !== null,
        work.resumableRunId,
        work.hasHeldQueuedRuns,
        work.backgroundTasks.map(
          (task) => `${task.kind}:${task.description ?? ""}`,
        ),
      ]).toEqual(EXPECTED[name]);
      expect({
        latestRun: work.latestRun,
        activityRun: work.activityRun,
        backgroundTasks: work.backgroundTasks,
        subthread: work.subthread,
      }).toMatchSnapshot();
    });
  }

  it("names the reply a run ended with, and when a run at work started", () => {
    expect(both(CASES["a run that finished"]!).work.latestRun).toMatchObject({
      runId: "run:u1",
      assistantMessageId: "a1:0",
    });
    expect(both(CASES["a run at work"]!).work.runtime).toMatchObject({
      activeRunId: "run:u1",
      activityStartedAt: new Date(at(1)).toISOString(),
    });
    expect(
      both(CASES["a reply mid tool round"]!).work.latestRun?.assistantMessageId,
    ).toBe("a1:0");
  });

  it("says what a thread at rest left going over the composer", () => {
    const tasks = (name: string) => both(CASES[name]!).work.backgroundTasks;
    expect(
      presentBackgroundWork(tasks("a command left running")),
    ).toMatchObject({
      title: "Running: sleep",
      waiting: false,
    });
    expect(
      presentBackgroundWork(
        tasks("a run that started a sub-thread still at work"),
      ),
    ).toMatchObject({
      title: "Waiting on subagent thr_child",
      waiting: true,
      items: [{ kind: "subagent", childThreadId: "thr_child" }],
    });
    expect(
      presentBackgroundWork(tasks("commands and calls left running"))?.title,
    ).toBe("Waiting on 4 commands and 4 background tasks");
    expect(presentBackgroundWork([])).toBeNull();
  });
});
