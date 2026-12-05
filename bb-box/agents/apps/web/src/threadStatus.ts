// agents: how a thread's work stands, as its header and composer show it ("Working for",
// "Worked for", the phase, whether Stop is offered, the error banner), read from Agents' own
// `ThreadState` and its runs (`@bb-box/agents-client`'s `threadRunsOf`). The shapes are the ones the
// views read (`ThreadRunSummary`, `ThreadRuntimeSummary`). See DESIGN.md, "Translating a thread".
import type { ThreadRun, ThreadRuns } from "@bb-box/agents-client/runs";
import { subagentsOf, subthreadWorkOf } from "@bb-box/agents-client/subthreads";
import { runningCommandsOf } from "@bb-box/agents-client/thread";
import { toolTitle } from "@bb-box/agents-client/toolTitles";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { formatSubagentDisplayTitle } from "~/model/state/subagentDisplay";
import { formatDuration } from "@bb-box/agents-shared/orchestrationTiming";
import type {
  ThreadRunSummary,
  ThreadRuntimeSummary,
} from "~/model/state/shell";
import type {
  MessageId,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderFailureClass,
  RunId,
  ThreadId,
} from "@bb-box/agents-shared/types";

/** A sub-thread's own work, as its bar and its timer read it. */
export interface SubthreadStatus {
  readonly status: OrchestrationV2ExecutionNode["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface ThreadWork {
  /** The run the thread's outcome is read from: the latest, or one that hit a usage limit. */
  readonly latestRun: ThreadRunSummary | null;
  /** The run at work, else `latestRun`. */
  readonly activityRun: ThreadRunSummary | null;
  /** How the thread stands; null for one that has never run. */
  readonly runtime: ThreadRuntimeSummary | null;
  /** A sub-thread's own work, which has no runs of its own to say it. */
  readonly subthread: SubthreadStatus | null;
  /** When a sub-thread at work started; null when it is not at work. */
  readonly runlessWorkStartedAt: string | null;
  /** The run "Continue" picks up: the latest that was stopped, or that hit a usage limit. */
  readonly resumableRunId: RunId | null;
  /** Whether messages wait in a queue someone held. */
  readonly hasHeldQueuedRuns: boolean;
  /** What the thread left going once its latest run ended. */
  readonly backgroundTasks: readonly BackgroundTask[];
}

export const NO_THREAD_WORK: ThreadWork = {
  latestRun: null,
  activityRun: null,
  runtime: null,
  subthread: null,
  runlessWorkStartedAt: null,
  resumableRunId: null,
  hasHeldQueuedRuns: false,
  backgroundTasks: [],
};

type Failure = {
  readonly class: OrchestrationV2ProviderFailureClass;
  readonly message: string;
};

const ERROR_CLASSES = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
]);
const errorClassOf = (
  value: string | undefined,
): OrchestrationV2ProviderFailureClass =>
  (value !== undefined && ERROR_CLASSES.has(value)
    ? value
    : "unknown") as OrchestrationV2ProviderFailureClass;
const failureOf = (
  text: string | undefined,
  errorClass: string | undefined,
): Failure => {
  const trimmed = (text ?? "").trim();
  return {
    class: errorClassOf(errorClass),
    message: (trimmed === "" ? "The run failed." : trimmed)
      .slice(0, 4096)
      .trim(),
  };
};

const iso = (ms: number): string => new Date(ms).toISOString();
const startedAtOf = (run: ThreadRun): number | null =>
  run.queued === undefined ? (run.startedAt ?? run.requestedAt) : null;

/** When a run ended, for ordering: one still open is the latest. */
const endOf = (run: ThreadRun): number =>
  run.endedAt ?? Number.POSITIVE_INFINITY;

/**
 * Why a failed run failed: its latest error (by time, then place), from an error notice of its
 * own or the reply that failed.
 */
function failureOfRun(
  state: ThreadState,
  runs: ThreadRuns,
  run: ThreadRun | null,
): Failure | null {
  if (run?.status !== "failed") return null;
  let latest: { at: number; failure: Failure } | null = null;
  for (const index of run.members) {
    const message = state.messages[index]!;
    if (message.role === "user") continue;
    const at = runs.times[index]!;
    for (const part of message.parts) {
      if (part.type !== "notice" || part.kind !== "error") continue;
      if (latest === null || at >= latest.at)
        latest = { at, failure: failureOf(part.text, message.errorClass) };
    }
    if (message.role === "assistant" && message.status === "error") {
      const end = message.endedAt ?? at;
      if (latest === null || end >= latest.at)
        latest = {
          at: end,
          failure: failureOf(message.error, message.errorClass),
        };
    }
  }
  return latest?.failure ?? null;
}

/** The latest run that ran: not one waiting in the queue or taken out of it. */
function latestExecutedRun(runs: readonly ThreadRun[]): ThreadRun | null {
  let latest: ThreadRun | null = null;
  runs.forEach((run) => {
    if (run.status === "queued" || run.status === "cancelled") return;
    if (latest === null || endOf(run) >= endOf(latest)) latest = run;
  });
  return latest;
}

/** Work a thread left going once its run ended, as the banner over the composer names it. */
export interface BackgroundTask {
  readonly taskId: string;
  readonly kind: "subagent" | "command" | "monitor" | "background_task";
  readonly description?: string;
  readonly childThreadId?: ThreadId;
}

/** Whether such work holds the thread from reading as done: anything but a command. */
const holdsCompletion = (tasks: readonly BackgroundTask[]): boolean =>
  tasks.some((task) => task.kind !== "command");

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const named = (text: string | null | undefined): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};
/** Searches and edits are rows that never go on in the background. */
const NOT_BACKGROUND = new Set([
  "write",
  "edit",
  "grep",
  "find",
  "glob",
  "web_search",
]);

/**
 * What the thread left going once its latest run ended: the commands it left running, then, in
 * the timeline's order, sub-threads it started that still work or wait, and calls still running
 * (a command's, or a tool's that is not marked `persistent`). Nothing while a run is at work,
 * before the thread ran, or while its latest run waits in the queue.
 */
function backgroundTasksOf(
  state: ThreadState,
  runs: ThreadRuns,
  latest: ThreadRun | null,
  idOf: (messageId: string) => string,
): BackgroundTask[] {
  if (latest === null || latest.status === "queued") return [];
  if (runs.runs.some((run) => run.status === "running")) return [];
  const tasks = new Map<string, BackgroundTask>();
  for (const { jobId, label } of runningCommandsOf(state)) {
    const taskId = `command:${jobId}`;
    if (!tasks.has(taskId))
      tasks.set(taskId, {
        taskId,
        kind: "command",
        ...(named(label) === undefined ? {} : { description: named(label)! }),
      });
  }
  const subthreads = subagentsOf(state);
  const plans = new Set((state.plans ?? []).map((plan) => plan.toolCallId));
  state.messages.forEach((message) => {
    if (message.role === "user") return;
    message.parts.forEach((part, partIndex) => {
      if (part.type !== "tool") return;
      const taskId = `${idOf(message.id)}:${partIndex}`;
      if (tasks.has(taskId)) return;
      if (
        (part.name === "plan" || part.name === "todo") &&
        plans.has(part.toolCallId)
      )
        return;
      const facts = subthreads.get(part.toolCallId);
      if (facts !== undefined) {
        if (facts.status !== "running" && facts.status !== "waiting") return;
        const description = named(facts.title);
        tasks.set(taskId, {
          taskId,
          kind: "subagent",
          ...(description === undefined ? {} : { description }),
          childThreadId: facts.childId as ThreadId,
        });
        return;
      }
      // A call that is still running: its message was neither stopped nor failed.
      if (part.status !== "running" && part.status !== "pending") return;
      if (
        part.aborted === true ||
        message.status === "aborted" ||
        message.status === "error"
      )
        return;
      if (part.name === "todo" || NOT_BACKGROUND.has(part.name)) return;
      const args = record(part.args);
      if (part.name === "bash") {
        const description = named(
          typeof args.command === "string" ? args.command : "",
        );
        tasks.set(taskId, {
          taskId,
          kind: "command",
          ...(description === undefined ? {} : { description }),
        });
        return;
      }
      if (args.persistent === true) return;
      const path = ["path", "file_path", "filePath", "file"]
        .map((key) => args[key])
        .find(
          (value): value is string => typeof value === "string" && value !== "",
        );
      const title =
        part.name === "read"
          ? `Read ${path ?? "a file"}`
          : part.name === "ls"
            ? `List ${path ?? "a folder"}`
            : toolTitle(part.name, part.args, part.details);
      const description = named(title) ?? named(part.name);
      tasks.set(taskId, {
        taskId,
        kind: "background_task",
        ...(description === undefined ? {} : { description }),
      });
    });
  });
  return [...tasks.values()];
}

/**
 * How a thread's work stands, from its state and runs. The run's ids are the ones its timeline
 * names (`threadRunsOf` with the page's `idOf`).
 */
export function threadWorkOf(
  state: ThreadState | undefined,
  summary: ThreadSummary | undefined,
  runs: ThreadRuns | undefined,
  idOf: (messageId: string) => string = (id) => id,
): ThreadWork {
  if (state === undefined || summary === undefined || runs === undefined)
    return NO_THREAD_WORK;
  const all = runs.runs;
  const summarize = (run: ThreadRun): ThreadRunSummary => {
    const startedAt = startedAtOf(run);
    let assistantMessageId: string | null = null;
    for (const index of run.members) {
      const message = state.messages[index]!;
      if (message.role !== "assistant") continue;
      const text = message.parts.findLastIndex((part) => part.type === "text");
      if (text >= 0) assistantMessageId = `${idOf(message.id)}:${text}`;
    }
    return {
      runId: run.id as RunId,
      status: run.status,
      requestedAt: iso(run.requestedAt),
      startedAt: startedAt === null ? null : iso(startedAt),
      completedAt: run.endedAt === undefined ? null : iso(run.endedAt),
      assistantMessageId: assistantMessageId as MessageId | null,
    };
  };
  // A run that hit a usage limit stays the thread's outcome over messages queued or taken out
  // of the queue after it.
  const executed = latestExecutedRun(all);
  const executedFailure = failureOfRun(state, runs, executed);
  const usageLimited =
    executed !== null &&
    executedFailure?.class === "usage_limit" &&
    all.indexOf(executed) < all.length - 1
      ? executed
      : null;
  const unheld = all.findLast(
    (run) => !(run.status === "queued" && run.queued?.held === true),
  );
  const latest = usageLimited ?? unheld ?? null;
  const live = all.findLast((run) => run.status === "running") ?? null;
  const activity = live ?? latest;
  const backgroundTasks = backgroundTasksOf(state, runs, latest, idOf);
  const holds = holdsCompletion(backgroundTasks);
  const failure = failureOfRun(state, runs, latest);
  const work = subthreadWorkOf(state, {
    parentId: summary.parentId,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  });
  const subthread: SubthreadStatus | null =
    work === undefined
      ? null
      : {
          status: work.status,
          startedAt: iso(work.startedAt),
          completedAt: work.endedAt === undefined ? null : iso(work.endedAt),
        };
  let updatedAt = summary.updatedAt;
  for (const at of runs.times) updatedAt = Math.max(updatedAt, at);
  for (const message of state.messages)
    updatedAt = Math.max(updatedAt, message.endedAt ?? 0);
  const runtime: ThreadRuntimeSummary | null =
    latest === null
      ? null
      : {
          status:
            usageLimited !== null
              ? "failed"
              : holds && latest.status !== "failed"
                ? "idle"
                : (activity?.status ?? "idle"),
          activeRunId: (live?.id ?? null) as RunId | null,
          activityStartedAt: live === null ? null : iso(startedAtOf(live)!),
          usageLimitResetAt: null,
          lastError: failure?.message ?? null,
          lastErrorClass: failure?.class ?? null,
          updatedAt: iso(updatedAt),
        };
  const resumable =
    executed?.status === "interrupted" ||
    (executed?.status === "failed" &&
      runtime?.lastErrorClass === "usage_limit" &&
      executedFailure?.class === "usage_limit")
      ? executed
      : null;
  return {
    latestRun: latest === null ? null : summarize(latest),
    activityRun: activity === null ? null : summarize(activity),
    runtime,
    subthread,
    runlessWorkStartedAt:
      subthread !== null &&
      (subthread.status === "pending" ||
        subthread.status === "running" ||
        subthread.status === "waiting")
        ? subthread.startedAt
        : null,
    resumableRunId: (resumable?.id ?? null) as RunId | null,
    hasHeldQueuedRuns: all.some(
      (run) => run.status === "queued" && run.queued?.held === true,
    ),
    backgroundTasks,
  };
}

const isLive = (status: SubthreadStatus["status"]): boolean =>
  status === "pending" || status === "running" || status === "waiting";

const SUBAGENT_STATUS_LABELS: Record<
  OrchestrationV2ExecutionNode["status"],
  string
> = {
  idle: "Idle",
  pending: "Working",
  running: "Working",
  waiting: "Waiting",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Failed",
  cancelled: "Cancelled",
  rolled_back: "Cancelled",
};

/** What a sub-thread's bar says of its work: "Working 2m", "Completed in 5m", "Starting". */
export function formatSubthreadStatus(
  status: SubthreadStatus | null,
  nowMs: number,
): string {
  if (status === null) return "Starting";
  const label = SUBAGENT_STATUS_LABELS[status.status];
  const live = isLive(status.status);
  if (!live && status.status !== "completed") return label;
  const start =
    status.startedAt === null ? Number.NaN : Date.parse(status.startedAt);
  const end = live
    ? nowMs
    : status.completedAt === null
      ? Number.NaN
      : Date.parse(status.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return label;
  const elapsed = formatDuration(
    Math.max(1_000, Math.floor((end - start) / 1_000) * 1_000),
  );
  return live ? `${label} ${elapsed}` : `${label} in ${elapsed}`;
}

type BackgroundWorkKind = BackgroundTask["kind"];

const BACKGROUND_WORK_KINDS: Record<
  BackgroundWorkKind,
  { readonly order: number; readonly singular: string; readonly plural: string }
> = {
  subagent: { order: 0, singular: "subagent", plural: "subagents" },
  command: { order: 1, singular: "command", plural: "commands" },
  monitor: { order: 2, singular: "monitor", plural: "monitors" },
  background_task: {
    order: 3,
    singular: "background task",
    plural: "background tasks",
  },
};

export interface PendingBackgroundWorkItem {
  readonly taskId: string;
  readonly kind: BackgroundWorkKind;
  readonly label: string;
  readonly childThreadId: ThreadId | undefined;
}

export interface PendingBackgroundWorkPresentation {
  readonly title: string;
  readonly items: ReadonlyArray<PendingBackgroundWorkItem>;
  readonly waiting: boolean;
}

function joinWithAnd(parts: ReadonlyArray<string>): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The banner over the composer for what a thread at rest left going. */
export function presentBackgroundWork(
  tasks: ReadonlyArray<BackgroundTask>,
): PendingBackgroundWorkPresentation | null {
  if (tasks.length === 0) return null;
  const waiting = holdsCompletion(tasks);
  const items = tasks
    .map((task): PendingBackgroundWorkItem => {
      const description = task.description?.trim();
      const label =
        task.kind === "subagent" && description !== undefined
          ? formatSubagentDisplayTitle(description).trim()
          : description;
      return {
        taskId: task.taskId,
        kind: task.kind,
        label:
          label === undefined || label.length === 0
            ? BACKGROUND_WORK_KINDS[task.kind].singular
            : label,
        childThreadId:
          task.kind === "subagent" ? task.childThreadId : undefined,
      };
    })
    // `map` returned a new array; Hermes has no `toSorted`.
    .sort(
      (left, right) =>
        BACKGROUND_WORK_KINDS[left.kind].order -
        BACKGROUND_WORK_KINDS[right.kind].order,
    );
  const [only] = items;
  if (items.length === 1 && only !== undefined) {
    const noun = BACKGROUND_WORK_KINDS[only.kind].singular;
    const named = only.label !== noun;
    const title = waiting
      ? named
        ? `${only.kind === "monitor" ? "" : `Waiting on ${noun} `}${only.label}`
        : `Waiting on a ${noun}`
      : named
        ? `Running: ${only.label}`
        : `Running a ${noun}`;
    return { title, items, waiting };
  }
  const counts = new Map<BackgroundWorkKind, number>();
  for (const item of items)
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const groups = Array.from(counts, ([kind, count]) => {
    const { singular, plural } = BACKGROUND_WORK_KINDS[kind];
    return `${count} ${count === 1 ? singular : plural}`;
  });
  return {
    title: `${waiting ? "Waiting on" : "Running"} ${joinWithAnd(groups)}`,
    items,
    waiting,
  };
}

const workByChat = new WeakMap<object, ThreadWork>();
/**
 * `threadWorkOf` of a thread as the page follows it, made once for each moment of it: views
 * draw again on every keystroke and timer, and the thread changes with every streamed token.
 */
export function threadWorkOfChat(chat: {
  readonly state: ThreadState | undefined;
  readonly summary: ThreadSummary | undefined;
  readonly runs: ThreadRuns | undefined;
  readonly idOf: (messageId: string) => string;
}): ThreadWork {
  let work = workByChat.get(chat);
  if (work === undefined) {
    work = threadWorkOf(chat.state, chat.summary, chat.runs, chat.idOf);
    workByChat.set(chat, work);
  }
  return work;
}
