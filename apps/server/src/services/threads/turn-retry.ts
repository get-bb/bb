import {
  getFirstUnclaimedQueuedRetry,
  getThreadFailureKind,
  hasQueuedRetryOfTurnRequest,
  updateQueuedThreadMessage,
  type QueuedThreadMessageRow,
} from "@bb/db";
import { permissionModeSchema } from "@bb/domain";
import type {
  ClientTurnRequestId,
  PermissionMode,
  PromptInput,
  Thread,
} from "@bb/domain";
import type {
  RetryTurnRequest,
  RetryTurnResponse,
  SendMessageRequest,
  ThreadFailedTurn,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { emitPluginMessageQueued } from "../plugins/plugin-thread-events.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import {
  loadCutTurn,
  loadFailedTurn,
  retryChain,
  wasFailedTurnInputAccepted,
  type FailedTurnRecord,
} from "./turn-failed.js";

type TurnRetryDeps = LoggedPendingInteractionWorkSessionDeps;

/**
 * True when this original request already has a retry row, waiting or claimed.
 *
 * One failure earns at most one live retry: a second row would re-submit the
 * same turn twice, which the user would see as two identical retry cards and
 * the provider as two identical turns.
 */
function hasQueuedRetryFor(
  deps: Pick<TurnRetryDeps, "db">,
  args: { threadId: string; originalRequestId: string },
): boolean {
  return hasQueuedRetryOfTurnRequest(deps.db, {
    threadId: args.threadId,
    retryOfTurnRequestId: args.originalRequestId,
  });
}

type FailedTurnLookup =
  | { kind: "found"; failed: FailedTurnRecord }
  | { kind: "none"; message: string };

/**
 * The failed turn a retry re-submits.
 *
 * A thread has exactly one retryable turn: its most recent one, whose failure
 * is what put it in `error`. Anything earlier has already been answered by the
 * turns after it, so re-submitting it would ask the provider to redo work the
 * conversation has moved past. A thread whose environment setup failed has no
 * such turn even when it ran turns before: the failure was not a turn's, and
 * re-submitting its last turn would redo answered work.
 *
 * The retry route and the thread response's `failedTurn` both read this, so a
 * surface that offers Retry from `failedTurn` offers exactly what the route
 * accepts.
 */
function findFailedTurn(
  deps: Pick<TurnRetryDeps, "db">,
  thread: Thread,
): FailedTurnLookup {
  if (thread.status !== "error") {
    return {
      kind: "none",
      message: `Thread ${thread.id} has no failed turn to retry: it is ${thread.status}.`,
    };
  }
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return {
      kind: "none",
      message: `Thread ${thread.id} is archived or deleted, so there is nothing to retry.`,
    };
  }
  if (getThreadFailureKind(deps.db, thread.id) === "provisioning") {
    return {
      kind: "none",
      message: `Thread ${thread.id} failed while setting up its environment, not in a turn, so there is no turn to retry.`,
    };
  }
  const failed = loadFailedTurn(deps.db, thread.id);
  if (failed === null) {
    return {
      kind: "none",
      message: `Thread ${thread.id} failed before it dispatched a turn, so there is nothing to retry.`,
    };
  }
  return { kind: "found", failed };
}

/**
 * The thread response's `failedTurn`: the turn a retry would re-submit, with
 * whether the provider accepted it and whether a retry is already waiting.
 */
export function loadThreadFailedTurn(
  deps: Pick<TurnRetryDeps, "db">,
  thread: Thread,
): ThreadFailedTurn | null {
  const found = findFailedTurn(deps, thread);
  if (found.kind === "none") {
    return null;
  }
  const { failed } = found;
  return {
    turnRequestId: failed.request.requestId,
    inputAccepted: wasFailedTurnInputAccepted(deps.db, {
      threadId: thread.id,
      failed,
    }),
    retryQueued: hasQueuedRetryFor(deps, {
      threadId: thread.id,
      originalRequestId: retryChain(failed.request).originalRequestId,
    }),
  };
}

/**
 * `turnRequestId` ASSERTS which turn the caller means rather than selecting
 * among several — it is how a retry policy that decided on one failure refuses
 * to act on a different one it never saw.
 */
function requireFailedTurn(
  deps: Pick<TurnRetryDeps, "db">,
  args: { thread: Thread; turnRequestId: ClientTurnRequestId | null },
) {
  const { thread } = args;
  const found = findFailedTurn(deps, thread);
  if (found.kind === "none") {
    throw new ApiError(409, "no_failed_turn", found.message);
  }
  const { failed } = found;
  if (
    args.turnRequestId !== null &&
    args.turnRequestId !== failed.request.requestId
  ) {
    throw new ApiError(
      409,
      "no_failed_turn",
      `Turn ${args.turnRequestId} is not the failed turn on thread ${thread.id}; its most recent turn is ${failed.request.requestId}.`,
    );
  }
  return failed;
}

export interface RetryFailedTurnArgs {
  thread: Thread;
  request: RetryTurnRequest;
}

const CONTINUE_ACCEPTED_TURN_TEXT = "Please continue.";

/**
 * What the re-attempt sends, decided by the provider's own acceptance record.
 *
 * An input the provider never accepted must be re-sent verbatim: the request
 * died at the door, the provider has no record of it, and the retry asks the
 * original question for the first time the provider will hear it. An input
 * the provider DID accept is already in its conversation — the failed attempt
 * left the message (and possibly partial output) in the provider session,
 * which no provider rolls back — so re-sending it would ask the same question
 * twice in a row; a continuation nudge is the honest re-attempt there.
 *
 * Either way the blocks are `agent-only`: the user's message stays where it
 * was, on the attempt that failed, using the same projection rule that has
 * always hidden system continuations.
 */
function retryInput(
  deps: Pick<TurnRetryDeps, "db">,
  args: { continuation: string; threadId: string; failed: FailedTurnRecord },
): { input: PromptInput[]; inputGroups?: PromptInput[][] } {
  if (wasFailedTurnInputAccepted(deps.db, args)) {
    return {
      input: [
        {
          type: "text",
          text: args.continuation,
          mentions: [],
          visibility: "agent-only",
        },
      ],
    };
  }
  const agentOnly = (block: PromptInput): PromptInput => ({
    ...block,
    visibility: "agent-only",
  });
  const groups = args.failed.request.inputGroups;
  return {
    input: args.failed.request.input.map(agentOnly),
    ...(groups === undefined
      ? {}
      : { inputGroups: groups.map((group) => group.map(agentOnly)) }),
  };
}

function withUnreadMessages(
  retry: ReturnType<typeof retryInput>,
  unreadMessages: readonly FailedTurnRecord[],
): ReturnType<typeof retryInput> {
  if (unreadMessages.length === 0) return retry;
  const unread = unreadMessages.flatMap(({ request }): PromptInput[] => [
    {
      type: "text",
      text: "\n\nThe restart also cut off this message, which you may not have read:\n\n",
      mentions: [],
      visibility: "agent-only",
    },
    ...request.input.map((block): PromptInput => ({
      ...block,
      visibility: "agent-only",
    })),
  ]);
  return { input: [...retry.input, ...unread] };
}

/**
 * The failed attempt's own execution tuple, replayed explicitly.
 *
 * A retry re-runs a turn the user already sent, so it runs the way that turn
 * ran — not the way the thread would resolve a NEW message today. Without
 * this, a thread-level model override changed between the failure and the
 * retry would silently swap the model under a turn nobody re-composed. A
 * legacy-recorded permission mode that the request schema no longer accepts
 * is the one field left to re-resolution.
 */
function retryExecution(failed: FailedTurnRecord): {
  model: string;
  reasoningLevel: SendMessageRequest["reasoningLevel"];
  serviceTier: SendMessageRequest["serviceTier"];
  permissionMode?: PermissionMode;
} {
  const { execution } = failed.request;
  const permissionMode = permissionModeSchema.safeParse(
    execution.permissionMode,
  ).data;
  return {
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    serviceTier: execution.serviceTier,
    ...(permissionMode === undefined ? {} : { permissionMode }),
  };
}

function moveWaitingRetry(
  deps: Pick<TurnRetryDeps, "db" | "hub">,
  args: { waiting: QueuedThreadMessageRow; sendAt: number },
): QueuedThreadMessageRow | null {
  const { waiting, sendAt } = args;
  if (waiting.state !== "scheduled" || waiting.sendAt === sendAt) {
    return waiting;
  }
  const result = updateQueuedThreadMessage(deps.db, deps.hub, {
    content: null,
    execution: null,
    reschedule: { sendAt },
    expectedUpdatedAt: waiting.updatedAt,
    id: waiting.id,
    threadId: waiting.threadId,
  });
  if (result.kind !== "updated") {
    return null;
  }
  emitPluginMessageQueued(toThreadQueuedMessage(result.queuedMessage));
  return result.queuedMessage;
}

function joinWaitingRetry(
  deps: TurnRetryDeps,
  args: { thread: Thread; sendAt: number },
): RetryTurnResponse | null {
  const waiting = getFirstUnclaimedQueuedRetry(deps.db, args.thread.id);
  if (waiting === null) {
    return null;
  }
  const moved = moveWaitingRetry(deps, { waiting, sendAt: args.sendAt });
  if (moved === null) {
    return null;
  }
  const entry = toThreadQueuedMessage(moved);
  if (entry.payload.kind !== "retry") {
    return null;
  }
  return {
    ok: true,
    delivery: "queued",
    turnRequestId: entry.payload.retryOfTurnRequestId,
    attempt: entry.payload.attempt,
    queuedMessageId: entry.id,
    waitingOn: entry.waitingOn ?? { kind: "thread-busy" },
    sendAt: entry.sendAt,
  };
}

/**
 * Originals with a retry currently being decided in this process.
 *
 * The queued-row check below cannot see a concurrent call that has passed it
 * but not yet written anything — two clients clicking Retry together would
 * both dispatch. One failure earns one retry, so the second caller gets the
 * same 409 a queued duplicate gets.
 */
const retriesInFlight = new Set<string>();

/**
 * Re-submits a failed turn.
 *
 * The retry is an ordinary dispatch attempt carrying a `retry` payload, which
 * is what makes it behave like everything else: a `sendAt` in the future queues
 * it on the clock, a busy thread queues it behind the running turn, and the
 * `message.dispatch` hook still gets to hold it — so a retry coming back after
 * a rate-limit window respects a limiter that is at capacity instead of jumping
 * the queue. What the attempt carries is `retryInput` and `retryExecution` decide.
 */
export async function retryFailedTurn(
  deps: TurnRetryDeps,
  args: RetryFailedTurnArgs,
): Promise<RetryTurnResponse> {
  const failed = requireFailedTurn(deps, {
    thread: args.thread,
    turnRequestId: args.request.turnRequestId,
  });
  return dispatchRetry(deps, {
    ...args,
    continuation: CONTINUE_ACCEPTED_TURN_TEXT,
    failed,
    unreadMessages: [],
  });
}

export async function retryTurnAfterRestart(
  deps: TurnRetryDeps,
  args: RetryFailedTurnArgs & { continuation: string },
): Promise<RetryTurnResponse> {
  if (args.thread.status !== "idle") {
    requireFailedTurn(deps, {
      thread: args.thread,
      turnRequestId: args.request.turnRequestId,
    });
  }
  const cut = loadCutTurn(deps.db, args.thread.id);
  if (cut === null) {
    throw new ApiError(
      409,
      "no_failed_turn",
      `Thread ${args.thread.id} has no turn to resume.`,
    );
  }
  return dispatchRetry(deps, {
    ...args,
    failed: cut.turn,
    unreadMessages: cut.unreadMessages,
  });
}

async function dispatchRetry(
  deps: TurnRetryDeps,
  args: RetryFailedTurnArgs & {
    continuation: string;
    failed: FailedTurnRecord;
    unreadMessages: FailedTurnRecord[];
  },
): Promise<RetryTurnResponse> {
  const { continuation, failed, request, thread, unreadMessages } = args;
  const chain = retryChain(failed.request);
  const originalRequestId = chain.originalRequestId;
  const inFlightKey = `${thread.id}:${originalRequestId}`;
  if (
    retriesInFlight.has(inFlightKey) ||
    hasQueuedRetryFor(deps, { threadId: thread.id, originalRequestId })
  ) {
    throw new ApiError(
      409,
      "retry_already_queued",
      `Turn ${originalRequestId} already has a retry waiting on thread ${thread.id}.`,
    );
  }
  if (
    request.sendAt !== null &&
    wasFailedTurnInputAccepted(deps.db, { threadId: thread.id, failed })
  ) {
    const joined = joinWaitingRetry(deps, {
      thread,
      sendAt: request.sendAt,
    });
    if (joined !== null) {
      return joined;
    }
  }
  retriesInFlight.add(inFlightKey);
  try {
    const attempt = chain.attemptNumber + 1;
    const outcome = await attemptDispatch(deps, {
      thread,
      payload: {
        // A retry never steers: it re-runs a turn, so a thread that is busy
        // again is something to wait behind rather than to interrupt.
        mode: "queue-if-active",
        ...withUnreadMessages(
          retryInput(deps, { continuation, threadId: thread.id, failed }),
          unreadMessages,
        ),
        ...retryExecution(failed),
        ...(request.sendAt === null ? {} : { sendAt: request.sendAt }),
      },
      source: { kind: "inline" },
      queuePayload: {
        kind: "retry",
        retryOfTurnRequestId: originalRequestId,
        attempt,
        reason: request.reason,
      },
      pluginSubmission: null,
      systemNotice: null,
      retryOf: { requestId: originalRequestId, attempt },
      origin: null,
      originPluginId: null,
      senderUserId: failed.request.senderUserId ?? null,
      startedOnBehalfOf: null,
      trigger: "user",
    });
    if (outcome.kind === "dispatched") {
      return {
        ok: true,
        delivery: "sent",
        turnRequestId: originalRequestId,
        attempt,
      };
    }
    return {
      ok: true,
      delivery: "queued",
      turnRequestId: originalRequestId,
      attempt,
      queuedMessageId: outcome.entry.id,
      // A queued row's `waitingOn` is null only when a drain cleared its wait
      // and is about to re-attempt it — a state this row, just written by the
      // attempt above, cannot be in. The fallback narrows the type honestly.
      waitingOn: outcome.entry.waitingOn ?? { kind: "thread-busy" },
      sendAt: outcome.entry.sendAt,
    };
  } finally {
    retriesInFlight.delete(inFlightKey);
  }
}
