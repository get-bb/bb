import {
  operationComplete,
  operationInProgress,
} from "../../services/lib/operation-response.js";
import { refreshProviderRetirement } from "../../services/environments/environment-engine.js";
import { refreshThreadOwnedRetirement } from "../../services/threads/thread-environment-providers.js";
import {
  deleteQueuedThreadMessage,
  getEnvironment,
  getQueuedThreadMessage,
  getThread,
  listActiveVisiblePinnedThreadRootsWithPendingInteractionState,
  pinMemberThread,
  pinThread,
  reorderMemberPinnedThread,
  reorderPinnedThread,
  reorderQueuedThreadMessage,
  setMemberThreadState,
  setQueuedThreadMessageGroupBoundary,
  unarchiveThread,
  unpinThread,
  updateQueuedThreadMessage,
  updateThread,
  type ReorderPinnedThreadResult,
  type ReorderQueuedThreadMessageResult,
  type SetQueuedThreadMessageGroupBoundaryResult,
} from "@bb/db";
import {
  IDEMPOTENCY_KEY_HEADER,
  publicApiRoutes,
  typedRoutes,
  type SendMessageResponse,
  type ThreadListResponse,
  type ThreadOpenFile,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import {
  getRelativeHostPathSegments,
  normalizeHostPath,
  type ThreadQueuedMessage,
} from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  getCaller,
  memberOf,
  requireQueuedMessageAuthor,
  viewDeps,
  type CallerReader,
} from "../../services/access/access-check.js";
import { toOwnThreadResponse } from "../../services/threads/own-thread-response.js";
import {
  emitPluginMessageCancelled,
  emitPluginMessageQueued,
  emitPluginThreadUnarchived,
} from "../../services/plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "../../services/threads/thread-queued-messages.js";
import { retryFailedTurn } from "../../services/threads/turn-retry.js";
import { regenerateThreadTitle } from "../../services/threads/title-generation.js";
import {
  requireConnectedHostSession,
  requirePublicThread,
} from "../../services/lib/entity-lookup.js";
import { resolvePromptAttachmentReferences } from "../../services/projects/attachments.js";
import {
  compactThreadContext,
  threadTargetHostId,
} from "../../services/threads/dispatch-attempt.js";
import {
  createQueuedMessageForThread,
  holdQueuedMessageForEdit,
  releaseQueuedMessageEditHold,
  requestEditReleasedQueuedMessageDispatch,
  resolveQueuedMessageExecutionChange,
  sendQueuedMessageNow,
} from "../../services/threads/queued-messages.js";
import { requestQueuedMessageDispatch } from "../../services/threads/queued-message-dispatch.js";
import {
  ensureThreadIsNotAwaitingUserInteraction,
  ensureThreadIsWritable,
  ensureThreadQueueIsWritable,
} from "../../services/threads/thread-send.js";
import { acceptThreadSendRequest } from "../../services/threads/thread-send-request.js";
import { isServerPlacedProvider } from "../../services/threads/server-placed-thread.js";
import { editThreadMessage } from "../../services/threads/thread-edit-message.js";
import { clearThreadContextOnRequest } from "../../services/threads/thread-context-clear.js";
import {
  buildExecutionOptions,
  dispatchThreadUnarchiveCommand,
  prepareTurnSubmitCommandPayload,
} from "../../services/threads/thread-commands.js";
import { getLastProviderThreadId } from "../../services/threads/thread-events.js";
import { windowOwner } from "../../services/threads/window-owner.js";
import { stopThreadForCurrentState } from "../../services/threads/thread-lifecycle.js";
import {
  buildThreadStatusChangeMetadata,
  getThreadPromptBannerActivity,
  threadHasGoal,
  toThreadListEntryResponses,
  toThreadResponseFromThread,
} from "../../services/threads/thread-runtime-display.js";
import {
  resolveThreadEnvironmentRestore,
  throwThreadEnvironmentRestoreRefusal,
} from "../../services/threads/thread-environment-restore.js";
import {
  requestThreadEnvironmentRestore,
  scheduleThreadProvisioningAdvance,
} from "../../services/threads/thread-provisioning.js";
import {
  externalBridge,
  requirePersonalSession,
} from "../../services/providers/external-sessions.js";
import { archiveThreadAndChildren } from "../../services/threads/thread-archive.js";
import {
  attributeToVerifiedCaller,
  getRequestSource,
  getRequestUser,
} from "../../request-context.js";
import {
  requireThreadCommandEnvironment,
  requireThreadHostCommandEnvironment,
  resolveThreadHostCommandEnvironment,
} from "../../services/threads/thread-command-environment.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  runLiveHostCommand,
} from "../../services/hosts/live-command.js";

function toQueuedMessageOrderResponse(
  result: ReorderQueuedThreadMessageResult,
): ThreadQueuedMessage[] {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return result.queuedMessages.map(toThreadQueuedMessage);
    case "not_found":
      throw new ApiError(404, "invalid_request", "Queued message not found");
    case "claimed":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    case "stale_neighbor":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order changed",
      );
    case "invalid_neighbor_order":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order is invalid",
      );
    case "invalid_sender":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages from different senders cannot be grouped",
      );
    case "invalid_execution_options":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages with different execution options cannot be grouped",
      );
  }
}

function toQueuedMessageGroupBoundaryResponse(
  result: SetQueuedThreadMessageGroupBoundaryResult,
): ThreadQueuedMessage[] {
  switch (result.kind) {
    case "updated":
    case "unchanged":
      return result.queuedMessages.map(toThreadQueuedMessage);
    case "not_found":
      throw new ApiError(404, "invalid_request", "Queued message not found");
    case "claimed":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    case "stale_neighbor":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order changed",
      );
    case "invalid_sender":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages from different senders cannot be grouped",
      );
    case "invalid_execution_options":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages with different execution options cannot be grouped",
      );
  }
}

function buildActivePinnedThreadRootListResponse(
  deps: AppDeps,
): ThreadListResponse {
  return toThreadListEntryResponses(deps, {
    threads: listActiveVisiblePinnedThreadRootsWithPendingInteractionState(
      deps.db,
    ),
  });
}

function assertPinnedThreadOrderResult(
  result: ReorderPinnedThreadResult,
): void {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return;
    case "not_found":
      throw new ApiError(404, "thread_not_found", "Thread not found");
    case "not_pinned":
      throw new ApiError(409, "invalid_request", "Thread is not pinned");
    case "stale_neighbor":
      throw new ApiError(409, "invalid_request", "Pinned thread order changed");
    case "invalid_neighbor_order":
      throw new ApiError(
        409,
        "invalid_request",
        "Pinned thread order is invalid",
      );
  }
}

/** Transport re-sends arrive within seconds; this only has to outlast them. */
const SEND_REPLAY_WINDOW_MS = 60_000;

export function registerThreadActionRoutes(app: Hono, deps: AppDeps): void {
  const { post, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threads;

  // Runs each `Idempotency-Key` once, so a re-sent request gets the first
  // attempt's result instead of queueing a copy (#8730). A failed send is
  // forgotten at once; a finished one after the replay window.
  const keyedSends = new Map<string, Promise<SendMessageResponse>>();
  post(routes.send, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const attributedPayload = {
      ...payload,
      ...attributeToVerifiedCaller(deps.logger, getRequestSource(context), {
        senderThreadId: payload.senderThreadId,
        originPluginId: payload.originPluginId,
      }),
    };
    const senderUserId = getRequestUser(context);
    const key = context.req.header(IDEMPOTENCY_KEY_HEADER);
    if (key === undefined) {
      return context.json(
        await acceptThreadSendRequest(deps, {
          payload: attributedPayload,
          senderUserId,
          thread,
        }),
      );
    }
    const id = `${thread.id} ${key}`;
    let result = keyedSends.get(id);
    if (result === undefined) {
      result = acceptThreadSendRequest(deps, {
        payload: attributedPayload,
        senderUserId,
        thread,
      });
      keyedSends.set(id, result);
      result.then(
        () => {
          setTimeout(
            () => keyedSends.delete(id),
            SEND_REPLAY_WINDOW_MS,
          ).unref();
        },
        () => keyedSends.delete(id),
      );
    }
    return context.json(await result);
  });

  post(routes.editMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const environment = isServerPlacedProvider(deps, thread.providerId)
      ? null
      : await requireThreadCommandEnvironment(deps, { thread });
    const result = await editThreadMessage(deps, {
      environment,
      payload,
      senderUserId: getRequestUser(context),
      thread,
    });
    return context.json(result);
  });

  post(routes.retry, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadIsWritable(thread);
    const result = await retryFailedTurn(deps, { request: payload, thread });
    return context.json(result);
  });

  post(routes.createQueuedMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const { senderThreadId } = attributeToVerifiedCaller(
      deps.logger,
      getRequestSource(context),
      { senderThreadId: payload.senderThreadId, originPluginId: undefined },
    );
    const queuedMessage = await createQueuedMessageForThread(deps, {
      payload: { ...payload, senderThreadId },
      senderUserId: getRequestUser(context),
      thread,
    });
    return context.json(queuedMessage, 201);
  });

  post(routes.sendQueuedMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    ensureThreadIsNotAwaitingUserInteraction(deps, thread.id);
    const result = await sendQueuedMessageNow(deps, {
      queuedMessageId: context.req.param("queuedMessageId"),
      mode: payload.mode,
      threadId: context.req.param("id"),
    });
    return context.json({ ok: true, ...result });
  });

  patch(routes.reorderQueuedMessage, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    return context.json(
      toQueuedMessageOrderResponse(
        reorderQueuedThreadMessage({
          db: deps.db,
          notifier: deps.hub,
          threadId: thread.id,
          queuedMessageId: context.req.param("queuedMessageId"),
          previousQueuedMessageId: payload.previousQueuedMessageId,
          nextQueuedMessageId: payload.nextQueuedMessageId,
          groupBoundaryQueuedMessageId: payload.groupBoundaryQueuedMessageId,
        }),
      ),
    );
  });

  patch(routes.setQueuedMessageGroupBoundary, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    return context.json(
      toQueuedMessageGroupBoundaryResponse(
        setQueuedThreadMessageGroupBoundary({
          db: deps.db,
          notifier: deps.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds:
            payload.expectedGroupedPrefixQueuedMessageIds,
          groupBoundaryQueuedMessageId: payload.groupBoundaryQueuedMessageId,
        }),
      ),
    );
  });

  const requireAuthor = (
    context: CallerReader & {
      req: { param(name: string): string | undefined };
    },
  ) =>
    requireQueuedMessageAuthor(deps.db, getCaller(context), {
      threadId: context.req.param("id") ?? "",
      queuedMessageId: context.req.param("queuedMessageId") ?? "",
    });

  patch(routes.updateQueuedMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    requireAuthor(context);
    if (
      payload.sendAt !== undefined &&
      payload.sendAt !== null &&
      payload.sendAt <= Date.now()
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "sendAt must be in the future; pass null to clear the send time",
      );
    }
    const existingQueuedMessage = getQueuedThreadMessage(
      deps.db,
      context.req.param("queuedMessageId"),
    );
    if (
      payload.input !== undefined &&
      existingQueuedMessage !== null &&
      existingQueuedMessage.systemNotice !== null
    ) {
      throw new ApiError(
        409,
        "invalid_request",
        "bb system notices cannot be edited",
      );
    }
    const content =
      payload.input === undefined
        ? null
        : await resolvePromptAttachmentReferences({
            db: deps.db,
            dataDir: deps.config.dataDir,
            input: payload.input,
            projectId: thread.projectId,
            hostId: threadTargetHostId(deps, thread),
          });
    const execution = await resolveQueuedMessageExecutionChange(deps, {
      expectedUpdatedAt: payload.expectedUpdatedAt,
      queuedMessageId: context.req.param("queuedMessageId"),
      request: payload,
      thread,
    });
    const result = updateQueuedThreadMessage(deps.db, deps.hub, {
      content,
      execution,
      reschedule:
        payload.sendAt === undefined ? null : { sendAt: payload.sendAt },
      expectedUpdatedAt: payload.expectedUpdatedAt,
      id: context.req.param("queuedMessageId"),
      threadId: thread.id,
    });
    if (result.kind === "not_found") {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    if (result.kind === "claimed") {
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    }
    if (result.kind === "stale") {
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message changed since editing began",
      );
    }
    if (result.kind === "invalid_execution_options") {
      throw new ApiError(
        409,
        "invalid_request",
        "This queued message is grouped with messages that use different execution options; ungroup it first",
      );
    }
    const queuedMessage = toThreadQueuedMessage(result.queuedMessage);
    if (result.rescheduled) {
      emitPluginMessageQueued(queuedMessage);
    }
    if (result.releasedEditHold) {
      requestEditReleasedQueuedMessageDispatch(deps, {
        queuedMessageId: queuedMessage.id,
        threadId: thread.id,
      });
    } else if (result.rescheduled && queuedMessage.sendAt === null) {
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });
    }
    return context.json(queuedMessage);
  });

  post(routes.holdQueuedMessageForEdit, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    requireAuthor(context);
    return context.json(
      holdQueuedMessageForEdit(deps, {
        queuedMessageId: context.req.param("queuedMessageId"),
        threadId: thread.id,
      }),
    );
  });

  del(routes.releaseQueuedMessageEditHold, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    releaseQueuedMessageEditHold(deps, {
      queuedMessageId: context.req.param("queuedMessageId"),
      threadId: thread.id,
    });
    return context.json(operationComplete());
  });

  del(routes.deleteQueuedMessage, (context) => {
    requireAuthor(context);
    const queuedMessage = getQueuedThreadMessage(
      deps.db,
      context.req.param("queuedMessageId"),
    );
    if (!queuedMessage || queuedMessage.threadId !== context.req.param("id")) {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    const deleted = deleteQueuedThreadMessage(
      deps.db,
      deps.hub,
      context.req.param("queuedMessageId"),
    );
    if (!deleted) {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    emitPluginMessageCancelled(toThreadQueuedMessage(queuedMessage));
    return context.json(operationComplete());
  });

  post(routes.stop, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const environment = resolveThreadHostCommandEnvironment({
      db: deps.db,
      thread,
    });
    const bridge = externalBridge(deps, thread);
    if (bridge?.interruptExternalThread) {
      requirePersonalSession(deps, getRequestUser(context));
      try {
        await bridge.interruptExternalThread(thread.id);
      } catch (error) {
        throw new ApiError(
          409,
          "thread_stop_unfinished",
          error instanceof Error
            ? error.message
            : "Remote interruption could not be confirmed",
        );
      }
    } else await stopThreadForCurrentState(deps, thread, environment);
    const stopped = getThread(deps.db, thread.id);
    if (stopped === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    if (stopped.status === "active" || stopped.status === "starting") {
      throw new ApiError(
        409,
        "thread_stop_unfinished",
        `Thread ${thread.id} is still ${stopped.status}; the stop did not finish`,
      );
    }
    return context.json({
      ...(stopped.status === "stopping"
        ? operationInProgress()
        : operationComplete()),
      status: stopped.status,
    });
  });

  post(routes.compact, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    await compactThreadContext(deps, thread, getRequestUser(context));
    return context.json(operationInProgress());
  });

  post(routes.clearContext, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    await clearThreadContextOnRequest(deps, thread);
    return context.json(operationComplete());
  });

  post(routes.cancelPlan, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const activity = getThreadPromptBannerActivity(deps, thread);
    if (activity.activePlanModeCount === 0) {
      throw new ApiError(409, "invalid_request", "Plan mode is not active");
    }
    if (activity.activePlanTurnId === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "The active Plan turn could not be identified",
      );
    }
    const environment = requireThreadHostCommandEnvironment({
      db: deps.db,
      thread,
    });
    await runLiveHostCommand(deps, {
      command: {
        type: "thread.plan.cancel",
        environmentId: environment.id,
        threadId: thread.id,
        expectedTurnId: activity.activePlanTurnId,
      },
      hostId: environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    });
    const updatedThread = requirePublicThread(deps.db, thread.id);
    if (
      getThreadPromptBannerActivity(deps, updatedThread).activePlanModeCount > 0
    ) {
      throw new ApiError(
        409,
        "invalid_request",
        "The provider did not confirm that Plan mode exited",
      );
    }
    return context.json(operationComplete());
  });

  post(routes.clearGoal, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    if (!threadHasGoal(deps, thread)) {
      throw new ApiError(409, "invalid_request", "No Goal to clear");
    }
    const environment = await requireThreadCommandEnvironment(deps, {
      thread,
    });
    requireConnectedHostSession(deps, environment.hostId);
    const execution = await buildExecutionOptions(
      deps,
      {},
      { threadId: thread.id },
    );
    const preparedRuntimeCommand = await prepareTurnSubmitCommandPayload(deps, {
      environment,
      execution,
      input: [],
      permissionEscalation: "deny",
      target: { mode: "auto", expectedTurnId: null, interrupt: true },
      thread,
    });
    const result = await runLiveHostCommand(deps, {
      command: {
        type: "thread.goal.clear",
        environmentId: environment.id,
        threadId: thread.id,
        options: preparedRuntimeCommand.options,
        resumeContext: preparedRuntimeCommand.resumeContext,
        bridgeLaunch: preparedRuntimeCommand.bridgeLaunch,
      },
      hostId: environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    });
    const updatedThread = requirePublicThread(deps.db, thread.id);
    if (threadHasGoal(deps, updatedThread)) {
      throw new ApiError(
        409,
        "invalid_request",
        result.cleared
          ? "The provider did not confirm that the Goal was cleared"
          : "The provider did not clear the Goal",
      );
    }
    return context.json(operationComplete());
  });

  post(routes.open, (context, payload) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const file =
      payload.file === null ? null : normalizeThreadOpenFile(payload.file);
    const delivered = deps.hub.notifyThreadOpen(
      { projectId: publicThread.projectId, threadId: publicThread.id },
      { split: payload.split ?? "replace", file },
      windowOwner(deps.db, getCaller(context).principal),
    );
    return context.json({ delivered });
  });

  post(routes.paneAction, (context, payload) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const delivered = deps.hub.notifyThreadPaneAction(
      { projectId: publicThread.projectId, threadId: publicThread.id },
      payload.action,
      windowOwner(deps.db, getCaller(context).principal),
    );
    return context.json({ delivered });
  });

  post(routes.pin, (context) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const userId = memberOf(context, deps.db);
    if (userId !== null) {
      pinMemberThread(deps.db, viewDeps(context, deps).db, {
        userId,
        threadId: publicThread.id,
      });
      deps.hub.notifyPersonOfThread(userId, publicThread.id, [
        "pin-state-changed",
      ]);
      return context.json(toOwnThreadResponse(context, deps, publicThread));
    }
    const thread = pinThread(deps.db, deps.hub, {
      threadId: publicThread.id,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.unpin, (context) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const userId = memberOf(context, deps.db);
    if (userId !== null) {
      setMemberThreadState(deps.db, {
        userId,
        threadId: publicThread.id,
        set: { pinnedAt: null, pinSortKey: null },
      });
      deps.hub.notifyPersonOfThread(userId, publicThread.id, [
        "pin-state-changed",
      ]);
      return context.json(toOwnThreadResponse(context, deps, publicThread));
    }
    const thread = unpinThread(deps.db, deps.hub, {
      threadId: publicThread.id,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.regenerateTitle, async (context) => {
    const thread = await regenerateThreadTitle(deps, {
      thread: requirePublicThread(deps.db, context.req.param("id")),
    });
    return context.json(toOwnThreadResponse(context, deps, thread));
  });

  patch(routes.pinOrder, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const move = {
      threadId: thread.id,
      previousThreadId: payload.previousThreadId,
      nextThreadId: payload.nextThreadId,
    };
    const userId = memberOf(context, deps.db);
    assertPinnedThreadOrderResult(
      userId === null
        ? reorderPinnedThread({ db: deps.db, notifier: deps.hub, ...move })
        : reorderMemberPinnedThread(deps.db, viewDeps(context, deps).db, {
            userId,
            ...move,
          }),
    );
    if (userId !== null)
      deps.hub.notifyPersonOfThread(userId, thread.id, ["pin-state-changed"]);
    return context.json(
      buildActivePinnedThreadRootListResponse(viewDeps(context, deps)),
    );
  });

  post(routes.archiveAll, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const external = externalBridge(deps, thread)?.externalSessions;
    if (external) {
      requirePersonalSession(deps, getRequestUser(context));
      const providerThreadId = getLastProviderThreadId(deps, thread.id);
      if (!providerThreadId)
        throw new ApiError(
          409,
          "invalid_request",
          "Missing external session identity",
        );
      if (thread.archivedAt !== null)
        return context.json({ ok: true, archivedThreadIds: [] });
      try {
        const pendingArchive = await external.archive({
          threadId: thread.id,
          providerThreadId,
        });
        return context.json({
          ok: true,
          archivedThreadIds: [thread.id],
          pendingArchive,
        });
      } catch (error) {
        throw new ApiError(
          409,
          "invalid_request",
          error instanceof Error
            ? error.message
            : "Could not archive this external session",
        );
      }
    }
    const archivedThreadIds = archiveThreadAndChildren(deps, {
      parentThread: thread,
    });
    deps.logger.info(
      {
        threadId: thread.id,
        alreadyArchivedAt: thread.archivedAt,
        archivedThreadIds,
        source: getRequestSource(context),
      },
      thread.archivedAt === null
        ? "Thread archived"
        : "Archive requested for an already-archived thread",
    );
    return context.json({
      ok: true,
      archivedThreadIds,
    });
  });

  post(routes.unarchive, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    if (thread.archivedAt === null) return context.json(operationComplete());
    const providerThreadId = getLastProviderThreadId(deps, thread.id);
    const external = externalBridge(deps, thread)?.externalSessions;
    if (external) {
      requirePersonalSession(deps, getRequestUser(context));
      if (!providerThreadId)
        throw new ApiError(
          409,
          "invalid_request",
          "Missing external session identity",
        );
      try {
        await external.unarchive({ threadId: thread.id, providerThreadId });
      } catch (error) {
        throw new ApiError(
          409,
          "invalid_request",
          error instanceof Error
            ? error.message
            : "Could not reopen this external session",
        );
      }
      return context.json(operationComplete());
    }
    if (!unarchiveThread(deps.db, deps.hub, thread.id)) {
      if (getThread(deps.db, thread.id)?.archivedAt === null)
        return context.json(operationComplete());
      throw new ApiError(
        409,
        "invalid_request",
        "Lifecycle owner must be unarchived first",
      );
    }
    deps.logger.info(
      {
        threadId: thread.id,
        archivedAt: thread.archivedAt,
        source: getRequestSource(context),
      },
      "Thread unarchived",
    );
    const unarchivedThread = getThread(deps.db, thread.id);
    if (unarchivedThread !== null) {
      if (unarchivedThread.environmentId !== null)
        refreshProviderRetirement(deps, unarchivedThread.environmentId);
      refreshThreadOwnedRetirement(deps, unarchivedThread.id);
      emitPluginThreadUnarchived(unarchivedThread);
    }
    const environment = thread.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : null;
    if (providerThreadId && environment) {
      dispatchThreadUnarchiveCommand(deps, {
        environment,
        providerThreadId,
        thread,
      });
    }
    return context.json(operationComplete());
  });

  post(routes.restoreEnvironment, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadIsWritable(thread);
    const resolution = resolveThreadEnvironmentRestore(deps, { thread });
    if (!resolution.restorable) {
      throwThreadEnvironmentRestoreRefusal(resolution.refusal, thread);
    }
    const started = requestThreadEnvironmentRestore(deps, {
      environment: resolution.target.environment,
      provider: {
        environmentProviderId: resolution.target.environmentProviderId,
        selection: resolution.target.selection,
      },
      thread,
    });
    if (started === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "Thread is no longer idle, so its environment cannot be restored",
      );
    }
    const restoringThread = requirePublicThread(deps.db, thread.id);
    deps.hub.notifyThread(
      thread.id,
      ["status-changed"],
      buildThreadStatusChangeMetadata(deps, restoringThread),
    );
    scheduleThreadProvisioningAdvance(deps, thread.id);
    return context.json(toOwnThreadResponse(context, deps, restoringThread));
  });

  /** What a member has read is theirs alone. Null for the owner. */
  function setOwnReadState(
    context: CallerReader,
    threadId: string,
    lastReadAt: number | null,
  ) {
    const thread = requirePublicThread(deps.db, threadId);
    const userId = memberOf(context, deps.db);
    if (userId === null) return null;
    setMemberThreadState(deps.db, {
      userId,
      threadId: thread.id,
      set: { lastReadAt },
    });
    deps.hub.notifyPersonOfThread(userId, thread.id, ["read-state-changed"]);
    return toOwnThreadResponse(context, deps, thread);
  }

  post(routes.read, (context) => {
    const own = setOwnReadState(context, context.req.param("id"), Date.now());
    if (own !== null) return context.json(own);
    const thread = updateThread(deps.db, deps.hub, context.req.param("id"), {
      lastReadAt: Date.now(),
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.unread, (context) => {
    const own = setOwnReadState(context, context.req.param("id"), null);
    if (own !== null) return context.json(own);
    const thread = updateThread(deps.db, deps.hub, context.req.param("id"), {
      lastReadAt: null,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });
}

function normalizeThreadOpenFile(file: ThreadOpenFile): ThreadOpenFile {
  if (file.source === "host") {
    const path = normalizeHostPath(file.path);
    if (path === null) {
      throw new ApiError(400, "invalid_path", "Invalid file path");
    }
    return { ...file, path };
  }
  if (getRelativeHostPathSegments(file.path) === null) {
    throw new ApiError(400, "invalid_path", "Invalid file path");
  }
  return file;
}
