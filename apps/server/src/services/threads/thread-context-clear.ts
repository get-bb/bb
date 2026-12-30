import {
  createEventId,
  getThread,
  hasExternalSession,
  type DbTransaction,
} from "@bb/db";
import {
  THREAD_CONTEXT_CLEAR_OPERATION,
  THREAD_CONTEXT_CLEARED_DETAIL,
  threadScope,
  type Environment,
  type Thread,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { withThreadContextClearGuard } from "./thread-context-mutation-guard.js";
import { appendThreadEvent } from "./thread-events.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { isServerPlacedProvider } from "./server-placed-thread.js";
import { requireThreadCommandEnvironment } from "./thread-command-environment.js";

export async function clearThreadContext(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    beforeCommitInTransaction?: (args: { tx: DbTransaction }) => void;
    environment: Pick<Environment, "hostId" | "id"> | null;
    thread: Thread;
  },
): Promise<void> {
  await withThreadContextClearGuard(args.thread.id, async () => {
    const thread = getThread(deps.db, args.thread.id);
    if (!thread) {
      throw new ApiError(404, "invalid_request", "Thread not found");
    }
    if (thread.environmentId === null && hasExternalSession(deps.db, thread.id))
      throw new ApiError(
        409,
        "invalid_request",
        "This thread belongs to an external session. Start a new thread to clear context.",
      );
    if (thread.archivedAt !== null || thread.deletedAt !== null) {
      throw new ApiError(409, "invalid_request", "Thread is not writable");
    }
    if (thread.status !== "idle" && thread.status !== "error") {
      throw new ApiError(
        409,
        "invalid_request",
        "Context can only be cleared when the thread is idle or failed",
      );
    }
    if (
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      throw new ApiError(
        409,
        "awaiting_user_interaction",
        "Resolve the pending interaction before clearing context",
      );
    }

    await stopThreadForCurrentState(deps, thread, args.environment);
    const releasedThread = getThread(deps.db, thread.id);
    if (
      !releasedThread ||
      (releasedThread.status !== "idle" && releasedThread.status !== "error")
    ) {
      throw new ApiError(
        409,
        "invalid_request",
        "Thread became active while clearing context",
      );
    }

    appendThreadEvent(
      deps,
      {
        threadId: releasedThread.id,
        environmentId: releasedThread.environmentId,
        type: "system/operation",
        scope: threadScope(),
        data: {
          operation: THREAD_CONTEXT_CLEAR_OPERATION,
          operationId: createEventId(),
          status: "completed",
          message: THREAD_CONTEXT_CLEARED_DETAIL,
        },
      },
      args.beforeCommitInTransaction,
    );
    deps.hub.notifyThread(
      releasedThread.id,
      ["history-rewritten", "status-changed"],
      buildThreadStatusChangeMetadata(deps, releasedThread),
    );
  });
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: args.thread.id,
  });
}

export async function clearThreadContextOnRequest(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
): Promise<void> {
  const environment = isServerPlacedProvider(deps, thread.providerId)
    ? null
    : await requireThreadCommandEnvironment(deps, { thread });
  await clearThreadContext(deps, { environment, thread });
}
