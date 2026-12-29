import {
  acquireProjectAttachmentOwnership,
  afterCommit,
  getEnvironment,
  getHost,
  getThread,
  isAppUpdateSendHoldSet,
} from "@bb/db";
import {
  QUEUED_MESSAGE_FAILURE_REASON_MAX_LENGTH,
  projectAttachmentPaths,
  type QueuedMessageWaitingOnKind,
  type Thread,
} from "@bb/domain";
import { sliceUtf16Head } from "@bb/text-utils";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  isCommandTimeoutError,
  runtimeErrorLogFields,
} from "../lib/error-log-fields.js";
import { isMachineWaitingForExecution } from "../machines/lifecycle.js";
import {
  emitPluginMessageCancelled,
  emitPluginMessageQueued,
} from "../plugins/plugin-thread-events.js";
import { toApiError } from "../plugins/service-errors.js";
import { defineItemSweep } from "../system/item-sweep.js";
import { queueChildThreadTurnNotificationBestEffort } from "./child-thread-notifications.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import {
  dispatchEnvironmentAndHost,
  isDispatchRequeuedRecently,
  isPluginDispatchRequeuedRecently,
} from "./dispatch-hooks.js";
import type { MessageDeliveryApi } from "./message-queue.js";
import {
  QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE,
  QUEUED_MESSAGE_CLAIM_LOST_CODE,
} from "./queue-waits.js";
import {
  requestQueuedMessageDispatch,
  requestQueuedMessageDispatchAt,
} from "./queued-message-dispatch.js";
import { ThreadContextClearInProgressError } from "./thread-context-mutation-guard.js";
import {
  getActiveTurnId,
  isActiveTurnMainRunIdle,
  isManualCompactionActive,
} from "./thread-events.js";
import { isParentNotifiableChildThread } from "./thread-parent.js";

type DeliveryDeps = LoggedPendingInteractionWorkSessionDeps;
type Delivery = Parameters<MessageDeliveryApi["send"]>[0];

export function describeDispatchFailure(error: unknown): string {
  const message =
    error instanceof ApiError
      ? error.body.message
      : "The message could not be sent.";
  return message.length <= QUEUED_MESSAGE_FAILURE_REASON_MAX_LENGTH
    ? message
    : `${sliceUtf16Head(message, QUEUED_MESSAGE_FAILURE_REASON_MAX_LENGTH - 1)}…`;
}

function failureKind(
  error: unknown,
): ReturnType<MessageDeliveryApi["explain"]>["kind"] {
  if (error instanceof ThreadContextClearInProgressError)
    return "clearing-context";
  if (isCommandTimeoutError(error)) return "timeout";
  const code = error instanceof ApiError ? error.body.code : null;
  if (code === QUEUED_MESSAGE_CLAIM_LOST_CODE) return "claim-lost";
  if (code === QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE) return "stopped";
  return "failed";
}

function isWaitOver(
  deps: DeliveryDeps,
  thread: Thread,
  wait: QueuedMessageWaitingOnKind,
): boolean {
  switch (wait) {
    case "thread-busy":
      return (
        thread.status === "idle" ||
        thread.status === "pending" ||
        isActiveTurnMainRunIdle(deps, thread)
      );
    case "stopping":
      return thread.status === "idle" || thread.status === "pending";
    case "turn-starting":
      return (
        thread.status === "idle" ||
        (thread.status === "active" &&
          getActiveTurnId(deps, thread.id) !== null)
      );
    case "host-offline": {
      const environment =
        thread.environmentId === null
          ? null
          : getEnvironment(deps.db, thread.environmentId);
      const host =
        environment === null ? null : getHost(deps.db, environment.hostId);
      return (
        host !== null &&
        host.destroyedAt === null &&
        host.phase === "active" &&
        deps.hub.hasDaemonForHost(host.id)
      );
    }
    case "app-update":
      return !isAppUpdateSendHoldSet(deps.db);
    case "provisioning":
      return thread.status !== "pending" && thread.status !== "starting";
    case "interaction":
      return !deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(
        thread.id,
      );
    case "time":
    case "plugin":
    case "superseded":
      return false;
  }
}

async function send(deps: DeliveryDeps, delivery: Delivery) {
  const thread = getThread(deps.db, delivery.threadId);
  if (!thread) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }
  const lead = delivery.claims[0]!.message;
  const { systemNotice, payload } = lead;
  const outcome = await attemptDispatch(deps, {
    thread,
    payload: {
      input: delivery.content,
      mode: delivery.mode,
      ...(systemNotice === null
        ? {
            model: lead.model,
            permissionMode: lead.permissionMode,
            reasoningLevel: lead.reasoningLevel,
            serviceTier: lead.serviceTier,
            ...(delivery.senderThreadId === null
              ? {}
              : { senderThreadId: delivery.senderThreadId }),
          }
        : {}),
      ...(delivery.groups.length > 1 ? { inputGroups: delivery.groups } : {}),
      ...(delivery.sendAt === null ? {} : { sendAt: delivery.sendAt }),
      ...(delivery.compactFirst ? { compactFirst: true } : {}),
    },
    source: {
      kind: "drain",
      claimed: delivery.claims,
      respectManualStopPause: delivery.unlessStopped,
      sendNow: delivery.now,
    },
    queuePayload: payload,
    pluginSubmission: null,
    systemNotice,
    ...(payload.kind === "retry"
      ? {
          retryOf: {
            requestId: payload.retryOfTurnRequestId,
            attempt: payload.attempt,
          },
        }
      : {}),
    origin: lead.origin,
    originPluginId: lead.originPluginId,
    senderUserId: delivery.senderUserId,
    startedOnBehalfOf: delivery.requestedBy,
    trigger: "auto-dispatch",
  });
  return outcome.kind === "dispatched"
    ? { kind: "sent" as const }
    : { kind: "queued" as const, waitingOn: outcome.entry.waitingOn };
}

export function createMessageDelivery(
  deps: DeliveryDeps & {
    plugins: { isPluginExpectedToRun(pluginId: string): boolean };
  },
): MessageDeliveryApi {
  return {
    send: (delivery) => send(deps, delivery),
    explain(thrown) {
      const error = toApiError(thrown);
      return {
        kind: failureKind(error),
        message: describeDispatchFailure(error),
        detail: JSON.stringify(runtimeErrorLogFields(deps.config, error)),
      };
    },
    isOver(threadId, wait) {
      const thread = getThread(deps.db, threadId);
      return thread !== null && isWaitOver(deps, thread, wait);
    },
    isCompacting(threadId) {
      const thread = getThread(deps.db, threadId);
      return thread !== null && isManualCompactionActive(deps, thread);
    },
    offlineHost(threadId) {
      const { host } = dispatchEnvironmentAndHost(
        deps,
        getThread(deps.db, threadId)?.environmentId ?? null,
      );
      return host !== null && !deps.hub.hasDaemonForHost(host.id)
        ? host.name
        : null;
    },
    readyHosts: () =>
      deps.hub
        .listConnectedHostIds()
        .filter((hostId) => !isMachineWaitingForExecution(deps, hostId)),
    heldRecently: (threadId, pluginId) =>
      pluginId === undefined
        ? isDispatchRequeuedRecently(threadId)
        : isPluginDispatchRequeuedRecently(threadId, pluginId),
    willRun: (pluginId) => deps.plugins.isPluginExpectedToRun(pluginId),
    keepAttachments: (threadId, content) =>
      deps.db.transaction((tx) =>
        acquireProjectAttachmentOwnership(
          tx,
          threadId,
          projectAttachmentPaths(content),
        ),
      ),
    changed: (threadId, { queued = [], cancelled = [] } = {}) =>
      afterCommit(deps.db, () => {
        queued.forEach(emitPluginMessageQueued);
        cancelled.forEach(emitPluginMessageCancelled);
        deps.hub.notifyThread(threadId, ["queue-changed"]);
      }),
    gaveUp(threadId) {
      const thread = getThread(deps.db, threadId);
      if (thread === null || !isParentNotifiableChildThread(thread, "failed"))
        return;
      void queueChildThreadTurnNotificationBestEffort(deps, {
        childThread: thread,
        parentThreadId: thread.parentThreadId,
        turnStatus: "failed",
        turnId: null,
        failureContext: "could not send a queued message after retrying",
      });
    },
    wake: (wake, at) =>
      afterCommit(deps.db, () => {
        if (at === undefined) requestQueuedMessageDispatch(deps, wake);
        else requestQueuedMessageDispatchAt(deps, wake, at);
      }),
    sweep: ({ name, now, list, key, each }) =>
      defineItemSweep({
        name,
        concurrency: 1,
        list,
        key,
        process: each,
      }).run(deps, now),
  };
}
