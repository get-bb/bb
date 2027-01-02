import {
  canHydrateRetainedEventOutputRowsWithinDataByteLimit,
  findLastRootStoredTurnStarted,
  findStoredEventRow as findStoredEventRowRecord,
  getTurnFinalAgentMessageEventRow,
  getStoredTurnRequestEventForTurn,
  getLastStoredTurnRequestEvent,
  getLatestThreadErrorEventRow,
  hydrateRetainedEventOutputRows,
  listLatestTurnFinalAgentMessageEventRows,
  listStoredEventRows as listStoredEventRowRecords,
} from "@bb/db";
import type { DbConnection, StoredEventRow } from "@bb/db";
import { toRecord } from "@bb/core-ui";
import {
  buildThreadEventRow,
  parseStoredThreadEvent,
  turnRequestEventDataSchema,
} from "@bb/domain";
import { threadScope, turnScope } from "@bb/domain";
import type {
  ThreadEvent,
  ThreadEventRow,
  ThreadEventScope,
  ThreadEventType,
} from "@bb/domain";
import { ApiError } from "../../errors.js";

const THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT = 8 * 1024 * 1024;

type StoredEventPayloadRow = Pick<
  StoredEventRow,
  "data" | "sequence" | "threadId" | "type"
>;

interface ListThreadEventRowsArgs {
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
  order?: "asc" | "desc";
  threadId: string;
  types?: readonly ThreadEventType[];
}

interface FindThreadEventArgs {
  afterSeq?: number;
  threadId: string;
  type: ThreadEventType;
}

export function parseStoredEventPayload(
  row: StoredEventPayloadRow,
): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    throw new ApiError(
      500,
      "internal_error",
      `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} is not valid JSON`,
    );
  }

  const record = toRecord(data);
  if (!record) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} is malformed`,
    );
  }

  return record;
}

function parseStoredEventScope(row: StoredEventRow): ThreadEventScope {
  switch (row.scopeKind) {
    case "thread":
      return threadScope();
    case "turn":
      if (row.turnId === null) {
        throw new ApiError(
          500,
          "internal_error",
          `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} has turn scope without turn_id`,
        );
      }
      return turnScope(row.turnId);
    default:
      throw new ApiError(
        500,
        "internal_error",
        `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} has invalid scope_kind`,
      );
  }
}

export function parseStoredEvent(row: StoredEventRow): ThreadEvent {
  return parseStoredThreadEvent({
    type: row.type,
    data: parseStoredEventPayload(row),
    threadId: row.threadId,
    providerThreadId: row.providerThreadId,
    scope: parseStoredEventScope(row),
  });
}

function parseStoredEventRow(row: StoredEventRow): ThreadEventRow {
  return buildThreadEventRow({
    id: row.id,
    scope: parseStoredEventScope(row),
    threadId: row.threadId,
    seq: row.sequence,
    createdAt: row.createdAt,
    event: parseStoredEvent(row),
  });
}

function hydrateRawThreadEventRows(
  db: DbConnection,
  rows: readonly StoredEventRow[],
): StoredEventRow[] {
  if (
    !canHydrateRetainedEventOutputRowsWithinDataByteLimit(
      db,
      rows,
      THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT,
    )
  ) {
    throw new ApiError(
      413,
      "event_data_too_large",
      "Event response exceeds the 8 MiB limit",
    );
  }
  return hydrateRetainedEventOutputRows(db, rows);
}

export function listThreadEventRows(
  db: DbConnection,
  args: ListThreadEventRowsArgs,
): ThreadEventRow[] {
  const rows = listStoredEventRowRecords(db, {
    afterSequence: args.afterSeq,
    beforeSequence: args.beforeSeq,
    limit: args.limit,
    order: args.order,
    threadId: args.threadId,
    types: args.types,
  });
  return hydrateRawThreadEventRows(db, rows).map((row) =>
    parseStoredEventRow(row),
  );
}

export function findThreadEvent(
  db: DbConnection,
  args: FindThreadEventArgs,
): ThreadEventRow | null {
  const row = findStoredEventRowRecord(db, {
    afterSequence: args.afterSeq,
    threadId: args.threadId,
    type: args.type,
  });
  if (!row) {
    return null;
  }
  const [hydrated] = hydrateRawThreadEventRows(db, [row]);
  return parseStoredEventRow(hydrated ?? row);
}

interface GetTurnFinalOutputArgs {
  threadId: string;
  turnId: string;
}

export function getTurnFinalOutput(
  db: DbConnection,
  args: GetTurnFinalOutputArgs,
): { output: string | null; hasEarlierMessages: boolean } {
  const row = getTurnFinalAgentMessageEventRow(db, args);
  if (!row) return { output: null, hasEarlierMessages: false };
  const eventRow = parseStoredEventRow(row);
  const output =
    eventRow.type === "item/completed" &&
    eventRow.data.item.type === "agentMessage" &&
    eventRow.data.item.text.trim().length > 0
      ? eventRow.data.item.text
      : null;
  return { output, hasEarlierMessages: row.hasEarlierMessages };
}

export function getLatestTurnFinalOutput(
  db: DbConnection,
  threadId: string,
): string | null {
  const turn = findLastRootStoredTurnStarted(db, { threadId });
  return turn
    ? getTurnFinalOutput(db, { threadId, turnId: turn.turnId }).output
    : null;
}

export function latestIdleReply(
  db: DbConnection,
  threadId: string,
): { lastAssistantText: string | null; quiet?: true } {
  const turn = findLastRootStoredTurnStarted(db, { threadId });
  if (!turn) return { lastAssistantText: null };
  const key = { threadId, turnId: turn.turnId };
  const lastAssistantText = getTurnFinalOutput(db, key);
  if (lastAssistantText !== null) return { lastAssistantText };
  const row = getStoredTurnRequestEventForTurn(db, key);
  if (!row) return { lastAssistantText, quiet: true };
  const request = turnRequestEventDataSchema.safeParse(
    parseStoredEventPayload(row),
  );
  return request.success &&
    (request.data.initiator === "system" ||
      (request.data.input.length > 0 &&
        request.data.input.every((part) => part.visibility === "agent-only")))
    ? { lastAssistantText, quiet: true }
    : { lastAssistantText };
}

interface ListLatestTurnFinalAgentRepliesArgs {
  limit: number;
  threadId: string;
}

export function listLatestTurnFinalAgentReplies(
  db: DbConnection,
  args: ListLatestTurnFinalAgentRepliesArgs,
): string[] {
  return listLatestTurnFinalAgentMessageEventRows(db, args).flatMap((row) => {
    const eventRow = parseStoredEventRow(row);
    return eventRow.type === "item/completed" &&
      eventRow.data.item.type === "agentMessage"
      ? [eventRow.data.item.text]
      : [];
  });
}

export function getLastThreadErrorMessage(
  db: DbConnection,
  threadId: string,
): string | null {
  const row = getLatestThreadErrorEventRow(db, {
    afterSequence: getLastStoredTurnRequestEvent(db, threadId)?.sequence ?? 0,
    threadId,
  });
  if (!row) return null;
  const eventRow = parseStoredEventRow(row);
  switch (eventRow.type) {
    case "system/error":
      return eventRow.data.message;
    case "provider/error": {
      const text = eventRow.data.detail ?? eventRow.data.message;
      const info = eventRow.data.errorInfo;
      if (info === undefined) return text;
      const facts = [
        info.category,
        info.httpStatusCode === null ? null : `HTTP ${info.httpStatusCode}`,
        info.providerCode,
      ].filter((fact) => fact !== null);
      return `${text} (${facts.join(", ")})`;
    }
    default:
      return null;
  }
}
