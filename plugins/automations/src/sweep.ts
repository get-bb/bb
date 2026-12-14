import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  claimAutomationScheduledRun,
  closeAutomationRun,
  listAutomationRuns,
  listDueAutomations,
  parseAutomationExecution,
  parseAutomationTrigger,
  type AutomationRow,
  type AutomationRunRow,
  type Db,
} from "./data.js";
import {
  readRetryHandoff,
  RETRY_DECISION_WAIT_MS,
  type RetryHandoff,
  type GetRetryDecisions,
  type FindRetryDecision,
  type RetryHandoffApi,
} from "./retry-handoff.js";
import { publishAutomationChange } from "./realtime.js";
import type { ScriptRunScope } from "./script-runner.js";
import { computeNextScheduledTime } from "./schedule-helpers.js";
import {
  errorMessage,
  executeAgentRun,
  readTargetThread,
  executeScriptRun,
  type AgentRunApi,
  type AgentThreads,
  type ScriptRunApi,
} from "./run.js";
import {
  createScriptWorkingDirectoryResolver,
  type ScriptWorkingDirectoryResolver,
} from "./working-directory.js";

const DUE_AUTOMATION_BATCH_SIZE = 100;
export const SWEEP_INTERVAL_MS = 10_000;

const hostListSchema = z.array(
  z.object({ status: z.enum(["connected", "disconnected"]) }).passthrough(),
);
type SweepApi = AgentRunApi &
  ScriptRunApi &
  RetryHandoffApi & {
    sdk: { hosts: { list(): Promise<unknown> } };
  };

function buildScheduleFailureHandler(
  db: Db,
  args: {
    run: AutomationRunRow;
  },
): (error: unknown) => void {
  return (error) => {
    closeAutomationRun(db, {
      runId: args.run.id,
      status: "failed",
      error: errorMessage(error),
      now: Date.now(),
    });
  };
}

async function readFailedRunHandoff(
  bb: RetryHandoffApi & Pick<BbPluginApi, "log">,
  db: Db,
  args: {
    automation: AutomationRow;
    now: number;
    getRetryDecisions?: GetRetryDecisions;
    fallback: FindRetryDecision;
  },
): Promise<RetryHandoff> {
  const [latestRun] = listAutomationRuns(db, {
    automationId: args.automation.id,
    limit: 1,
  });
  if (
    latestRun === undefined ||
    latestRun.status !== "failed" ||
    latestRun.trigger !== "schedule" ||
    latestRun.threadId === null ||
    latestRun.finishedAt === null
  ) {
    return { kind: "re-run" };
  }
  let handoff: RetryHandoff;
  try {
    handoff = await readRetryHandoff(bb, {
      threadId: latestRun.threadId,
      failedAt: latestRun.finishedAt,
      getRetryDecisions: args.getRetryDecisions,
      fallback: args.fallback,
      now: args.now,
    });
  } catch (error) {
    bb.log.warn(
      `Could not read the retry state of failed automation run ${latestRun.id} in thread ${latestRun.threadId}: ${errorMessage(error)}`,
    );
    handoff =
      args.now - latestRun.finishedAt < RETRY_DECISION_WAIT_MS
        ? { kind: "wait" }
        : { kind: "re-run" };
  }
  return handoff.kind === "stand-down"
    ? {
        kind: "stand-down",
        reason: `failed run ${latestRun.id} is not re-run: ${handoff.reason}`,
      }
    : handoff;
}

async function processDueAutomation(
  bb: SweepApi,
  db: Db,
  args: {
    threads: AgentThreads;
    pluginDataDir: string;
    automation: AutomationRow;
    now: number;
    agentHostsAvailable: boolean;
    resolveWorkingDirectory: ScriptWorkingDirectoryResolver;
    scriptRuns: ScriptRunScope;
    signal: AbortSignal;
    getRetryDecisions?: GetRetryDecisions;
    fallback: FindRetryDecision;
  },
): Promise<void> {
  if (args.automation.nextRunAt === null) return;
  const expectedNextRunAt = args.automation.nextRunAt;
  let newNextRunAt: number | null;
  let execution;
  try {
    const trigger = parseAutomationTrigger(args.automation.triggerConfig);
    execution = parseAutomationExecution(args.automation.execution);
    newNextRunAt =
      trigger.triggerType === "once"
        ? null
        : computeNextScheduledTime({
            cron: trigger.cron,
            now: args.now,
            timezone: trigger.timezone,
          });
  } catch (error) {
    bb.log.error(
      `Skipping due automation ${args.automation.id} with invalid stored configuration: ${errorMessage(error)}`,
    );
    return;
  }

  if (execution.mode === "agent" && !args.agentHostsAvailable) {
    return;
  }

  const handoff: RetryHandoff =
    execution.mode === "agent"
      ? await readFailedRunHandoff(bb, db, {
          getRetryDecisions: args.getRetryDecisions,
          fallback: args.fallback,
          automation: args.automation,
          now: args.now,
        })
      : { kind: "re-run" };
  if (handoff.kind === "wait") return;
  const target =
    execution.mode === "agent" && handoff.kind === "re-run"
      ? await readTargetThread(args.threads, args.automation)
      : null;
  if (args.signal.aborted) return;
  const claim = claimAutomationScheduledRun(db, {
    automationId: args.automation.id,
    expectedNextRunAt,
    newNextRunAt,
    now: args.now,
    skipReason: handoff.kind === "stand-down" ? handoff.reason : null,
  });
  if (!claim.advanced) return;
  publishAutomationChange(bb, args.automation.projectId, [
    "automations-changed",
    "automation-runs-changed",
  ]);
  if (claim.run.status === "skipped") return;
  const onFailure = buildScheduleFailureHandler(db, {
    run: claim.run,
  });
  if (execution.mode === "agent") {
    await executeAgentRun(bb, db, {
      threads: args.threads,
      target,
      automation: args.automation,
      run: claim.run,
      execution,
      onFailure,
    });
  } else {
    void executeScriptRun(bb, db, {
      pluginDataDir: args.pluginDataDir,
      automation: args.automation,
      run: claim.run,
      execution,
      onFailure,
      resolveWorkingDirectory: args.resolveWorkingDirectory,
      scriptRuns: args.scriptRuns,
    }).catch((error: unknown) => {
      bb.log.error(
        `Detached script automation ${args.automation.id} failed unexpectedly: ${errorMessage(error)}`,
      );
    });
  }
}

async function hasConnectedHost(
  bb: Pick<BbPluginApi, "log"> & {
    sdk: { hosts: { list(): Promise<unknown> } };
  },
): Promise<boolean> {
  try {
    return hostListSchema
      .parse(await bb.sdk.hosts.list())
      .some((host) => host.status === "connected");
  } catch (error) {
    bb.log.warn(
      `Failed to list hosts for automation sweep: ${errorMessage(error)}`,
    );
    return false;
  }
}

export async function sweepDueAutomations(
  bb: SweepApi,
  db: Db,
  args: {
    threads: AgentThreads;
    pluginDataDir: string;
    serverHostId: string | null;
    scriptRuns: ScriptRunScope;
    signal: AbortSignal;
    getRetryDecisions?: GetRetryDecisions;
    fallback: FindRetryDecision;
    now?: number;
  },
): Promise<void> {
  const now = args.now ?? Date.now();
  const due = listDueAutomations(db, { now, limit: DUE_AUTOMATION_BATCH_SIZE });
  if (due.length === 0) return;
  const agentHostsAvailable = await hasConnectedHost(bb);
  const resolveWorkingDirectory = createScriptWorkingDirectoryResolver({
    sdk: bb.sdk,
    pluginDataDir: args.pluginDataDir,
    serverHostId: args.serverHostId,
  });
  for (const automation of due) {
    if (args.signal.aborted) return;
    try {
      await processDueAutomation(bb, db, {
        threads: args.threads,
        getRetryDecisions: args.getRetryDecisions,
        fallback: args.fallback,
        pluginDataDir: args.pluginDataDir,
        automation,
        now,
        agentHostsAvailable,
        resolveWorkingDirectory,
        scriptRuns: args.scriptRuns,
        signal: args.signal,
      });
    } catch (error) {
      bb.log.error(
        `Failed to process due automation ${automation.id}: ${errorMessage(error)}`,
      );
    }
  }
}
