import type { ChildThreadOutcome, ThreadEventTurnStatus } from "@bb/domain";
import { getThread, listActiveBackgroundTaskCountsByThreadIds } from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { resolveExistingThreadExecutionPlanSync } from "./thread-execution-plan.js";
import { queuedExecution, queueOf, queueReady } from "./message-queue.js";
import { queueParentSystemMessage } from "./parent-system-messages.js";
import {
  getLastThreadErrorMessage,
  getTurnFinalOutput,
} from "./thread-data.js";

export interface ChildThreadNotificationSource {
  id: string;
  projectId: string;
  title: string | null;
}

interface QueueChildThreadTurnNotificationArgs {
  childThread: ChildThreadNotificationSource;
  parentThreadId: string;
  turnStatus: ThreadEventTurnStatus;
  turnId: string | null;
  failureContext?: string;
  interruption?: ChildThreadOutcome["interruption"];
}

interface QueueChildThreadNeedsAttentionNotificationArgs {
  blockerSummary: string | null;
  childThread: ChildThreadNotificationSource;
  parentThreadId: string;
}

function getChildThreadCompletionOutput(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): string | null {
  if (args.turnStatus !== "completed" || args.turnId === null) {
    return null;
  }
  return getTurnFinalOutput(deps.db, {
    threadId: args.childThread.id,
    turnId: args.turnId,
  });
}

function getChildThreadFailureReason(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): string | null {
  if (args.turnStatus !== "failed" || args.failureContext !== undefined) {
    return null;
  }
  return getLastThreadErrorMessage(deps.db, args.childThread.id);
}

function getChildThreadActiveWorkflowCount(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): number {
  const [activity] = listActiveBackgroundTaskCountsByThreadIds(deps.db, {
    threadIds: [args.childThread.id],
  });
  return activity?.activeWorkflowCount ?? 0;
}

function childThreadTurnNotificationLogMessage(
  turnStatus: ThreadEventTurnStatus,
): string {
  switch (turnStatus) {
    case "completed":
      return "Failed to queue parent completed-thread notification";
    case "failed":
      return "Failed to queue parent failed-thread notification";
    case "interrupted":
      return "Failed to queue parent interrupted-thread notification";
    default: {
      const exhaustiveCheck: never = turnStatus;
      return exhaustiveCheck;
    }
  }
}

const nameOf = ({
  id,
  projectId,
  title,
}: ChildThreadNotificationSource): ChildThreadNotificationSource => ({
  id,
  projectId,
  title,
});

/** The Threads plugin writes the message. While it is off, a parent is not told. */
export function queueChildThreadTurnNotificationBatchItem(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): void {
  const queue = queueOf(deps.db);
  const parentThread = getThread(deps.db, args.parentThreadId);
  if (
    !queue ||
    !parentThread ||
    parentThread.archivedAt !== null ||
    parentThread.deletedAt !== null
  ) {
    return;
  }
  const failureReason = getChildThreadFailureReason(deps, args);
  const { resolvedExecution } = resolveExistingThreadExecutionPlanSync(deps, {
    executionSource: "client/turn/requested",
    input: {},
    threadId: parentThread.id,
  });
  queue.childEnded({
    parentThreadId: parentThread.id,
    execution: queuedExecution(resolvedExecution),
    ending: {
      activeWorkflowCount: getChildThreadActiveWorkflowCount(deps, args),
      childThread: nameOf(args.childThread),
      terminalOutput: getChildThreadCompletionOutput(deps, args),
      turnStatus: args.turnStatus,
      ...(args.failureContext ? { failureContext: args.failureContext } : {}),
      ...(failureReason === null ? {} : { failureReason }),
      ...(args.interruption ? { interruption: args.interruption } : {}),
    },
  });
}

export async function queueChildThreadTurnNotificationBestEffort(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): Promise<void> {
  try {
    await queueReady(deps.db);
    queueChildThreadTurnNotificationBatchItem(deps, args);
  } catch (error) {
    deps.logger.error(
      {
        childThreadId: args.childThread.id,
        parentThreadId: args.parentThreadId,
        turnStatus: args.turnStatus,
        err: error,
      },
      childThreadTurnNotificationLogMessage(args.turnStatus),
    );
  }
}

export async function queueChildThreadNeedsAttentionNotificationBestEffort(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadNeedsAttentionNotificationArgs,
): Promise<void> {
  try {
    await queueReady(deps.db);
    const notice = queueOf(deps.db)?.childBlocked({
      childThread: nameOf(args.childThread),
      summary: args.blockerSummary,
    });
    if (!notice) return;
    await queueParentSystemMessage(deps, {
      input: notice.content,
      parentThreadId: args.parentThreadId,
      systemMessageKind: notice.notice.kind,
      systemMessageSubject: notice.notice.subject,
    });
  } catch (error) {
    deps.logger.error(
      {
        childThreadId: args.childThread.id,
        parentThreadId: args.parentThreadId,
        err: error,
      },
      "Failed to queue parent needs-attention notification",
    );
  }
}
