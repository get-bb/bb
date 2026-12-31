import {
  promptInputSchema,
  queuedMessageSystemNoticeSchema,
  queuedMessageWaitingOnSchema,
  threadQueuedMessageSchema,
} from "@bb/domain";
import type {
  PermissionMode,
  PromptInput,
  QueuedMessagePayload,
  QueuedMessagePayloadKind,
  QueuedMessageState,
  QueuedMessageSystemNotice,
  QueuedMessageWaitingOn,
  StartedOnBehalfOf,
  StartedOnBehalfOfInitiator,
  ThreadQueuedMessage,
  ThreadCreateOrigin,
} from "@bb/domain";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";

interface StoredQueuedThreadMessageRow {
  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  content: string;
  createdAt: number;
  failureReason: string | null;
  id: string;
  groupWithNext: boolean;
  model: string;
  payloadKind: QueuedMessagePayloadKind;
  reasoningLevel: string;
  retryAttempt: number | null;
  retryOfTurnRequestId: string | null;
  retryReason: string | null;
  permissionMode: PermissionMode;
  sendAt: number | null;
  serviceTier: string;
  senderThreadId: string | null;
  senderUserId: string | null;
  state: QueuedMessageState;
  requestedByInitiator: StartedOnBehalfOfInitiator | null;
  requestedByThreadId: string | null;
  systemNotice: string | null;
  threadId: string;
  updatedAt: number;
  waitingOn: string | null;
}

function parseStoredQueuedThreadMessageContent(
  row: Pick<StoredQueuedThreadMessageRow, "content" | "id" | "threadId">,
): PromptInput[] {
  let content: unknown;
  try {
    content = JSON.parse(row.content);
  } catch {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} is not valid JSON`,
    );
  }

  const parsed = z.array(promptInputSchema).safeParse(content);
  if (!parsed.success) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} is malformed`,
    );
  }

  return parsed.data;
}

export function parseStoredQueuedThreadMessageWaitingOn(
  row: Pick<StoredQueuedThreadMessageRow, "id" | "threadId" | "waitingOn">,
): QueuedMessageWaitingOn | null {
  if (row.waitingOn === null) return null;

  let waitingOn: unknown;
  try {
    waitingOn = JSON.parse(row.waitingOn);
  } catch {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} has a malformed wait`,
    );
  }

  const parsed = queuedMessageWaitingOnSchema.safeParse(waitingOn);
  if (!parsed.success) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} has a malformed wait`,
    );
  }
  return parsed.data;
}

export function parseStoredQueuedThreadMessageSystemNotice(
  row: Pick<StoredQueuedThreadMessageRow, "id" | "systemNotice" | "threadId">,
): QueuedMessageSystemNotice | null {
  if (row.systemNotice === null) return null;
  let notice: unknown;
  try {
    notice = JSON.parse(row.systemNotice);
  } catch {
    notice = null;
  }
  const parsed = queuedMessageSystemNoticeSchema.safeParse(notice);
  if (!parsed.success) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} has a malformed system notice`,
    );
  }
  return parsed.data;
}

/**
 * The requester a queued dispatch was written with, so a drained re-attempt
 * resolves the same author its first attempt did. The two columns are written
 * together; half a pair would silently demote an agent's dispatch to a user's,
 * so it fails rather than degrading to null.
 */
export function storedQueuedThreadMessageRequestedBy(
  row: Pick<
    StoredQueuedThreadMessageRow,
    "id" | "threadId" | "requestedByInitiator" | "requestedByThreadId"
  >,
): StartedOnBehalfOf | null {
  if (row.requestedByInitiator === null && row.requestedByThreadId === null) {
    return null;
  }
  if (row.requestedByInitiator === null || row.requestedByThreadId === null) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} has half a requester`,
    );
  }
  return {
    initiator: row.requestedByInitiator,
    senderThreadId: row.requestedByThreadId,
  };
}

/**
 * Assemble the row's retry columns into the payload union. A `retry` row that
 * is missing either column is a write-side bug, not a shape a reader should
 * paper over, so it fails loudly rather than degrading to `inline`.
 */
function toQueuedMessagePayload(
  row: StoredQueuedThreadMessageRow,
): QueuedMessagePayload {
  if (row.payloadKind === "inline") {
    return { kind: "inline" };
  }
  if (
    row.retryOfTurnRequestId === null ||
    row.retryAttempt === null ||
    row.retryReason === null
  ) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored queued message ${row.id} for thread ${row.threadId} is a retry with no original request`,
    );
  }
  return {
    kind: "retry",
    retryOfTurnRequestId: row.retryOfTurnRequestId,
    attempt: row.retryAttempt,
    reason: row.retryReason,
  };
}

export function toThreadQueuedMessage(
  row: StoredQueuedThreadMessageRow,
): ThreadQueuedMessage {
  const author = resolveDispatchAuthor({
    retrying: row.payloadKind === "retry",
    systemNotice: row.systemNotice !== null,
    senderThreadId: row.senderThreadId,
    startedOnBehalfOf: storedQueuedThreadMessageRequestedBy(row),
  });
  return threadQueuedMessageSchema.parse({
    id: row.id,
    origin: row.origin,
    originPluginId: row.originPluginId,
    initiator: author.initiator,
    senderThreadId: author.senderThreadId,
    senderUserId:
      author.initiator === "user" ? (row.senderUserId ?? undefined) : undefined,
    threadId: row.threadId,
    content: parseStoredQueuedThreadMessageContent(row),
    model: row.model,
    reasoningLevel: row.reasoningLevel,
    permissionMode: row.permissionMode,
    serviceTier: row.serviceTier,
    groupWithNext: row.groupWithNext,
    sendAt: row.sendAt,
    state: row.state,
    waitingOn: parseStoredQueuedThreadMessageWaitingOn(row),
    failureReason: row.failureReason,
    payload: toQueuedMessagePayload(row),
    systemNotice: parseStoredQueuedThreadMessageSystemNotice(row),
    // An `inline` draft stops being editable the moment the drain claims it:
    // the row is on its way to a provider and a rewrite would be lost.
    editable:
      row.payloadKind === "inline" &&
      row.state !== "claimed" &&
      row.systemNotice === null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
