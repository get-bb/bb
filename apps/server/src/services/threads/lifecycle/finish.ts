import {
  getLatestThreadStopAim,
  getThread,
  hasThreadStartTurnRequest,
  type DbQueryConnection,
} from "@bb/db";
import { clientTurnRequestIdSchema } from "@bb/domain";
import type { ThreadStopAim } from "@bb/host-daemon-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../../types.js";
import {
  pruneThreadEventHistoryBestEffort,
  resetActiveThreadEventPruningState,
} from "../../system/event-pruning.js";
import { abortPluginToolCallsForThreads } from "../../plugins/plugin-tool-calls.js";
import {
  emitPluginMessageQueued,
  emitPluginThreadStatusEntered,
  emitPluginTurnFailed,
} from "../../plugins/plugin-thread-events.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  startLiveHostCommand,
} from "../../hosts/live-command.js";
import { queueChildThreadTurnNotificationBestEffort } from "../child-thread-notifications.js";
import { tellSenderMessageWasRejected } from "../sent-message-rejected-notice.js";
import { isParentNotifiableChildThread } from "../thread-parent.js";
import { requestQueuedMessageDispatch } from "../queued-message-dispatch.js";
import { clearThreadProvisionSchedule } from "../thread-startup-store.js";
import {
  buildThreadStopCommand,
  dispatchArchivedThreadProviderArchiveCommand,
  dispatchThreadRenameCommand,
} from "../thread-commands.js";
import { buildThreadStatusChangeMetadata } from "../thread-runtime-display.js";
import { runReleasedTurnFollowUps } from "../turn-end-follow-ups.js";
import {
  isServerPlacedProvider,
  stopServerPlacedThread,
} from "../server-placed-thread.js";
import type { ThreadLifecycleEffect, ThreadLifecycleInput } from "./machine.js";
import {
  environmentForThread,
  pendingInteractionStopReason,
  runThreadLifecycleTransaction,
  type ThreadLifecycleOutcome,
} from "./run.js";

type FinishDeps = LoggedPendingInteractionWorkSessionDeps;

export interface FinishThreadLifecycleOptions {
  skip?: ReadonlySet<ThreadLifecycleEffect["kind"]>;
}

const LIFECYCLE_EFFECT_WAITS: Record<ThreadLifecycleEffect["kind"], boolean> = {
  "abort-plugin-tool-calls": false,
  "announce-queued": false,
  "append-interruption": false,
  "append-request-rejected": false,
  "append-system-error": false,
  "append-turn-interrupted": false,
  "archive-provider-session": true,
  "clear-provision-schedule": false,
  "drain-queue": true,
  "end-pending-interactions": false,
  "notify-parent": true,
  "prune-idle": false,
  "record-empty-fork-session": false,
  "redeliver-steer": true,
  "return-to-queue": false,
  "send-stop": true,
  "settle-background-tasks": false,
  "sync-title": true,
  "tell-sender": true,
  "turn-ended": true,
};

export function lifecycleEffectWaits(effect: ThreadLifecycleEffect): boolean {
  return LIFECYCLE_EFFECT_WAITS[effect.kind];
}

const WAITING_LIFECYCLE_EFFECT_KINDS: ReadonlySet<
  ThreadLifecycleEffect["kind"]
> = new Set(
  (
    Object.keys(LIFECYCLE_EFFECT_WAITS) as ThreadLifecycleEffect["kind"][]
  ).filter((kind) => LIFECYCLE_EFFECT_WAITS[kind]),
);

export async function finishThreadLifecycleDuringIntake(
  deps: FinishDeps,
  outcome: ThreadLifecycleOutcome,
): Promise<ThreadLifecycleOutcome | null> {
  await finishThreadLifecycle(deps, outcome, {
    skip: WAITING_LIFECYCLE_EFFECT_KINDS,
  });
  const effects = outcome.effects.filter(lifecycleEffectWaits);
  return effects.length === 0
    ? null
    : { ...outcome, effects, statusChanged: false };
}

export function dispatchSettledArchivedThreadProviderArchiveCommand(
  deps: FinishDeps,
  args: { threadId: string },
): boolean {
  const thread = getThread(deps.db, args.threadId);
  if (!thread || thread.status === "active" || thread.status === "stopping") {
    return false;
  }
  if (hasThreadStartTurnRequest(deps.db, thread.id)) {
    return false;
  }
  return dispatchArchivedThreadProviderArchiveCommand(deps, {
    threadId: thread.id,
  });
}

export function threadStopAim(
  db: DbQueryConnection,
  threadId: string,
): ThreadStopAim | null {
  const thread = getThread(db, threadId);
  if (
    thread === null ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null
  ) {
    return null;
  }
  const aim = getLatestThreadStopAim(db, { threadId });
  if (aim === null) {
    return null;
  }
  return {
    turnId: aim.turnId,
    requestIds: clientTurnRequestIdSchema.array().parse(aim.requestIds),
  };
}

export function sendThreadStopCommand(
  deps: FinishDeps,
  args: { environment: { hostId: string; id: string }; threadId: string },
): void {
  startLiveHostCommand(deps, {
    command: buildThreadStopCommand({
      aimedAt: threadStopAim(deps.db, args.threadId),
      environmentId: args.environment.id,
      hostId: args.environment.hostId,
      intent: "interrupt",
      threadId: args.threadId,
    }),
    hostId: args.environment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: args.threadId },
        "Live thread stop command failed",
      );
    },
  });
}

async function runEffect(
  deps: FinishDeps,
  outcome: ThreadLifecycleOutcome,
  effect: ThreadLifecycleEffect,
): Promise<void> {
  const { threadId } = outcome;
  switch (effect.kind) {
    case "abort-plugin-tool-calls":
      abortPluginToolCallsForThreads([threadId], effect.reason);
      return;
    case "announce-queued":
      for (const message of effect.messages) emitPluginMessageQueued(message);
      return;
    case "archive-provider-session":
      dispatchSettledArchivedThreadProviderArchiveCommand(deps, { threadId });
      return;
    case "clear-provision-schedule":
      clearThreadProvisionSchedule(threadId);
      return;
    case "drain-queue":
      requestQueuedMessageDispatch(deps, { kind: effect.wake, threadId });
      return;
    case "end-pending-interactions":
      deps.pendingInteractions.interruptPendingInteractionsForThreadIds({
        threadIds: [threadId],
        reason: pendingInteractionStopReason(effect.reason),
      });
      return;
    case "notify-parent": {
      const thread = getThread(deps.db, threadId);
      if (
        thread === null ||
        !isParentNotifiableChildThread(thread, effect.notice.turnStatus)
      ) {
        return;
      }
      const { notice } = effect;
      await queueChildThreadTurnNotificationBestEffort(deps, {
        childThread: thread,
        parentThreadId: thread.parentThreadId,
        turnStatus: notice.turnStatus,
        turnId: notice.turnId,
        ...(notice.turnStatus === "failed" && notice.failureContext !== null
          ? { failureContext: notice.failureContext }
          : {}),
        ...(notice.turnStatus === "interrupted"
          ? {
              interruption: {
                reason: notice.interruption.reason,
                ...(notice.interruption.cause !== null
                  ? { cause: notice.interruption.cause }
                  : {}),
              },
            }
          : {}),
      });
      return;
    }
    case "prune-idle":
      pruneThreadEventHistoryBestEffort(deps, { mode: "idle", threadId });
      return;
    case "send-stop": {
      const thread = getThread(deps.db, threadId);
      const environment =
        thread === null ? null : environmentForThread(deps.db, thread);
      if (
        thread !== null &&
        environment === null &&
        isServerPlacedProvider(deps, thread.providerId)
      ) {
        await stopServerPlacedThread(deps, thread);
        return;
      }
      if (environment === null) {
        await runThreadLifecycle(deps, threadId, {
          type: "stop.answered",
          answer: { kind: "gone" },
          now: Date.now(),
        });
        return;
      }
      sendThreadStopCommand(deps, { environment, threadId });
      return;
    }
    case "sync-title": {
      const thread = getThread(deps.db, threadId);
      const environment =
        thread === null ? null : environmentForThread(deps.db, thread);
      if (thread?.title == null || environment === null) return;
      dispatchThreadRenameCommand(deps, {
        environment,
        providerId: thread.providerId,
        threadId,
        title: thread.title,
      });
      return;
    }
    case "tell-sender": {
      const { thread } = outcome;
      const parentIsTold =
        thread !== null &&
        outcome.effects.some((other) => other.kind === "notify-parent") &&
        isParentNotifiableChildThread(thread, "failed");
      await tellSenderMessageWasRejected(deps, {
        alreadyToldThreadId: parentIsTold ? thread.parentThreadId : null,
        reason: effect.reason,
        requestId: effect.requestId,
        threadId,
      });
      return;
    }
    case "turn-ended":
      if (effect.disposition === "released") {
        await runReleasedTurnFollowUps(deps, {
          status: effect.status,
          threadId,
          turnId: effect.turnId,
        });
      }
      return;
    default:
      return;
  }
}

export function announceThreadStatusChange(
  deps: Pick<FinishDeps, "db" | "hub" | "providerRegistry">,
  thread: NonNullable<ReturnType<typeof getThread>>,
): void {
  resetActiveThreadEventPruningState(thread.id);
  deps.hub.notifyThread(
    thread.id,
    ["status-changed"],
    buildThreadStatusChangeMetadata(deps, thread),
  );
  emitPluginThreadStatusEntered(thread);
  if (thread.status === "error") {
    emitPluginTurnFailed(thread.id);
  }
}

export async function finishThreadLifecycle(
  deps: FinishDeps,
  outcome: ThreadLifecycleOutcome,
  options: FinishThreadLifecycleOptions = {},
): Promise<void> {
  const thread = outcome.thread;
  if (outcome.statusChanged && thread !== null) {
    announceThreadStatusChange(deps, thread);
  }
  for (const effect of outcome.effects) {
    if (options.skip?.has(effect.kind)) continue;
    try {
      await runEffect(deps, outcome, effect);
    } catch (error) {
      deps.logger.error(
        { err: error, effect: effect.kind, threadId: outcome.threadId },
        "Thread lifecycle effect failed",
      );
    }
  }
}

export function finishThreadLifecycleInBackground(
  deps: FinishDeps,
  outcome: ThreadLifecycleOutcome,
): void {
  void finishThreadLifecycle(deps, outcome).catch((error) => {
    deps.logger.error(
      { err: error, threadId: outcome.threadId },
      "Thread lifecycle follow-up failed",
    );
  });
}

export async function runThreadLifecycle(
  deps: FinishDeps,
  threadId: string,
  input: ThreadLifecycleInput,
  options: FinishThreadLifecycleOptions = {},
): Promise<ThreadLifecycleOutcome> {
  const outcome = runThreadLifecycleTransaction(deps, threadId, input);
  await finishThreadLifecycle(deps, outcome, options);
  return outcome;
}
