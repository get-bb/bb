import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import {
  defineDoc,
  defineDocFamily,
  defineTask,
  defineTool,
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

export const SCRIPT_JOB_TASK_NAME = "bb.script-job";
export const SCRIPT_JOB_TOOL_NAME = "pi.codemode.bb_script_job";

const JOB_KEY = "job";
const SCRIPT_KEY = "script";
const STARTED_MEMO = "bb.scriptJob.startedAt";
const INDEX_CHECKPOINT_EVERY = 64;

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

export type ScriptJobRecord = ScriptJobSeed & {
  attachment: ScriptJobAttachment;
  status: ScriptJobStatus;
  endedAt: number | null;
  result: JsonValue | null;
  stopRequested: boolean;
};

export const ScriptJobDoc = defineDocFamily<ScriptJobRecord, ScriptJobSeed>({
  kind: "bb.script-job",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => ({
    ...seed,
    attachment: "attached",
    status: "running",
    endedAt: null,
    result: null,
    stopRequested: false,
  }),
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
}

export type ScriptRunner = (
  code: string,
  api: ToolExecutionApi,
  context: Context,
) => Promise<ToolExecutionResult>;

export interface ScriptJobsArgs {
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
}

type Decision =
  | { kind: "wait" }
  | { kind: "inline"; result: ToolExecutionResult }
  | { kind: "detached" };

function isTerminal(status: ScriptJobStatus): boolean {
  return status !== "running";
}

export function detachedText(job: {
  id: string;
  description: string | null;
}): string {
  return `Still running in the background as job ${job.id}${job.description === null ? "" : ` (${job.description})`}.`;
}

const scriptJobParameters = obj({ job: str(), code: str() });

export function createScriptJobs(args: ScriptJobsArgs): ScriptJobs {
  const attached = new Map<string, Attached>();
  const stopping = new Map<string, boolean>();
  let runner: ScriptRunner | undefined;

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
      const result = await runner(input.code, api, context);
      const status = await api.commit(async (tx) => {
        const job = await tx.doc(ScriptJobDoc, input.job, {
          id: input.job,
          conversationId: api.conversationId,
          callId: api.callId,
          callerTaskId: api.taskId,
          taskId: api.taskId,
          description: null,
          startedAt: api.now(),
        });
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
      let wantsHandOff = false;
      let wake: () => void = () => undefined;
      const handedOff = new Promise<void>((resolve) => {
        wake = resolve;
      });
      attached.set(seed.id, {
        handOff: () => {
          wantsHandOff = true;
          wake();
        },
      });
      try {
        const ended = api.waitForTask(taskId, context);
        ended.catch(() => undefined);
        for (;;) {
          const decision = await api.commit(async (tx): Promise<Decision> => {
            const job = await tx.doc(ScriptJobDoc, seed.id, seed);
            if (job.attachment === "detached") {
              return { kind: "detached" };
            }
            if (isTerminal(job.status)) {
              job.attachment = "inline";
              return {
                kind: "inline",
                result: copyJson(job.result) as unknown as ToolExecutionResult,
              };
            }
            if (wantsHandOff) {
              job.attachment = "detached";
              return { kind: "detached" };
            }
            return { kind: "wait" };
          }, context);
          if (decision.kind === "inline") {
            retireOnceReturned(api.conversationId, api.taskId, seed.id);
            return decision.result;
          }
          if (decision.kind === "detached") {
            return { output: [{ type: "text", text: detachedText(seed) }] };
          }
          await Promise.race([ended, handedOff]);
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
