import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { CodemodeOutputItem } from "@earendil-works/pi-codemode";
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode";
import {
  defineDoc,
  defineDocFamily,
  defineTask,
  defineTool,
  hook,
  LiveDoc,
  NestedCallDoc,
  ToolTask,
  type ConversationId,
  type Extension,
  type Harness,
  type HarnessInspection,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import { equal, obj, opt, str } from "@earendil-works/pi-schema";
import { PI_CONTEXT } from "./harness.js";
import type { ScriptSpool, SpoolPage } from "./script-spool.js";

export const SCRIPT_JOB_TASK_NAME = "bb.script-job";
export const SCRIPT_JOB_TOOL_NAME = "pi.codemode.bb_script_job";

const JOB_KEY = "job";
const SCRIPT_KEY = "script";
const STARTED_MEMO = "bb.scriptJob.startedAt";
const PENDING_STORE_MEMO = "bb.scriptJob.pendingStore";
const INDEX_CHECKPOINT_EVERY = 64;
const FLUSH_AFTER_MS = 100;
const NOTICES_KEPT = 20;
const ARGS_PREVIEW_CHARS = 200;
const STORED_KEYS_NAMED = 5;

export const YIELD_AFTER_MS = 30_000;
export const YIELD_AFTER_MAX_MS = 10 * 60_000;
export const SPOOL_MAX_BYTES = 1024 * 1024;
export const HAND_OFF_OUTPUT_BYTES = 8 * 1024;
export const NOTICE_MAX_CHARS = 1024;

export type ScriptLimit = "call" | "job";

export interface StoreWrites {
  set: Readonly<Record<string, unknown>>;
  delete: readonly string[];
}

export interface ScriptLifetime {
  limit: ScriptLimit;
  deadline: number;
}

export interface ScriptRunHooks {
  limit: ScriptLimit;
  pendingStore: Readonly<Record<string, string>>;
  onDeadline(at: number): void;
  onOutput(item: CodemodeOutputItem): void;
  onSignal(name: "notify" | "yield", data: string): void;
  onStore(
    atStart: Readonly<Record<string, unknown>>,
    writes: StoreWrites,
  ): Promise<void>;
}

export const NOTICE_GRACE_MS = 2_000;
export const PROGRESS_WAKE_EVERY_MS = 60_000;
export const NOTICE_RESULT_CHARS = 4_000;
export const NOTICE_HEAD_CHARS = 1_000;
export const ENDED_JOBS_KEPT = 20;
export const JOB_OUTPUT_PAGE_BYTES = 16 * 1024;
export const JOB_OUTPUT_PAGE_MAX_BYTES = 256 * 1024;
export const JOB_OUTPUT_WAIT_MAX_MS = 60_000;
export const VIEW_EVERY_MS = 2_000;
export const VIEW_TAIL_BYTES = 2 * 1024;
export const VIEW_RESULT_CHARS = 4_000;
export const VIEW_CALL_CHARS = 160;

export const scriptRunHooks = new AsyncLocalStorage<ScriptRunHooks>();

export type ScriptJobStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "stopped"
  | "lost";

export type ScriptJobCompletion = "none" | "owed" | "posted" | "collected";

export type ScriptJobPosting = { key: string; text: string };

export type ScriptJobAttachment = "attached" | "inline" | "detached";

export type ScriptJobViewState = "none" | "open" | "closed";

export type ScriptJobSeed = {
  id: string;
  conversationId: number;
  callId: string;
  callerTaskId: number;
  taskId: number;
  description: string | null;
  startedAt: number;
};

export type ScriptJobHandOff = {
  at: number;
  outputBytes: number;
  events: number;
};

export type ScriptJobNotice = { seq: number; at: number; text: string };

export type ScriptJobRecord = ScriptJobSeed & {
  attachment: ScriptJobAttachment;
  status: ScriptJobStatus;
  endedAt: number | null;
  result: JsonValue | null;
  stopRequested: boolean;
  output: { events: number; bytes: number; dropped: number };
  yieldRequested: boolean;
  handOff: ScriptJobHandOff | null;
  shownChars: number;
  notices: ScriptJobNotice[];
  noticeCount: number;
  completion: ScriptJobCompletion;
  progressPosted: number;
  posting: ScriptJobPosting | null;
  conflicts: string[];
  view: ScriptJobViewState;
  shownCall: string | null;
};

function fresh(): Omit<ScriptJobRecord, keyof ScriptJobSeed> {
  return {
    attachment: "attached",
    status: "running",
    endedAt: null,
    result: null,
    stopRequested: false,
    output: { events: 0, bytes: 0, dropped: 0 },
    yieldRequested: false,
    handOff: null,
    shownChars: 0,
    notices: [],
    noticeCount: 0,
    completion: "none",
    progressPosted: 0,
    posting: null,
    conflicts: [],
    view: "none",
    shownCall: null,
  };
}

export const ScriptJobDoc = defineDocFamily<ScriptJobRecord, ScriptJobSeed>({
  kind: "bb.script-job",
  version: 5,
  scope: "session",
  family: true,
  initial: (seed) => ({ ...seed, ...fresh() }),
  migrate: (value) => {
    const job = { ...fresh(), ...value } as ScriptJobRecord;
    return {
      ...job,
      view:
        value.view === undefined && job.status !== "running"
          ? "closed"
          : job.view,
      handOff:
        job.handOff === null
          ? null
          : { ...job.handOff, events: job.handOff.events ?? 0 },
      notices: job.notices.map((notice, index) => ({
        ...notice,
        seq: notice.seq ?? job.noticeCount - job.notices.length + index + 1,
      })),
    };
  },
  checkpointWhen: () => true,
});

export const ScriptJobsDoc = defineDoc<{
  jobs: Record<string, number>;
  wakes: Record<string, number>;
}>({
  kind: "bb.script-jobs",
  version: 2,
  scope: "session",
  initial: () => ({ jobs: {}, wakes: {} }),
  migrate: (value) => ({
    jobs: (value.jobs ?? {}) as Record<string, number>,
    wakes: (value.wakes ?? {}) as Record<string, number>,
  }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) =>
    deltasSinceBase >= INDEX_CHECKPOINT_EVERY,
});

interface ScriptJobInput {
  callId: string;
  callerTaskId: number;
  code: string;
  description: string | null;
  startedAt: number;
  limit?: ScriptLimit;
}

type ScriptJobCheckpoint =
  | { phase: "start" }
  | { phase: "settle"; script: number };

interface ScriptJobOutcome {
  status: ScriptJobStatus;
}

export function scriptCallKey(conversationId: number, callId: string): string {
  return `${conversationId}:${callId}`;
}

export function scriptJobIdOf(taskId: number): string {
  return `j_${taskId}`;
}

function seedOf(
  taskId: number,
  conversationId: number,
  input: ScriptJobInput,
): ScriptJobSeed {
  return {
    id: scriptJobIdOf(taskId),
    conversationId,
    callId: input.callId,
    callerTaskId: input.callerTaskId,
    taskId,
    description: input.description,
    startedAt: input.startedAt,
  };
}

function missingSeed(
  jobId: string,
  api: Pick<ToolExecutionApi, "conversationId" | "callId" | "taskId" | "now">,
): ScriptJobSeed {
  return {
    id: jobId,
    conversationId: api.conversationId,
    callId: api.callId,
    callerTaskId: api.taskId,
    taskId: api.taskId,
    description: null,
    startedAt: api.now(),
  };
}

export async function foregroundScriptTask(tx: Tx, api: ToolExecutionApi) {
  const scriptId = (await tx.task(api.taskId))?.owner;
  if (scriptId === undefined) return undefined;
  const jobId = (await tx.task(scriptId))?.owner;
  if (
    jobId === undefined ||
    (await tx.task(jobId))?.kind !== SCRIPT_JOB_TASK_NAME
  )
    return scriptId;
  const key = scriptJobIdOf(jobId);
  const job = await tx.doc(ScriptJobDoc, key, lostSeed(key));
  return job.attachment === "attached" &&
    !job.stopRequested &&
    job.conversationId === api.conversationId
    ? job.callerTaskId
    : undefined;
}

function lostSeed(jobId: string): ScriptJobSeed {
  return {
    id: jobId,
    conversationId: 0,
    callId: "",
    callerTaskId: 0,
    taskId: Number(jobId.slice(2)),
    description: null,
    startedAt: 0,
  };
}

function errorResult(message: string): ToolExecutionResult {
  return { output: [{ type: "text", text: message }], isError: true };
}

function stored(result: ToolExecutionResult): JsonValue {
  return copyJson(result as unknown as JsonValue, {
    omitUndefinedProperties: true,
  });
}

function errorTextOf(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null) {
    return undefined;
  }
  const diagnostics = (result as { diagnostics?: unknown }).diagnostics;
  if (!Array.isArray(diagnostics)) {
    return undefined;
  }
  const messages = diagnostics.flatMap((diagnostic: unknown) =>
    typeof diagnostic === "object" &&
    diagnostic !== null &&
    (diagnostic as { severity?: unknown }).severity === "error" &&
    typeof (diagnostic as { message?: unknown }).message === "string"
      ? [(diagnostic as { message: string }).message]
      : [],
  );
  return messages.length === 0 ? undefined : messages.join("\n");
}

export const ScriptJobTask = defineTask<
  ScriptJobInput,
  ScriptJobCheckpoint,
  ScriptJobOutcome
>({
  name: SCRIPT_JOB_TASK_NAME,
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const seed = seedOf(task.id, runtime.conversationId, task.input);
        await tx.doc(ScriptJobDoc, seed.id, seed);
        (await tx.doc(ScriptJobsDoc)).jobs[seed.id] = runtime.conversationId;
        const member = await tx.doc(NestedCallDoc, task.id, SCRIPT_KEY, null);
        let script = member.taskId;
        if (script === undefined) {
          script = await tx.createTask(
            ToolTask,
            {
              kind: "nested",
              parent: task.id,
              parentCallId: seed.id,
              key: SCRIPT_KEY,
              call: {
                type: "toolCall",
                id: task.input.callId,
                name: SCRIPT_JOB_TOOL_NAME,
                arguments: {
                  job: seed.id,
                  code: task.input.code,
                  limit: task.input.limit ?? "call",
                },
              },
              progress: false,
            },
            { ownership: { kind: "task", taskId: task.id } },
          );
          member.kind = "nested";
          member.taskId = script;
        }
        return {
          status: "waiting",
          checkpoint: { phase: "settle", script },
          on: [script],
          policy: "allSettled",
        };
      }, context);
    },

    settle: async (task, runtime, context) => {
      const ran = await runtime.snapshot(
        NestedCallDoc,
        task.id,
        SCRIPT_KEY,
        context,
      );
      await runtime.commit(async (tx) => {
        const seed = seedOf(task.id, runtime.conversationId, task.input);
        const job = await tx.doc(ScriptJobDoc, seed.id, seed);
        if (job.status === "running") {
          job.status = "lost";
          job.endedAt = runtime.now();
          if (job.attachment === "detached") {
            job.completion = "owed";
          }
          job.result = stored(
            errorResult(
              `The script ended without a result: ${errorTextOf(ran?.result) ?? "the call that ran it was cut off"}. Calls it had finished are not undone.`,
            ),
          );
        }
        return {
          status: "terminal",
          outcome: { status: "completed", result: { status: job.status } },
        };
      }, context);
    },
  },

  abort: async (task, runtime, context) => {
    await runtime.commit(async (tx) => {
      const seed = seedOf(task.id, runtime.conversationId, task.input);
      const job = await tx.doc(ScriptJobDoc, seed.id, seed);
      if (job.status === "running") {
        job.status = "stopped";
        job.endedAt = runtime.now();
        job.result = stored(errorResult("The script was stopped."));
      }
      return {
        status: "terminal",
        outcome: { status: "aborted", result: { status: job.status } },
      };
    }, context);
  },
});

function tasksOfJob(
  tasks: HarnessInspection["tasks"],
  jobTaskId: number,
): HarnessInspection["tasks"] {
  const owners = new Map<number, number | undefined>(
    tasks.map((task) => [task.record.id, task.record.owner]),
  );
  return tasks.filter((task) => {
    for (
      let id: number | undefined = task.record.id;
      id !== undefined;
      id = owners.get(id)
    ) {
      if (id === jobTaskId) {
        return true;
      }
    }
    return false;
  });
}

export function scriptJobTaskIds(
  tasks: readonly {
    record: { id: number; kind: string; owner?: number };
  }[],
): Set<number> {
  const records = new Map(tasks.map((task) => [task.record.id, task.record]));
  const found = new Set<number>();
  for (const { record } of tasks) {
    const chain: number[] = [];
    for (
      let current: typeof record | undefined = record;
      current !== undefined;
      current =
        current.owner === undefined ? undefined : records.get(current.owner)
    ) {
      chain.push(current.id);
      if (current.kind === SCRIPT_JOB_TASK_NAME || found.has(current.id)) {
        for (const id of chain) {
          found.add(id);
        }
        break;
      }
    }
  }
  return found;
}

export interface ScriptRun {
  code: string;
  description: string | null;
  yieldAfterMs: number | null;
}

export function limitOf(script: Pick<ScriptRun, "yieldAfterMs">): ScriptLimit {
  return script.yieldAfterMs === null ? "call" : "job";
}

export type ScriptRunner = (
  code: string,
  api: ToolExecutionApi,
  context: Context,
) => Promise<{ result: ToolExecutionResult; timedOut: boolean }>;

export interface ScriptJobNotices {
  deliver(
    conversationId: ConversationId,
    key: string,
    text: string,
  ): Promise<void>;
  busy(conversationId: ConversationId): boolean | Promise<boolean>;
  held(conversationId: ConversationId): boolean | Promise<boolean>;
}

export interface JobSummary {
  id: string;
  description: string | null;
  status: ScriptJobStatus;
  startedAt: number;
  endedAt: number | null;
  outputBytes: number;
  lastNotice: string | null;
}

export interface JobView {
  id: string;
  callId: string;
  description: string | null;
  status: ScriptJobStatus;
  startedAt: number;
  endedAt: number | null;
  currentCall: string | null;
  lastNotice: string | null;
  outputTail: string;
  outputBytes: number;
  result: string | null;
}

export interface ScriptJobViews {
  show(
    conversationId: ConversationId,
    view: JobView,
    opening: boolean,
  ): Promise<void>;
}

export interface JobOutputAsk {
  offset: number;
  maxBytes: number;
  waitMs: number;
  signal?: AbortSignal;
}

export interface JobOutput extends JobSummary {
  output: string;
  offset: number;
  nextOffset: number;
  more: boolean;
  droppedBytes: number;
  result: string | null;
}

export interface ScriptJobsArgs {
  spool: ScriptSpool;
  harness(conversationId: ConversationId): Promise<Harness>;
  stopRequested(conversationId: ConversationId): boolean;
  stopLeftover(memos: Readonly<Record<string, unknown>> | undefined): void;
  log(message: string, detail?: unknown): void;
  notices?: ScriptJobNotices;
  views?: ScriptJobViews;
  timing?: { graceMs?: number; wakeEveryMs?: number; viewEveryMs?: number };
}

export interface ScriptJobs {
  readonly extension: Extension;
  use(runner: ScriptRunner): void;
  run(
    script: ScriptRun,
    api: ToolExecutionApi,
    context: Context,
  ): Promise<ToolExecutionResult>;
  handOff(jobId: string): boolean;
  stopRequested(
    conversationId: ConversationId,
    callId: string,
  ): boolean | undefined;
  lifetimeOf(
    conversationId: ConversationId,
    callId: string,
  ): ScriptLifetime | undefined;
  list(conversationId: ConversationId): Promise<JobSummary[]>;
  output(
    conversationId: ConversationId,
    jobId: string,
    ask: JobOutputAsk,
  ): Promise<JobOutput | undefined>;
  stop(
    conversationId: ConversationId,
    jobId: string,
  ): Promise<JobSummary | undefined>;
  stopAll(conversationId: ConversationId): Promise<void>;
  removeConversation(
    harness: Harness,
    conversationId: ConversationId,
  ): Promise<void>;
  show(conversationId: ConversationId): Promise<void>;
  tellHeld(conversationId: ConversationId): void;
  dispose(): void;
  read(
    harness: Harness,
    jobId: string,
  ): Promise<Readonly<ScriptJobRecord> | undefined>;
  listOf(
    harness: Harness,
    conversationId: ConversationId,
  ): Promise<Readonly<ScriptJobRecord>[]>;
  sweep(harness: Harness): Promise<void>;
}

interface Attached {
  handOff(): void;
  wake(): void;
}

type Decision =
  | { kind: "wait" }
  | { kind: "inline"; result: ToolExecutionResult; ignoredYield: boolean }
  | { kind: "detached"; handOff: ScriptJobHandOff };

type Captured =
  | { kind: "output"; text: string; console: boolean }
  | { kind: "notify"; text: string }
  | { kind: "yield" };

interface Capture extends ScriptRunHooks {
  begin(): Promise<void>;
  flush(): Promise<void>;
  conflicts(): readonly string[];
  charsShown(result: string, handOff: ScriptJobHandOff): number;
}

function textOfResult(result: JsonValue | null): string {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return "";
  }
  const { output } = result;
  if (!Array.isArray(output)) {
    return "";
  }
  return output
    .flatMap((block) =>
      typeof block === "object" &&
      block !== null &&
      !Array.isArray(block) &&
      block.type === "text" &&
      typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("");
}

const RESULT_HEAD =
  /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/u;
const TEXT_HEAD = /^==> text \d+\/\d+ <==\n/u;

function headOf(result: string): string {
  return RESULT_HEAD.exec(result)?.[0] ?? "";
}

function endOfShown(result: string, shown: readonly Captured[]): number {
  let at = headOf(result).length;
  if (at === 0) {
    return 0;
  }
  for (const event of shown) {
    if (event.kind !== "output" || event.console) {
      continue;
    }
    const head = TEXT_HEAD.exec(result.slice(at, at + 40))?.[0] ?? "";
    if (!result.startsWith(event.text, at + head.length)) {
      break;
    }
    at += head.length + event.text.length;
    if (!event.text.endsWith("\n") && result[at] === "\n") {
      at += 1;
    }
  }
  return at;
}

const STORE_CALL =
  /(?<![\w$.])store\(\s*(?:"([^"\\\n]+)"|'([^'\\\n]+)'|`([^`\\$\n]+)`)\s*,(?!\s*undefined\s*\))/gu;

export function storedKeysIn(code: string): string[] {
  const keys = new Set<string>();
  for (const [, double, single, template] of code.matchAll(STORE_CALL)) {
    keys.add(double ?? single ?? template ?? "");
  }
  return [...keys];
}

export function notStoredYetText(
  key: string,
  job: { id: string; description: string | null },
): string {
  return `${JSON.stringify(key)} is not stored yet: the script ${job.id}${job.description === null ? "" : ` (${job.description})`} that stores it is still running. What a script stores can be loaded once it has ended, and bb tells you when a background script ends. Until then do work that does not need it, or end your turn.`;
}

export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const NOTICE_PREFIX = "[bb background script";

function nameOf(job: { id: string; description: string | null }): string {
  return `${NOTICE_PREFIX} ${job.id}${job.description === null ? "" : `: ${job.description}`}]`;
}

function unposted(job: Readonly<ScriptJobRecord>): string {
  const kept = job.notices.filter((notice) => notice.seq > job.progressPosted);
  const missing = job.noticeCount - job.progressPosted - kept.length;
  return [
    ...(missing > 0 ? [`- (${missing} earlier ones are not kept)`] : []),
    ...kept.map((notice) => `- ${notice.text}`),
  ].join("\n");
}

const ENDED_AS: Record<Exclude<ScriptJobStatus, "running">, string> = {
  succeeded: "Finished",
  failed: "Failed",
  timed_out: "Timed out",
  stopped: "Was stopped",
  lost: "Was lost",
};

function newInResult(job: Readonly<ScriptJobRecord>): string {
  const result = textOfResult(job.result);
  const head = headOf(result);
  const shown = Math.max(0, job.shownChars - head.length);
  const rest = result.slice(head.length + shown);
  const all = `jobs_output({ id: "${job.id}" })`;
  const left = rest.length - NOTICE_RESULT_CHARS;
  const body =
    left <= 0
      ? rest
      : `${rest.slice(0, NOTICE_HEAD_CHARS)}\n\n[${left} characters are left out here. All of it: ${all}]\n\n${rest.slice(NOTICE_HEAD_CHARS - NOTICE_RESULT_CHARS)}`;
  return shown === 0
    ? `${head}${body}`
    : `${head}[What it printed before it went to the background, which you were given then, is not repeated. All of it: ${all}]\n${body === "" ? "(nothing more)" : body}`;
}

export function endedNotice(job: Readonly<ScriptJobRecord>): string {
  const status = job.status === "running" ? "lost" : job.status;
  const said = unposted(job);
  return [
    `${nameOf(job)} ${ENDED_AS[status]} after ${elapsedText((job.endedAt ?? job.startedAt) - job.startedAt)}.`,
    ...(said === "" ? [] : [`Before that it said (notify):\n${said}`]),
    newInResult(job),
  ].join("\n\n");
}

export function progressNotice(
  job: Readonly<ScriptJobRecord>,
  now: number,
): string {
  return `${nameOf(job)} Still running after ${elapsedText(now - job.startedAt)}. It said (notify):\n${unposted(job)}`;
}

export function conflictNote(keys: readonly string[]): string {
  return `\n\nNote: ${keys.length === 1 ? "the stored key" : "the stored keys"} ${keys.map((key) => JSON.stringify(key)).join(", ")} ${keys.length === 1 ? "was" : "were"} also changed by another script while this one ran. What this script stored under ${keys.length === 1 ? "it" : "them"} replaced that; every other key both scripts stored is kept.`;
}

function summaryOf(job: Readonly<ScriptJobRecord>): JobSummary {
  return {
    id: job.id,
    description: job.description,
    status: job.status,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    outputBytes: job.output.bytes,
    lastNotice: job.notices.at(-1)?.text ?? null,
  };
}

export interface HandOffCall {
  id: number;
  name: string;
  args: string;
  status: "ok" | "error" | "background";
  durationMs?: number;
  error?: string;
}

function lineOf(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

function rendered(event: Captured): string {
  switch (event.kind) {
    case "output":
      return lineOf(event.text);
    case "notify":
      return lineOf(`[notify] ${event.text}`);
    case "yield":
      return "";
  }
}

function capturedOf(item: CodemodeOutputItem): Captured {
  return item.type === "text"
    ? { kind: "output", text: item.text, console: item.console === true }
    : { kind: "output", text: `[image: ${item.mimeType}]`, console: false };
}

export function handOffCalls(
  slots: readonly {
    callId: string;
    parentCallId: string;
    name: string;
    status: string;
    arguments?: unknown;
    summary?: { isError: boolean; durationMs?: number; error?: string };
  }[],
  callId: string,
): HandOffCall[] {
  const prefix = `${callId}/c`;
  return slots.flatMap((slot): HandOffCall[] => {
    const id = Number(slot.callId.slice(prefix.length));
    if (
      slot.parentCallId !== callId ||
      !slot.callId.startsWith(prefix) ||
      !Number.isInteger(id)
    ) {
      return [];
    }
    const args = JSON.stringify(slot.arguments ?? {});
    const base = {
      id,
      name: slot.name,
      args:
        args.length > ARGS_PREVIEW_CHARS
          ? `${args.slice(0, ARGS_PREVIEW_CHARS - 3)}...`
          : args,
    };
    if (slot.status !== "done") {
      return [{ ...base, status: "background" }];
    }
    return [
      {
        ...base,
        status: slot.summary?.isError === true ? "error" : "ok",
        ...(slot.summary?.durationMs === undefined
          ? {}
          : { durationMs: slot.summary.durationMs }),
        ...(slot.summary?.error === undefined
          ? {}
          : { error: slot.summary.error }),
      },
    ];
  });
}

export function handOffResult(
  job: { id: string; startedAt: number },
  handOff: ScriptJobHandOff,
  page: SpoolPage,
  calls: readonly HandOffCall[],
  stores: readonly string[] = [],
): ToolExecutionResult {
  const seconds = (Math.max(0, handOff.at - job.startedAt) / 1000).toFixed(1);
  const shown = Math.min(page.nextOffset, handOff.outputBytes);
  const left = handOff.outputBytes - shown;
  const output =
    handOff.outputBytes === 0
      ? "(nothing yet)\n"
      : `${lineOf(page.text)}${left > 0 ? `[${left} more bytes of output so far, from offset ${shown}]\n` : ""}`;
  const named = stores
    .slice(0, STORED_KEYS_NAMED)
    .map((key) => JSON.stringify(key));
  const storing =
    named.length === 0
      ? ""
      : ` What it stores (${named.join(", ")}${stores.length > named.length ? ", …" : ""}) can be loaded once it has ended, not before.`;
  return {
    output: [
      {
        type: "text",
        text: `Script still running\nWall time ${seconds} seconds\nOutput so far:\n${output}\nThe script was not stopped: it goes on in the background as job ${job.id}. Do not run it again.${storing}`,
      },
    ],
    details: {
      calls: calls as unknown as JsonValue,
      job: { id: job.id, outputBytes: handOff.outputBytes },
    },
  };
}

export const IGNORED_YIELD_NOTE =
  "\n\nNote: yieldControl() did nothing, because this call asked to wait for the result (yield_after_ms: null).";

function isTerminal(status: ScriptJobStatus): boolean {
  return status !== "running";
}

const scriptJobParameters = obj({
  job: str(),
  code: str(),
  limit: opt(str()),
});

export function createScriptJobs(args: ScriptJobsArgs): ScriptJobs {
  const attached = new Map<string, Attached>();
  const stopping = new Map<string, boolean>();
  const capturing = new Map<string, Capture>();
  const lifetimes = new Map<string, ScriptLifetime>();
  const readers = new Map<string, Set<() => void>>();
  const pumps = new Map<
    ConversationId,
    { at: number; timer: ReturnType<typeof setTimeout> }
  >();
  const pumping = new Map<ConversationId, Promise<void>>();
  const watched = new Set<string>();
  const graceMs = args.timing?.graceMs ?? NOTICE_GRACE_MS;
  const wakeEveryMs = args.timing?.wakeEveryMs ?? PROGRESS_WAKE_EVERY_MS;
  const viewEveryMs = args.timing?.viewEveryMs ?? VIEW_EVERY_MS;
  const shown = new Map<string, string>();
  const showing = new Map<ConversationId, Promise<void>>();
  const viewers = new Map<ConversationId, ReturnType<typeof setInterval>>();
  const waitingFor = new Map<string, Map<string, string>>();
  const heardFrom = new Set<string>();
  const storing = new Map<
    string,
    { conversationId: ConversationId; keys: readonly string[] }
  >();
  let runner: ScriptRunner | undefined;
  let disposed = false;

  function scriptOf(
    conversationId: ConversationId,
    call: { id: string; name: string },
  ): string | undefined {
    const at = call.id.lastIndexOf("/");
    return at === -1 || call.name === SCRIPT_JOB_TOOL_NAME
      ? undefined
      : scriptCallKey(conversationId, call.id.slice(0, at));
  }

  async function viewOf(
    harness: Harness,
    job: Readonly<ScriptJobRecord>,
  ): Promise<JobView> {
    const tailFrom = Math.max(0, job.output.bytes - VIEW_TAIL_BYTES);
    const page = await args.spool.read(job.id, tailFrom, VIEW_TAIL_BYTES);
    const key = scriptCallKey(job.conversationId, job.callId);
    const waiting = heardFrom.has(key)
      ? ([...(waitingFor.get(key)?.values() ?? [])].at(-1) ?? null)
      : job.shownCall;
    const call = isTerminal(job.status) ? null : waiting;
    const result = isTerminal(job.status) ? textOfResult(job.result) : null;
    return {
      id: job.id,
      callId: job.callId,
      description: job.description,
      status: job.status,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      currentCall:
        call === null || call.length <= VIEW_CALL_CHARS
          ? call
          : `${call.slice(0, VIEW_CALL_CHARS - 3)}...`,
      lastNotice: job.notices.at(-1)?.text ?? null,
      outputTail: page.text,
      outputBytes: job.output.bytes,
      result:
        result === null || result.length <= VIEW_RESULT_CHARS
          ? result
          : `${result.slice(0, VIEW_RESULT_CHARS)}\n[${result.length - VIEW_RESULT_CHARS} more characters: jobs_output has all of it]`,
    };
  }

  async function showJobs(conversationId: ConversationId): Promise<void> {
    const views = args.views;
    if (disposed || views === undefined) {
      return;
    }
    const harness = await args.harness(conversationId);
    const jobs = (await listOf(harness, conversationId)).filter(
      (job) => job.attachment === "detached" && job.view !== "closed",
    );
    for (const job of jobs) {
      await capturing.get(job.id)?.flush();
      const view = await viewOf(harness, job);
      const said = JSON.stringify(view);
      if (shown.get(job.id) === said) {
        continue;
      }
      const ended = isTerminal(view.status);
      await views.show(conversationId, view, !ended && job.view === "none");
      if (ended) {
        shown.delete(job.id);
      } else {
        shown.set(job.id, said);
      }
      const next: ScriptJobViewState = ended ? "closed" : "open";
      if (job.view !== next || job.shownCall !== view.currentCall) {
        await harness.commit(async (tx) => {
          const index = await tx.doc(ScriptJobsDoc);
          if (job.id in index.jobs) {
            const stored = await tx.doc(ScriptJobDoc, job.id, lostSeed(job.id));
            stored.view = next;
            stored.shownCall = view.currentCall;
          }
        }, PI_CONTEXT);
      }
    }
    if (!jobs.some((job) => !isTerminal(job.status))) {
      clearInterval(viewers.get(conversationId));
      viewers.delete(conversationId);
    }
  }

  function show(conversationId: ConversationId): Promise<void> {
    const next = (showing.get(conversationId) ?? Promise.resolve())
      .then(() => showJobs(conversationId))
      .catch((error: unknown) => {
        args.log(
          `the background scripts of conversation ${conversationId} were not shown`,
          error,
        );
      });
    showing.set(conversationId, next);
    return next;
  }

  function watchViews(conversationId: ConversationId): void {
    if (disposed || args.views === undefined) {
      return;
    }
    if (!viewers.has(conversationId)) {
      const timer = setInterval(() => {
        void show(conversationId);
      }, viewEveryMs);
      timer.unref();
      viewers.set(conversationId, timer);
    }
    void show(conversationId);
  }

  function wakeReaders(jobId: string): void {
    for (const wake of readers.get(jobId) ?? []) {
      wake();
    }
  }

  function pumpLater(conversationId: ConversationId, delayMs: number): void {
    if (disposed || args.notices === undefined) {
      return;
    }
    const at = Date.now() + delayMs;
    const planned = pumps.get(conversationId);
    if (planned !== undefined) {
      if (planned.at <= at) {
        return;
      }
      clearTimeout(planned.timer);
    }
    const timer = setTimeout(() => {
      pumps.delete(conversationId);
      const next = (pumping.get(conversationId) ?? Promise.resolve())
        .then(() => pump(conversationId))
        .catch((error: unknown) => {
          args.log(
            `the notices of the background scripts of conversation ${conversationId} were not delivered`,
            error,
          );
        });
      pumping.set(conversationId, next);
    }, delayMs);
    timer.unref();
    pumps.set(conversationId, { at, timer });
  }

  async function post(
    harness: Harness,
    conversationId: ConversationId,
    jobId: string,
    posting: ScriptJobPosting,
  ): Promise<void> {
    await args.notices?.deliver(conversationId, posting.key, posting.text);
    await harness.commit(async (tx) => {
      const index = await tx.doc(ScriptJobsDoc);
      if (jobId in index.jobs) {
        const job = await tx.doc(ScriptJobDoc, jobId, lostSeed(jobId));
        if (job.posting?.key === posting.key) {
          job.posting = null;
        }
      }
    }, PI_CONTEXT);
  }

  async function pump(conversationId: ConversationId): Promise<void> {
    if (disposed || args.notices === undefined) {
      return;
    }
    if (await args.notices.held(conversationId)) {
      return;
    }
    const harness = await args.harness(conversationId);
    const jobs = (await listOf(harness, conversationId)).filter(
      (job) => job.attachment === "detached",
    );
    for (const job of jobs) {
      if (job.posting !== null) {
        await post(harness, conversationId, job.id, job.posting);
      }
    }
    for (const job of jobs) {
      if (job.completion !== "owed") {
        continue;
      }
      const posting = await harness.commit(async (tx) => {
        const current = await tx.doc(ScriptJobDoc, job.id, lostSeed(job.id));
        if (current.completion !== "owed") {
          return undefined;
        }
        current.posting = {
          key: `${current.id}:ended`,
          text: endedNotice(current),
        };
        current.completion = "posted";
        current.progressPosted = current.noticeCount;
        return { ...current.posting };
      }, PI_CONTEXT);
      if (posting !== undefined) {
        await post(harness, conversationId, job.id, posting);
      }
    }
    const saying = jobs.filter(
      (job) => job.status === "running" && job.noticeCount > job.progressPosted,
    );
    if (saying.length === 0) {
      return;
    }
    const busy = await args.notices.busy(conversationId);
    const now = Date.now();
    if (!busy) {
      const index = await harness.snapshot(ScriptJobsDoc, PI_CONTEXT);
      const since = now - (index?.wakes[String(conversationId)] ?? 0);
      if (since < wakeEveryMs) {
        pumpLater(conversationId, wakeEveryMs - since);
        return;
      }
    }
    for (const job of saying) {
      const posting = await harness.commit(async (tx) => {
        const index = await tx.doc(ScriptJobsDoc);
        const current = await tx.doc(ScriptJobDoc, job.id, lostSeed(job.id));
        if (
          current.status !== "running" ||
          current.noticeCount <= current.progressPosted
        ) {
          return undefined;
        }
        current.posting = {
          key: `${current.id}:progress:${current.noticeCount}`,
          text: progressNotice(current, now),
        };
        current.progressPosted = current.noticeCount;
        if (!busy) {
          index.wakes[String(conversationId)] = now;
        }
        return { ...current.posting };
      }, PI_CONTEXT);
      if (posting !== undefined) {
        await post(harness, conversationId, job.id, posting);
      }
    }
  }

  function watchEnd(conversationId: ConversationId, taskId: number): void {
    const jobId = scriptJobIdOf(taskId);
    if (watched.has(jobId) || disposed) {
      return;
    }
    watched.add(jobId);
    void (async () => {
      const harness = await args.harness(conversationId);
      await harness.waitForTask(taskId as TaskId, PI_CONTEXT);
    })()
      .catch(() => undefined)
      .finally(() => {
        watched.delete(jobId);
        wakeReaders(jobId);
        pumpLater(conversationId, graceMs);
        void show(conversationId);
      });
  }

  async function listOf(
    harness: Harness,
    conversationId: ConversationId,
  ): Promise<Readonly<ScriptJobRecord>[]> {
    const index = await harness.snapshot(ScriptJobsDoc, PI_CONTEXT);
    const jobs: Readonly<ScriptJobRecord>[] = [];
    for (const [jobId, owner] of Object.entries(index?.jobs ?? {})) {
      if (owner !== conversationId) {
        continue;
      }
      const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
      if (job?.conversationId === conversationId) {
        jobs.push(job);
      }
    }
    return jobs.sort((a, b) => a.startedAt - b.startedAt);
  }

  async function prune(
    harness: Harness,
    conversationId: ConversationId,
  ): Promise<void> {
    const ended = (await listOf(harness, conversationId)).filter(
      (job) =>
        job.attachment === "detached" &&
        isTerminal(job.status) &&
        job.completion !== "owed" &&
        job.posting === null,
    );
    for (const job of ended.slice(
      0,
      Math.max(0, ended.length - ENDED_JOBS_KEPT),
    )) {
      await retire(harness, job.id);
    }
  }

  async function pendingStoreOf(
    jobId: string,
    api: ToolExecutionApi,
    context: Context,
  ): Promise<Record<string, string>> {
    const pending: Record<string, string> = {};
    for (const [other, { conversationId, keys }] of [...storing]) {
      if (
        other === jobId ||
        conversationId !== api.conversationId ||
        keys.length === 0
      ) {
        continue;
      }
      const job = await api.snapshot(ScriptJobDoc, other, context);
      for (const key of keys) {
        pending[key] = notStoredYetText(key, {
          id: other,
          description: job?.description ?? null,
        });
      }
    }
    return pending;
  }

  function capture(
    jobId: string,
    limit: ScriptLimit,
    pendingStore: Readonly<Record<string, string>>,
    api: ToolExecutionApi,
    context: Context,
  ): Capture {
    let seen = 0;
    let skip = 0;
    let bytes = 0;
    let dropped = 0;
    let dead = false;
    let pending: Captured[] = [];
    const first: Captured[] = [];
    let firstChars = 0;
    let conflicts: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let writing: Promise<void> = Promise.resolve();

    async function write(): Promise<void> {
      while (pending.length > 0 && !dead) {
        const batch = pending;
        pending = [];
        const text = batch.map(rendered).join("");
        const wanted = Buffer.byteLength(text);
        const written = await args.spool.append(
          jobId,
          text,
          SPOOL_MAX_BYTES - bytes,
        );
        bytes += written;
        dropped += wanted - written;
        const said = batch.flatMap((event) =>
          event.kind === "notify" ? [{ at: api.now(), text: event.text }] : [],
        );
        const yields = batch.some((event) => event.kind === "yield");
        const detached = await api.commit(async (tx) => {
          const job = await tx.doc(
            ScriptJobDoc,
            jobId,
            missingSeed(jobId, api),
          );
          job.output.events += batch.length;
          job.output.bytes = bytes;
          job.output.dropped = dropped;
          if (said.length > 0) {
            const notices = said.map((notice, index) => ({
              ...notice,
              seq: job.noticeCount + index + 1,
            }));
            job.noticeCount += notices.length;
            job.notices = [...job.notices, ...notices].slice(-NOTICES_KEPT);
          }
          if (yields) {
            job.yieldRequested = true;
          }
          return job.attachment === "detached";
        }, context);
        if (yields) {
          attached.get(jobId)?.wake();
        }
        wakeReaders(jobId);
        if (detached && said.length > 0) {
          pumpLater(api.conversationId, graceMs);
        }
      }
    }

    function flush(): Promise<void> {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      writing = writing.then(write).catch((error: unknown) => {
        if (!dead) {
          dead = true;
          if (context.abortSignal?.aborted !== true) {
            args.log(
              `the output of script job ${jobId} is no longer kept`,
              error,
            );
          }
        }
      });
      return writing;
    }

    function take(event: Captured): void {
      seen += 1;
      if (firstChars <= HAND_OFF_OUTPUT_BYTES) {
        first.push(event);
        firstChars += rendered(event).length;
      }
      if (seen <= skip || dead) {
        return;
      }
      pending.push(event);
      if (event.kind !== "output") {
        void flush();
      } else {
        timer ??= setTimeout(() => {
          timer = undefined;
          void flush();
        }, FLUSH_AFTER_MS);
      }
    }

    return {
      async begin() {
        const job = await api.snapshot(ScriptJobDoc, jobId, context);
        skip = job?.output.events ?? 0;
        bytes = job?.output.bytes ?? 0;
        dropped = job?.output.dropped ?? 0;
        await args.spool.cut(jobId, bytes);
      },
      flush,
      limit,
      pendingStore,
      charsShown: (result, handOff) =>
        handOff.outputBytes > HAND_OFF_OUTPUT_BYTES
          ? 0
          : endOfShown(result, first.slice(0, handOff.events)),
      onDeadline: (deadline) => {
        lifetimes.set(scriptCallKey(api.conversationId, api.callId), {
          limit,
          deadline,
        });
      },
      conflicts: () => conflicts,
      onStore: async (atStart, writes) => {
        const keys = [...Object.keys(writes.set), ...writes.delete];
        if (keys.length === 0) {
          return;
        }
        const stored = await api.snapshot(
          CodemodeStoreDoc,
          api.conversationId,
          context,
        );
        const values: Readonly<Record<string, unknown>> = stored?.values ?? {};
        conflicts = keys.filter((key) => !equal(atStart[key], values[key]));
      },
      onOutput: (item) => {
        take(capturedOf(item));
      },
      onSignal: (name, data) => {
        take(
          name === "notify"
            ? { kind: "notify", text: data.slice(0, NOTICE_MAX_CHARS) }
            : { kind: "yield" },
        );
      },
    };
  }

  const tool = defineTool<typeof scriptJobParameters>({
    name: SCRIPT_JOB_TOOL_NAME,
    description:
      "Runs the script of a background job. Only bb calls it; scripts and the model cannot.",
    parameters: scriptJobParameters,
    callers: ["tools"],
    replay: "safe",
    execute: async (input, api, context) => {
      if (runner === undefined) {
        throw new Error("Scripts cannot run: code mode is not set up");
      }
      const key = scriptCallKey(api.conversationId, api.callId);
      stopping.set(key, stopping.get(key) ?? false);
      const run = runner;
      storing.set(input.job, {
        conversationId: api.conversationId,
        keys: storedKeysIn(input.code),
      });
      let captured: Capture;
      let ran: Awaited<ReturnType<ScriptRunner>>;
      try {
        captured = capture(
          input.job,
          input.limit === "job" ? "job" : "call",
          await api.memo(
            PENDING_STORE_MEMO,
            await pendingStoreOf(input.job, api, context),
            context,
          ),
          api,
          context,
        );
        await captured.begin();
        capturing.set(input.job, captured);
        ran = await scriptRunHooks.run(captured, () =>
          run(input.code, api, context),
        );
      } finally {
        await capturing.get(input.job)?.flush();
        storing.delete(input.job);
        capturing.delete(input.job);
        lifetimes.delete(key);
        waitingFor.delete(key);
        heardFrom.delete(key);
      }
      const conflicts = [...captured.conflicts()];
      const result: ToolExecutionResult =
        conflicts.length === 0 || ran.result.isError === true
          ? ran.result
          : {
              ...ran.result,
              output: [
                ...(ran.result.output ?? []),
                { type: "text", text: conflictNote(conflicts) },
              ],
            };
      const status = await api.commit(async (tx) => {
        const job = await tx.doc(
          ScriptJobDoc,
          input.job,
          missingSeed(input.job, api),
        );
        if (job.status === "running") {
          job.status = ran.timedOut
            ? "timed_out"
            : result.isError === true
              ? "failed"
              : "succeeded";
          job.endedAt = api.now();
          job.result = stored(result);
          job.conflicts = result.isError === true ? [] : conflicts;
          job.shownChars =
            job.handOff === null
              ? 0
              : captured.charsShown(textOfResult(job.result), job.handOff);
          if (job.attachment === "detached") {
            job.completion = "owed";
          }
        }
        return job.status;
      }, context);
      stopping.delete(key);
      wakeReaders(input.job);
      return { output: [{ type: "text", text: status }] };
    },
  }) as ToolRegistration;

  async function retire(harness: Harness, jobId: string): Promise<void> {
    await harness.commit(async (tx) => {
      const index = await tx.doc(ScriptJobsDoc);
      if (jobId in index.jobs) {
        delete index.jobs[jobId];
        await tx.retireDoc(ScriptJobDoc, jobId);
      }
    }, PI_CONTEXT);
    await args.spool.remove(jobId);
  }

  function retireOnceReturned(
    conversationId: ConversationId,
    callerTaskId: TaskId,
    jobId: string,
  ): void {
    void (async () => {
      const harness = await args.harness(conversationId);
      await harness.waitForTask(callerTaskId, PI_CONTEXT);
      await retire(harness, jobId);
    })().catch((error: unknown) => {
      args.log(`the record of script job ${jobId} was not removed`, error);
    });
  }

  async function requestStop(
    conversationId: ConversationId,
    job: ScriptJobSeed,
  ): Promise<void> {
    stopping.set(scriptCallKey(conversationId, job.callId), true);
    const harness = await args.harness(conversationId);
    await harness.commit(async (tx) => {
      (await tx.doc(ScriptJobDoc, job.id, job)).stopRequested = true;
    }, PI_CONTEXT);
    const { tasks } = await harness.inspect(PI_CONTEXT);
    for (const task of tasksOfJob(tasks, job.taskId)) {
      args.stopLeftover(task.record.memos);
    }
    await harness.abortTask(job.taskId as TaskId, PI_CONTEXT);
  }

  return {
    extension: {
      name: "bb.script-jobs",
      tools: [tool],
      tasks: [ScriptJobTask],
      hooks: [
        hook(ToolTask, {
          beforeTool(call, api) {
            if (
              call.name === SCRIPT_JOB_TOOL_NAME &&
              (!call.parent ||
                call.arguments.job !== scriptJobIdOf(call.parent.taskId))
            )
              return { block: "Not the runner of this script job" };
            const script =
              call.parent === undefined
                ? undefined
                : scriptOf(api.conversationId, call);
            if (script !== undefined) {
              heardFrom.add(script);
              const calls = waitingFor.get(script) ?? new Map<string, string>();
              waitingFor.set(script, calls);
              calls.delete(call.id);
              calls.set(
                call.id,
                `${call.name} ${JSON.stringify(call.arguments)}`,
              );
            }
            return undefined;
          },
          afterTool(call, _result, api) {
            const script =
              call.parent === undefined
                ? undefined
                : scriptOf(api.conversationId, call);
            if (script !== undefined) {
              heardFrom.add(script);
              waitingFor.get(script)?.delete(call.id);
            }
            return undefined;
          },
        }),
      ],
    },

    use(next) {
      runner = next;
    },

    async run(script, api, context) {
      const startedAt = await api.memo(STARTED_MEMO, api.now(), context);
      const input: ScriptJobInput = {
        callId: api.callId,
        callerTaskId: api.taskId,
        code: script.code,
        description: script.description,
        startedAt,
        limit: limitOf(script),
      };
      const taskId = await api.createTask(
        ScriptJobTask,
        input,
        { ownership: { kind: "conversation" }, background: true, key: JOB_KEY },
        context,
      );
      const seed = seedOf(taskId, api.conversationId, input);
      const mayYield = script.yieldAfterMs !== null;
      let due = script.yieldAfterMs === 0;
      let woken: () => void = () => undefined;
      attached.set(seed.id, {
        handOff: () => {
          due = true;
          woken();
        },
        wake: () => {
          woken();
        },
      });
      const timer =
        script.yieldAfterMs === null || due
          ? undefined
          : setTimeout(
              () => {
                due = true;
                woken();
              },
              Math.max(0, startedAt + script.yieldAfterMs - api.now()),
            );
      try {
        const ended = api.waitForTask(taskId, context);
        ended.catch(() => undefined);
        for (;;) {
          const wake = new Promise<void>((resolve) => {
            woken = resolve;
          });
          if (due) {
            await capturing.get(seed.id)?.flush();
          }
          const decision = await api.commit(async (tx): Promise<Decision> => {
            const job = await tx.doc(ScriptJobDoc, seed.id, seed);
            if (job.attachment === "detached" && job.handOff !== null) {
              return { kind: "detached", handOff: { ...job.handOff } };
            }
            if (isTerminal(job.status)) {
              job.attachment = "inline";
              return {
                kind: "inline",
                result: copyJson(job.result) as unknown as ToolExecutionResult,
                ignoredYield: job.yieldRequested && !mayYield,
              };
            }
            if (due || (mayYield && job.yieldRequested)) {
              job.attachment = "detached";
              (await tx.doc(ScriptJobsDoc)).jobs[seed.id] = api.conversationId;
              job.handOff = {
                at: api.now(),
                outputBytes: job.output.bytes,
                events: job.output.events,
              };
              job.progressPosted = job.noticeCount;
              return { kind: "detached", handOff: { ...job.handOff } };
            }
            return { kind: "wait" };
          }, context);
          if (decision.kind === "inline") {
            retireOnceReturned(api.conversationId, api.taskId, seed.id);
            return decision.ignoredYield
              ? {
                  ...decision.result,
                  output: [
                    ...(decision.result.output ?? []),
                    { type: "text", text: IGNORED_YIELD_NOTE },
                  ],
                }
              : decision.result;
          }
          if (decision.kind === "detached") {
            watchEnd(api.conversationId, taskId);
            watchViews(api.conversationId);
            void args
              .harness(api.conversationId)
              .then((harness) => prune(harness, api.conversationId))
              .catch((error: unknown) => {
                args.log("the records of ended scripts were not pruned", error);
              });
            const [page, live] = await Promise.all([
              args.spool.read(
                seed.id,
                0,
                Math.min(decision.handOff.outputBytes, HAND_OFF_OUTPUT_BYTES),
              ),
              api.snapshot(LiveDoc, api.conversationId, context),
            ]);
            return handOffResult(
              seed,
              decision.handOff,
              page,
              handOffCalls(live?.nestedTools ?? [], api.callId),
              storedKeysIn(script.code),
            );
          }
          await Promise.race([ended, wake]);
        }
      } catch (error) {
        if (
          context.abortSignal?.aborted === true &&
          args.stopRequested(api.conversationId)
        ) {
          await requestStop(api.conversationId, seed).catch(
            (failure: unknown) => {
              args.log(
                `script job ${seed.id} was not stopped with its turn`,
                failure,
              );
            },
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
        attached.delete(seed.id);
      }
    },

    handOff(jobId) {
      const waiter = attached.get(jobId);
      waiter?.handOff();
      return waiter !== undefined;
    },

    stopRequested: (conversationId, callId) =>
      stopping.get(scriptCallKey(conversationId, callId)),

    lifetimeOf: (conversationId, callId) =>
      lifetimes.get(scriptCallKey(conversationId, callId)),

    read: (harness, jobId) => harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT),

    listOf,

    async list(conversationId) {
      const harness = await args.harness(conversationId);
      return (await listOf(harness, conversationId))
        .filter((job) => job.attachment === "detached")
        .map(summaryOf);
    },

    async output(conversationId, jobId, ask) {
      const harness = await args.harness(conversationId);
      const find = async (): Promise<Readonly<ScriptJobRecord> | undefined> => {
        const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
        return job?.conversationId === conversationId &&
          job.attachment === "detached"
          ? job
          : undefined;
      };
      let job = await find();
      if (job === undefined) {
        return undefined;
      }
      const deadline = Date.now() + ask.waitMs;
      while (
        !isTerminal(job.status) &&
        job.output.bytes <= ask.offset &&
        Date.now() < deadline &&
        ask.signal?.aborted !== true
      ) {
        await capturing.get(jobId)?.flush();
        const waiting = readers.get(jobId) ?? new Set<() => void>();
        readers.set(jobId, waiting);
        let wake: () => void = () => undefined;
        const woken = new Promise<void>((resolve) => {
          wake = resolve;
        });
        waiting.add(wake);
        const timer = setTimeout(wake, Math.max(0, deadline - Date.now()));
        ask.signal?.addEventListener("abort", wake, { once: true });
        try {
          const now = await find();
          if (
            now !== undefined &&
            !isTerminal(now.status) &&
            now.output.bytes <= ask.offset
          ) {
            await woken;
          }
        } finally {
          clearTimeout(timer);
          ask.signal?.removeEventListener("abort", wake);
          waiting.delete(wake);
          if (waiting.size === 0) {
            readers.delete(jobId);
          }
        }
        job = await find();
        if (job === undefined) {
          return undefined;
        }
      }
      await capturing.get(jobId)?.flush();
      if (isTerminal(job.status) && job.completion === "owed") {
        await harness.commit(async (tx) => {
          const current = await tx.doc(ScriptJobDoc, jobId, lostSeed(jobId));
          if (current.completion === "owed") {
            current.completion = "collected";
          }
        }, PI_CONTEXT);
      }
      const record = (await find()) ?? job;
      const page = await args.spool.read(jobId, ask.offset, ask.maxBytes);
      return {
        ...summaryOf(record),
        outputBytes: page.size,
        output: page.text,
        offset: page.offset,
        nextOffset: page.nextOffset,
        more: page.nextOffset < page.size,
        droppedBytes: record.output.dropped,
        result: isTerminal(record.status) ? textOfResult(record.result) : null,
      };
    },

    async stop(conversationId, jobId) {
      const harness = await args.harness(conversationId);
      const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
      if (job?.conversationId !== conversationId) {
        return undefined;
      }
      if (!isTerminal(job.status)) {
        await requestStop(conversationId, job);
        await harness
          .waitForTask(job.taskId as TaskId, PI_CONTEXT)
          .catch(() => undefined);
      }
      const after = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
      wakeReaders(jobId);
      return summaryOf(after ?? job);
    },

    async stopAll(conversationId) {
      const harness = await args.harness(conversationId);
      for (const job of await listOf(harness, conversationId)) {
        if (!isTerminal(job.status)) {
          await requestStop(conversationId, job).catch((error: unknown) => {
            args.log(`script job ${job.id} was not stopped`, error);
          });
        }
      }
    },

    async removeConversation(harness, conversationId) {
      clearTimeout(pumps.get(conversationId)?.timer);
      pumps.delete(conversationId);
      clearInterval(viewers.get(conversationId));
      viewers.delete(conversationId);
      await Promise.all([
        showing.get(conversationId),
        pumping.get(conversationId),
      ]);
      showing.delete(conversationId);
      pumping.delete(conversationId);
      for (const job of await listOf(harness, conversationId)) {
        shown.delete(job.id);
        stopping.delete(scriptCallKey(conversationId, job.callId));
        wakeReaders(job.id);
        await retire(harness, job.id);
      }
      await harness.commit(async (tx) => {
        delete (await tx.doc(ScriptJobsDoc)).wakes[String(conversationId)];
      }, PI_CONTEXT);
    },

    show,

    tellHeld(conversationId) {
      pumpLater(conversationId, graceMs);
    },

    dispose() {
      disposed = true;
      for (const planned of pumps.values()) {
        clearTimeout(planned.timer);
      }
      pumps.clear();
      for (const timer of viewers.values()) {
        clearInterval(timer);
      }
      viewers.clear();
      for (const waiting of readers.values()) {
        for (const wake of waiting) {
          wake();
        }
      }
    },

    async sweep(harness) {
      const index = await harness.snapshot(ScriptJobsDoc, PI_CONTEXT);
      for (const jobId of Object.keys(index?.jobs ?? {})) {
        const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
        if (job === undefined) {
          await retire(harness, jobId);
          continue;
        }
        if (job.attachment === "detached") {
          if (!isTerminal(job.status)) {
            watchEnd(job.conversationId as ConversationId, job.taskId);
          }
          if (job.view !== "closed") {
            watchViews(job.conversationId as ConversationId);
          }
          if (
            job.completion === "owed" ||
            job.posting !== null ||
            job.noticeCount > job.progressPosted
          ) {
            pumpLater(job.conversationId as ConversationId, graceMs);
          }
          continue;
        }
        if (!isTerminal(job.status)) {
          continue;
        }
        const caller = await harness.getTask(
          job.callerTaskId as TaskId,
          PI_CONTEXT,
        );
        if (caller === undefined || caller.state.status === "terminal") {
          await retire(harness, jobId);
        }
      }
    },
  };
}
