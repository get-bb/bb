import {
  findStoredEventRow,
  getThread,
  hasStoredTurnCompleted,
  listStoredEventRowsInSequenceRange,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
} from "@bb/db";
import {
  permissionModeInputSchema,
  STEER_CANCELED_REJECTION_REASON,
  STEER_EDITED_REJECTION_REASON,
  STEER_FORCE_SENT_REJECTION_REASON,
  threadScope,
  type ClientTurnRequestId,
  type PromptInput,
  type Thread,
  type TurnRequestEventData,
} from "@bb/domain";
import type {
  CancelPendingSteerResponse,
  SendMessageRequest,
  SendMessageResponse,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  appendThreadEvent,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import { acceptThreadSendRequest } from "./thread-send-request.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";

interface ResolvedPendingSteer {
  requestId: ClientTurnRequestId;
  input: PromptInput[];
  execution: TurnRequestEventData["execution"];
  expectedTurnId: string;
  requestSequence: number;
}

export function parsePendingSteerRequestSequenceParam(raw: string): number {
  if (!/^\d+$/u.test(raw)) {
    throw new ApiError(
      400,
      "invalid_request",
      "Pending steer requestSequence must be a non-negative integer",
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(
      400,
      "invalid_request",
      "Pending steer requestSequence must be a non-negative integer",
    );
  }
  return value;
}

function resolvePendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  args: { threadId: string; requestSequence: number },
): ResolvedPendingSteer {
  const [row] = listStoredEventRowsInSequenceRange(deps.db, {
    threadId: args.threadId,
    afterSequence: args.requestSequence - 1,
    throughSequence: args.requestSequence,
    limit: 1,
    maxInlineOutputChars: null,
  });
  if (row === undefined || row.type !== "client/turn/requested") {
    throw new ApiError(404, "not_found", "Pending steer not found");
  }
  const decoded = parseStoredTurnRequestEvent(row);
  if (
    decoded === null ||
    (decoded.target.kind !== "steer" && decoded.target.kind !== "auto") ||
    decoded.target.expectedTurnId === null
  ) {
    throw new ApiError(
      409,
      "invalid_request",
      "Message is not a pending steer",
    );
  }
  const accepted = listStoredTurnInputAcceptedRowsByClientRequestIds(deps.db, {
    threadId: args.threadId,
    clientRequestIds: [decoded.requestId],
    afterSequence: args.requestSequence,
  });
  if (accepted.length > 0) {
    throw new ApiError(
      409,
      "invalid_request",
      "Pending steer was already accepted",
    );
  }
  const rejected = listStoredTurnRejectedRowsByClientRequestIds(deps.db, {
    threadId: args.threadId,
    clientRequestIds: [decoded.requestId],
    afterSequence: args.requestSequence,
  });
  if (rejected.length > 0) {
    throw new ApiError(
      409,
      "invalid_request",
      "Pending steer is no longer pending",
    );
  }
  const interruptedAfter = findStoredEventRow(deps.db, {
    threadId: args.threadId,
    type: "system/thread/interrupted",
    afterSequence: args.requestSequence,
  });
  if (
    interruptedAfter !== null ||
    hasStoredTurnCompleted(deps.db, {
      threadId: args.threadId,
      turnId: decoded.target.expectedTurnId,
    })
  ) {
    throw new ApiError(
      409,
      "invalid_request",
      "Pending steer target turn has already ended",
    );
  }
  return {
    requestId: decoded.requestId,
    input: decoded.input,
    execution: decoded.execution,
    expectedTurnId: decoded.target.expectedTurnId,
    requestSequence: args.requestSequence,
  };
}

function buildReplacementSendPayload(
  input: PromptInput[],
  mode: SendMessageRequest["mode"],
  execution: TurnRequestEventData["execution"],
): SendMessageRequest {
  const parsedPermissionMode =
    execution?.permissionMode !== undefined
      ? permissionModeInputSchema.safeParse(execution.permissionMode)
      : null;
  return {
    input,
    mode,
    ...(execution?.model ? { model: execution.model } : {}),
    ...(parsedPermissionMode?.success
      ? { permissionMode: parsedPermissionMode.data }
      : {}),
    ...(execution?.reasoningLevel
      ? { reasoningLevel: execution.reasoningLevel }
      : {}),
    ...(execution?.serviceTier ? { serviceTier: execution.serviceTier } : {}),
  };
}

export function cancelPendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db" | "hub">,
  args: { thread: Thread; requestSequence: number },
): CancelPendingSteerResponse {
  const pending = resolvePendingSteer(deps, {
    threadId: args.thread.id,
    requestSequence: args.requestSequence,
  });
  appendThreadEvent(deps, {
    threadId: args.thread.id,
    type: "client/turn/rejected",
    scope: threadScope(),
    data: {
      requestId: pending.requestId,
      reason: STEER_CANCELED_REJECTION_REASON,
      message: "Canceled pending steer",
    },
  });
  return {
    ok: true,
    requestId: pending.requestId,
    input: pending.input,
  };
}

export async function editPendingSteer(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    thread: Thread;
    requestSequence: number;
    input: PromptInput[];
    senderUserId: string | null;
  },
): Promise<SendMessageResponse> {
  const pending = resolvePendingSteer(deps, {
    threadId: args.thread.id,
    requestSequence: args.requestSequence,
  });
  appendThreadEvent(deps, {
    threadId: args.thread.id,
    type: "client/turn/rejected",
    scope: threadScope(),
    data: {
      requestId: pending.requestId,
      reason: STEER_EDITED_REJECTION_REASON,
      message: "Edited pending steer",
    },
  });
  const freshThread = getThread(deps.db, args.thread.id) ?? args.thread;
  return acceptThreadSendRequest(deps, {
    thread: freshThread,
    senderUserId: args.senderUserId,
    payload: buildReplacementSendPayload(
      args.input,
      "steer-if-active",
      pending.execution,
    ),
  });
}

export async function forcePendingSteer(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    thread: Thread;
    environment: Parameters<typeof stopThreadForCurrentState>[2];
    requestSequence: number;
    senderUserId: string | null;
  },
): Promise<SendMessageResponse> {
  const pending = resolvePendingSteer(deps, {
    threadId: args.thread.id,
    requestSequence: args.requestSequence,
  });
  appendThreadEvent(deps, {
    threadId: args.thread.id,
    type: "client/turn/rejected",
    scope: threadScope(),
    data: {
      requestId: pending.requestId,
      reason: STEER_FORCE_SENT_REJECTION_REASON,
      message: "Force-sent pending steer",
    },
  });
  await stopThreadForCurrentState(deps, args.thread, args.environment);
  const freshThread = getThread(deps.db, args.thread.id);
  if (freshThread === null) {
    throw new ApiError(404, "not_found", "Thread not found");
  }
  return acceptThreadSendRequest(deps, {
    thread: freshThread,
    senderUserId: args.senderUserId,
    payload: buildReplacementSendPayload(
      pending.input,
      "queue-if-active",
      pending.execution,
    ),
  });
}
