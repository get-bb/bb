import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { CodemodeOutputItem } from "@earendil-works/pi-codemode";
import {
  defineDoc,
  defineDocFamily,
  defineTask,
  defineTool,
  LiveDoc,
  NestedCallDoc,
  ToolTask,
  type ConversationId,
  type Extension,
  type Harness,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { PI_CONTEXT } from "./harness.js";
import type { ScriptSpool, SpoolPage } from "./script-spool.js";

export const SCRIPT_JOB_TASK_NAME = "bb.script-job";
export const SCRIPT_JOB_TOOL_NAME = "pi.codemode.bb_script_job";

const JOB_KEY = "job";
const SCRIPT_KEY = "script";
const STARTED_MEMO = "bb.scriptJob.startedAt";
const INDEX_CHECKPOINT_EVERY = 64;
const FLUSH_AFTER_MS = 100;
const NOTICES_KEPT = 20;
const ARGS_PREVIEW_CHARS = 200;

export const YIELD_AFTER_MS = 30_000;
export const YIELD_AFTER_MAX_MS = 10 * 60_000;
export const SPOOL_MAX_BYTES = 1024 * 1024;
export const HAND_OFF_OUTPUT_BYTES = 8 * 1024;
export const NOTICE_MAX_CHARS = 1024;

export interface ScriptRunHooks {
  onOutput(item: CodemodeOutputItem): void;
  onSignal(name: "notify" | "yield", data: string): void;
}

export const scriptRunHooks = new AsyncLocalStorage<ScriptRunHooks>();

export type ScriptJobStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "stopped"
  | "lost";

export type ScriptJobAttachment = "attached" | "inline" | "detached";

export type ScriptJobSeed = {
  id: string;
  conversationId: number;
  callId: string;
  callerTaskId: number;
  taskId: number;
  description: string | null;
  startedAt: number;
};

export type ScriptJobHandOff = { at: number; outputBytes: number };

export type ScriptJobNotice = { at: number; text: string };

export type ScriptJobRecord = ScriptJobSeed & {
  attachment: ScriptJobAttachment;
  status: ScriptJobStatus;
  endedAt: number | null;
  result: JsonValue | null;
  stopRequested: boolean;
  output: { events: number; bytes: number; dropped: number };
  yieldRequested: boolean;
  handOff: ScriptJobHandOff | null;
  notices: ScriptJobNotice[];
  noticeCount: number;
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
    notices: [],
    noticeCount: 0,
  };
}

export const ScriptJobDoc = defineDocFamily<ScriptJobRecord, ScriptJobSeed>({
  kind: "bb.script-job",
  version: 2,
  scope: "session",
  family: true,
  initial: (seed) => ({ ...seed, ...fresh() }),
  migrate: (value) => ({ ...fresh(), ...value }) as ScriptJobRecord,
  checkpointWhen: () => true,
});

export const ScriptJobsDoc = defineDoc<{ jobs: Record<string, number> }>({
  kind: "bb.script-jobs",
  version: 1,
  scope: "session",
  initial: () => ({ jobs: {} }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) =>
    deltasSinceBase >= INDEX_CHECKPOINT_EVERY,
});

interface ScriptJobInput {
  callId: string;
  callerTaskId: number;
  code: string;
  description: string | null;
  startedAt: number;
}

type ScriptJobCheckpoint =
  | { phase: "start" }
  | { phase: "settle"; script: number };

interface ScriptJobOutcome {
  status: ScriptJobStatus;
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
                arguments: { job: seed.id, code: task.input.code },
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

export type ScriptRunner = (
  code: string,
  api: ToolExecutionApi,
  context: Context,
) => Promise<ToolExecutionResult>;

export interface ScriptJobsArgs {
  spool: ScriptSpool;
  harness(conversationId: ConversationId): Promise<Harness>;
  stopRequested(conversationId: ConversationId): boolean;
  log(message: string, detail?: unknown): void;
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
  stopRequested(callId: string): boolean | undefined;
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
  | { kind: "output"; text: string }
  | { kind: "notify"; text: string }
  | { kind: "yield" };

interface Capture extends ScriptRunHooks {
  begin(): Promise<void>;
  flush(): Promise<void>;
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
    ? { kind: "output", text: item.text }
    : { kind: "output", text: `[image: ${item.mimeType}]` };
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
): ToolExecutionResult {
  const seconds = (Math.max(0, handOff.at - job.startedAt) / 1000).toFixed(1);
  const shown = Math.min(page.nextOffset, handOff.outputBytes);
  const left = handOff.outputBytes - shown;
  const output =
    handOff.outputBytes === 0
      ? "(nothing yet)\n"
      : `${lineOf(page.text)}${left > 0 ? `[${left} more bytes of output so far, from offset ${shown}]\n` : ""}`;
  return {
    output: [
      {
        type: "text",
        text: `Script still running\nWall time ${seconds} seconds\nOutput so far:\n${output}\nThe script was not stopped: it goes on in the background as job ${job.id}. Do not run it again.`,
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

const scriptJobParameters = obj({ job: str(), code: str() });

export function createScriptJobs(args: ScriptJobsArgs): ScriptJobs {
  const attached = new Map<string, Attached>();
  const stopping = new Map<string, boolean>();
  const capturing = new Map<string, Capture>();
  let runner: ScriptRunner | undefined;

  function capture(
    jobId: string,
    api: ToolExecutionApi,
    context: Context,
  ): Capture {
    let seen = 0;
    let skip = 0;
    let bytes = 0;
    let dropped = 0;
    let dead = false;
    let pending: Captured[] = [];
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
        const notices = batch.flatMap((event) =>
          event.kind === "notify" ? [{ at: api.now(), text: event.text }] : [],
        );
        const yields = batch.some((event) => event.kind === "yield");
        await api.commit(async (tx) => {
          const job = await tx.doc(
            ScriptJobDoc,
            jobId,
            missingSeed(jobId, api),
          );
          job.output.events += batch.length;
          job.output.bytes = bytes;
          job.output.dropped = dropped;
          if (notices.length > 0) {
            job.noticeCount += notices.length;
            job.notices = [...job.notices, ...notices].slice(-NOTICES_KEPT);
          }
          if (yields) {
            job.yieldRequested = true;
          }
        }, context);
        if (yields) {
          attached.get(jobId)?.wake();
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
      stopping.set(api.callId, stopping.get(api.callId) ?? false);
      const run = runner;
      const captured = capture(input.job, api, context);
      await captured.begin();
      capturing.set(input.job, captured);
      let result: ToolExecutionResult;
      try {
        result = await scriptRunHooks.run(captured, () =>
          run(input.code, api, context),
        );
      } finally {
        await captured.flush();
        capturing.delete(input.job);
      }
      const status = await api.commit(async (tx) => {
        const job = await tx.doc(
          ScriptJobDoc,
          input.job,
          missingSeed(input.job, api),
        );
        if (job.status === "running") {
          job.status = result.isError === true ? "failed" : "succeeded";
          job.endedAt = api.now();
          job.result = stored(result);
        }
        return job.status;
      }, context);
      stopping.delete(api.callId);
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
    stopping.set(job.callId, true);
    const harness = await args.harness(conversationId);
    await harness.commit(async (tx) => {
      (await tx.doc(ScriptJobDoc, job.id, job)).stopRequested = true;
    }, PI_CONTEXT);
    await harness.abortTask(job.taskId as TaskId, PI_CONTEXT);
  }

  return {
    extension: {
      name: "bb.script-jobs",
      tools: [tool],
      tasks: [ScriptJobTask],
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
              job.handOff = { at: api.now(), outputBytes: job.output.bytes };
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

    stopRequested: (callId) => stopping.get(callId),

    read: (harness, jobId) => harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT),

    async listOf(harness, conversationId) {
      const index = await harness.snapshot(ScriptJobsDoc, PI_CONTEXT);
      const jobs: Readonly<ScriptJobRecord>[] = [];
      for (const [jobId, owner] of Object.entries(index?.jobs ?? {})) {
        if (owner !== conversationId) {
          continue;
        }
        const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
        if (job !== undefined) {
          jobs.push(job);
        }
      }
      return jobs;
    },

    async sweep(harness) {
      const index = await harness.snapshot(ScriptJobsDoc, PI_CONTEXT);
      for (const jobId of Object.keys(index?.jobs ?? {})) {
        const job = await harness.snapshot(ScriptJobDoc, jobId, PI_CONTEXT);
        if (job === undefined) {
          await retire(harness, jobId);
          continue;
        }
        if (job.attachment === "detached" || !isTerminal(job.status)) {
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
