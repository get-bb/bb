import {
  createQueuedThreadMessageInTransaction,
  findLastRootStoredTurnStarted,
  findStoredEventRow,
  getLatestCompletedThreadContextClearSequence,
  getThread,
  hasStoredTurnCompleted,
  listStoredEventRows,
  listStoredEventRowsInSequenceRange,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  type DbTransaction,
} from "@bb/db";
import {
  getTurnRequestSteerTargetTurnId,
  permissionModeInputSchema,
  STEER_CANCELED_REJECTION_REASON,
  STEER_EDITED_REJECTION_REASON,
  STEER_FORCE_SENT_REJECTION_REASON,
  threadScope,
  type ClientTurnRequestId,
  type Environment,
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
import { parseStoredEvent } from "./thread-data.js";
import {
  appendThreadEvent,
  appendThreadEventInTransaction,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import { acceptThreadSendRequest } from "./thread-send-request.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";

interface ResolvedPendingSteer {
  requestId: ClientTurnRequestId;
  input: PromptInput[];
  execution: TurnRequestEventData["execution"];
  senderThreadId: string | null;
}

export interface PendingSteerCallerAttribution {
  originPluginId: string | undefined;
  senderThreadId: string | undefined;
}

const pendingSteerOperationsInFlight = new Set<string>();

async function withPendingSteerLock<T>(
  threadId: string,
  requestSequence: number,
  run: () => Promise<T>,
): Promise<T> {
  const key = `${threadId}:${requestSequence}`;
  if (pendingSteerOperationsInFlight.has(key)) {
    throw new ApiError(
      409,
      "invalid_request",
      "Pending steer operation is already in progress",
    );
  }
  pendingSteerOperationsInFlight.add(key);
  try {
    return await run();
  } finally {
    pendingSteerOperationsInFlight.delete(key);
  }
}

function toUserVisiblePromptInput(
  input: readonly PromptInput[],
): PromptInput[] {
  return input.filter((part) => part.visibility !== "agent-only");
}

function loadPendingSteerRequest(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  args: { threadId: string; requestSequence: number },
): ResolvedPendingSteer & { expectedTurnId: string } {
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
  const expectedTurnId =
    decoded === null ? null : getTurnRequestSteerTargetTurnId(decoded.target);
  if (decoded === null || expectedTurnId === null) {
    throw new ApiError(
      409,
      "invalid_request",
      "Message is not a pending steer",
    );
  }
  return {
    requestId: decoded.requestId,
    input: decoded.input,
    execution: decoded.execution,
    senderThreadId: decoded.senderThreadId,
    expectedTurnId,
  };
}

function findAlreadyCanceledPendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  args: { threadId: string; requestSequence: number },
): CancelPendingSteerResponse | null {
  const request = loadPendingSteerRequest(deps, args);
  const rejected = listStoredTurnRejectedRowsByClientRequestIds(deps.db, {
    threadId: args.threadId,
    clientRequestIds: [request.requestId],
    afterSequence: args.requestSequence,
  });
  if (rejected.length === 0) {
    return null;
  }
  const firstRejected = parseStoredEvent(rejected[0]!);
  if (
    firstRejected?.type === "client/turn/rejected" &&
    firstRejected.reason === STEER_CANCELED_REJECTION_REASON
  ) {
    return {
      ok: true,
      requestId: request.requestId,
      input: toUserVisiblePromptInput(request.input),
    };
  }
  return null;
}

function resolvePendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  args: { threadId: string; requestSequence: number },
): ResolvedPendingSteer {
  const request = loadPendingSteerRequest(deps, args);
  const accepted = listStoredTurnInputAcceptedRowsByClientRequestIds(deps.db, {
    threadId: args.threadId,
    clientRequestIds: [request.requestId],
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
    clientRequestIds: [request.requestId],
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
  const lastRootTurn = findLastRootStoredTurnStarted(deps.db, {
    threadId: args.threadId,
  });
  const supersededByLaterTurn =
    lastRootTurn !== null &&
    lastRootTurn.sequence > args.requestSequence &&
    lastRootTurn.turnId !== request.expectedTurnId;
  const latestContextClearSeq = getLatestCompletedThreadContextClearSequence(
    deps.db,
    { threadId: args.threadId },
  );
  if (
    interruptedAfter !== null ||
    supersededByLaterTurn ||
    hasStoredTurnCompleted(deps.db, {
      threadId: args.threadId,
      turnId: request.expectedTurnId,
    }) ||
    (latestContextClearSeq !== null &&
      latestContextClearSeq > args.requestSequence)
  ) {
    throw new ApiError(
      409,
      "invalid_request",
      "Pending steer target turn has already ended",
    );
  }
  return {
    requestId: request.requestId,
    input: request.input,
    execution: request.execution,
    senderThreadId: request.senderThreadId,
  };
}

function retirePendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db" | "hub">,
  args: {
    threadId: string;
    requestId: ClientTurnRequestId;
    reason: string;
    message: string;
  },
): void {
  appendThreadEvent(deps, {
    threadId: args.threadId,
    type: "client/turn/rejected",
    scope: threadScope(),
    data: {
      requestId: args.requestId,
      reason: args.reason,
      message: args.message,
    },
  });
}

function buildReplacementSendPayload(args: {
  input: PromptInput[];
  mode: SendMessageRequest["mode"];
  execution: TurnRequestEventData["execution"];
  senderThreadId: string | null;
  caller: PendingSteerCallerAttribution;
}): SendMessageRequest {
  const parsedPermissionMode =
    args.execution?.permissionMode !== undefined
      ? permissionModeInputSchema.safeParse(args.execution.permissionMode)
      : null;
  const senderThreadId =
    args.caller.senderThreadId ?? args.senderThreadId ?? undefined;
  return {
    input: args.input,
    mode: args.mode,
    ...(senderThreadId !== undefined ? { senderThreadId } : {}),
    ...(args.caller.originPluginId !== undefined
      ? { originPluginId: args.caller.originPluginId }
      : {}),
    ...(args.execution?.model ? { model: args.execution.model } : {}),
    ...(parsedPermissionMode?.success
      ? { permissionMode: parsedPermissionMode.data }
      : {}),
    ...(args.execution?.reasoningLevel
      ? { reasoningLevel: args.execution.reasoningLevel }
      : {}),
    ...(args.execution?.serviceTier
      ? { serviceTier: args.execution.serviceTier }
      : {}),
  };
}

export function cancelPendingSteer(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db" | "hub">,
  args: { thread: Thread; requestSequence: number },
): CancelPendingSteerResponse {
  const alreadyCanceled = findAlreadyCanceledPendingSteer(deps, {
    threadId: args.thread.id,
    requestSequence: args.requestSequence,
  });
  if (alreadyCanceled !== null) {
    return alreadyCanceled;
  }
  const pending = resolvePendingSteer(deps, {
    threadId: args.thread.id,
    requestSequence: args.requestSequence,
  });
  retirePendingSteer(deps, {
    threadId: args.thread.id,
    requestId: pending.requestId,
    reason: STEER_CANCELED_REJECTION_REASON,
    message: "Canceled pending steer",
  });
  return {
    ok: true,
    requestId: pending.requestId,
    input: toUserVisiblePromptInput(pending.input),
  };
}

export async function editPendingSteer(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    thread: Thread;
    requestSequence: number;
    input: PromptInput[];
    senderUserId: string | null;
    caller: PendingSteerCallerAttribution;
  },
): Promise<SendMessageResponse> {
  return withPendingSteerLock(
    args.thread.id,
    args.requestSequence,
    async () => {
      const pending = resolvePendingSteer(deps, {
        threadId: args.thread.id,
        requestSequence: args.requestSequence,
      });
      const freshThread = getThread(deps.db, args.thread.id) ?? args.thread;
      const response = await acceptThreadSendRequest(deps, {
        thread: freshThread,
        senderUserId: args.senderUserId,
        payload: buildReplacementSendPayload({
          input: args.input,
          mode: "steer-if-active",
          execution: pending.execution,
          senderThreadId: pending.senderThreadId,
          caller: args.caller,
        }),
      });
      retirePendingSteer(deps, {
        threadId: args.thread.id,
        requestId: pending.requestId,
        reason: STEER_EDITED_REJECTION_REASON,
        message: "Edited pending steer",
      });
      return response;
    },
  );
}

export async function forcePendingSteer(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    thread: Thread;
    environment: Pick<Environment, "id" | "hostId"> | null;
    requestSequence: number;
    senderUserId: string | null;
    caller: PendingSteerCallerAttribution;
  },
): Promise<SendMessageResponse> {
  return withPendingSteerLock(
    args.thread.id,
    args.requestSequence,
    async () => {
      const pending = resolvePendingSteer(deps, {
        threadId: args.thread.id,
        requestSequence: args.requestSequence,
      });
      const visibleInput = toUserVisiblePromptInput(pending.input);
      await stopThreadForCurrentState(deps, args.thread, args.environment, {
        requireStopped: true,
      });
      const freshThread = getThread(deps.db, args.thread.id);
      if (freshThread === null) {
        throw new ApiError(404, "not_found", "Thread not found");
      }
      const response = await acceptThreadSendRequest(deps, {
        thread: freshThread,
        senderUserId: args.senderUserId,
        payload: buildReplacementSendPayload({
          input: visibleInput.length > 0 ? visibleInput : pending.input,
          mode: "queue-if-active",
          execution: pending.execution,
          senderThreadId: pending.senderThreadId,
          caller: args.caller,
        }),
      });
      retirePendingSteer(deps, {
        threadId: args.thread.id,
        requestId: pending.requestId,
        reason: STEER_FORCE_SENT_REJECTION_REASON,
        message: "Force-sent pending steer",
      });
      return response;
    },
  );
}

export function requeueUndeliveredPendingSteersOnManualStopInTransaction(
  tx: DbTransaction,
  thread: Pick<Thread, "id" | "archivedAt" | "deletedAt">,
): number {
  if (thread.deletedAt !== null || thread.archivedAt !== null) {
    return 0;
  }
  const lastRootTurn = findLastRootStoredTurnStarted(tx, {
    threadId: thread.id,
  });
  if (
    lastRootTurn === null ||
    hasStoredTurnCompleted(tx, {
      threadId: thread.id,
      turnId: lastRootTurn.turnId,
    })
  ) {
    return 0;
  }
  const latestContextClearSeq = getLatestCompletedThreadContextClearSequence(
    tx,
    { threadId: thread.id },
  );
  const afterSequence =
    latestContextClearSeq !== null &&
    latestContextClearSeq > lastRootTurn.sequence
      ? latestContextClearSeq
      : lastRootTurn.sequence;
  const candidateRows = listStoredEventRows(tx, {
    threadId: thread.id,
    afterSequence,
    types: ["client/turn/requested"],
  });
  if (candidateRows.length === 0) {
    return 0;
  }
  const candidates = candidateRows.flatMap((row) => {
    if (pendingSteerOperationsInFlight.has(`${thread.id}:${row.sequence}`)) {
      return [];
    }
    const decoded = parseStoredTurnRequestEvent(row);
    if (
      decoded === null ||
      decoded.initiator !== "user" ||
      getTurnRequestSteerTargetTurnId(decoded.target) !== lastRootTurn.turnId
    ) {
      return [];
    }
    return [{ sequence: row.sequence, decoded }];
  });
  if (candidates.length === 0) {
    return 0;
  }
  const requestIds = candidates.map((item) => item.decoded.requestId);
  const resolvedIds = new Set<string>();
  for (const row of listStoredTurnInputAcceptedRowsByClientRequestIds(tx, {
    threadId: thread.id,
    clientRequestIds: requestIds,
    afterSequence,
  })) {
    const decoded = parseStoredEvent(row);
    if (decoded?.type === "turn/input/accepted") {
      resolvedIds.add(decoded.clientRequestId);
    }
  }
  for (const row of listStoredTurnRejectedRowsByClientRequestIds(tx, {
    threadId: thread.id,
    clientRequestIds: requestIds,
    afterSequence,
  })) {
    const decoded = parseStoredEvent(row);
    if (decoded?.type === "client/turn/rejected") {
      resolvedIds.add(decoded.requestId);
    }
  }
  let movedCount = 0;
  for (const { decoded } of candidates) {
    if (resolvedIds.has(decoded.requestId)) {
      continue;
    }
    const visibleInput = toUserVisiblePromptInput(decoded.input);
    if (visibleInput.length === 0) {
      continue;
    }
    const parsedPermissionMode =
      decoded.execution?.permissionMode !== undefined
        ? permissionModeInputSchema.safeParse(decoded.execution.permissionMode)
        : null;
    createQueuedThreadMessageInTransaction(tx, {
      threadId: thread.id,
      content: visibleInput,
      senderThreadId: decoded.senderThreadId,
      senderUserId: decoded.senderUserId ?? null,
      model: decoded.execution?.model ?? null,
      reasoningLevel: decoded.execution?.reasoningLevel ?? null,
      permissionMode: parsedPermissionMode?.success
        ? parsedPermissionMode.data
        : "accept-edits",
      serviceTier: decoded.execution?.serviceTier ?? null,
      waitingOn: { kind: "thread-busy" },
      sendAt: null,
      payload: { kind: "inline" },
      systemNotice: null,
      deliveryMode: "queue",
    });
    appendThreadEventInTransaction(tx, {
      threadId: thread.id,
      type: "client/turn/rejected",
      scope: threadScope(),
      data: {
        requestId: decoded.requestId,
        reason: STEER_CANCELED_REJECTION_REASON,
        message: "Moved pending steer to queue on manual stop",
      },
    });
    movedCount += 1;
  }
  return movedCount;
}
