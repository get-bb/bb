import type { Client, People, Threads } from "@get-bb/plugin";
import {
  HttpError,
  Refusal,
  type ServerContext,
  type ThreadSettledEvent,
} from "@get-bb/plugin/server";
import { z } from "zod";
import {
  closeAutomationRun,
  disableAutomationsForTargetThread,
  getAutomation,
  listRunningAutomationRuns,
  listRunningAutomationRunsByThread,
  setAutomationEnabled,
  setAutomationRunThread,
  type AutomationRow,
  type AutomationRunRow,
  type Db,
} from "./data.js";
import { publishAutomationChange, type Changes } from "./realtime.js";
import {
  executeStoredScript,
  mapScriptResultToRun,
  type ScriptRunScope,
} from "./script-runner.js";
import type { AutomationExecution } from "./schemas.js";
import type {
  ProjectLookup,
  ScriptWorkingDirectoryResolver,
} from "./working-directory.js";

type RunFailureHandler = (error: unknown) => void;
export type AgentThreads = Pick<
  Client<typeof Threads>,
  "spawn" | "get" | "send"
>;
export type AgentRunApi = Changes & {
  logger: ServerContext["log"];
  actAs?: Client<typeof People>["actAs"];
};
export type ReconcileApi = AgentRunApi & {
  pluginId: string;
  threads: {
    get(threadId: string): Promise<unknown>;
    queue: {
      list(options: {
        threadId: string;
      }): Promise<{ originPluginId: string | null }[]>;
    };
  };
};
export type ScriptRunApi = AgentRunApi & {
  projects: ProjectLookup;
  server: { loopbackBaseUrl: string; dataDir: string };
};

const sdkThreadSchema = z
  .object({
    id: z.string(),
    archivedAt: z.number().nullable(),
    deletedAt: z.number().nullable(),
    status: z.enum([
      "pending",
      "idle",
      "active",
      "starting",
      "stopping",
      "error",
    ]),
  })
  .passthrough();
type SdkThread = z.infer<typeof sdkThreadSchema>;

function isThreadGoneError(error: unknown): boolean {
  return error instanceof HttpError && error.status === 404;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProjectGoneError(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.status === 404 &&
    (error.code === "project_not_found" || error.code === "project_unavailable")
  );
}

function isNoLongerAllowed(automation: AutomationRow, error: unknown): boolean {
  return (
    automation.userId !== null &&
    (error instanceof Refusal ||
      (error instanceof HttpError && error.status === 403))
  );
}

function threadsOf(
  bb: Pick<AgentRunApi, "actAs">,
  args: Pick<AgentRunArgs, "automation" | "threads">,
): AgentThreads {
  const { threads } = args;
  const { userId } = args.automation;
  if (userId === null) return threads;
  const act = <T>(run: () => Promise<T>): Promise<T> => {
    if (bb.actAs === undefined)
      throw new Error("Nobody can be found to run this automation for");
    return bb.actAs(userId, run);
  };
  return {
    get: (...input) => act(() => threads.get(...input)),
    send: (...input) => act(() => threads.send(...input)),
    spawn: (...input) => act(() => threads.spawn(...input)),
  } as AgentThreads;
}

function renderAutomationDueMessage(args: {
  automationId: string;
  prompt: string;
}): string {
  return `[bb automation due:${args.automationId}]\n\n${args.prompt}`;
}

function unusableThreadReason(thread: SdkThread): string | null {
  if (thread.deletedAt !== null) return "was deleted";
  if (thread.archivedAt !== null) return "was archived";
  switch (thread.status) {
    case "idle":
    case "active":
    case "error":
      return null;
    case "pending":
    case "starting":
    case "stopping":
      return `is ${thread.status}`;
  }
}

export type TargetThreadRead =
  | { kind: "read"; thread: SdkThread }
  | { kind: "failed"; error: unknown };

export async function readTargetThread(
  bb: Pick<AgentRunApi, "actAs">,
  args: Pick<AgentRunArgs, "automation" | "threads">,
): Promise<TargetThreadRead | null> {
  const { targetThreadId } = args.automation;
  if (targetThreadId === null) return null;
  try {
    return {
      kind: "read",
      thread: sdkThreadSchema.parse(
        await threadsOf(bb, args).get(targetThreadId),
      ),
    };
  } catch (error) {
    return { kind: "failed", error };
  }
}

interface AgentRunArgs {
  threads: AgentThreads;
  target: TargetThreadRead | null;
  automation: AutomationRow;
  run: AutomationRunRow;
  execution: Extract<AutomationExecution, { mode: "agent" }>;
  onFailure: RunFailureHandler;
}

export async function executeAgentRun(
  bb: AgentRunApi,
  db: Db,
  run: AgentRunArgs,
): Promise<void> {
  const args = { ...run, threads: threadsOf(bb, run) };
  try {
    if (args.automation.targetThreadId !== null) {
      if (args.target === null) {
        throw new Error(
          `Target thread ${args.automation.targetThreadId} was not read`,
        );
      }
      await reuseTargetThreadForRun(bb, db, {
        ...args,
        target: args.target,
        targetThreadId: args.automation.targetThreadId,
      });
      return;
    }
    const thread = sdkThreadSchema.parse(
      (
        await args.threads.spawn({
          projectId: args.automation.projectId,
          environment: args.execution.environment,
          prompt: renderAutomationDueMessage({
            automationId: args.automation.id,
            prompt: args.execution.prompt,
          }),
          title: args.automation.name,
          providerId: args.execution.providerId,
          model: args.execution.model,
          reasoningLevel: args.execution.reasoningLevel,
          ...(args.execution.serviceTier === undefined
            ? {}
            : { serviceTier: args.execution.serviceTier }),
          permissionMode: args.execution.permissionMode,
        })
      ).initial,
    );
    setAutomationRunThread(db, { runId: args.run.id, threadId: thread.id });
  } catch (error) {
    settleDispatchFailure(bb, db, args, error);
  } finally {
    publishAutomationChange(bb, args.automation.projectId, [
      "automations-changed",
      "automation-runs-changed",
    ]);
  }
}

function settleDispatchFailure(
  bb: Pick<AgentRunApi, "logger">,
  db: Db,
  args: AgentRunArgs,
  error: unknown,
): void {
  const message = errorMessage(error);
  if (isProjectGoneError(error) || isNoLongerAllowed(args.automation, error)) {
    setAutomationEnabled(db, {
      projectId: args.automation.projectId,
      automationId: args.automation.id,
      enabled: false,
      nextRunAt: null,
      lastError: message,
    });
    closeAutomationRun(db, {
      runId: args.run.id,
      status: "failed",
      error: message,
      now: Date.now(),
    });
  } else {
    args.onFailure(error);
  }
  bb.logger.error(
    `Failed to dispatch automation ${args.automation.id}: ${message}`,
  );
}

async function reuseTargetThreadForRun(
  bb: AgentRunApi,
  db: Db,
  args: AgentRunArgs & { target: TargetThreadRead; targetThreadId: string },
): Promise<void> {
  if (args.target.kind === "failed") {
    if (!isThreadGoneError(args.target.error)) throw args.target.error;
    closeRunForUnusableTargetThread(bb, db, {
      ...args,
      reason: "no longer exists",
    });
    return;
  }

  const unusableReason = unusableThreadReason(args.target.thread);
  if (unusableReason !== null) {
    closeRunForUnusableTargetThread(bb, db, {
      ...args,
      reason: unusableReason,
    });
    return;
  }

  setAutomationRunThread(db, {
    runId: args.run.id,
    threadId: args.targetThreadId,
  });
  await args.threads.send(
    args.targetThreadId,
    renderAutomationDueMessage({
      automationId: args.automation.id,
      prompt: args.execution.prompt,
    }),
    { mode: "steer-if-active", permissionMode: args.execution.permissionMode },
  );
}

function closeRunForUnusableTargetThread(
  bb: Pick<AgentRunApi, "logger">,
  db: Db,
  args: AgentRunArgs & { targetThreadId: string; reason: string },
): void {
  const now = Date.now();
  const error = `Target thread ${args.targetThreadId} ${args.reason}`;
  disableAutomationsForTargetThread(db, {
    threadId: args.targetThreadId,
    error,
    now,
  });
  closeAutomationRun(db, {
    runId: args.run.id,
    status: "failed",
    error,
    now,
  });
  bb.logger.error(`Automation ${args.automation.id} paused: ${error}`);
}

interface ScriptRunArgs {
  pluginDataDir: string;
  automation: AutomationRow;
  run: AutomationRunRow;
  execution: Extract<AutomationExecution, { mode: "script" }>;
  onFailure: RunFailureHandler;
  resolveWorkingDirectory: ScriptWorkingDirectoryResolver;
  scriptRuns: ScriptRunScope;
}

export function executeScriptRun(
  bb: ScriptRunApi,
  db: Db,
  args: ScriptRunArgs,
): Promise<void> {
  return args.scriptRuns.track(runScript(bb, db, args));
}

async function runScript(
  bb: ScriptRunApi,
  db: Db,
  args: ScriptRunArgs,
): Promise<void> {
  try {
    const scriptFile = args.execution.scriptFile;
    if (scriptFile === undefined) {
      closeAutomationRun(db, {
        runId: args.run.id,
        status: "failed",
        error: "Script automation is missing a stored script file",
        now: Date.now(),
      });
      return;
    }
    const workingDir = await args.resolveWorkingDirectory(
      args.automation.projectId,
      args.execution.workingDirectory,
    );
    if (workingDir === null) {
      throw new Error(
        `Project ${args.automation.projectId} has no source on the bb server host`,
      );
    }
    const result = await executeStoredScript({
      pluginDataDir: args.pluginDataDir,
      automationId: args.automation.id,
      runId: args.run.id,
      projectId: args.automation.projectId,
      scriptFile,
      interpreter: args.execution.interpreter,
      timeoutMs: args.execution.timeoutMs,
      env: args.execution.env,
      serverUrl: bb.server.loopbackBaseUrl,
      serverDataDir: bb.server.dataDir,
      workingDir,
      signal: args.scriptRuns.signal,
    });
    const mapped = mapScriptResultToRun(result);
    closeAutomationRun(db, {
      runId: args.run.id,
      status: mapped.status,
      skipReason: mapped.skipReason,
      output: mapped.output,
      exitCode: mapped.exitCode,
      error: mapped.error,
      now: Date.now(),
    });
  } catch (error) {
    args.onFailure(error);
    bb.logger.error(
      `Failed to run script for automation ${args.automation.id}: ${errorMessage(error)}`,
    );
  } finally {
    publishAutomationChange(bb, args.automation.projectId, [
      "automations-changed",
      "automation-runs-changed",
    ]);
  }
}

function settledRunOutcome(
  pluginId: string,
  event: ThreadSettledEvent,
): ReconcileOutcome | null {
  const threadId = event.thread.id;
  switch (event.outcome) {
    case "completed":
      return { status: "succeeded" };
    case "failed":
      return { status: "failed", error: event.error ?? "Turn failed" };
    case "cancelled":
      return event.entry.originPluginId === pluginId
        ? {
            status: "skipped",
            skipReason: "cancelled: its message was deleted before it ran",
          }
        : null;
    case "archived":
      return {
        status: "skipped",
        skipReason: `interrupted: thread ${threadId} was archived`,
      };
    case "deleted":
      return {
        status: "skipped",
        skipReason: `interrupted: thread ${threadId} was deleted`,
      };
  }
}

export function settleAutomationRunsForThread(
  bb: Changes & { pluginId: string },
  db: Db,
  event: ThreadSettledEvent,
): string[] {
  if (event.outcome === "deleted") {
    disableAutomationsForDeletedThreadEvent(bb, db, event.thread.id);
  }
  const outcome = settledRunOutcome(bb.pluginId, event);
  if (outcome === null) return [];
  const threadId = event.thread.id;
  const runs = listRunningAutomationRunsByThread(db, threadId);
  const now = Date.now();
  const changedProjects = new Set<string>();
  const settledRunIds: string[] = [];
  for (const run of runs) {
    const closed = closeAutomationRun(db, {
      runId: run.id,
      ...outcome,
      threadId,
      now,
    });
    if (!closed) continue;
    settledRunIds.push(run.id);
    const automation = getAutomation(db, closed.automationId);
    if (automation) changedProjects.add(automation.projectId);
  }
  for (const projectId of changedProjects) {
    publishAutomationChange(bb, projectId, [
      "automations-changed",
      "automation-runs-changed",
    ]);
  }
  return settledRunIds;
}

type ReconcileOutcome =
  | { status: "succeeded" }
  | { status: "failed"; error: string }
  | { status: "skipped"; skipReason: string };

export async function reconcileRunningAutomationRuns(
  bb: ReconcileApi,
  db: Db,
  runIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const changedProjects = new Set<string>();
  const unchecked = new Set<string>();
  for (const run of listRunningAutomationRuns(db)) {
    if (!runIds.has(run.id)) continue;
    const outcome = await reconcileOutcome(bb, run);
    if (outcome === "unchecked") {
      unchecked.add(run.id);
      continue;
    }
    if (outcome === null) continue;
    const closed = closeAutomationRun(db, {
      runId: run.id,
      ...outcome,
      now: Date.now(),
    });
    if (!closed) continue;
    const automation = getAutomation(db, closed.automationId);
    if (automation) changedProjects.add(automation.projectId);
    bb.logger.info(
      `Automation run ${run.id} settled as ${outcome.status} on startup: ${
        outcome.status === "succeeded"
          ? "its thread is idle"
          : outcome.status === "failed"
            ? outcome.error
            : outcome.skipReason
      }`,
    );
  }
  for (const projectId of changedProjects) {
    publishAutomationChange(bb, projectId, [
      "automations-changed",
      "automation-runs-changed",
    ]);
  }
  return unchecked;
}

async function reconcileOutcome(
  bb: ReconcileApi,
  run: AutomationRunRow,
): Promise<ReconcileOutcome | "unchecked" | null> {
  if (run.runMode === "script") {
    return {
      status: "skipped",
      skipReason:
        "interrupted: the server restarted while the script was running",
    };
  }
  if (run.threadId === null) {
    return {
      status: "skipped",
      skipReason:
        "interrupted: the server restarted before a thread was attached",
    };
  }
  let thread: SdkThread;
  try {
    thread = sdkThreadSchema.parse(await bb.threads.get(run.threadId));
  } catch (error) {
    if (isThreadGoneError(error)) {
      return {
        status: "skipped",
        skipReason: `interrupted: thread ${run.threadId} no longer exists`,
      };
    }
    bb.logger.warn(
      `Could not check thread ${run.threadId} for running automation run ${run.id}; checking again on the next sweep: ${errorMessage(error)}`,
    );
    return "unchecked";
  }
  if (thread.deletedAt !== null || thread.archivedAt !== null) {
    return {
      status: "skipped",
      skipReason: `interrupted: thread ${run.threadId} was ${
        thread.deletedAt !== null ? "deleted" : "archived"
      }`,
    };
  }
  if (
    thread.status === "starting" ||
    thread.status === "active" ||
    thread.status === "stopping"
  ) {
    return null;
  }

  const threadId = run.threadId;
  try {
    const queued = await bb.threads.queue.list({ threadId });
    if (
      queued.some(
        (entry) =>
          thread.status === "pending" || entry.originPluginId === bb.pluginId,
      )
    ) {
      return null;
    }
  } catch (error) {
    bb.logger.warn(
      `Could not list queued messages of thread ${threadId} for running automation run ${run.id}; checking again on the next sweep: ${errorMessage(error)}`,
    );
    return "unchecked";
  }
  switch (thread.status) {
    case "idle":
      return { status: "succeeded" };
    case "error":
      return {
        status: "failed",
        error: "Turn failed while the automations plugin was not running",
      };
    case "pending":
      return {
        status: "skipped",
        skipReason: `cancelled: thread ${threadId} has no message left to run`,
      };
  }
}

export function disableAutomationsForDeletedThreadEvent(
  bb: Changes,
  db: Db,
  threadId: string,
): void {
  const disabled = disableAutomationsForTargetThread(db, {
    threadId,
    error: `Target thread ${threadId} was deleted`,
    now: Date.now(),
  });
  for (const automation of disabled) {
    publishAutomationChange(bb, automation.projectId, "automations-changed");
  }
}
