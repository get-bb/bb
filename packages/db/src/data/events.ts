import { markThreadPruningWork } from "./thread-pruning-work.js";
import { isBeforeLatestThreadEvent } from "./event-pruning-guards.js";
import { rewindResolvedItemPruning } from "./resolved-item-pruning.js";
import { acquireProjectAttachmentOwnership } from "./project-attachments.js";
import {
  storedAttachmentPaths,
  type ProjectAttachmentOwnershipMode,
} from "@bb/domain";
import {
  and,
  desc,
  eq,
  fillPlaceholders,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  notExists,
  notInArray,
  or,
  placeholder,
  sql,
} from "drizzle-orm";
import type { Placeholder, SQL } from "drizzle-orm";
import type {
  ClientTurnRequestId,
  PromptInput,
  ThreadEvent,
  StoredThreadEventDataForType,
  ThreadEventItemType,
  ThreadEventScope,
  ThreadEventScopeKind,
  ThreadEventType,
} from "@bb/domain";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  THREAD_CONTEXT_CLEAR_OPERATION,
  clientTurnRequestIdSchema,
  getThreadEventScopeTurnId,
  parseStoredThreadEvent,
  threadEventTypeValues,
} from "@bb/domain";
import {
  afterCommit,
  prepareCachedQuery,
  prepareCachedQueryVariant,
  rootConnectionOf,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import {
  findAppendedEventRows,
  rememberAppendedEventRow,
} from "./appended-event-rows.js";
import { alias, unionAll } from "drizzle-orm/sqlite-core";
import type Database from "better-sqlite3";
import type { DbNotifier } from "../notifier.js";
import {
  environments,
  events,
  threadDynamicContextFileStates,
  threadSearchSegments,
  threads,
} from "../schema.js";
import { createEventId } from "../ids.js";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../retained-event-output.js";
import { truncatedEventDataColumn } from "./event-output-truncation.js";
import {
  bumpThreadEventRewriteGeneration,
  getDatabaseDataVersion,
  getThreadEventRewriteGeneration,
} from "./event-rewrite-generation.js";
import { resetThreadTimeline } from "./thread-timelines.js";
import { deriveStoredEventItemFieldsFromSource } from "../stored-event-item-fields.js";
import {
  listRuntimeHostThreadIds,
  upsertThreadSearchSegments,
  type UpsertThreadSearchSegmentInput,
  upsertThreadSearchSegmentBatch,
} from "./threads.js";
import {
  copyRetainedEventOutputs,
  insertPreparedRetainedEventOutput,
  prepareCompletedEventOutputData,
  storedEventOutputMayBeCapped,
} from "./retained-event-outputs.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";

const STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE = 250;
const turnRequestIdSql = sql<string>`json_extract(${events.data}, '$.requestId')`;
const ITEM_EVENT_TYPES = threadEventTypeValues.filter((type) =>
  type.startsWith("item/"),
);

const isRootTurnStartedEventData = isNull(events.parentToolCallId);
const isNotNestedTurnUsageEvent = sql`NOT EXISTS (
  SELECT 1
  FROM events AS nested_turn_started
  WHERE nested_turn_started.thread_id = ${events.threadId}
    AND nested_turn_started.turn_id = ${events.turnId}
    AND nested_turn_started.type = 'turn/started'
    AND nested_turn_started.parent_tool_call_id IS NOT NULL
)`;

const isNotSupersededBackgroundTaskProgress = sql`NOT (
  ${events.type} = 'item/backgroundTask/progress'
  AND EXISTS (
    SELECT 1
    FROM events AS newer_task_state
    WHERE newer_task_state.thread_id = ${events.threadId}
      AND newer_task_state.item_kind = 'backgroundTask'
      AND newer_task_state.item_id = ${events.itemId}
      AND newer_task_state.type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
      AND newer_task_state.sequence > ${events.sequence}
  )
)`;

type SqlValue<T> = T | Placeholder;

function isNotSupersededBackgroundTaskProgressBefore(
  beforeSequence: SqlValue<number> | undefined,
): SQL {
  if (beforeSequence === undefined)
    return isNotSupersededBackgroundTaskProgress;
  return sql`NOT (
    ${events.type} = 'item/backgroundTask/progress'
    AND EXISTS (
      SELECT 1 FROM events AS newer_task_state
      WHERE newer_task_state.thread_id = ${events.threadId}
        AND newer_task_state.item_kind = 'backgroundTask'
        AND newer_task_state.item_id = ${events.itemId}
        AND newer_task_state.type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
        AND newer_task_state.sequence > ${events.sequence}
        AND newer_task_state.sequence < ${beforeSequence}
    )
  )`;
}

export interface InsertEventInput {
  threadId: string;
  environmentId?: string | null;
  scope: ThreadEventScope;
  providerThreadId?: string | null;
  sequence: number;
  type: ThreadEventType;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  createdAt?: number;
  data: string;
}

export interface InsertEventsResult {
  insertedCount: number;
  insertedInputIndexes: number[];
}

export interface AppendDaemonEventInput {
  data: string;
  environmentId: string | null;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  providerThreadId: string | null;
  scope: ThreadEventScope;
  threadId: string;
  type: ThreadEventType;
}

export interface AcceptedDaemonEvent {
  sequence: number;
  threadId: string;
}

export interface AppendDaemonEventsResult {
  acceptedEvents: AcceptedDaemonEvent[];
  insertedInputIndexes: number[];
  skippedTurnUnstartedInputIndexes: number[];
}

interface ItemLifecycleLookupKey {
  itemId: string;
  threadId: string;
}

interface LatestItemLifecycleRow extends ItemLifecycleLookupKey {
  type: "item/started" | "item/completed" | "item/backgroundTask/completed";
}

const TERMINAL_ITEM_EVENT_TYPES = [
  "item/completed",
  "item/backgroundTask/completed",
] as const satisfies readonly ThreadEventType[];

function isTerminalItemEventType(
  type: ThreadEventType,
): type is (typeof TERMINAL_ITEM_EVENT_TYPES)[number] {
  return type === "item/completed" || type === "item/backgroundTask/completed";
}

function buildItemLifecycleKey(args: ItemLifecycleLookupKey): string {
  return `${args.threadId}\0${args.itemId}`;
}

function collectTerminalItemLookupKeys(
  eventInputs: readonly AppendDaemonEventInput[],
): ItemLifecycleLookupKey[] {
  return eventInputs.flatMap((input) =>
    input.itemId !== null && isTerminalItemEventType(input.type)
      ? [{ itemId: input.itemId, threadId: input.threadId }]
      : [],
  );
}

function listLatestItemLifecycleRows(
  db: DbQueryConnection,
  lookupKeys: readonly ItemLifecycleLookupKey[],
): LatestItemLifecycleRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: buildItemLifecycleKey,
    fixedVariableCount: 0,
    queryBatch: (keys) => {
      const requestedValues = sql.join(
        keys.map((key) => sql`(${key.threadId}, ${key.itemId})`),
        sql`, `,
      );
      return db.all<LatestItemLifecycleRow>(sql`
        WITH requested_item(thread_id, item_id) AS (
          VALUES ${requestedValues}
        )
        SELECT
          lifecycle.thread_id AS threadId,
          lifecycle.item_id AS itemId,
          lifecycle.type AS type
        FROM requested_item requested
        JOIN ${events} AS lifecycle
          INDEXED BY events_item_lifecycle_thread_item_sequence_idx
          ON lifecycle.thread_id = requested.thread_id
          AND lifecycle.item_id = requested.item_id
        WHERE lifecycle.type IN (
          'item/started',
          'item/completed',
          'item/backgroundTask/completed'
        )
          AND lifecycle.sequence = (
            SELECT MAX(candidate.sequence)
            FROM ${events} AS candidate
              INDEXED BY events_item_lifecycle_thread_item_sequence_idx
            WHERE candidate.thread_id = requested.thread_id
              AND candidate.item_id = requested.item_id
              AND candidate.type IN (
                'item/started',
                'item/completed',
                'item/backgroundTask/completed'
              )
          )
      `);
    },
    values: lookupKeys,
    variableCountPerValue: 2,
  });
}

export interface MissingStoredTurnStartedDetails {
  eventType: ThreadEventType;
  scopeKind: ThreadEventScopeKind;
  threadId: string;
  turnId: string;
}

export class MissingStoredTurnStartedError extends Error {
  readonly details: MissingStoredTurnStartedDetails;

  constructor(details: MissingStoredTurnStartedDetails) {
    super(
      `Cannot append ${details.eventType} for turn ${details.turnId} before turn/started is stored`,
    );
    this.name = "MissingStoredTurnStartedError";
    this.details = details;
  }
}

export type AppendStoredThreadEventArgs<
  TType extends ThreadEventType = ThreadEventType,
> = {
  [TEventType in TType]: {
    createdAt?: number;
    data: StoredThreadEventDataForType<TEventType>;
    environmentId?: string | null;
    providerThreadId?: string | null;
    scope: ThreadEventScope;
    threadId: string;
    type: TEventType;
  };
}[TType];

export interface StoredTurnRequestEventRow {
  data: string;
  sequence: number;
  threadId: string;
  type: ThreadEventType;
}

export interface DeleteThreadEventSuffixArgs {
  cutoffSequence: number;
  oldMaxSequence: number;
  threadId: string;
}

export interface DeleteThreadEventSuffixResult {
  deletedEventCount: number;
}

export function deleteThreadEventSuffixInTransaction(
  db: DbTransaction,
  args: DeleteThreadEventSuffixArgs,
): DeleteThreadEventSuffixResult {
  db.delete(threadSearchSegments)
    .where(
      and(
        eq(threadSearchSegments.threadId, args.threadId),
        gte(threadSearchSegments.sourceSeq, args.cutoffSequence),
        lte(threadSearchSegments.sourceSeq, args.oldMaxSequence),
      ),
    )
    .run();
  db.delete(threadDynamicContextFileStates)
    .where(eq(threadDynamicContextFileStates.threadId, args.threadId))
    .run();
  const result = db
    .delete(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.cutoffSequence),
        lte(events.sequence, args.oldMaxSequence),
      ),
    )
    .run();
  if (result.changes > 0) {
    bumpThreadEventRewriteGeneration(db, args.threadId);
    resetThreadTimeline(db, args.threadId);
    rewindResolvedItemPruning(db, {
      threadId: args.threadId,
      beforeSequence: args.cutoffSequence,
    });
    markThreadPruningWork(db, [args.threadId]);
  }
  return { deletedEventCount: result.changes };
}

const SUFFIX_SETTLEMENT_ITEM_KINDS = [
  {
    settlementType: "item/backgroundTask/completed",
    itemEvents: sql.raw(
      "events AS item_event INDEXED BY events_background_task_thread_type_item_sequence_idx",
    ),
    itemKind: sql.raw("item_event.item_kind = 'backgroundTask'"),
  },
  {
    settlementType: "item/delegation/completed",
    itemEvents: sql.raw(
      "events AS item_event INDEXED BY events_delegating_item_lookup_idx",
    ),
    itemKind: sql.raw("item_event.item_kind IN ('toolCall', 'delegation')"),
  },
] as const satisfies ReadonlyArray<{
  settlementType: ThreadEventType;
  itemEvents: SQL;
  itemKind: SQL;
}>;

export function listThreadEventSuffixBackgroundSettlementRows(
  db: DbQueryConnection,
  args: DeleteThreadEventSuffixArgs,
): StoredEventRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  return SUFFIX_SETTLEMENT_ITEM_KINDS.flatMap((kind) => {
    const sameItemEvent = (condition: SQL) => sql`(
      SELECT 1 FROM ${kind.itemEvents}
      WHERE item_event.thread_id = ${events.threadId}
        AND item_event.item_id = ${events.itemId}
        AND ${kind.itemKind}
        AND ${condition}
    )`;
    return db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, kind.settlementType),
          gte(events.sequence, args.cutoffSequence),
          lte(events.sequence, args.oldMaxSequence),
          isNotNull(events.itemId),
          sql`EXISTS ${sameItemEvent(
            sql`item_event.type = ${startedType} AND item_event.sequence < ${args.cutoffSequence}`,
          )}`,
          sql`NOT EXISTS ${sameItemEvent(
            sql`item_event.type = ${kind.settlementType} AND item_event.sequence < ${args.cutoffSequence}`,
          )}`,
          sql`NOT EXISTS ${sameItemEvent(
            sql`item_event.type = ${kind.settlementType} AND item_event.sequence > ${events.sequence} AND item_event.sequence <= ${args.oldMaxSequence}`,
          )}`,
        ),
      )
      .all();
  }).sort((left, right) => left.sequence - right.sequence);
}

export interface ListThreadIdsWithLatestHostDaemonRestartInterruptionArgs {
  threadIds: readonly string[];
}

interface InsertStoredEventRowArgs {
  attachmentOwnership: ProjectAttachmentOwnershipMode;
  writtenAt: number;
  conflict: "error" | "ignore";
  createdAt: number;
  data: string;
  environmentId: string | null;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  providerThreadId: string | null;
  scopeKind: ThreadEventScopeKind;
  sequence: number;
  threadId: string;
  turnId: string | null;
  type: ThreadEventType;
}

interface InsertStoredEventRowResult {
  id: string;
  inserted: boolean;
}

function insertStoredEventRow(
  db: DbQueryConnection,
  args: InsertStoredEventRowArgs,
): InsertStoredEventRowResult {
  const id = createEventId();
  const prepared = prepareCompletedEventOutputData({
    createdAt: args.createdAt,
    data: args.data,
    itemKind: args.itemKind,
    type: args.type,
  });
  const conflict = args.conflict;
  const result = prepareCachedQueryVariant(
    db,
    `events.insertStoredEventRow:${conflict}`,
    (connection) => {
      const query = connection.insert(events).values({
        id: placeholder("id"),
        threadId: placeholder("threadId"),
        environmentId: placeholder("environmentId"),
        scopeKind: placeholder("scopeKind"),
        turnId: placeholder("turnId"),
        providerThreadId: placeholder("providerThreadId"),
        sequence: placeholder("sequence"),
        type: placeholder("type"),
        itemId: placeholder("itemId"),
        itemKind: placeholder("itemKind"),
        parentToolCallId: placeholder("parentToolCallId"),
        data: placeholder("data"),
        createdAt: placeholder("createdAt"),
      });
      return (
        conflict === "ignore" ? query.onConflictDoNothing() : query
      ).prepare();
    },
  ).run({
    id,
    threadId: args.threadId,
    environmentId: args.environmentId,
    scopeKind: args.scopeKind,
    turnId: args.turnId,
    providerThreadId: args.providerThreadId,
    sequence: args.sequence,
    type: args.type,
    itemId: args.itemId,
    itemKind: args.itemKind,
    parentToolCallId: args.parentToolCallId,
    data: prepared.data,
    createdAt: args.createdAt,
  });
  if (result.changes === 0) {
    return { id, inserted: false };
  }
  const root = rootConnectionOf(db);
  if (root !== undefined) {
    const row: StoredEventRow = {
      createdAt: args.createdAt,
      data: prepared.data,
      id,
      itemId: args.itemId,
      itemKind: args.itemKind,
      parentToolCallId: args.parentToolCallId,
      providerThreadId: args.providerThreadId,
      scopeKind: args.scopeKind,
      sequence: args.sequence,
      threadId: args.threadId,
      turnId: args.turnId,
      type: args.type,
    };
    afterCommit(db, () => rememberAppendedEventRow(root, row));
  }
  if (args.type === "client/turn/requested") {
    acquireProjectAttachmentOwnership(
      db,
      args.threadId,
      storedAttachmentPaths(args.data),
      args.attachmentOwnership,
    );
  }
  if (
    prepared.retainedOutput !== null &&
    prepared.retainedOutput.expiresAt > args.writtenAt
  ) {
    insertPreparedRetainedEventOutput(db, {
      eventId: id,
      output: prepared.retainedOutput,
    });
  }
  return { id, inserted: true };
}

export function insertEvents(
  db: DbConnection,
  notifier: DbNotifier,
  eventInputs: InsertEventInput[],
): InsertEventsResult {
  if (eventInputs.length === 0) {
    return {
      insertedCount: 0,
      insertedInputIndexes: [],
    };
  }

  const eventTypesByThreadId = new Map<string, Set<ThreadEventType>>();
  const result = db.transaction(
    (tx) => {
      let insertedCount = 0;
      const insertedInputIndexes: number[] = [];
      const highWaterMarks = getHighWaterMarks(tx, [
        ...new Set(eventInputs.map((input) => input.threadId)),
      ]);
      for (const [index, input] of eventInputs.entries()) {
        const createdAt = input.createdAt ?? Date.now();
        const turnId = getThreadEventScopeTurnId(input.scope) ?? null;
        const insertResult = insertStoredEventRow(tx, {
          writtenAt: createdAt,
          attachmentOwnership: "required",
          conflict: "ignore",
          createdAt,
          data: input.data,
          environmentId: input.environmentId ?? null,
          itemId: input.itemId,
          itemKind: input.itemKind,
          parentToolCallId: input.parentToolCallId,
          providerThreadId: input.providerThreadId ?? null,
          scopeKind: input.scope.kind,
          sequence: input.sequence,
          threadId: input.threadId,
          turnId,
          type: input.type,
        });
        if (insertResult.inserted) {
          insertedCount += 1;
          insertedInputIndexes.push(index);
          const highWaterMark = highWaterMarks[input.threadId];
          if (highWaterMark !== undefined && input.sequence <= highWaterMark) {
            bumpThreadEventRewriteGeneration(tx, input.threadId);
            resetThreadTimeline(tx, input.threadId);
            rewindResolvedItemPruning(tx, {
              threadId: input.threadId,
              beforeSequence: input.sequence,
            });
          }
          const eventTypes = eventTypesByThreadId.get(input.threadId);
          if (eventTypes) {
            eventTypes.add(input.type);
          } else {
            eventTypesByThreadId.set(input.threadId, new Set([input.type]));
          }
        }
      }
      markThreadPruningWork(tx, eventTypesByThreadId.keys());
      return { insertedCount, insertedInputIndexes };
    },
    { behavior: "immediate" },
  );

  for (const [threadId, eventTypes] of eventTypesByThreadId) {
    notifier.notifyThread(threadId, ["events-appended"], {
      eventTypes: Array.from(eventTypes),
      timelineSequence: getLatestThreadSequence(db, { threadId }),
    });
  }

  return result;
}

function buildThreadTurnKey(args: ThreadTurnKey): string {
  return `${args.threadId}\0${args.turnId}`;
}

function listUniqueThreadTurnKeys(
  keys: readonly ThreadTurnKey[],
): ThreadTurnKey[] {
  const uniqueKeys: ThreadTurnKey[] = [];
  const seenKeys = new Set<string>();

  for (const key of keys) {
    const lookupKey = buildThreadTurnKey(key);
    if (seenKeys.has(lookupKey)) {
      continue;
    }
    seenKeys.add(lookupKey);
    uniqueKeys.push(key);
  }

  return uniqueKeys;
}

function collectDaemonTurnStartLookupKeys(
  eventInputs: readonly AppendDaemonEventInput[],
): ThreadTurnKey[] {
  const keys: ThreadTurnKey[] = [];

  for (const input of eventInputs) {
    const turnId = getThreadEventScopeTurnId(input.scope);
    if (turnId === undefined) {
      continue;
    }
    keys.push({ threadId: input.threadId, turnId });
  }

  return keys;
}

function listStoredTurnStartedKeySet(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
): Set<string> {
  return new Set(
    listStoredTurnStartedKeys(db, { keys }).map((key) =>
      buildThreadTurnKey(key),
    ),
  );
}

const ORPHAN_DROPPABLE_TURN_EVENT_TYPES: ReadonlySet<ThreadEventType> = new Set(
  [
    "thread/tokenUsage/updated",
    "thread/contextWindowUsage/updated",
    "provider/unhandled",
  ],
);

type DaemonTurnStartDisposition =
  "append" | "skip-duplicate-turn-start" | "skip-orphan-snapshot";

function resolveDaemonTurnStartDisposition(
  input: AppendDaemonEventInput,
  startedTurnKeys: ReadonlySet<string>,
): DaemonTurnStartDisposition {
  const turnId = getThreadEventScopeTurnId(input.scope);
  if (turnId === undefined) {
    return "append";
  }

  const key = buildThreadTurnKey({ threadId: input.threadId, turnId });
  if (input.type === "turn/started") {
    return startedTurnKeys.has(key) ? "skip-duplicate-turn-start" : "append";
  }

  if (startedTurnKeys.has(key)) {
    return "append";
  }

  if (ORPHAN_DROPPABLE_TURN_EVENT_TYPES.has(input.type)) {
    return "skip-orphan-snapshot";
  }

  throw new MissingStoredTurnStartedError({
    eventType: input.type,
    scopeKind: input.scope.kind,
    threadId: input.threadId,
    turnId,
  });
}

function isStoredEventPayload(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractVisiblePromptText(input: readonly PromptInput[]): string {
  return input
    .filter((part) => part.visibility !== "agent-only")
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

function buildThreadEventSearchSegment(args: {
  sequence: number;
  sourceKind: UpsertThreadSearchSegmentInput["sourceKind"];
  text: string;
  threadId: string;
}): UpsertThreadSearchSegmentInput[] {
  const text = args.text.trim();
  if (text.length === 0) {
    return [];
  }
  return [
    {
      threadId: args.threadId,
      sourceKind: args.sourceKind,
      sourceKey: `event:${args.sequence}`,
      sourceSeq: args.sequence,
      text,
    },
  ];
}

function listThreadSearchSegmentsForStoredEventArgs(args: {
  eventArgs: AppendStoredThreadEventArgs;
  sequence: number;
}): UpsertThreadSearchSegmentInput[] {
  switch (args.eventArgs.type) {
    case "client/turn/requested":
      return buildThreadEventSearchSegment({
        threadId: args.eventArgs.threadId,
        sequence: args.sequence,
        sourceKind: "user_message",
        text: extractVisiblePromptText(args.eventArgs.data.input),
      });
    case "item/completed":
      if (
        args.eventArgs.data.item.type === "userMessage" &&
        args.eventArgs.data.item.external
      ) {
        return buildThreadEventSearchSegment({
          threadId: args.eventArgs.threadId,
          sequence: args.sequence,
          sourceKind: "user_message",
          text: args.eventArgs.data.item.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join(""),
        });
      }
      if (args.eventArgs.data.item.type !== "agentMessage") {
        return [];
      }
      return buildThreadEventSearchSegment({
        threadId: args.eventArgs.threadId,
        sequence: args.sequence,
        sourceKind: "assistant_message",
        text: args.eventArgs.data.item.text,
      });
    case "system/manager/user_message":
      return buildThreadEventSearchSegment({
        threadId: args.eventArgs.threadId,
        sequence: args.sequence,
        sourceKind: "system_message",
        text: args.eventArgs.data.text,
      });
    default:
      return [];
  }
}

function canProduceThreadSearchSegments(args: {
  itemKind: ThreadEventItemType | null;
  type: ThreadEventType;
}): boolean {
  switch (args.type) {
    case "client/turn/requested":
    case "system/manager/user_message":
      return true;
    case "item/completed":
      return (
        args.itemKind === "agentMessage" ||
        args.itemKind === "userMessage" ||
        args.itemKind === null
      );
    default:
      return false;
  }
}

function listThreadSearchSegmentsForThreadEvent(args: {
  event: ThreadEvent;
  sequence: number;
}): UpsertThreadSearchSegmentInput[] {
  switch (args.event.type) {
    case "client/turn/requested":
      return buildThreadEventSearchSegment({
        threadId: args.event.threadId,
        sequence: args.sequence,
        sourceKind: "user_message",
        text: extractVisiblePromptText(args.event.input),
      });
    case "item/completed":
      if (args.event.item.type === "userMessage" && args.event.item.external) {
        return buildThreadEventSearchSegment({
          threadId: args.event.threadId,
          sequence: args.sequence,
          sourceKind: "user_message",
          text: args.event.item.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join(""),
        });
      }
      if (args.event.item.type !== "agentMessage") {
        return [];
      }
      return buildThreadEventSearchSegment({
        threadId: args.event.threadId,
        sequence: args.sequence,
        sourceKind: "assistant_message",
        text: args.event.item.text,
      });
    case "system/manager/user_message":
      return buildThreadEventSearchSegment({
        threadId: args.event.threadId,
        sequence: args.sequence,
        sourceKind: "system_message",
        text: args.event.text,
      });
    default:
      return [];
  }
}

function parseDaemonThreadEvent(
  input: AppendDaemonEventInput,
): ThreadEvent | null {
  if (!canProduceThreadSearchSegments(input)) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(input.data);
  } catch {
    return null;
  }
  if (!isStoredEventPayload(data)) {
    return null;
  }
  try {
    return parseStoredThreadEvent({
      data,
      providerThreadId: input.providerThreadId,
      scope: input.scope,
      threadId: input.threadId,
      type: input.type,
    });
  } catch {
    return null;
  }
}

export function appendDaemonEventsInTransaction(
  db: DbTransaction,
  eventInputs: readonly AppendDaemonEventInput[],
): AppendDaemonEventsResult {
  if (eventInputs.length === 0) {
    return {
      acceptedEvents: [],
      insertedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    };
  }

  const threadIds = [...new Set(eventInputs.map((input) => input.threadId))];
  const highWaterMarks = getHighWaterMarks(db, threadIds);
  const nextSequencesByThreadId = new Map(
    threadIds.map((threadId) => [
      threadId,
      (highWaterMarks[threadId] ?? 0) + 1,
    ]),
  );
  const acceptedEvents: AcceptedDaemonEvent[] = [];
  const insertedInputIndexes: number[] = [];
  const skippedTurnUnstartedInputIndexes: number[] = [];

  const startedTurnKeys = listStoredTurnStartedKeySet(
    db,
    collectDaemonTurnStartLookupKeys(eventInputs),
  );
  const settledItemKeys = new Set(
    listLatestItemLifecycleRows(db, collectTerminalItemLookupKeys(eventInputs))
      .filter((row) => isTerminalItemEventType(row.type))
      .map(buildItemLifecycleKey),
  );
  const now = Date.now();
  for (const [index, input] of eventInputs.entries()) {
    if (input.type === "turn/diff/updated") continue;
    const turnStartDisposition = resolveDaemonTurnStartDisposition(
      input,
      startedTurnKeys,
    );
    if (turnStartDisposition === "skip-orphan-snapshot") {
      skippedTurnUnstartedInputIndexes.push(index);
      continue;
    }
    if (turnStartDisposition === "skip-duplicate-turn-start") {
      continue;
    }

    const turnId = getThreadEventScopeTurnId(input.scope) ?? null;
    const itemLifecycleKey =
      input.itemId === null
        ? null
        : buildItemLifecycleKey({
            itemId: input.itemId,
            threadId: input.threadId,
          });
    if (input.type === "item/started" && itemLifecycleKey !== null) {
      settledItemKeys.delete(itemLifecycleKey);
    } else if (
      isTerminalItemEventType(input.type) &&
      itemLifecycleKey !== null
    ) {
      if (settledItemKeys.has(itemLifecycleKey)) {
        continue;
      }
      settledItemKeys.add(itemLifecycleKey);
    }

    const sequence = nextSequencesByThreadId.get(input.threadId);
    if (sequence === undefined) {
      throw new Error(`Missing event sequence for thread: ${input.threadId}`);
    }
    insertStoredEventRow(db, {
      attachmentOwnership: "required",
      conflict: "error",
      createdAt: now,
      writtenAt: now,
      data: input.data,
      environmentId: input.environmentId,
      itemId: input.itemId,
      itemKind: input.itemKind,
      parentToolCallId: input.parentToolCallId,
      providerThreadId: input.providerThreadId,
      scopeKind: input.scope.kind,
      sequence,
      threadId: input.threadId,
      turnId,
      type: input.type,
    });
    const event = parseDaemonThreadEvent(input);
    if (event !== null) {
      upsertThreadSearchSegments(db, {
        updatedAt: now,
        segments: listThreadSearchSegmentsForThreadEvent({
          event,
          sequence,
        }),
      });
    }

    const acceptedEvent: AcceptedDaemonEvent = {
      sequence,
      threadId: input.threadId,
    };
    acceptedEvents.push(acceptedEvent);
    insertedInputIndexes.push(index);
    if (input.type === "turn/started") {
      const turnId = getThreadEventScopeTurnId(input.scope);
      if (turnId !== undefined) {
        startedTurnKeys.add(
          buildThreadTurnKey({ threadId: input.threadId, turnId }),
        );
      }
    }
    nextSequencesByThreadId.set(input.threadId, sequence + 1);
  }

  markThreadPruningWork(
    db,
    acceptedEvents.map((event) => event.threadId),
  );
  return {
    acceptedEvents,
    insertedInputIndexes,
    skippedTurnUnstartedInputIndexes,
  };
}

export type StoredEventRowMetadata = Omit<StoredEventRow, "data">;

export interface CopyStoredThreadEventsArgs {
  rows: readonly StoredEventRowMetadata[];
  targetEnvironmentId: string | null;
  targetThreadId: string;
}

const COPY_EVENT_BATCH_SIZE = 1_000;

function copyReadsEventData(row: StoredEventRowMetadata): boolean {
  return (
    row.type === "client/turn/requested" || canProduceThreadSearchSegments(row)
  );
}

function listRewritableCopySourceIds(
  db: DbQueryConnection,
  rows: readonly StoredEventRowMetadata[],
): Set<string> {
  const ids = rows.filter(storedEventOutputMayBeCapped).map((row) => row.id);
  if (ids.length === 0) {
    return new Set();
  }
  return new Set(
    db
      .all<{ id: string }>(
        sql`SELECT source.id AS id
          FROM json_each(${JSON.stringify(ids)}) AS candidate
          JOIN ${events} AS source ON source.id = candidate.value
          WHERE octet_length(source.data) > ${COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS}`,
      )
      .map((row) => row.id),
  );
}

function readCopySourceData(
  db: DbQueryConnection,
  ids: readonly string[],
): Map<string, string> {
  const data = new Map<string, string>();
  for (let start = 0; start < ids.length; start += COPY_EVENT_BATCH_SIZE) {
    for (const row of db.all<{ data: string; id: string }>(
      sql`SELECT source.id AS id, source.data AS data
        FROM json_each(${JSON.stringify(ids.slice(start, start + COPY_EVENT_BATCH_SIZE))}) AS candidate
        JOIN ${events} AS source ON source.id = candidate.value`,
    )) {
      data.set(row.id, row.data);
    }
  }
  return data;
}

interface CopiedEventRowValues {
  createdAt: number;
  environmentId: string | null;
  id: string;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  providerThreadId: string | null;
  scopeKind: ThreadEventScopeKind;
  sequence: number;
  sourceId: string;
  threadId: string;
  turnId: string | null;
  type: ThreadEventType;
}

function insertCopiedEventRowsFromSource(
  db: DbQueryConnection,
  rows: readonly CopiedEventRowValues[],
): void {
  if (rows.length === 0) {
    return;
  }
  const result = db.run(sql`INSERT INTO events
    (id, thread_id, environment_id, scope_kind, turn_id, provider_thread_id, sequence, type, item_id, item_kind, parent_tool_call_id, data, created_at)
    SELECT
      copied.value ->> '$.id',
      copied.value ->> '$.threadId',
      copied.value ->> '$.environmentId',
      copied.value ->> '$.scopeKind',
      copied.value ->> '$.turnId',
      copied.value ->> '$.providerThreadId',
      copied.value ->> '$.sequence',
      copied.value ->> '$.type',
      copied.value ->> '$.itemId',
      copied.value ->> '$.itemKind',
      copied.value ->> '$.parentToolCallId',
      source.data,
      copied.value ->> '$.createdAt'
    FROM json_each(${JSON.stringify(rows)}) AS copied
    JOIN ${events} AS source ON source.id = copied.value ->> '$.sourceId'
    ORDER BY copied.key`);
  if (result.changes !== rows.length) {
    throw new Error("Expected copied event row to be inserted");
  }
}

export function copyStoredThreadEventsInTransaction(
  db: DbTransaction,
  args: CopyStoredThreadEventsArgs,
): number {
  if (args.rows.length === 0) {
    return 0;
  }
  const highWaterMarks = getHighWaterMarks(db, [args.targetThreadId]);
  let sequence = (highWaterMarks[args.targetThreadId] ?? 0) + 1;
  const now = Date.now();
  const rewritable = listRewritableCopySourceIds(db, args.rows);
  const sourceData = readCopySourceData(
    db,
    args.rows
      .filter((row) => rewritable.has(row.id) || copyReadsEventData(row))
      .map((row) => row.id),
  );
  const copiedIds: { sourceEventId: string; targetEventId: string }[] = [];
  const segments: UpsertThreadSearchSegmentInput[] = [];
  let pending: CopiedEventRowValues[] = [];
  const flush = () => {
    insertCopiedEventRowsFromSource(db, pending);
    pending = [];
  };
  for (const row of args.rows) {
    const data = sourceData.get(row.id);
    const values = {
      createdAt: row.createdAt,
      environmentId: args.targetEnvironmentId,
      itemId: row.itemId,
      itemKind: row.itemKind,
      parentToolCallId: row.parentToolCallId,
      providerThreadId: row.providerThreadId,
      scopeKind: row.scopeKind,
      sequence,
      threadId: args.targetThreadId,
      turnId: row.turnId,
      type: row.type,
    };
    let targetEventId: string;
    if (rewritable.has(row.id) && data !== undefined) {
      flush();
      const insertResult = insertStoredEventRow(db, {
        ...values,
        writtenAt: now,
        attachmentOwnership: "best-effort",
        conflict: "error",
        data,
      });
      if (!insertResult.inserted) {
        throw new Error("Expected copied event row to be inserted");
      }
      targetEventId = insertResult.id;
    } else {
      targetEventId = createEventId();
      pending.push({ ...values, id: targetEventId, sourceId: row.id });
      if (pending.length >= COPY_EVENT_BATCH_SIZE) {
        flush();
      }
      if (row.type === "client/turn/requested" && data !== undefined) {
        acquireProjectAttachmentOwnership(
          db,
          args.targetThreadId,
          storedAttachmentPaths(data),
          "best-effort",
        );
      }
    }
    copiedIds.push({ sourceEventId: row.id, targetEventId });
    const event =
      data === undefined
        ? null
        : parseDaemonThreadEvent({
            data,
            environmentId: args.targetEnvironmentId,
            itemId: row.itemId,
            itemKind: row.itemKind,
            parentToolCallId: row.parentToolCallId,
            providerThreadId: row.providerThreadId,
            scope:
              row.turnId === null
                ? { kind: "thread" }
                : { kind: "turn", turnId: row.turnId },
            threadId: args.targetThreadId,
            type: row.type,
          });
    if (event !== null) {
      segments.push(
        ...listThreadSearchSegmentsForThreadEvent({ event, sequence }),
      );
    }
    sequence += 1;
  }
  flush();
  upsertThreadSearchSegmentBatch(db, { segments, updatedAt: now });
  copyRetainedEventOutputs(db, { copiedAt: now, events: copiedIds });
  markThreadPruningWork(db, [args.targetThreadId]);
  return args.rows.length;
}

export function appendStoredThreadEventInTransaction<
  TType extends ThreadEventType,
>(db: DbTransaction, args: AppendStoredThreadEventArgs<TType>): number;
export function appendStoredThreadEventInTransaction(
  db: DbTransaction,
  args: AppendStoredThreadEventArgs,
): number {
  const [sequence] = appendStoredThreadEventsInTransaction(db, [args]);
  if (sequence === undefined) {
    throw new Error("Expected one appended thread event sequence");
  }
  return sequence;
}

export function appendStoredThreadEventsInTransaction(
  db: DbTransaction,
  eventArgs: readonly AppendStoredThreadEventArgs[],
): number[] {
  if (eventArgs.length === 0) {
    return [];
  }

  const now = Date.now();
  const threadIds = [...new Set(eventArgs.map((args) => args.threadId))];
  const highWaterMarks = getHighWaterMarks(db, threadIds);
  const nextSequencesByThreadId = new Map(
    threadIds.map((threadId) => [
      threadId,
      (highWaterMarks[threadId] ?? 0) + 1,
    ]),
  );

  const sequences: number[] = [];
  for (const args of eventArgs) {
    const sequence = nextSequencesByThreadId.get(args.threadId);
    if (sequence === undefined) {
      throw new Error(`Missing event sequence for thread: ${args.threadId}`);
    }

    const itemFields = deriveStoredEventItemFieldsFromSource({
      type: args.type,
      item: "item" in args.data ? args.data.item : undefined,
      itemId: "itemId" in args.data ? args.data.itemId : undefined,
      parentToolCallId:
        "parentToolCallId" in args.data
          ? args.data.parentToolCallId
          : undefined,
    });
    const turnId = getThreadEventScopeTurnId(args.scope) ?? null;

    insertStoredEventRow(db, {
      attachmentOwnership: "required",
      conflict: "error",
      createdAt: args.createdAt ?? now,
      writtenAt: now,
      data: JSON.stringify(args.data),
      environmentId: args.environmentId ?? null,
      itemId: itemFields.itemId,
      itemKind: itemFields.itemKind,
      parentToolCallId: itemFields.parentToolCallId,
      providerThreadId: args.providerThreadId ?? null,
      scopeKind: args.scope.kind,
      sequence,
      threadId: args.threadId,
      turnId,
      type: args.type,
    });
    upsertThreadSearchSegments(db, {
      updatedAt: now,
      segments: listThreadSearchSegmentsForStoredEventArgs({
        eventArgs: args,
        sequence,
      }),
    });

    sequences.push(sequence);
    nextSequencesByThreadId.set(args.threadId, sequence + 1);
  }

  markThreadPruningWork(db, threadIds);
  return sequences;
}

export function appendStoredThreadEvent<TType extends ThreadEventType>(
  db: DbConnection,
  notifier: DbNotifier,
  args: AppendStoredThreadEventArgs<TType>,
): number;
export function appendStoredThreadEvent(
  db: DbConnection,
  notifier: DbNotifier,
  args: AppendStoredThreadEventArgs,
): number {
  const sequence = db.transaction(
    (tx) => appendStoredThreadEventInTransaction(tx, args),
    { behavior: "immediate" },
  );
  notifier.notifyThread(args.threadId, ["events-appended"], {
    eventTypes: [args.type],
    timelineSequence: sequence,
  });
  return sequence;
}

export function getHighWaterMarks(
  db: DbQueryConnection,
  threadIds: string[],
): Record<string, number> {
  if (threadIds.length === 1) {
    const threadId = threadIds[0]!;
    const row = prepareCachedQuery(db, prepareLatestThreadSequence).get({
      threadId,
    });
    return row === undefined ? {} : { [threadId]: row.sequence };
  }
  const result: Record<string, number> = {};
  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 0,
    queryBatch: (ids) =>
      db.all<{ threadId: string; maxSeq: number | null }>(sql`
        WITH requested(thread_id) AS (
          VALUES ${sql.join(
            ids.map((id) => sql`(${id})`),
            sql`, `,
          )}
        )
        SELECT thread_id AS threadId, (
          SELECT sequence FROM events
          WHERE events.thread_id = requested.thread_id
          ORDER BY sequence DESC LIMIT 1
        ) AS maxSeq
        FROM requested
      `),
    values: threadIds,
    variableCountPerValue: 1,
  });
  for (const row of rows) {
    if (row.maxSeq != null) {
      result[row.threadId] = row.maxSeq;
    }
  }

  return result;
}

const storedEventRowFields = {
  createdAt: events.createdAt,
  data: events.data,
  id: events.id,
  itemId: events.itemId,
  itemKind: events.itemKind,
  parentToolCallId: events.parentToolCallId,
  providerThreadId: events.providerThreadId,
  scopeKind: events.scopeKind,
  sequence: events.sequence,
  threadId: events.threadId,
  turnId: events.turnId,
  type: events.type,
};

export type StoredEventRow = Pick<
  typeof events.$inferSelect,
  keyof typeof storedEventRowFields
>;

export type InlineOutputCharLimit = number | null;

function storedEventRowFieldsWithInlineOutputLimit(
  maxInlineOutputChars: InlineOutputCharLimit,
) {
  return maxInlineOutputChars === null
    ? storedEventRowFields
    : {
        ...storedEventRowFields,
        data: truncatedEventDataColumn(maxInlineOutputChars),
      };
}

function storedEventRowSqlFields(maxInlineOutputChars: InlineOutputCharLimit) {
  return {
    createdAt: sql<number>`${events.createdAt}`,
    data: sql<string>`${storedEventRowFieldsWithInlineOutputLimit(maxInlineOutputChars).data}`,
    id: sql<string>`${events.id}`,
    itemId: sql<string | null>`${events.itemId}`,
    itemKind: sql<StoredEventRow["itemKind"]>`${events.itemKind}`,
    parentToolCallId: sql<string | null>`${events.parentToolCallId}`,
    providerThreadId: sql<string | null>`${events.providerThreadId}`,
    scopeKind: sql<StoredEventRow["scopeKind"]>`${events.scopeKind}`,
    sequence: sql<number>`${events.sequence}`,
    threadId: sql<string>`${events.threadId}`,
    turnId: sql<string | null>`${events.turnId}`,
    type: sql<StoredEventRow["type"]>`${events.type}`,
  };
}

function storedEventRowAliasedSqlFields(
  maxInlineOutputChars: InlineOutputCharLimit,
) {
  const fields = storedEventRowSqlFields(maxInlineOutputChars);
  return {
    createdAt: fields.createdAt.as("createdAt"),
    data: fields.data.as("data"),
    id: fields.id.as("id"),
    itemId: fields.itemId.as("itemId"),
    itemKind: fields.itemKind.as("itemKind"),
    parentToolCallId: fields.parentToolCallId.as("parentToolCallId"),
    providerThreadId: fields.providerThreadId.as("providerThreadId"),
    scopeKind: fields.scopeKind.as("scopeKind"),
    sequence: fields.sequence.as("sequence"),
    threadId: fields.threadId.as("threadId"),
    turnId: fields.turnId.as("turnId"),
    type: fields.type.as("type"),
  };
}

function allStoredEventRowsUnmapped(
  db: DbConnection,
  query: { toSQL(): { sql: string; params: unknown[] } },
): StoredEventRow[] {
  const { sql: source, params } = query.toSQL();
  return db.$client.prepare<unknown[], StoredEventRow>(source).all(...params);
}

function allStoredEventRowsInVariableBatches(
  db: DbConnection,
  values: readonly string[],
  buildQuery: (batch: readonly string[]) => {
    toSQL(): { sql: string; params: unknown[] };
  },
): StoredEventRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (value) => value,
    fixedVariableCount: buildQuery([]).toSQL().params.length,
    queryBatch: (batch) => allStoredEventRowsUnmapped(db, buildQuery(batch)),
    values,
    variableCountPerValue: 1,
  }).sort((left, right) => left.sequence - right.sequence);
}

export interface ListStoredEventRowsArgs {
  afterSequence?: number;
  beforeSequence?: number;
  limit?: number;
  order?: "asc" | "desc";
  threadId: string;
  types?: readonly ThreadEventType[];
}

export interface FindStoredEventRowArgs {
  afterSequence?: number;
  threadId: string;
  type: ThreadEventType;
}

export interface ListStoredEventRowsByParentToolCallIdsArgs {
  excludeDiagnosticEvents?: boolean;
  beforeSequence?: number;
  excludedTurnIds?: readonly string[];
  excludedTypes?: readonly ThreadEventType[];
  maxInlineOutputChars: InlineOutputCharLimit;
  parentToolCallIds: readonly string[];
  sequenceStart?: number;
  threadId: string;
}

export interface ListLatestThreadStateEventRowsByThreadIdsArgs {
  threadIds: readonly string[];
  kind: string;
}

export interface ListOpenTurnInputAcceptedRowsByThreadIdsArgs {
  threadIds: readonly string[];
}

export interface ThreadClientTurnRequestKey {
  acceptedSequence: number;
  requestId: ClientTurnRequestId;
  threadId: string;
}

export interface ListStoredClientTurnRequestRowsByKeysArgs {
  keys: readonly ThreadClientTurnRequestKey[];
}

export interface ListStoredToolCallRowsByItemIdsArgs {
  itemIds: readonly string[];
  maxInlineOutputChars: InlineOutputCharLimit;
  threadId: string;
}

export interface ListStoredTurnInputAcceptedRowsByClientRequestIdsArgs {
  afterSequence: number;
  clientRequestIds: readonly ClientTurnRequestId[];
  threadId: string;
}

export interface ListStoredTurnRejectedRowsByClientRequestIdsArgs {
  afterSequence: number;
  clientRequestIds: readonly ClientTurnRequestId[];
  threadId: string;
}

export interface ListStoredClientTurnRequestIdsInRangeArgs {
  seqEnd: number;
  seqStart: number;
  threadId: string;
}

export interface GetStoredTurnRequestEventForTurnArgs {
  threadId: string;
  turnId: string;
}

export interface FindLastRootStoredTurnStartedArgs {
  atOrBeforeSequence?: number;
  threadId: string;
}

export interface StoredTurnStartedKey {
  sequence: number;
  turnId: string;
}

export interface CompletedRootStoredTurn {
  completedSequence: number;
  startedSequence: number;
  turnId: string;
}

export interface ListStoredTurnStartedRowsByTurnIdsUpToSequenceArgs {
  sequenceCutoff: number;
  threadId: string;
  turnIds: readonly string[];
}

export interface ListStoredTurnCompletedRowsByTurnIdsArgs {
  threadId: string;
  turnIds: readonly string[];
}

export interface HasStoredTurnStartedArgs {
  threadId: string;
  turnId: string;
}

export interface IsStoredTurnMainRunIdleArgs {
  threadId: string;
  turnId: string;
}

export interface ThreadTurnKey {
  threadId: string;
  turnId: string;
}

export interface ListStoredTurnKeysArgs {
  keys: readonly ThreadTurnKey[];
}

export interface ListStoredConversationOutlineEventRowsArgs {
  sequenceStart: number;
  threadId: string;
}

export interface GetLatestStoredConversationOutlineSequenceArgs {
  threadId: string;
}

export interface ListStoredTimelineWindowEventRowsArgs {
  excludeDiagnosticEvents?: boolean;
  beforeSequence?: number;
  excludedTypes?: readonly ThreadEventType[];
  maxInlineOutputChars: InlineOutputCharLimit;
  sequenceStart: number;
  threadId: string;
}

export interface FindStoredTimelineWindowByteBudgetFloorArgs extends ListStoredTimelineWindowEventRowsArgs {
  maxDataBytes: number;
}

export type StoredTimelineWindowByteBudgetFloor =
  | { eventDataBytes: number; kind: "fits" }
  | { eventDataBytes: number; kind: "floor"; sequenceStart: number }
  | {
      createdAt: number;
      eventDataBytes: number;
      hasOlderRows: boolean;
      kind: "single-event-too-large";
      sequenceStart: number;
      turnId: string | null;
    };

export interface ListContextWindowUsageRowsArgs {
  sequenceStart: number;
  threadId: string;
}

export interface GetLatestCompletedThreadContextClearSequenceArgs {
  atOrBeforeSequence?: number;
  threadId: string;
}

export interface GetLatestThreadErrorEventRowArgs {
  afterSequence: number;
  threadId: string;
}

export interface GetLatestThreadSequenceArgs {
  threadId: string;
}

interface PruningWindow {
  candidateIds: readonly string[];
  usageKeepers: {
    latestRootSequence: number;
    latestContextSequence: number;
    boundarySequence: number;
  };
  afterSequence: number;
  throughSequence: number;
}

function pruningCandidates(args: PruningWindow & { threadId: string }): SQL {
  if (args.candidateIds.length > 500)
    throw new Error("Pruning candidate limit exceeded");
  return args.candidateIds.length === 0
    ? sql`SELECT id FROM events WHERE 0`
    : sql`SELECT id FROM events INDEXED BY sqlite_autoindex_events_1 WHERE ${inArray(events.id, [...args.candidateIds])} AND thread_id = ${args.threadId}
        AND sequence > ${args.afterSequence} AND sequence <= ${args.throughSequence}`;
}

export interface PruneContextWindowUsageEventsArgs extends PruningWindow {
  threadId: string;
}

export interface PruneTokenUsageEventsArgs extends PruningWindow {
  threadId: string;
}

export interface ListOpenBackgroundTaskItemRowsForHostArgs {
  hostId: string;
}

export interface ListOwnerStoppedBackgroundTaskRowsForHostArgs {
  hostId: string;
  settledSinceMs: number;
}

export interface OwnerStoppedBackgroundTaskRow {
  data: string;
  itemId: string;
  sequence: number;
  threadId: string;
}

export interface ListOpenBackgroundTaskItemRowsForThreadArgs {
  threadId: string;
}

export interface OpenBackgroundTaskItemRow {
  data: string;
  environmentId: string | null;
  itemId: string;
  providerThreadId: string | null;
  threadId: string;
  type: ThreadEventType;
}

export function listStoredEventRowMetadata(
  db: DbConnection,
  args: Pick<
    ListStoredEventRowsArgs,
    "afterSequence" | "beforeSequence" | "limit" | "threadId" | "types"
  > & { types: readonly ThreadEventType[] },
): StoredEventRowMetadata[] {
  if (args.types.length === 0) {
    return [];
  }
  const { data: _data, ...fields } = storedEventRowSqlFields(null);
  return db
    .select(fields)
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        args.afterSequence === undefined
          ? undefined
          : gt(events.sequence, args.afterSequence),
        args.beforeSequence === undefined
          ? undefined
          : lt(events.sequence, args.beforeSequence),
        inArray(events.type, [...new Set(args.types)]),
      ),
    )
    .orderBy(events.sequence)
    .limit(args.limit ?? Number.MAX_SAFE_INTEGER)
    .all();
}

interface StoredEventRowsPageShape {
  hasAfterSequence: boolean;
  hasBeforeSequence: boolean;
  order: "asc" | "desc";
  typeFilter: "all" | "one" | "many";
}

function prepareStoredEventRowsPage(
  db: DbQueryConnection,
  shape: StoredEventRowsPageShape,
) {
  return db
    .select(storedEventRowSqlFields(null))
    .from(
      shape.typeFilter === "all"
        ? events
        : sql`${events} INDEXED BY events_thread_type_sequence_idx`,
    )
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        shape.hasAfterSequence
          ? gt(events.sequence, placeholder("afterSequence"))
          : undefined,
        shape.hasBeforeSequence
          ? lt(events.sequence, placeholder("beforeSequence"))
          : undefined,
        shape.typeFilter === "one"
          ? eq(events.type, placeholder("type"))
          : shape.typeFilter === "many"
            ? sql`${events.type} IN (SELECT value FROM json_each(${placeholder("types")}))`
            : undefined,
      ),
    )
    .orderBy(shape.order === "desc" ? desc(events.sequence) : events.sequence)
    .limit(placeholder("limit"))
    .prepare();
}

export function listStoredEventRows(
  db: DbConnection,
  args: ListStoredEventRowsArgs,
): StoredEventRow[] {
  if (args.types?.length === 0) {
    return [];
  }

  const limit = args.limit ?? Number.MAX_SAFE_INTEGER;
  const order = args.order ?? "asc";
  const types = args.types === undefined ? undefined : [...new Set(args.types)];
  const listPage = (
    pageTypes: readonly ThreadEventType[] | undefined,
  ): StoredEventRow[] => {
    const shape: StoredEventRowsPageShape = {
      hasAfterSequence: args.afterSequence !== undefined,
      hasBeforeSequence: args.beforeSequence !== undefined,
      order,
      typeFilter:
        pageTypes === undefined
          ? "all"
          : pageTypes.length === 1
            ? "one"
            : "many",
    };
    return prepareCachedQueryVariant(
      db,
      `events.storedEventRowsPage:${shape.typeFilter}:${shape.hasAfterSequence}:${shape.hasBeforeSequence}:${shape.order}`,
      (connection) => prepareStoredEventRowsPage(connection, shape),
    ).all({
      afterSequence: args.afterSequence,
      beforeSequence: args.beforeSequence,
      limit,
      threadId: args.threadId,
      type: pageTypes?.[0],
      types: pageTypes === undefined ? undefined : JSON.stringify(pageTypes),
    });
  };

  if (types === undefined || args.limit === undefined) {
    return listPage(types);
  }

  const rowsByType = types.map((type) => listPage([type]));
  const offsets = rowsByType.map(() => 0);
  const merged: StoredEventRow[] = [];
  while (merged.length < limit) {
    let selectedTypeIndex = -1;
    let selectedRow: StoredEventRow | undefined;
    for (let typeIndex = 0; typeIndex < rowsByType.length; typeIndex += 1) {
      const row = rowsByType[typeIndex]?.[offsets[typeIndex] ?? 0];
      if (
        row !== undefined &&
        (selectedRow === undefined ||
          (order === "desc"
            ? row.sequence > selectedRow.sequence
            : row.sequence < selectedRow.sequence))
      ) {
        selectedTypeIndex = typeIndex;
        selectedRow = row;
      }
    }
    if (selectedRow === undefined || selectedTypeIndex === -1) break;
    merged.push(selectedRow);
    offsets[selectedTypeIndex] = (offsets[selectedTypeIndex] ?? 0) + 1;
  }
  return merged;
}

interface LatestThreadStateCacheEntry {
  dataVersion: number;
  generation: number;
  latestSequence: number | null;
  scannedThroughSequence: number;
}

interface LatestThreadStateScan {
  afterSequence: number;
  threadId: string;
}

interface LatestThreadStateScanRow {
  matchedSequence: number | null;
  threadId: string;
  throughSequence: number | null;
}

interface LatestThreadStateRead {
  rows: StoredEventRow[];
  states: Map<
    string,
    Pick<
      LatestThreadStateCacheEntry,
      "latestSequence" | "scannedThroughSequence"
    >
  >;
}

const LATEST_THREAD_STATE_CACHE_LIMIT = 50_000;
const THREAD_STATE_TYPES_PREDICATE = sql.raw(
  `IN (${(
    [
      "thread/goal/updated",
      "thread/goal/cleared",
      "thread/extensionState/updated",
    ] as const satisfies readonly ThreadEventType[]
  )
    .map((type) => `'${type}'`)
    .join(", ")})`,
);
const latestThreadStateCaches = new WeakMap<
  DbConnection,
  Map<string, LatestThreadStateCacheEntry>
>();

function threadStateKindPredicate(alias: SQL, kind: string | SQL): SQL {
  return sql`${alias}.type ${THREAD_STATE_TYPES_PREDICATE}
    AND (
      ${alias}.type <> 'thread/extensionState/updated'
      OR json_extract(${alias}.data, '$.kind') = ${kind}
    )`;
}

function scanLatestThreadStateSequences(
  db: DbConnection,
  kind: string,
  scans: readonly LatestThreadStateScan[],
): LatestThreadStateScanRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (scan) => scan.threadId,
    fixedVariableCount: 1,
    queryBatch: (batch) =>
      db.all<LatestThreadStateScanRow>(sql`
        SELECT
          requested.column1 AS threadId,
          (
            SELECT candidate.sequence
            FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
            WHERE candidate.thread_id = requested.column1
              AND candidate.sequence > requested.column2
              AND ${threadStateKindPredicate(sql`candidate`, kind)}
            ORDER BY candidate.sequence DESC
            LIMIT 1
          ) AS matchedSequence,
          (
            SELECT candidate.sequence
            FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
            WHERE candidate.thread_id = requested.column1
              AND candidate.type ${THREAD_STATE_TYPES_PREDICATE}
            ORDER BY candidate.sequence DESC
            LIMIT 1
          ) AS throughSequence
        FROM (VALUES ${sql.join(
          batch.map((scan) => sql`(${scan.threadId}, ${scan.afterSequence})`),
          sql`, `,
        )}) AS requested
      `),
    values: scans,
    variableCountPerValue: 2,
  });
}

function listThreadStateRowsAtSequences(
  db: DbConnection,
  kind: string,
  states: LatestThreadStateRead["states"],
): StoredEventRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: ([threadId]) => threadId,
    fixedVariableCount: 1,
    queryBatch: (batch) =>
      db
        .select(storedEventRowFields)
        .from(
          sql`(VALUES ${sql.join(
            batch.map(
              ([threadId, sequence]) => sql`(${threadId}, ${sequence})`,
            ),
            sql`, `,
          )}) AS requested`,
        )
        .innerJoin(
          events,
          and(
            eq(events.threadId, sql`requested.column1`),
            eq(events.sequence, sql`requested.column2`),
          ),
        )
        .where(threadStateKindPredicate(sql`${events}`, kind))
        .all(),
    values: [...states].flatMap(([threadId, state]) =>
      state.latestSequence === null
        ? []
        : [[threadId, state.latestSequence] as const],
    ),
    variableCountPerValue: 2,
  });
}

function readLatestThreadStates(
  db: DbConnection,
  kind: string,
  threadIds: readonly string[],
  cached: ReadonlyMap<string, LatestThreadStateCacheEntry>,
): LatestThreadStateRead {
  const states: LatestThreadStateRead["states"] = new Map();
  const rescanThreadIds: string[] = [];
  for (const scan of scanLatestThreadStateSequences(
    db,
    kind,
    threadIds.map((threadId) => ({
      afterSequence: cached.get(threadId)?.scannedThroughSequence ?? -1,
      threadId,
    })),
  )) {
    const entry = cached.get(scan.threadId);
    const scannedThroughSequence = scan.throughSequence ?? -1;
    if (
      entry !== undefined &&
      scannedThroughSequence < entry.scannedThroughSequence
    ) {
      rescanThreadIds.push(scan.threadId);
      continue;
    }
    states.set(scan.threadId, {
      latestSequence: scan.matchedSequence ?? entry?.latestSequence ?? null,
      scannedThroughSequence,
    });
  }
  const rows = listThreadStateRowsAtSequences(db, kind, states);
  const foundThreadIds = new Set(rows.map((row) => row.threadId));
  for (const [threadId, state] of states) {
    if (state.latestSequence !== null && !foundThreadIds.has(threadId)) {
      states.delete(threadId);
      rescanThreadIds.push(threadId);
    }
  }
  if (rescanThreadIds.length > 0 && cached.size > 0) {
    const rescanned = readLatestThreadStates(
      db,
      kind,
      rescanThreadIds,
      new Map(),
    );
    rows.push(...rescanned.rows);
    for (const [threadId, state] of rescanned.states) {
      states.set(threadId, state);
    }
  }
  return { rows, states };
}

function latestThreadStateCache(db: DbConnection) {
  if (db.$client.inTransaction) return null;
  let cache = latestThreadStateCaches.get(db);
  if (cache === undefined) {
    cache = new Map();
    latestThreadStateCaches.set(db, cache);
  }
  const dataVersion = getDatabaseDataVersion(db);
  const oldestKeys = cache.keys();
  return {
    get(threadId: string, kind: string) {
      const entry = cache.get(JSON.stringify([threadId, kind]));
      return entry?.dataVersion === dataVersion &&
        entry.generation === getThreadEventRewriteGeneration(threadId)
        ? entry
        : undefined;
    },
    set(
      threadId: string,
      kind: string,
      latestSequence: number | null,
      scannedThroughSequence: number,
    ) {
      const key = JSON.stringify([threadId, kind]);
      cache.delete(key);
      cache.set(key, {
        latestSequence,
        scannedThroughSequence,
        dataVersion,
        generation: getThreadEventRewriteGeneration(threadId),
      });
      if (cache.size > LATEST_THREAD_STATE_CACHE_LIMIT) {
        const oldest = oldestKeys.next();
        if (!oldest.done) cache.delete(oldest.value);
      }
    },
  };
}

export function listLatestThreadStateEventRowsByThreadIds(
  db: DbConnection,
  args: ListLatestThreadStateEventRowsByThreadIdsArgs,
): StoredEventRow[] {
  const threadIds = [...new Set(args.threadIds)];
  if (threadIds.length === 0) return [];
  const cache = latestThreadStateCache(db);
  const cached = new Map<string, LatestThreadStateCacheEntry>();
  for (const threadId of threadIds) {
    const entry = cache?.get(threadId, args.kind);
    if (entry) cached.set(threadId, entry);
  }
  const read = readLatestThreadStates(db, args.kind, threadIds, cached);
  for (const [threadId, state] of read.states) {
    cache?.set(
      threadId,
      args.kind,
      state.latestSequence,
      state.scannedThroughSequence,
    );
  }
  return read.rows;
}

const prepareLatestStateSequence = (db: DbQueryConnection) =>
  db
    .select({ sequence: sql<number>`${events.sequence}` })
    .from(sql`${events} INDEXED BY events_thread_state_thread_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        sql`${events.type} ${THREAD_STATE_TYPES_PREDICATE}`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

const prepareStateRowsByKind = (db: DbQueryConnection) =>
  db
    .select(storedEventRowFields)
    .from(sql`json_each(${placeholder("sequences")}) AS requested`)
    .crossJoin(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.sequence, sql`requested.value`),
        threadStateKindPredicate(sql`${events}`, sql`requested.key`),
      ),
    )
    .prepare();

function iterateThreadStateKinds(
  db: DbConnection,
  range: { threadId: string; after: number; through: number },
) {
  const scan = prepareCachedRawStatement<{
    sequence: number;
    type: string;
    kind: string | null;
  }>(db, "events.latestStateKinds", (connection) =>
    connection
      .select({
        sequence: sql<number>`${events.sequence}`,
        type: sql<string>`${events.type}`,
        kind: sql`CASE WHEN ${events.type} = 'thread/extensionState/updated' THEN json_extract(${events.data}, '$.kind') END`.as(
          "kind",
        ),
      })
      .from(sql`${events} INDEXED BY events_thread_state_thread_sequence_idx`)
      .where(
        and(
          eq(events.threadId, placeholder("threadId")),
          sql`${events.type} ${THREAD_STATE_TYPES_PREDICATE}`,
          gt(events.sequence, placeholder("after")),
          lte(events.sequence, placeholder("through")),
        ),
      )
      .orderBy(desc(events.sequence)),
  );
  return scan.statement.iterate(...fillPlaceholders(scan.params, range));
}

export function listLatestThreadStateEventRowsByKinds(
  db: DbConnection,
  args: { threadId: string; kinds: readonly string[] },
): StoredEventRow[] {
  const { threadId } = args;
  const kinds = [...new Set(args.kinds)];
  if (kinds.length === 0) return [];
  const cache = latestThreadStateCache(db);
  const through =
    prepareCachedQuery(db, prepareLatestStateSequence).get({ threadId })
      ?.sequence ?? -1;
  const latest = new Map<string, number>();
  const pending = new Set<string>();
  const watermarks: { kind: string; sequence: number }[] = [];
  let after = through;
  for (const kind of kinds) {
    const entry = cache?.get(threadId, kind);
    const valid =
      entry && entry.scannedThroughSequence <= through ? entry : undefined;
    if (valid && valid.latestSequence !== null) {
      latest.set(kind, valid.latestSequence);
    }
    const watermark = valid?.scannedThroughSequence ?? -1;
    if (watermark < through) {
      after = Math.min(after, watermark);
      if (watermark >= 0) watermarks.push({ kind, sequence: watermark });
      pending.add(kind);
    }
  }

  if (pending.size > 0) {
    watermarks.sort((a, b) => a.sequence - b.sequence);
    for (const row of iterateThreadStateKinds(db, {
      threadId,
      after,
      through,
    })) {
      while (
        watermarks.length > 0 &&
        watermarks[watermarks.length - 1].sequence >= row.sequence
      ) {
        pending.delete(watermarks[watermarks.length - 1].kind);
        watermarks.pop();
      }
      if (row.type !== "thread/extensionState/updated") {
        for (const kind of pending) latest.set(kind, row.sequence);
        break;
      }
      if (row.kind !== null && pending.delete(row.kind)) {
        latest.set(row.kind, row.sequence);
      }
      if (pending.size === 0) break;
    }
  }

  const rows =
    latest.size === 0
      ? []
      : prepareCachedQuery(db, prepareStateRowsByKind).all({
          threadId,
          sequences: JSON.stringify(Object.fromEntries(latest)),
        });
  if (rows.length !== latest.size) {
    return kinds
      .flatMap((kind) =>
        listLatestThreadStateEventRowsByThreadIds(db, {
          threadIds: [threadId],
          kind,
        }),
      )
      .sort((a, b) => a.sequence - b.sequence);
  }
  for (const kind of kinds) {
    cache?.set(threadId, kind, latest.get(kind) ?? null, through);
  }
  return rows.sort((a, b) => a.sequence - b.sequence);
}

const prepareOpenTurnInputAcceptedRows = (db: DbQueryConnection) => {
  const completed = alias(events, "completed_turn_for_accepted_input");
  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "turn/input/accepted"),
        isNotNull(events.turnId),
        sql`${events.sequence} > COALESCE((
        SELECT MAX(interrupted.sequence) FROM events interrupted
        WHERE interrupted.thread_id = ${placeholder("threadId")}
          AND interrupted.type = 'system/thread/interrupted'
      ), -1)`,
        notExists(
          db
            .select({ one: sql`1` })
            .from(completed)
            .where(
              and(
                eq(completed.threadId, events.threadId),
                eq(completed.turnId, events.turnId),
                eq(completed.type, "turn/completed"),
              ),
            ),
        ),
      ),
    )
    .orderBy(events.sequence)
    .prepare();
};

export function listOpenTurnInputAcceptedRowsByThreadIds(
  db: DbQueryConnection,
  args: ListOpenTurnInputAcceptedRowsByThreadIdsArgs,
): StoredEventRow[] {
  if (args.threadIds.length === 1) {
    return prepareCachedQuery(db, prepareOpenTurnInputAcceptedRows).all({
      threadId: args.threadIds[0],
    });
  }
  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 3,
    queryBatch: (threadIds) => {
      const acceptedType = "turn/input/accepted" satisfies ThreadEventType;
      const completedType = "turn/completed" satisfies ThreadEventType;
      const interruptedType =
        "system/thread/interrupted" satisfies ThreadEventType;
      const completed = alias(events, "completed_turn_for_accepted_input");
      return db
        .select(storedEventRowFields)
        .from(
          sql`(VALUES ${sql.join(
            threadIds.map((id) => sql`(${id})`),
            sql`, `,
          )}) AS requested`,
        )
        .innerJoin(events, eq(events.threadId, sql`requested.column1`))
        .where(
          and(
            eq(events.type, acceptedType),
            isNotNull(events.turnId),
            sql`${events.sequence} > COALESCE((
          SELECT MAX(interrupted.sequence)
          FROM events interrupted
          WHERE interrupted.thread_id = requested.column1
            AND interrupted.type = ${interruptedType}
        ), -1)`,
            notExists(
              db
                .select({ one: sql`1` })
                .from(completed)
                .where(
                  and(
                    eq(completed.threadId, events.threadId),
                    eq(completed.turnId, events.turnId),
                    eq(completed.type, completedType),
                  ),
                ),
            ),
          ),
        )
        .orderBy(events.threadId, events.sequence)
        .all();
    },
    values: args.threadIds,
    variableCountPerValue: 1,
  });
  return rows.sort(
    (left, right) =>
      left.threadId.localeCompare(right.threadId) ||
      left.sequence - right.sequence,
  );
}

export function listStoredClientTurnRequestRowsByKeys(
  db: DbQueryConnection,
  args: ListStoredClientTurnRequestRowsByKeysArgs,
): StoredEventRow[] {
  const requestType = "client/turn/requested" satisfies ThreadEventType;
  const rows = queryInSqliteVariableBatches({
    dedupeKey: (key) => `${key.threadId}\0${key.requestId}`,
    fixedVariableCount: 1,
    queryBatch: (keys) =>
      db
        .select(storedEventRowFields)
        .from(
          sql`(VALUES ${sql.join(
            keys.map(
              (key) =>
                sql`(${key.threadId}, ${key.requestId}, ${key.acceptedSequence})`,
            ),
            sql`, `,
          )}) AS requested`,
        )
        .innerJoin(
          events,
          sql`${events.id} = (
            SELECT candidate.id
            FROM ${events} AS candidate INDEXED BY events_thread_type_sequence_idx
            WHERE candidate.thread_id = requested.column1
              AND candidate.type = ${requestType}
              AND candidate.sequence < requested.column3
              AND json_extract(candidate.data, '$.requestId') = requested.column2
            ORDER BY candidate.sequence DESC
            LIMIT 1
          )`,
        )
        .all(),
    values: args.keys,
    variableCountPerValue: 3,
  });
  return rows.sort(
    (left, right) =>
      left.threadId.localeCompare(right.threadId) ||
      left.sequence - right.sequence,
  );
}

export function findStoredEventRow(
  db: DbQueryConnection,
  args: FindStoredEventRowArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        args.afterSequence !== undefined
          ? and(
              eq(events.threadId, args.threadId),
              eq(events.type, args.type),
              gt(events.sequence, args.afterSequence),
            )
          : and(eq(events.threadId, args.threadId), eq(events.type, args.type)),
      )
      .orderBy(events.sequence)
      .limit(1)
      .get() ?? null
  );
}

export function listStoredEventRowsByParentToolCallIds(
  db: DbConnection,
  args: ListStoredEventRowsByParentToolCallIdsArgs,
): StoredEventRow[] {
  const parentToolCallIds = args.parentToolCallIds.filter(
    (parentToolCallId) => parentToolCallId.length > 0,
  );
  if (parentToolCallIds.length === 0) {
    return [];
  }
  const conditions = storedEventRowsByParentToolCallIdsConditions(args);

  return allStoredEventRowsInVariableBatches(db, parentToolCallIds, (batch) =>
    db
      .select(storedEventRowAliasedSqlFields(args.maxInlineOutputChars))
      .from(
        sql`${events} INDEXED BY events_parent_tool_call_thread_parent_sequence_idx`,
      )
      .where(
        and(
          ...conditions,
          inArray(events.parentToolCallId, [...batch]),
          isNotNull(events.parentToolCallId),
        ),
      ),
  );
}

function storedEventRowsByParentToolCallIdsConditions(
  args: ListStoredEventRowsByParentToolCallIdsArgs,
): SQL[] {
  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    isNotSupersededBackgroundTaskProgressBefore(args.beforeSequence),
  ];
  if (args.excludeDiagnosticEvents) conditions.push(isNotDiagnosticEvent);
  if (args.excludedTypes && args.excludedTypes.length > 0) {
    conditions.push(notInArray(events.type, [...args.excludedTypes]));
  }
  if (args.excludedTurnIds && args.excludedTurnIds.length > 0) {
    conditions.push(
      sql`(${isNull(events.turnId)} OR ${notInArray(events.turnId, [...args.excludedTurnIds])})`,
    );
  }
  if (args.sequenceStart !== undefined) {
    conditions.push(gte(events.sequence, args.sequenceStart));
  }
  if (args.beforeSequence !== undefined) {
    conditions.push(lt(events.sequence, args.beforeSequence));
  }

  return conditions;
}

export function listStoredDelegatingItemRowsByItemIds(
  db: DbConnection,
  args: ListStoredToolCallRowsByItemIdsArgs,
): StoredEventRow[] {
  const itemIds = [...new Set(args.itemIds)].filter(
    (itemId) => itemId.length > 0,
  );
  if (itemIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(sql`${events} INDEXED BY events_delegating_item_lookup_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        inArray(events.itemId, itemIds),
        sql`${events.itemKind} IN ('toolCall', 'delegation')`,
        inArray(events.type, ["item/started", "item/completed"]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

const prepareTimelineCursorSequence = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.sequence, placeholder("sequence")),
      ),
    )
    .limit(1)
    .prepare();

export function isTimelineCursorSequencePresent(
  db: DbQueryConnection,
  args: TimelineCursorSequenceLookupArgs,
): boolean {
  const row = prepareCachedQuery(db, prepareTimelineCursorSequence).get({
    sequence: args.sequence,
    threadId: args.threadId,
  });
  return row !== undefined;
}

export interface ScopedItemRef {
  itemId: string;
  scopeKind: ThreadEventScopeKind;
  turnId: string | null;
}

export function scopedItemRefKey(ref: ScopedItemRef): string {
  return `${ref.scopeKind}\u0000${ref.turnId ?? ""}\u0000${ref.itemId}`;
}

function dedupeScopedItemRefs(
  items: readonly ScopedItemRef[],
): ScopedItemRef[] {
  const byKey = new Map<string, ScopedItemRef>();
  for (const item of items) {
    if (item.itemId.length === 0) {
      continue;
    }
    byKey.set(scopedItemRefKey(item), item);
  }
  return [...byKey.values()];
}

function scopedItemRefsPredicate(
  items: readonly ScopedItemRef[],
  sharedPredicates: readonly SQL[] = [],
): SQL | undefined {
  const itemIds = [...new Set(items.map((item) => item.itemId))];
  const scopeGroups = new Map<
    string,
    {
      itemIds: Set<string>;
      scopeKind: ThreadEventScopeKind;
      turnId: string | null;
    }
  >();
  for (const item of items) {
    const scopeKey = `${item.scopeKind}\u0000${item.turnId ?? ""}`;
    const existing = scopeGroups.get(scopeKey);
    if (existing) {
      existing.itemIds.add(item.itemId);
      continue;
    }
    scopeGroups.set(scopeKey, {
      itemIds: new Set([item.itemId]),
      scopeKind: item.scopeKind,
      turnId: item.turnId,
    });
  }
  const scopePredicates = [...scopeGroups.values()].map((group) =>
    and(
      ...sharedPredicates,
      inArray(events.itemId, [...group.itemIds]),
      eq(events.scopeKind, group.scopeKind),
      group.turnId === null
        ? isNull(events.turnId)
        : eq(events.turnId, group.turnId),
    ),
  );
  return and(inArray(events.itemId, itemIds), or(...scopePredicates));
}

export interface ItemEventSpanRow {
  itemId: string;
  maxSequence: number;
  minSequence: number;
  scopeKind: ThreadEventScopeKind;
  turnId: string | null;
}

export interface ListItemEventSpansByItemsArgs {
  items: readonly ScopedItemRef[];
  threadId: string;
}

export function listItemEventSpansByItems(
  db: DbConnection,
  args: ListItemEventSpansByItemsArgs,
): ItemEventSpanRow[] {
  const items = dedupeScopedItemRefs(args.items);
  if (items.length === 0) {
    return [];
  }

  return db
    .select({
      itemId: sql<string>`${events.itemId}`,
      maxSequence: sql<number>`MAX(${events.sequence})`,
      minSequence: sql<number>`MIN(${events.sequence})`,
      scopeKind: events.scopeKind,
      turnId: events.turnId,
    })
    .from(events)
    .where(
      scopedItemRefsPredicate(items, [
        eq(events.threadId, args.threadId),
        inArray(events.type, ITEM_EVENT_TYPES),
      ]),
    )
    .groupBy(events.scopeKind, events.turnId, events.itemId)
    .all();
}

export interface FindStoredItemTurnIdInRangeArgs {
  itemId: string;
  sequenceEnd: number;
  sequenceStart: number;
  threadId: string;
}

export function findStoredItemTurnIdInRange(
  db: DbQueryConnection,
  args: FindStoredItemTurnIdInRangeArgs,
): string | null {
  const [row] = db.all<{ turnId: string | null }>(sql`
    SELECT lifecycle.turn_id AS turnId
    FROM ${events} AS lifecycle
      INDEXED BY events_item_lifecycle_thread_item_sequence_idx
    WHERE lifecycle.thread_id = ${args.threadId}
      AND lifecycle.item_id = ${args.itemId}
      AND lifecycle.type IN (
        'item/started',
        'item/completed',
        'item/backgroundTask/completed'
      )
      AND lifecycle.sequence >= ${args.sequenceStart}
      AND lifecycle.sequence <= ${args.sequenceEnd}
    ORDER BY lifecycle.sequence
    LIMIT 1
  `);
  return row?.turnId ?? null;
}

export interface GetStoredItemTreeSequenceRangeArgs {
  itemId: string;
  threadId: string;
  turnId: string;
}

const itemEventTypesSql = sql.join(
  ITEM_EVENT_TYPES.map((type) => sql`${type}`),
  sql`, `,
);

export function getStoredItemTreeSequenceRange(
  db: DbQueryConnection,
  args: GetStoredItemTreeSequenceRangeArgs,
): { first: number; last: number } | null {
  const ownEvents = sql`
    FROM ${events} AS item_event
      INDEXED BY events_thread_turn_type_item_sequence_idx
    WHERE item_event.thread_id = ${args.threadId}
      AND item_event.turn_id = ${args.turnId}
      AND item_event.type IN (${itemEventTypesSql})
      AND item_event.item_id = ${args.itemId}
  `;
  const [range] = db.all<{
    descendantLast: number | null;
    first: number | null;
    last: number | null;
  }>(sql`
    WITH RECURSIVE descendant(item_id, turn_id) AS (
      SELECT child.item_id, child.turn_id
      FROM ${events} AS child
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE child.thread_id = ${args.threadId}
        AND child.parent_tool_call_id = ${args.itemId}
        AND child.item_id IS NOT NULL
      UNION
      SELECT child.item_id, child.turn_id
      FROM descendant
      CROSS JOIN ${events} AS child
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE child.thread_id = ${args.threadId}
        AND child.parent_tool_call_id = descendant.item_id
        AND child.item_id IS NOT NULL
    ),
    delegating_item(item_id) AS (
      SELECT ${args.itemId}
      UNION
      SELECT item_id FROM descendant
    ),
    delegated_turn(turn_id) AS (
      SELECT DISTINCT started.turn_id
      FROM delegating_item
      CROSS JOIN ${events} AS started
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE started.thread_id = ${args.threadId}
        AND started.parent_tool_call_id = delegating_item.item_id
        AND started.type = 'turn/started'
        AND started.turn_id IS NOT NULL
    )
    SELECT
      (SELECT MIN(item_event.sequence) ${ownEvents}) AS first,
      (SELECT MAX(item_event.sequence) ${ownEvents}) AS last,
      MAX(tree_event.sequence) AS descendantLast
    FROM (
      SELECT lifecycle.sequence
      FROM descendant
      CROSS JOIN ${events} AS lifecycle
        INDEXED BY events_item_lifecycle_thread_item_sequence_idx
      WHERE lifecycle.thread_id = ${args.threadId}
        AND lifecycle.item_id = descendant.item_id
        AND lifecycle.turn_id IS descendant.turn_id
        AND lifecycle.type IN (
          'item/started',
          'item/completed',
          'item/backgroundTask/completed'
        )
      UNION ALL
      SELECT turn_event.sequence
      FROM delegated_turn
      CROSS JOIN ${events} AS turn_event
        INDEXED BY events_thread_turn_type_item_sequence_idx
      WHERE turn_event.thread_id = ${args.threadId}
        AND turn_event.turn_id = delegated_turn.turn_id
    ) AS tree_event
  `);
  if (range === undefined || range.first === null || range.last === null) {
    return null;
  }
  return {
    first: range.first,
    last: Math.max(range.last, range.descendantLast ?? range.last),
  };
}

export interface ListStoredItemLifecycleRowsByItemsArgs {
  items: readonly ScopedItemRef[];
  maxInlineOutputChars: InlineOutputCharLimit;
  threadId: string;
}

export function listStoredItemLifecycleRowsByItems(
  db: DbConnection,
  args: ListStoredItemLifecycleRowsByItemsArgs,
): StoredEventRow[] {
  const items = dedupeScopedItemRefs(args.items);
  if (items.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      scopedItemRefsPredicate(items, [
        eq(events.threadId, args.threadId),
        inArray(events.type, ["item/started", "item/completed"]),
      ]),
    )
    .orderBy(events.sequence)
    .all();
}

export interface ListStoredBufferedTextDeltaRowsByItemsArgs {
  beforeSequence: number;
  items: readonly ScopedItemRef[];
  threadId: string;
}

export function listStoredBufferedTextDeltaRowsByItems(
  db: DbConnection,
  args: ListStoredBufferedTextDeltaRowsByItemsArgs,
): StoredEventRow[] {
  const items = dedupeScopedItemRefs(args.items);
  if (items.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      scopedItemRefsPredicate(items, [
        eq(events.threadId, args.threadId),
        inArray(events.type, [
          "item/agentMessage/delta",
          "item/plan/delta",
          "item/reasoning/summaryTextDelta",
          "item/reasoning/textDelta",
        ]),
        lt(events.sequence, args.beforeSequence),
      ]),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredClientTurnRequestIdsInRange(
  db: DbConnection,
  args: ListStoredClientTurnRequestIdsInRangeArgs,
): ClientTurnRequestId[] {
  const rows = db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/requested"),
        gte(events.sequence, args.seqStart),
        lte(events.sequence, args.seqEnd),
      ),
    )
    .orderBy(events.sequence)
    .all();

  return rows.map((row) => clientTurnRequestIdSchema.parse(row.requestId));
}

export function getStoredTurnRequestEventForTurn(
  db: DbQueryConnection,
  args: GetStoredTurnRequestEventForTurnArgs,
): StoredTurnRequestEventRow | null {
  const acceptedInput =
    db
      .select({
        clientRequestId: sql<
          string | null
        >`json_extract(${events.data}, '$.clientRequestId')`,
        sequence: events.sequence,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.type, "turn/input/accepted"),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null;
  const requestIdResult = clientTurnRequestIdSchema.safeParse(
    acceptedInput?.clientRequestId,
  );
  if (acceptedInput === null || !requestIdResult.success) {
    return null;
  }

  return (
    db
      .select({
        data: events.data,
        sequence: events.sequence,
        threadId: events.threadId,
        type: events.type,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "client/turn/requested"),
          lt(events.sequence, acceptedInput.sequence),
          eq(turnRequestIdSql, requestIdResult.data),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export interface StoredThreadEventDataRow {
  data: string;
  sequence: number;
  turnId: string | null;
  type: ThreadEventType;
}

export function getLatestStoredThreadEventOfTypes(
  db: DbQueryConnection,
  args: {
    threadId: string;
    types: readonly ThreadEventType[];
    afterSequence: number;
  },
): StoredThreadEventDataRow | null {
  if (args.types.length === 0) {
    return null;
  }
  return (
    db
      .select({
        data: sql<string>`${events.data}`,
        sequence: sql<number>`${events.sequence}`,
        turnId: sql<string | null>`${events.turnId}`,
        type: sql<ThreadEventType>`${events.type}`,
      })
      .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          inArray(events.type, [...args.types]),
          gt(events.sequence, args.afterSequence),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export function getLatestStoredRateLimitsEvent(
  db: DbQueryConnection,
  args: { threadId: string },
): StoredThreadEventDataRow | null {
  return (
    db
      .select({
        data: events.data,
        sequence: events.sequence,
        turnId: events.turnId,
        type: events.type,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "provider/rateLimits/updated"),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export function listStoredTurnInputAcceptedRowsByClientRequestIds(
  db: DbQueryConnection,
  args: ListStoredTurnInputAcceptedRowsByClientRequestIdsArgs,
): StoredEventRow[] {
  if (args.clientRequestIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/input/accepted"),
        inArray(
          sql<string>`json_extract(${events.data}, '$.clientRequestId')`,
          [...args.clientRequestIds],
        ),
        gt(events.sequence, args.afterSequence),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredTurnRejectedRowsByClientRequestIds(
  db: DbConnection,
  args: ListStoredTurnRejectedRowsByClientRequestIdsArgs,
): StoredEventRow[] {
  if (args.clientRequestIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/rejected"),
        gt(events.sequence, args.afterSequence),
        inArray(sql<string>`json_extract(${events.data}, '$.requestId')`, [
          ...args.clientRequestIds,
        ]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredTurnStartedRowsByTurnIdsUpToSequence(
  db: DbConnection,
  args: ListStoredTurnStartedRowsByTurnIdsUpToSequenceArgs,
): StoredEventRow[] {
  if (args.turnIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        inArray(events.turnId, [...args.turnIds]),
        lte(events.sequence, args.sequenceCutoff),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredTurnCompletedRowsByTurnIds(
  db: DbQueryConnection,
  args: ListStoredTurnCompletedRowsByTurnIdsArgs,
): StoredEventRow[] {
  if (args.turnIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/completed"),
        inArray(events.turnId, [...args.turnIds]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export interface ListLatestBackgroundTaskStateRowsByItemIdsArgs {
  beforeSequence?: number;
  itemIds: readonly string[];
  threadId: string;
}

export interface ListLatestOpenBackgroundTaskStateRowsForThreadArgs {
  threadId: string;
}

export interface ListTodoSnapshotEventRowsForThreadArgs {
  threadId: string;
}

const prepareLatestTodoSnapshotEventRow = (db: DbQueryConnection) =>
  db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        sql`((${events.itemKind} = 'planSteps' AND ${events.type} = 'item/completed') OR ${events.type} = 'turn/plan/updated')`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

export function listTodoSnapshotEventRowsForThread(
  db: DbConnection,
  args: ListTodoSnapshotEventRowsForThreadArgs,
): StoredEventRow[] {
  const row = prepareCachedQuery(db, prepareLatestTodoSnapshotEventRow).get({
    threadId: args.threadId,
  });
  return row ? [row] : [];
}

export interface ListActiveBackgroundTaskCountsByThreadIdsArgs {
  threadIds: readonly string[];
}

export interface ActiveBackgroundTaskCountRow {
  activeBackgroundAgentCount: number;
  activeBackgroundCommandCount: number;
  activeWorkflowCount: number;
  threadId: string;
}

export function listLatestBackgroundTaskStateRowsByItemIds(
  db: DbConnection,
  args: ListLatestBackgroundTaskStateRowsByItemIdsArgs,
): StoredEventRow[] {
  if (args.itemIds.length === 0) {
    return [];
  }

  const itemIds = sql.join(
    [...args.itemIds].map((itemId) => sql`${itemId}`),
    sql`, `,
  );
  const beforeSequence =
    args.beforeSequence === undefined
      ? sql``
      : sql`AND sequence < ${args.beforeSequence}`;

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        sql`${events.sequence} IN (
          SELECT MAX(state.sequence)
          FROM (
            SELECT item_id, sequence
            FROM ${events} INDEXED BY events_background_task_thread_type_item_sequence_idx
            WHERE thread_id = ${args.threadId}
              AND item_kind = 'backgroundTask'
              AND type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
              AND item_id IN (${itemIds})
              ${beforeSequence}
            UNION ALL
            SELECT item_id, sequence
            FROM ${events} INDEXED BY events_delegating_item_lookup_idx
            WHERE thread_id = ${args.threadId}
              AND item_kind IN ('toolCall', 'delegation')
              AND item_kind = 'delegation'
              AND type IN ('item/delegation/progress', 'item/delegation/completed')
              AND item_id IN (${itemIds})
              ${beforeSequence}
          ) AS state
          GROUP BY state.item_id
        )`,
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listLatestOpenBackgroundTaskStateRowsForThread(
  db: DbConnection,
  args: ListLatestOpenBackgroundTaskStateRowsForThreadArgs,
): StoredEventRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;
  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;
  const completed = alias(events, "completed_background_task_state");
  const latest = alias(events, "latest_open_background_task_state");

  const latestSequences = db
    .select({ sequence: max(latest.sequence) })
    .from(latest)
    .where(
      and(
        eq(latest.threadId, args.threadId),
        eq(latest.itemKind, "backgroundTask"),
        inArray(latest.type, [startedType, progressType]),
        isNotNull(latest.itemId),
      ),
    )
    .groupBy(latest.itemId);
  const completedItemIds = db
    .select({ itemId: completed.itemId })
    .from(completed)
    .where(
      and(
        eq(completed.threadId, args.threadId),
        sql`${completed.itemKind} = 'backgroundTask'`,
        eq(completed.type, completedType),
        isNotNull(completed.itemId),
      ),
    );

  const rows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        inArray(events.sequence, latestSequences),
        sql`json_extract(${events.data}, '$.item.status') = 'pending'`,
        notInArray(events.itemId, completedItemIds),
      ),
    )
    .all();

  return rows.sort((left, right) => left.sequence - right.sequence);
}

export function listActiveBackgroundTaskCountsByThreadIds(
  db: DbQueryConnection,
  args: ListActiveBackgroundTaskCountsByThreadIdsArgs,
): ActiveBackgroundTaskCountRow[] {
  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 16,
    queryBatch: (threadIds) => {
      const startedType = "item/started" satisfies ThreadEventType;
      const progressType =
        "item/backgroundTask/progress" satisfies ThreadEventType;
      const completedType =
        "item/backgroundTask/completed" satisfies ThreadEventType;
      const backgroundTaskItemKind =
        "backgroundTask" satisfies ThreadEventItemType;
      const backgroundTaskItemKindPredicate = sql.raw(
        `= '${backgroundTaskItemKind}'`,
      );
      return db.all<ActiveBackgroundTaskCountRow>(sql`
    WITH latest_background_task_state AS (
      SELECT
        ${events.threadId} AS thread_id,
        ${events.itemId} AS item_id,
        MAX(
          CASE
            WHEN ${inArray(events.type, [startedType, progressType])}
              THEN ${events.sequence}
            ELSE NULL
          END
        ) AS sequence,
        MAX(
          CASE
            WHEN ${eq(events.type, completedType)} THEN 1
            ELSE 0
          END
        ) AS is_completed
      FROM ${events} INDEXED BY events_background_task_thread_type_item_sequence_idx
      WHERE ${inArray(events.threadId, [...threadIds])}
        AND ${events.itemKind} ${backgroundTaskItemKindPredicate}
        AND ${inArray(events.type, [startedType, progressType, completedType])}
        AND ${isNotNull(events.itemId)}
      GROUP BY ${events.threadId}, ${events.itemId}
    )
    SELECT
      active_event.thread_id AS threadId,
      SUM(
        CASE
          WHEN json_extract(active_event.data, '$.item.taskType') =
            ${LOCAL_WORKFLOW_TASK_TYPE}
          THEN 1
          ELSE 0
        END
      ) AS activeWorkflowCount,
      SUM(
        CASE
          WHEN json_extract(active_event.data, '$.item.taskType') IN (
            ${LOCAL_AGENT_TASK_TYPE},
            ${LOCAL_SUBAGENT_TASK_TYPE}
          )
          THEN 1
          ELSE 0
        END
      ) AS activeBackgroundAgentCount,
      SUM(
        CASE
          WHEN json_extract(active_event.data, '$.item.taskType') IN (
            ${LOCAL_BASH_TASK_TYPE},
            ${LOCAL_SCRIPT_TASK_TYPE}
          )
          THEN 1
          ELSE 0
        END
      ) AS activeBackgroundCommandCount
    FROM latest_background_task_state latest
    JOIN events active_event
      ON active_event.thread_id = latest.thread_id
      AND active_event.sequence = latest.sequence
    WHERE latest.is_completed = 0
      AND latest.sequence IS NOT NULL
      AND json_extract(active_event.data, '$.item.status') = 'pending'
      AND json_extract(active_event.data, '$.item.taskType') IN (
        ${LOCAL_WORKFLOW_TASK_TYPE},
        ${LOCAL_AGENT_TASK_TYPE},
        ${LOCAL_SUBAGENT_TASK_TYPE},
        ${LOCAL_BASH_TASK_TYPE},
        ${LOCAL_SCRIPT_TASK_TYPE}
      )
      AND COALESCE(
        json_extract(active_event.data, '$.item.skipTranscript'),
        0
      ) = 0
      AND COALESCE(
        json_extract(active_event.data, '$.item.foreground'),
        0
      ) = 0
    GROUP BY active_event.thread_id
    ORDER BY active_event.thread_id
  `);
    },
    values: args.threadIds,
    variableCountPerValue: 1,
  });

  return rows.sort((left, right) =>
    left.threadId < right.threadId
      ? -1
      : left.threadId > right.threadId
        ? 1
        : 0,
  );
}

type StoredTurnKeyEventType = Extract<
  ThreadEventType,
  "turn/completed" | "turn/started"
>;

function listStoredTurnKeysOfTypeChunk(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
  type: StoredTurnKeyEventType,
): ThreadTurnKey[] {
  const turnConditions = keys.map((key) =>
    and(eq(events.threadId, key.threadId), eq(events.turnId, key.turnId)),
  );

  const rows = db
    .select({ threadId: events.threadId, turnId: events.turnId })
    .from(events)
    .where(and(eq(events.type, type), or(...turnConditions)))
    .all();

  return rows.flatMap((row) =>
    row.turnId === null ? [] : [{ threadId: row.threadId, turnId: row.turnId }],
  );
}

function listStoredTurnKeysOfType(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
  type: StoredTurnKeyEventType,
): ThreadTurnKey[] {
  if (keys.length === 0) {
    return [];
  }

  const uniqueKeys = listUniqueThreadTurnKeys(keys);
  const rows: ThreadTurnKey[] = [];
  for (
    let offset = 0;
    offset < uniqueKeys.length;
    offset += STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE
  ) {
    rows.push(
      ...listStoredTurnKeysOfTypeChunk(
        db,
        uniqueKeys.slice(
          offset,
          offset + STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE,
        ),
        type,
      ),
    );
  }
  return rows;
}

export function listStoredTurnStartedKeys(
  db: DbQueryConnection,
  args: ListStoredTurnKeysArgs,
): ThreadTurnKey[] {
  return listStoredTurnKeysOfType(db, args.keys, "turn/started");
}

export function listStoredTurnCompletedKeys(
  db: DbQueryConnection,
  args: ListStoredTurnKeysArgs,
): ThreadTurnKey[] {
  return listStoredTurnKeysOfType(db, args.keys, "turn/completed");
}

export function hasStoredSpawnAgentToolCall(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    db
      .select({ found: sql<number>`1` })
      .from(sql`${events} INDEXED BY events_delegating_item_lookup_idx`)
      .where(
        and(
          eq(events.threadId, threadId),
          sql`${events.itemKind} IN ('toolCall', 'delegation')`,
          eq(events.itemKind, "toolCall"),
          sql`json_extract(${events.data}, '$.item.tool') = 'spawnAgent'`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function hasStoredTurnStarted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        eq(events.turnId, args.turnId),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function getLatestStoredInputAcceptedProviderThreadId(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const row = db
    .select({ providerThreadId: events.providerThreadId })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "turn/input/accepted"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return row?.providerThreadId ?? null;
}

export function hasStoredTurnCompleted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/completed"),
        eq(events.turnId, args.turnId),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function findLatestUnresolvedClientTurnRequestIdAfterSequence(
  db: DbQueryConnection,
  args: { afterSequence: number; threadId: string },
): ClientTurnRequestId | null {
  const row = db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/requested"),
        gt(events.sequence, args.afterSequence),
        sql`NOT EXISTS (
          SELECT 1
          FROM events AS terminal
          WHERE terminal.thread_id = ${events.threadId}
            AND terminal.type IN ('turn/input/accepted', 'client/turn/rejected')
            AND terminal.sequence > ${events.sequence}
            AND (
              (
                terminal.type = 'turn/input/accepted'
                AND json_extract(terminal.data, '$.clientRequestId') = ${turnRequestIdSql}
              )
              OR (
                terminal.type = 'client/turn/rejected'
                AND json_extract(terminal.data, '$.requestId') = ${turnRequestIdSql}
              )
            )
        )`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return row ? clientTurnRequestIdSchema.parse(row.requestId) : null;
}

export function hasRootStoredTurnStarted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        eq(events.turnId, args.turnId),
        isRootTurnStartedEventData,
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function findLastCompletedRootStoredTurn(
  db: DbQueryConnection,
  args: { threadId: string },
): CompletedRootStoredTurn | null {
  const completed = alias(events, "completed");
  const row = db
    .select({
      completedSequence: completed.sequence,
      startedSequence: sql<number>`${events.sequence}`,
      turnId: sql<string | null>`${events.turnId}`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .innerJoin(
      completed,
      and(
        eq(completed.threadId, events.threadId),
        eq(completed.turnId, events.turnId),
        eq(completed.type, "turn/completed"),
      ),
    )
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        isRootTurnStartedEventData,
      ),
    )
    .orderBy(desc(events.sequence), desc(completed.sequence))
    .limit(1)
    .get();
  return row?.turnId
    ? {
        completedSequence: row.completedSequence,
        startedSequence: row.startedSequence,
        turnId: row.turnId,
      }
    : null;
}

export function findLastRootStoredTurnStarted(
  db: DbQueryConnection,
  args: FindLastRootStoredTurnStartedArgs,
): StoredTurnStartedKey | null {
  const row = db
    .select({ sequence: events.sequence, turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        isRootTurnStartedEventData,
        args.atOrBeforeSequence === undefined
          ? undefined
          : lte(events.sequence, args.atOrBeforeSequence),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  return row?.turnId ? { sequence: row.sequence, turnId: row.turnId } : null;
}

const conversationOutlineLifecycleTypes = [
  "client/turn/requested",
  "turn/input/accepted",
  "turn/started",
  "turn/completed",
  "system/manager/user_message",
  "system/thread/interrupted",
  "system/error",
  "provider/error",
  "item/agentMessage/delta",
  "item/plan/delta",
] satisfies ThreadEventType[];
const conversationOutlineItemKinds = [
  "agentMessage",
  "plan",
] satisfies ThreadEventItemType[];
const conversationOutlineStructuralItemKinds = [
  "backgroundTask",
  "toolCall",
] satisfies ThreadEventItemType[];
const conversationOutlineStructuralLifecycleTypes = [
  "item/started",
  "item/completed",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
] satisfies ThreadEventType[];

function storedConversationOutlineLifecycleWhere(
  threadId: Placeholder,
  sequenceStart: Placeholder | number,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    inArray(events.type, conversationOutlineLifecycleTypes),
  )!;
}

function storedConversationOutlineCompletedWhere(
  threadId: Placeholder,
  sequenceStart: Placeholder | number,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    eq(events.type, "item/completed"),
    inArray(events.itemKind, conversationOutlineItemKinds),
  )!;
}

function storedConversationOutlineStructuralWhere(
  threadId: Placeholder,
  sequenceStart: Placeholder | number,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    inArray(events.type, conversationOutlineStructuralLifecycleTypes),
    inArray(events.itemKind, conversationOutlineStructuralItemKinds),
  )!;
}

function storedConversationOutlineStructuralEventRowFields() {
  return {
    ...storedEventRowFields,
    data: sql<string>`CASE ${events.itemKind}
      WHEN 'toolCall' THEN json_remove(
        ${events.data},
        '$.item.arguments',
        '$.item.result',
        '$.item.error',
        '$.item.durationMs',
        '$.item.truncation'
      )
      WHEN 'backgroundTask' THEN json_remove(
        ${events.data},
        '$.item.workflow',
        '$.item.usage',
        '$.item.summary',
        '$.item.error',
        '$.item.outputFile'
      )
      ELSE ${events.data}
    END`,
  };
}

const prepareLatestStoredConversationOutlineSequences = (
  db: DbQueryConnection,
) => {
  const threadId = placeholder("threadId");
  const lifecycle = db
    .select({ sequence: max(events.sequence) })
    .from(events)
    .where(storedConversationOutlineLifecycleWhere(threadId, 0));
  const completedConversation = db
    .select({ sequence: max(events.sequence) })
    .from(events)
    .where(storedConversationOutlineCompletedWhere(threadId, 0));
  const structural = db
    .select({ sequence: max(events.sequence) })
    .from(events)
    .where(storedConversationOutlineStructuralWhere(threadId, 0));
  const contextClear = db
    .select({ sequence: max(events.sequence) })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/operation"),
        sql`json_extract(${events.data}, '$.operation') = ${THREAD_CONTEXT_CLEAR_OPERATION}`,
        sql`json_extract(${events.data}, '$.status') = 'completed'`,
      ),
    );
  return unionAll(
    lifecycle,
    completedConversation,
    structural,
    contextClear,
  ).prepare();
};

export function getLatestStoredConversationOutlineSequence(
  db: DbConnection,
  args: GetLatestStoredConversationOutlineSequenceArgs,
): number {
  return prepareCachedQuery(db, prepareLatestStoredConversationOutlineSequences)
    .all({ threadId: args.threadId })
    .reduce((latest, row) => Math.max(latest, row.sequence ?? 0), 0);
}

export function listStoredConversationOutlineEventRows(
  db: DbConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
): StoredEventRow[] {
  return selectStoredConversationOutlineEventRows(db, args, false);
}

export function listStoredRootConversationOutlineEventRows(
  db: DbConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
): StoredEventRow[] {
  return selectStoredConversationOutlineEventRows(db, args, true);
}

const prepareParentedEventLookup = (db: DbQueryConnection) =>
  db
    .select({ found: sql<number>`1` })
    .from(
      sql`${events} INDEXED BY events_parent_tool_call_thread_parent_sequence_idx`,
    )
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        isNotNull(events.parentToolCallId),
      ),
    )
    .limit(1)
    .prepare();

export function getStoredConversationOutlineProjectionState(
  db: DbConnection,
  args: ListStoredConversationOutlineEventRowsArgs & {
    classificationSequenceStart: number;
    summaryCompactionDeltaThreshold: number;
  },
) {
  const crossTurnState = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.classificationSequenceStart),
        inArray(events.type, [
          "item/started",
          "item/completed",
          "item/backgroundTask/progress",
          "item/backgroundTask/completed",
          "item/delegation/progress",
          "item/delegation/completed",
        ]),
        inArray(events.itemKind, ["backgroundTask", "delegation"]),
      ),
    )
    .limit(1)
    .get();
  const compactionDelta = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.sequenceStart),
        eq(events.type, "item/agentMessage/delta"),
      ),
    )
    .offset(args.summaryCompactionDeltaThreshold - 1)
    .limit(1)
    .get();
  const summaryCompactionEnabled = compactionDelta !== undefined;
  if (crossTurnState !== undefined) {
    return { includeNestedEvents: true, summaryCompactionEnabled };
  }

  const parented = prepareCachedQuery(db, prepareParentedEventLookup).get({
    threadId: args.threadId,
  });
  if (parented === undefined) {
    return { includeNestedEvents: false, summaryCompactionEnabled };
  }

  const acceptedNestedRoot = db
    .select({ found: sql<number>`1` })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.classificationSequenceStart),
        inArray(events.type, ["turn/input/accepted", "turn/started"]),
        sql`EXISTS (
          SELECT 1 FROM events AS nested_start
            INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE nested_start.thread_id = ${events.threadId}
            AND nested_start.turn_id = ${events.turnId}
            AND nested_start.type = 'turn/started'
            AND nested_start.parent_tool_call_id IS NOT NULL
        ) AND EXISTS (
          SELECT 1 FROM events AS accepted_root
          WHERE accepted_root.thread_id = ${events.threadId}
            AND accepted_root.turn_id = ${events.turnId}
            AND accepted_root.type = 'turn/input/accepted'
            AND json_extract((
              SELECT root_request.data
              FROM events AS root_request
                INDEXED BY events_thread_type_sequence_idx
              WHERE root_request.thread_id = accepted_root.thread_id
                AND root_request.type = 'client/turn/requested'
                AND root_request.sequence < accepted_root.sequence
                AND json_extract(root_request.data, '$.requestId') = json_extract(accepted_root.data, '$.clientRequestId')
              ORDER BY root_request.sequence DESC
              LIMIT 1
            ), '$.target.kind') IN ('new-turn', 'thread-start')
        )`,
      ),
    )
    .limit(1)
    .get();
  return {
    includeNestedEvents: acceptedNestedRoot !== undefined,
    summaryCompactionEnabled,
  };
}

function prepareStoredConversationOutlineEventRows(
  db: DbQueryConnection,
  rootOnly: boolean,
) {
  const threadId = placeholder("threadId");
  const sequenceStart = placeholder("sequenceStart");
  const rootWhere = rootOnly
    ? and(
        isNull(events.parentToolCallId),
        sql`NOT EXISTS (
          SELECT 1 FROM events AS nested_turn_started
            INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE nested_turn_started.thread_id = ${events.threadId}
            AND nested_turn_started.turn_id = ${events.turnId}
            AND nested_turn_started.type = 'turn/started'
            AND nested_turn_started.parent_tool_call_id IS NOT NULL
        )`,
      )
    : undefined;
  const lifecycleRows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        rootWhere,
        storedConversationOutlineLifecycleWhere(threadId, sequenceStart),
      ),
    );
  const completedConversationRows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        rootWhere,
        storedConversationOutlineCompletedWhere(threadId, sequenceStart),
      ),
    );
  const structuralRows = db
    .select(storedConversationOutlineStructuralEventRowFields())
    .from(events)
    .where(
      and(
        rootWhere,
        storedConversationOutlineStructuralWhere(threadId, sequenceStart),
        or(
          eq(events.type, "item/started"),
          sql`json_extract(${events.data}, '$.item.status') <> 'completed'`,
          sql`NOT EXISTS (
            SELECT 1
            FROM events AS earlier_structural_start
              INDEXED BY events_item_lifecycle_thread_item_sequence_idx
            WHERE earlier_structural_start.thread_id = ${events.threadId}
              AND earlier_structural_start.item_id = ${events.itemId}
              AND earlier_structural_start.type IN (
                'item/started',
                'item/completed',
                'item/backgroundTask/completed'
              )
              AND earlier_structural_start.type = 'item/started'
              AND earlier_structural_start.item_kind = ${events.itemKind}
              AND earlier_structural_start.sequence < ${events.sequence}
          )`,
        ),
        isNotSupersededBackgroundTaskProgress,
      ),
    );

  return unionAll(
    lifecycleRows,
    completedConversationRows,
    structuralRows,
  ).prepare();
}

function selectStoredConversationOutlineEventRows(
  db: DbConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
  rootOnly: boolean,
): StoredEventRow[] {
  const rows = prepareCachedQueryVariant(
    db,
    `events.conversationOutlineRows:${rootOnly}`,
    (connection) =>
      prepareStoredConversationOutlineEventRows(connection, rootOnly),
  ).all({ sequenceStart: args.sequenceStart, threadId: args.threadId });
  return rows.sort((left, right) => left.sequence - right.sequence);
}

export interface TimelineWindowHint {
  sequence: number;
}

export interface ListTimelineWindowHintsDescendingArgs {
  threadId: string;
  beforeSequence: number;
  limit: number;
  sequenceStart: number;
}

export interface FindTimelineWindowBudgetFloorSequenceArgs {
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  eventBudget: number;
  sequenceStart: number;
  threadId: string;
  beforeSequence?: number;
}

function timelineWindowBudgetConditions(args: {
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  threadId: SqlValue<string>;
}): SQL[] {
  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    isNotSupersededBackgroundTaskProgress,
  ];
  if (args.excludeDiagnosticEvents) conditions.push(isNotDiagnosticEvent);
  if (args.excludedTypes.length > 0) {
    conditions.push(notInArray(events.type, [...args.excludedTypes]));
  }
  return conditions;
}

export function findTimelineWindowBudgetFloorSequence(
  db: DbConnection,
  args: FindTimelineWindowBudgetFloorSequenceArgs,
): number | undefined {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const row = prepareCachedQueryVariant(
    db,
    `events.budgetFloor:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${args.excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select({ sequence: events.sequence })
        .from(events)
        .where(
          and(
            ...timelineWindowBudgetConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes: args.excludedTypes,
              threadId: placeholder("threadId"),
            }),
            gte(events.sequence, placeholder("sequenceStart")),
            hasBeforeSequence
              ? lt(events.sequence, placeholder("beforeSequence"))
              : undefined,
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .offset(placeholder("eventBudget"))
        .prepare(),
  ).get({
    beforeSequence: args.beforeSequence,
    eventBudget: args.eventBudget,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
  return row?.sequence;
}

export interface AdvanceTimelineWindowBudgetFloorSequenceArgs {
  appendedEventCount: number;
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  floorSequence: number;
  threadId: string;
}

export function advanceTimelineWindowBudgetFloorSequence(
  db: DbConnection,
  args: AdvanceTimelineWindowBudgetFloorSequenceArgs,
): number | undefined {
  if (args.appendedEventCount === 0) return args.floorSequence;
  const row = prepareCachedQueryVariant(
    db,
    `events.advanceBudgetFloor:${args.excludeDiagnosticEvents === true}:${args.excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select({ sequence: events.sequence })
        .from(events)
        .where(
          and(
            ...timelineWindowBudgetConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes: args.excludedTypes,
              threadId: placeholder("threadId"),
            }),
            gt(events.sequence, placeholder("floorSequence")),
          ),
        )
        .orderBy(events.sequence)
        .limit(1)
        .offset(placeholder("offset"))
        .prepare(),
  ).get({
    floorSequence: args.floorSequence,
    offset: args.appendedEventCount - 1,
    threadId: args.threadId,
  });
  return row?.sequence;
}

const prepareTimelineInterruptionRows = (db: DbQueryConnection) =>
  db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "system/thread/interrupted"),
        gte(events.sequence, placeholder("sequenceStart")),
        lte(events.sequence, placeholder("maxSeq")),
      ),
    )
    .orderBy(events.sequence)
    .prepare();

export function listTimelineInterruptionRows(
  db: DbQueryConnection,
  args: { threadId: string; sequenceStart: number; maxSeq: number },
): StoredEventRow[] {
  return prepareCachedQuery(db, prepareTimelineInterruptionRows).all({
    maxSeq: args.maxSeq,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

const TIMELINE_ORDERING_CONTEXT_EVENT_TYPES = [
  "client/turn/requested",
  "turn/input/accepted",
  "turn/started",
  "turn/completed",
] as const satisfies readonly ThreadEventType[];

interface TimelineOrderingContextRow {
  sequence: number;
  turnId: string | null;
  type: StoredEventRow["type"];
  parentToolCallId: string | null;
  requestId: string | null;
  clientRequestId: string | null;
}

export function listTimelineOrderingContext(
  db: DbConnection,
  args: { threadId: string; sequenceStart: number; maxSeq: number },
): TimelineOrderingContextRow[] {
  return db.all<TimelineOrderingContextRow>(sql`
    SELECT
      events.sequence AS sequence,
      events.turn_id AS turnId,
      events.type AS type,
      events.parent_tool_call_id AS parentToolCallId,
      CASE
        WHEN events.type = 'client/turn/requested'
        THEN json_extract(events.data, '$.requestId')
      END AS requestId,
      CASE
        WHEN events.type = 'turn/input/accepted'
        THEN json_extract(events.data, '$.clientRequestId')
      END AS clientRequestId
    FROM ${events} INDEXED BY events_thread_type_sequence_idx
    WHERE events.thread_id = ${args.threadId}
      AND events.sequence >= ${args.sequenceStart}
      AND events.sequence <= ${args.maxSeq}
      AND events.type IN (${sql.join(
        TIMELINE_ORDERING_CONTEXT_EVENT_TYPES.map((type) => sql`${type}`),
        sql`, `,
      )})
    ORDER BY sequence
  `);
}

export function hasTimelineGroupingContextChangesInRange(
  db: DbConnection,
  args: { afterSequence: number; threadId: string; throughSequence: number },
): boolean {
  return (
    db.get<{ found: number }>(sql`
      SELECT 1 AS found
      FROM ${events} INDEXED BY events_thread_type_sequence_idx
      WHERE events.thread_id = ${args.threadId}
        AND events.type IN (${sql.join(
          TIMELINE_ORDERING_CONTEXT_EVENT_TYPES.map((type) => sql`${type}`),
          sql`, `,
        )})
        AND events.sequence > ${args.afterSequence}
        AND events.sequence <= ${args.throughSequence}
      LIMIT 1
    `) !== undefined
  );
}

export function listStoredEventRowsInSequenceRange(
  db: DbConnection,
  args: {
    afterSequence: number;
    limit: number;
    maxInlineOutputChars: InlineOutputCharLimit;
    threadId: string;
    throughSequence: number;
  },
): StoredEventRow[] {
  return prepareCachedQueryVariant(
    db,
    `events.sequenceRange:${args.maxInlineOutputChars}`,
    (connection) =>
      connection
        .select(storedEventRowSqlFields(args.maxInlineOutputChars))
        .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            gt(events.sequence, placeholder("afterSequence")),
            lte(events.sequence, placeholder("throughSequence")),
          ),
        )
        .orderBy(events.sequence)
        .limit(placeholder("limit"))
        .prepare(),
  ).all({
    afterSequence: args.afterSequence,
    limit: args.limit,
    threadId: args.threadId,
    throughSequence: args.throughSequence,
  });
}

const prepareSequenceRangeIds = (db: DbQueryConnection) =>
  db
    .select({ id: sql<string>`${events.id}` })
    .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        gt(events.sequence, placeholder("afterSequence")),
        lte(events.sequence, placeholder("throughSequence")),
      ),
    )
    .orderBy(events.sequence)
    .limit(placeholder("limit"))
    .prepare();

export function listAppendedEventRows(
  db: DbConnection,
  args: {
    afterSequence: number;
    limit: number;
    maxInlineOutputChars: InlineOutputCharLimit;
    threadId: string;
    throughSequence: number;
  },
): StoredEventRow[] {
  const ids = prepareCachedQuery(db, prepareSequenceRangeIds)
    .all({
      afterSequence: args.afterSequence,
      limit: args.limit,
      threadId: args.threadId,
      throughSequence: args.throughSequence,
    })
    .map((row) => row.id);
  if (ids.length === 0) return [];
  const remembered = findAppendedEventRows(db, args.threadId, ids);
  const maxInlineOutputChars = args.maxInlineOutputChars;
  if (
    remembered !== null &&
    (maxInlineOutputChars === null ||
      remembered.every((row) => row.data.length <= maxInlineOutputChars))
  ) {
    return remembered;
  }
  return listStoredEventRowsInSequenceRange(db, args);
}

const SQL_FILTERED_TIMELINE_WINDOW_EVENT_TYPES: ReadonlySet<ThreadEventType> =
  new Set([
    "item/backgroundTask/progress",
    "provider.env-resolved",
    "provider/unhandled",
  ]);

export function selectAppendedTimelineWindowRows(
  rows: readonly StoredEventRow[],
  args: {
    excludeDiagnosticEvents: boolean;
    excludedTypes: readonly ThreadEventType[];
  },
): StoredEventRow[] | null {
  if (
    rows.some((row) => SQL_FILTERED_TIMELINE_WINDOW_EVENT_TYPES.has(row.type))
  ) {
    return null;
  }
  const excludedTypes = new Set(args.excludedTypes);
  return rows.filter((row) => !excludedTypes.has(row.type));
}

const prepareTimelineWindowHintsDescending = (db: DbQueryConnection) =>
  db
    .select({ sequence: sql<number>`${events.sequence}` })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "client/turn/requested"),
        gte(events.sequence, placeholder("sequenceStart")),
        lt(events.sequence, placeholder("beforeSequence")),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(placeholder("limit"))
    .prepare();

export function listTimelineWindowHintsDescending(
  db: DbQueryConnection,
  args: ListTimelineWindowHintsDescendingArgs,
): TimelineWindowHint[] {
  return prepareCachedQuery(db, prepareTimelineWindowHintsDescending).all({
    beforeSequence: args.beforeSequence,
    limit: args.limit,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

export interface TimelineCursorSequenceLookupArgs {
  threadId: string;
  sequence: number;
}

interface StoredTimelineWindowConditionArgs {
  beforeSequence?: SqlValue<number>;
  excludeDiagnosticEvents?: boolean;
  excludedTypes?: readonly ThreadEventType[];
  sequenceStart: SqlValue<number>;
  threadId: SqlValue<string>;
}

function storedTimelineWindowConditions(
  args: StoredTimelineWindowConditionArgs,
): SQL[] {
  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    gte(events.sequence, args.sequenceStart),
    isNotSupersededBackgroundTaskProgressBefore(args.beforeSequence),
  ];
  if (args.beforeSequence !== undefined) {
    conditions.push(lt(events.sequence, args.beforeSequence));
  }
  if (args.excludeDiagnosticEvents) conditions.push(isNotDiagnosticEvent);
  if (args.excludedTypes && args.excludedTypes.length > 0) {
    conditions.push(notInArray(events.type, [...args.excludedTypes]));
  }
  return conditions;
}

function storedTimelineWindowDataColumn(
  maxInlineOutputChars: InlineOutputCharLimit,
) {
  return maxInlineOutputChars === null
    ? events.data
    : truncatedEventDataColumn(maxInlineOutputChars);
}

interface CachedRawStatement<TRow> {
  params: unknown[];
  statement: Database.Statement<unknown[], TRow>;
}

function prepareCachedRawStatement<TRow>(
  db: DbConnection,
  key: string,
  build: (db: DbQueryConnection) => {
    toSQL(): { sql: string; params: unknown[] };
  },
): CachedRawStatement<TRow> {
  return prepareCachedQueryVariant(db, key, (connection) => {
    const root = rootConnectionOf(connection);
    if (root === undefined) {
      throw new Error("Cached raw statements need a root database connection");
    }
    const query = build(connection).toSQL();
    return {
      params: query.params,
      statement: root.$client.prepare<unknown[], TRow>(query.sql),
    };
  });
}

function storedTimelineWindowPlaceholderConditions(args: {
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  hasBeforeSequence: boolean;
}): SQL[] {
  return storedTimelineWindowConditions({
    beforeSequence: args.hasBeforeSequence
      ? placeholder("beforeSequence")
      : undefined,
    excludeDiagnosticEvents: args.excludeDiagnosticEvents,
    excludedTypes: args.excludedTypes,
    sequenceStart: placeholder("sequenceStart"),
    threadId: placeholder("threadId"),
  });
}

export function findStoredTimelineWindowByteBudgetFloor(
  db: DbConnection,
  args: FindStoredTimelineWindowByteBudgetFloorArgs,
): StoredTimelineWindowByteBudgetFloor {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  const query = prepareCachedRawStatement<{
    created_at: number;
    data_bytes: number;
    sequence: number;
    turn_id: string | null;
  }>(
    db,
    `events.timelineByteBudgetFloor:${args.maxInlineOutputChars}:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) => {
      const data = storedTimelineWindowDataColumn(args.maxInlineOutputChars);
      return connection
        .select({
          createdAt: events.createdAt,
          dataBytes: sql<number>`length(CAST(${data} AS BLOB))`.as(
            "data_bytes",
          ),
          sequence: events.sequence,
          turnId: events.turnId,
        })
        .from(events)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
          ),
        )
        .orderBy(desc(events.sequence));
    },
  );
  let includedDataBytes = 0;
  let sequenceStart: number | null = null;
  let result: StoredTimelineWindowByteBudgetFloor | null = null;
  let oversizedEvent: Extract<
    StoredTimelineWindowByteBudgetFloor,
    { kind: "single-event-too-large" }
  > | null = null;

  for (const row of query.statement.iterate(
    ...fillPlaceholders(query.params, {
      beforeSequence: args.beforeSequence,
      sequenceStart: args.sequenceStart,
      threadId: args.threadId,
    }),
  )) {
    if (oversizedEvent !== null) {
      oversizedEvent.hasOlderRows = true;
      result = oversizedEvent;
      break;
    }
    if (includedDataBytes + row.data_bytes > args.maxDataBytes) {
      if (sequenceStart === null) {
        oversizedEvent = {
          createdAt: row.created_at,
          eventDataBytes: row.data_bytes,
          hasOlderRows: false,
          kind: "single-event-too-large",
          sequenceStart: row.sequence,
          turnId: row.turn_id,
        };
        continue;
      }
      result = {
        eventDataBytes: includedDataBytes,
        kind: "floor",
        sequenceStart,
      };
      break;
    }
    includedDataBytes += row.data_bytes;
    sequenceStart = row.sequence;
  }

  if (result !== null) {
    return result;
  }
  if (oversizedEvent !== null) {
    return oversizedEvent;
  }
  return { eventDataBytes: includedDataBytes, kind: "fits" };
}

export function listStoredTimelineTurnEventRows(
  db: DbConnection,
  args: ListStoredTimelineWindowEventRowsArgs & { turnIds: readonly string[] },
): StoredEventRow[] {
  if (args.turnIds.length === 0) return [];
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  const query = prepareCachedRawStatement<StoredEventRow>(
    db,
    `events.timelineTurnRows:${args.maxInlineOutputChars}:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(storedEventRowAliasedSqlFields(args.maxInlineOutputChars))
        .from(
          sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`,
        )
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
            sql`${events.turnId} IN (SELECT value FROM json_each(${placeholder("turnIds")}))`,
          ),
        ),
  );
  return query.statement
    .all(
      ...fillPlaceholders(query.params, {
        beforeSequence: args.beforeSequence,
        sequenceStart: args.sequenceStart,
        threadId: args.threadId,
        turnIds: JSON.stringify(args.turnIds),
      }),
    )
    .sort((left, right) => left.sequence - right.sequence);
}

export function listTimelineRootWindowTurnIds(
  db: DbConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): string[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  return prepareCachedQueryVariant(
    db,
    `events.timelineRootTurns:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) => {
      const windowTurns = connection
        .selectDistinct({ turnId: events.turnId })
        .from(events)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
            isNotNull(events.turnId),
            isNull(events.parentToolCallId),
          ),
        )
        .as("window_turns");
      return connection
        .select({ turnId: windowTurns.turnId })
        .from(windowTurns)
        .where(
          sql`EXISTS (SELECT 1 FROM events AS root_start
      INDEXED BY events_thread_turn_type_item_sequence_idx
      WHERE root_start.thread_id = ${placeholder("threadId")}
        AND root_start.turn_id = ${windowTurns.turnId}
        AND root_start.type = 'turn/started'
        AND root_start.parent_tool_call_id IS NULL)`,
        )
        .prepare();
    },
  )
    .all({
      beforeSequence: args.beforeSequence,
      sequenceStart: args.sequenceStart,
      threadId: args.threadId,
    })
    .flatMap((row) => (row.turnId === null ? [] : [row.turnId]));
}

export function listStoredTimelineThreadWindowEventRows(
  db: DbConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  return prepareCachedQueryVariant(
    db,
    `events.timelineThreadWindow:${args.maxInlineOutputChars}:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(storedEventRowSqlFields(args.maxInlineOutputChars))
        .from(
          sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`,
        )
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
            isNull(events.turnId),
          ),
        )
        .orderBy(events.sequence)
        .prepare(),
  ).all({
    beforeSequence: args.beforeSequence,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

export function listStoredThreadInteractionLifecycleRows(
  db: DbConnection,
  args: {
    beforeSequence: number;
    interactionIds: readonly string[];
    maxInlineOutputChars: InlineOutputCharLimit;
    sequenceStart: number;
    threadId: string;
  },
): StoredEventRow[] {
  if (args.interactionIds.length === 0) return [];
  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "system/interaction/lifecycle"),
        gte(events.sequence, args.sequenceStart),
        lt(events.sequence, args.beforeSequence),
        isNull(events.turnId),
        inArray(sql`json_extract(${events.data}, '$.interaction.id')`, [
          ...args.interactionIds,
        ]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredThreadNoticeAndInteractionRows(
  db: DbConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  return prepareCachedQueryVariant(
    db,
    `events.timelineNotices:${args.maxInlineOutputChars}:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(storedEventRowSqlFields(args.maxInlineOutputChars))
        .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
            inArray(events.type, [
              "provider/modelFallback",
              "provider/unhandled",
              "provider/warning",
              "system/interaction/lifecycle",
            ]),
            sql`(${events.type} <> 'provider/unhandled' OR ${isProviderModelFallbackMessage})`,
            isNull(events.turnId),
          ),
        )
        .orderBy(events.sequence)
        .prepare(),
  ).all({
    beforeSequence: args.beforeSequence,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

export function listStoredEventRowsAtSequences(
  db: DbConnection,
  args: {
    maxInlineOutputChars: InlineOutputCharLimit;
    sequences: readonly number[];
    threadId: string;
  },
): StoredEventRow[] {
  return prepareCachedQueryVariant(
    db,
    `events.atSequences:${args.maxInlineOutputChars}`,
    (connection) =>
      connection
        .select(
          storedEventRowFieldsWithInlineOutputLimit(args.maxInlineOutputChars),
        )
        .from(sql`json_each(${placeholder("sequences")}) AS requested`)
        .crossJoin(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            eq(events.sequence, sql`requested.value`),
          ),
        )
        .prepare(),
  ).all({
    sequences: JSON.stringify(args.sequences),
    threadId: args.threadId,
  });
}

export function listStoredTimelineWindowEventRows(
  db: DbConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const excludedTypes = args.excludedTypes ?? [];
  return prepareCachedQueryVariant(
    db,
    `events.timelineWindow:${args.maxInlineOutputChars}:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(
          storedEventRowFieldsWithInlineOutputLimit(args.maxInlineOutputChars),
        )
        .from(events)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
            }),
          ),
        )
        .orderBy(events.sequence)
        .prepare(),
  ).all({
    beforeSequence: args.beforeSequence,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

const prepareLatestContextWindowBoundary = (db: DbQueryConnection) =>
  db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        gte(events.sequence, placeholder("sequenceStart")),
        eq(events.type, "thread/contextWindowUsage/updated"),
        isNotNestedTurnUsageEvent,
        sql`(
          json_extract(${events.data}, '$.contextWindowUsage.snapshot') IS NOT NULL
          OR json_extract(${events.data}, '$.contextWindowUsage.usedTokens') IS NULL
          OR json_extract(${events.data}, '$.contextWindowUsage.estimated') = 0
        )`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

function getLatestContextWindowBoundary(
  db: DbQueryConnection,
  args: { threadId: string; sequenceStart: number },
): StoredEventRow | undefined {
  return prepareCachedQuery(db, prepareLatestContextWindowBoundary).get({
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

function listLatestRowsForContextWindowUsage(
  db: DbConnection,
  args: {
    contextWindowJsonPath: string;
    eventType:
      "thread/contextWindowUsage/updated" | "thread/tokenUsage/updated";
    sequenceStart: number;
    threadId: string;
  },
): StoredEventRow[] {
  const values = {
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  };
  const latestRow = prepareCachedQueryVariant(
    db,
    `events.latestUsageRow:${args.eventType}`,
    (connection) =>
      connection
        .select(storedEventRowFields)
        .from(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            gte(events.sequence, placeholder("sequenceStart")),
            eq(events.type, args.eventType),
            isNotNestedTurnUsageEvent,
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare(),
  ).get(values);

  if (!latestRow) {
    return [];
  }

  const latestContextRow = prepareCachedQueryVariant(
    db,
    `events.latestUsageContextRow:${args.eventType}:${args.contextWindowJsonPath}`,
    (connection) =>
      connection
        .select(storedEventRowFields)
        .from(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            gte(events.sequence, placeholder("sequenceStart")),
            eq(events.type, args.eventType),
            isNotNestedTurnUsageEvent,
            sql`json_extract(${events.data}, ${args.contextWindowJsonPath}) IS NOT NULL`,
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare(),
  ).get(values);

  const latestWindowBoundary = getLatestContextWindowBoundary(db, args);

  return [
    ...new Map(
      [latestWindowBoundary, latestContextRow, latestRow]
        .filter((row): row is StoredEventRow => row !== undefined)
        .map((row) => [row.id, row]),
    ).values(),
  ].sort((left, right) => left.sequence - right.sequence);
}

export function listContextWindowUsageRows(
  db: DbConnection,
  args: ListContextWindowUsageRowsArgs,
): StoredEventRow[] {
  return listLatestRowsForContextWindowUsage(db, {
    threadId: args.threadId,
    sequenceStart: args.sequenceStart,
    eventType: "thread/contextWindowUsage/updated",
    contextWindowJsonPath: "$.contextWindowUsage.modelContextWindow",
  });
}

export function getLatestTokenUsageRow(
  db: DbConnection,
  args: ListContextWindowUsageRowsArgs,
): StoredEventRow | null {
  return (
    prepareCachedQuery(db, prepareLatestTokenUsageRow).get({
      sequenceStart: args.sequenceStart,
      threadId: args.threadId,
    }) ?? null
  );
}

const prepareLatestTokenUsageRow = (db: DbQueryConnection) =>
  db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        gte(events.sequence, placeholder("sequenceStart")),
        eq(events.type, "thread/tokenUsage/updated"),
        isNotNestedTurnUsageEvent,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

interface GetTurnFinalAgentMessageEventRowArgs {
  threadId: string;
  turnId: string;
}

export function getTurnFinalAgentMessageEventRow(
  db: DbConnection,
  args: GetTurnFinalAgentMessageEventRowArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.type, "item/completed"),
          eq(events.itemKind, "agentMessage"),
          isNull(events.parentToolCallId),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

interface ListLatestTurnFinalAgentMessageEventRowsArgs {
  limit: number;
  threadId: string;
}

export function listLatestTurnFinalAgentMessageEventRows(
  db: DbConnection,
  args: ListLatestTurnFinalAgentMessageEventRowsArgs,
): StoredEventRow[] {
  const nextReply = prepareCachedQueryVariant(
    db,
    "events.latestTurnFinalAgentMessage",
    (connection) =>
      connection
        .select({
          ...storedEventRowSqlFields(null),
          hasText: sql<number>`COALESCE(json_extract(${events.data}, '$.item.text'), '') <> ''`,
          turnStart: sql<number | null>`(
            SELECT turn_start.sequence
            FROM ${events} AS turn_start
              INDEXED BY events_thread_turn_type_item_sequence_idx
            WHERE turn_start.thread_id = "events".thread_id
              AND turn_start.turn_id = "events".turn_id
              AND turn_start.type = 'turn/started'
              AND turn_start.parent_tool_call_id IS NULL
            ORDER BY turn_start.sequence
            LIMIT 1
          )`,
        })
        .from(
          sql`${events} INDEXED BY events_thread_type_item_kind_sequence_idx`,
        )
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            eq(events.type, "item/completed"),
            eq(events.itemKind, "agentMessage"),
            isNull(events.parentToolCallId),
            lt(events.sequence, placeholder("beforeSequence")),
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare(),
  );
  const replies: StoredEventRow[] = [];
  const seenTurnIds = new Set<string>();
  let beforeSequence = Number.MAX_SAFE_INTEGER;
  while (replies.length < args.limit) {
    const reply = nextReply.get({ beforeSequence, threadId: args.threadId });
    if (reply === undefined) {
      break;
    }
    const { hasText, turnStart, ...row } = reply;
    beforeSequence =
      turnStart !== null && turnStart < row.sequence ? turnStart : row.sequence;
    if (row.turnId !== null) {
      if (seenTurnIds.has(row.turnId)) {
        continue;
      }
      seenTurnIds.add(row.turnId);
    }
    if (hasText === 1) {
      replies.push(row);
    }
  }
  return replies;
}

export function getLatestThreadErrorEventRow(
  db: DbConnection,
  args: GetLatestThreadErrorEventRowArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowSqlFields(null))
      .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          inArray(events.type, ["system/error", "provider/error"]),
          gt(events.sequence, args.afterSequence),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

const isProviderModelFallbackMessage = sql`COALESCE((
  json_extract(${events.data}, '$.rawEvent.method') = 'sdk/message'
  AND json_extract(${events.data}, '$.rawEvent.params.message.subtype')
    IN ('model_fallback', 'model_refusal_fallback')
  AND json_type(${events.data}, '$.rawEvent.params.message.original_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.original_model')) > 0
  AND json_type(${events.data}, '$.rawEvent.params.message.fallback_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.fallback_model')) > 0
), 0)`;

export interface GetLatestModelFallbackRowSinceTurnRequestArgs {
  threadId: string;
}

const prepareLatestModelFallbackRowSinceTurnRequest = (
  db: DbQueryConnection,
) => {
  const fallbackType = "provider/modelFallback" satisfies ThreadEventType;
  const unhandledType = "provider/unhandled" satisfies ThreadEventType;
  const requestType = "client/turn/requested" satisfies ThreadEventType;
  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        inArray(events.type, [fallbackType, unhandledType]),
        sql`${events.sequence} > COALESCE((
          SELECT MAX(request.sequence)
          FROM events request
          WHERE request.thread_id = ${placeholder("threadId")}
            AND request.type = ${requestType}
        ), -1)`,
        or(eq(events.type, fallbackType), isProviderModelFallbackMessage),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();
};

export function getLatestModelFallbackRowSinceTurnRequest(
  db: DbQueryConnection,
  args: GetLatestModelFallbackRowSinceTurnRequestArgs,
): StoredEventRow | null {
  return (
    prepareCachedQuery(db, prepareLatestModelFallbackRowSinceTurnRequest).get({
      threadId: args.threadId,
    }) ?? null
  );
}

const isNotDiagnosticEvent = sql`(
  ${events.type} <> 'provider.env-resolved'
  AND (
    ${events.type} <> 'provider/unhandled'
    OR ${isProviderModelFallbackMessage}
    OR CASE
      WHEN instr(${events.data}, '"imageGeneration"') = 0 THEN 0
      WHEN json_valid(${events.data}) THEN
        json_extract(${events.data}, '$.rawType') = 'item/completed'
        AND json_extract(${events.data}, '$.rawEvent.method') = 'item/completed'
        AND json_extract(${events.data}, '$.rawEvent.params.item.type') = 'imageGeneration'
        AND (
          json_type(${events.data}, '$.rawEvent.params.item.truncation.result') = 'object'
          OR json_type(${events.data}, '$.rawEvent.params.item.result') IS NULL
          OR json_type(${events.data}, '$.rawEvent.params.item.result') = 'null'
          OR (
            json_type(${events.data}, '$.rawEvent.params.item.result') = 'text'
            AND length(json_extract(${events.data}, '$.rawEvent.params.item.result'))
              <= ${COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS}
          )
        )
      ELSE 0
    END
  )
)`;

export function getLatestThreadSequence(
  db: DbQueryConnection,
  args: GetLatestThreadSequenceArgs,
): number {
  return (
    prepareCachedQuery(db, prepareLatestThreadSequence).get({
      threadId: args.threadId,
    })?.sequence ?? 0
  );
}

const prepareLatestThreadSequence = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(eq(events.threadId, placeholder("threadId")))
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

const prepareActiveTurnStarted = (db: DbQueryConnection) =>
  db
    .select({ turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "turn/started"),
        isNotNull(events.turnId),
        isRootTurnStartedEventData,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

const prepareActiveTurnCompleted = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.turnId, placeholder("turnId")),
        eq(events.type, "turn/completed"),
      ),
    )
    .limit(1)
    .prepare();

const prepareLatestInputAcceptedTurn = (db: DbQueryConnection) =>
  db
    .select({ turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "turn/input/accepted"),
        isNotNull(events.turnId),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

function openStoredTurnId(
  db: DbQueryConnection,
  threadId: string,
  turnId: string | null | undefined,
): string | null {
  if (!turnId) return null;
  const completed = prepareCachedQuery(db, prepareActiveTurnCompleted).get({
    threadId,
    turnId,
  });
  return completed ? null : turnId;
}

export function getActiveStoredTurnId(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const latestStarted = prepareCachedQuery(db, prepareActiveTurnStarted).get({
    threadId,
  });
  const openStarted = openStoredTurnId(db, threadId, latestStarted?.turnId);
  if (openStarted) return openStarted;
  const latestAccepted = prepareCachedQuery(
    db,
    prepareLatestInputAcceptedTurn,
  ).get({ threadId });
  return openStoredTurnId(db, threadId, latestAccepted?.turnId);
}

export function isStoredTurnMainRunIdle(
  db: DbQueryConnection,
  args: IsStoredTurnMainRunIdleArgs,
): boolean {
  const latest = db
    .select({
      idle: sql<number>`json_extract(${events.data}, '$.state') = 'idle'`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.turnId, args.turnId),
        eq(events.type, "turn/mainRun/updated"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  return latest?.idle === 1;
}

export function isStoredTurnProviderCompactionRunning(
  db: DbQueryConnection,
  args: ThreadTurnKey,
): boolean {
  const latestCompactionSequence = (type: ThreadEventType) =>
    db
      .select({ sequence: sql<number>`${events.sequence}` })
      .from(sql`${events} INDEXED BY events_thread_type_item_kind_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, type),
          eq(events.itemKind, "contextCompaction"),
          eq(events.turnId, args.turnId),
          isNull(events.parentToolCallId),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get()?.sequence ?? null;
  const started = latestCompactionSequence("item/started");
  if (started === null) {
    return false;
  }
  const completed = latestCompactionSequence("item/completed");
  if (completed !== null && completed > started) {
    return false;
  }
  const acceptedInput = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.turnId, args.turnId),
        eq(events.type, "turn/input/accepted"),
      ),
    )
    .limit(1)
    .get();
  return !acceptedInput;
}

export function isStoredTurnContextCompactionOnly(
  db: DbQueryConnection,
  args: ThreadTurnKey,
): boolean {
  const completedType = "item/completed" satisfies ThreadEventType;
  const kinds = db.get<{ compaction: number; other: number }>(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM ${events} AS compaction
          INDEXED BY events_thread_type_item_kind_sequence_idx
        WHERE compaction.thread_id = ${args.threadId}
          AND compaction.type = ${completedType}
          AND compaction.item_kind = 'contextCompaction'
          AND compaction.turn_id = ${args.turnId}
          AND compaction.parent_tool_call_id IS NULL
      ) AS compaction,
      EXISTS (
        SELECT 1 FROM ${events} AS other
          INDEXED BY events_thread_turn_type_item_sequence_idx
        WHERE other.thread_id = ${args.threadId}
          AND other.turn_id = ${args.turnId}
          AND other.type = ${completedType}
          AND other.parent_tool_call_id IS NULL
          AND other.item_kind IS NOT 'contextCompaction'
      ) AS other
  `);
  return kinds?.compaction === 1 && kinds.other === 0;
}

export function getLatestCompletedThreadContextClearSequence(
  db: DbQueryConnection,
  args: GetLatestCompletedThreadContextClearSequenceArgs,
): number | null {
  const bounded = args.atOrBeforeSequence !== undefined;
  const row = prepareCachedQueryVariant(
    db,
    `events.latestContextClear:${bounded}`,
    (connection) => {
      const conditions: SQL[] = [
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "system/operation"),
        sql`json_extract(${events.data}, '$.operation') = ${THREAD_CONTEXT_CLEAR_OPERATION}`,
        sql`json_extract(${events.data}, '$.status') = 'completed'`,
      ];
      if (bounded) {
        conditions.push(
          lte(events.sequence, placeholder("atOrBeforeSequence")),
        );
      }
      return connection
        .select({ sequence: events.sequence })
        .from(events)
        .where(and(...conditions))
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare();
    },
  ).get({
    atOrBeforeSequence: args.atOrBeforeSequence,
    threadId: args.threadId,
  });
  return row?.sequence ?? null;
}

interface StoredProviderThreadIdentityScope {
  hostId: string | null;
  providerId: string;
  threadId: string;
}

interface ResolveStoredProviderSessionsArgs {
  threadIds: readonly string[];
}

interface ClassifyStoredProviderThreadClaimArgs {
  providerThreadId: string;
  threadId: string;
}

type StoredProviderThreadClaim =
  { kind: "owned"; threadId: string } | { kind: "tied"; threadIds: string[] };

export type StoredProviderSession =
  | { kind: "none" }
  | {
      kind: "invalid";
      providerThreadId: string | null;
      claimantThreadIds: string[];
    }
  | { kind: "owned"; providerThreadId: string }
  | {
      kind: "foreign";
      providerThreadId: string;
      claimantThreadIds: string[];
    }
  | {
      kind: "ambiguous";
      providerThreadId: string;
      claimantThreadIds: string[];
    };

export type StoredProviderThreadClaimClass =
  "owned" | "unannounced" | "foreign" | "ambiguous";

function listStoredProviderThreadIdentityScopes(
  db: DbQueryConnection,
  threadIds: readonly string[],
): StoredProviderThreadIdentityScope[] {
  return db
    .select({
      hostId: environments.hostId,
      providerId: threads.providerId,
      threadId: threads.id,
    })
    .from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(inArray(threads.id, [...threadIds]))
    .all();
}

function readStoredProviderThreadClaim(
  db: DbQueryConnection,
  scope: Pick<StoredProviderThreadIdentityScope, "hostId" | "providerId">,
  providerThreadId: string,
): StoredProviderThreadClaim | undefined {
  const earliestHostCondition =
    scope.hostId === null
      ? sql`1`
      : sql`(earliest_environment.host_id IS NULL OR earliest_environment.host_id = ${scope.hostId})`;
  const claimantThreadIds = db
    .selectDistinct({ threadId: events.threadId })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.type, "thread/identity"),
        eq(events.providerThreadId, providerThreadId),
        eq(threads.providerId, scope.providerId),
        scope.hostId === null
          ? undefined
          : or(
              isNull(environments.hostId),
              eq(environments.hostId, scope.hostId),
            ),
        sql`${events.createdAt} = (
          SELECT earliest.created_at
          FROM events AS earliest
          INNER JOIN threads AS earliest_thread
            ON earliest_thread.id = earliest.thread_id
          LEFT JOIN environments AS earliest_environment
            ON earliest_environment.id = earliest_thread.environment_id
          WHERE earliest.type = 'thread/identity'
            AND earliest.provider_thread_id = ${providerThreadId}
            AND earliest_thread.provider_id = ${scope.providerId}
            AND ${earliestHostCondition}
          ORDER BY earliest.created_at
          LIMIT 1
        )`,
      ),
    )
    .orderBy(events.threadId)
    .all()
    .map((row) => row.threadId);
  const [owner, ...others] = claimantThreadIds;
  if (owner === undefined) {
    return undefined;
  }
  return others.length === 0
    ? { kind: "owned", threadId: owner }
    : { kind: "tied", threadIds: claimantThreadIds };
}

export function hasExternalSession(db: DbQueryConnection, threadId: string) {
  const identity = prepareCachedQueryVariant(
    db,
    "events.externalSession",
    (connection) =>
      connection
        .select({
          external: sql<
            number | null
          >`json_extract(${events.data}, '$.external')`,
        })
        .from(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            eq(events.type, "thread/identity"),
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare(),
  ).get({ threadId });
  return identity?.external === 1;
}

export function findServerProviderThread(
  db: DbQueryConnection,
  providerId: string,
  providerThreadId: string,
) {
  const claim = readStoredProviderThreadClaim(
    db,
    { hostId: null, providerId },
    providerThreadId,
  );
  if (claim?.kind === "tied")
    throw new Error("Ambiguous provider session identity");
  return claim?.threadId ?? null;
}

export function storedProviderItemIds(
  db: DbQueryConnection,
  threadId: string,
  ids: string[],
) {
  if (!ids.length) return new Set<string>();
  return new Set(
    listLatestItemLifecycleRows(
      db,
      ids.map((itemId) => ({ threadId, itemId })),
    ).map((row) => row.itemId),
  );
}

function classifyClaim(
  claim: StoredProviderThreadClaim | undefined,
  threadId: string,
): StoredProviderThreadClaimClass {
  if (claim === undefined) {
    return "unannounced";
  }
  if (claim.kind === "owned") {
    return claim.threadId === threadId ? "owned" : "foreign";
  }
  return claim.threadIds.includes(threadId) ? "ambiguous" : "foreign";
}

function otherClaimants(
  claim: StoredProviderThreadClaim | undefined,
  threadId: string,
): string[] {
  if (claim === undefined) {
    return [];
  }
  const claimants = claim.kind === "owned" ? [claim.threadId] : claim.threadIds;
  return claimants.filter((claimant) => claimant !== threadId);
}

function buildNewestStoredProviderThreadIdentityQuery(
  db: DbQueryConnection,
  args: {
    excludedProviderThreadIds: readonly string[];
    threadId: string | Placeholder;
  },
) {
  return db
    .select({
      hostId: environments.hostId,
      providerId: threads.providerId,
      providerThreadId: events.providerThreadId,
    })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "thread/identity"),
        sql`${events.sequence} > COALESCE((
          SELECT MAX(context_clear.sequence)
          FROM events AS context_clear
          WHERE context_clear.thread_id = ${args.threadId}
            AND context_clear.type = 'system/operation'
            AND json_extract(context_clear.data, '$.operation') = ${THREAD_CONTEXT_CLEAR_OPERATION}
            AND json_extract(context_clear.data, '$.status') = 'completed'
        ), 0)`,
        args.excludedProviderThreadIds.length === 0
          ? undefined
          : or(
              isNull(events.providerThreadId),
              notInArray(events.providerThreadId, [
                ...args.excludedProviderThreadIds,
              ]),
            ),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1);
}

function readNewestStoredProviderThreadIdentity(
  db: DbQueryConnection,
  args: { excludedProviderThreadIds: readonly string[]; threadId: string },
):
  | (StoredProviderThreadIdentityScope & { providerThreadId: string | null })
  | null {
  const row =
    args.excludedProviderThreadIds.length === 0
      ? prepareCachedQueryVariant(
          db,
          "events.newestProviderIdentity",
          (connection) =>
            buildNewestStoredProviderThreadIdentityQuery(connection, {
              threadId: placeholder("threadId"),
              excludedProviderThreadIds: [],
            }).prepare(),
        ).get({ threadId: args.threadId })
      : buildNewestStoredProviderThreadIdentityQuery(db, args).get();
  if (row === undefined) {
    return null;
  }
  return {
    hostId: row.hostId,
    providerId: row.providerId,
    providerThreadId: row.providerThreadId,
    threadId: args.threadId,
  };
}
function resolveThreadProviderSession(
  db: DbQueryConnection,
  threadId: string,
): StoredProviderSession {
  const visited: string[] = [];
  let firstForeign: StoredProviderSession | null = null;
  for (;;) {
    const identity = readNewestStoredProviderThreadIdentity(db, {
      excludedProviderThreadIds: visited,
      threadId,
    });
    if (identity === null) {
      return firstForeign ?? { kind: "none" };
    }
    const { providerThreadId } = identity;
    if (providerThreadId === null || providerThreadId.length === 0) {
      return { kind: "invalid", providerThreadId, claimantThreadIds: [] };
    }
    visited.push(providerThreadId);
    const claim = readStoredProviderThreadClaim(db, identity, providerThreadId);
    switch (classifyClaim(claim, threadId)) {
      case "owned":
      case "unannounced":
        return { kind: "owned", providerThreadId };
      case "ambiguous":
        return {
          kind: "ambiguous",
          providerThreadId,
          claimantThreadIds: otherClaimants(claim, threadId),
        };
      case "foreign":
        firstForeign ??= {
          kind: "foreign",
          providerThreadId,
          claimantThreadIds: otherClaimants(claim, threadId),
        };
    }
  }
}

export function resolveStoredProviderSessions(
  db: DbQueryConnection,
  args: ResolveStoredProviderSessionsArgs,
): Map<string, StoredProviderSession> {
  return new Map(
    [...new Set(args.threadIds)].map(
      (threadId): [string, StoredProviderSession] => [
        threadId,
        resolveThreadProviderSession(db, threadId),
      ],
    ),
  );
}

export function getStoredProviderSession(
  db: DbQueryConnection,
  threadId: string,
): StoredProviderSession {
  return resolveThreadProviderSession(db, threadId);
}

export function getLastStoredProviderThreadId(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const session = getStoredProviderSession(db, threadId);
  return session.kind === "owned" ? session.providerThreadId : null;
}

export function wouldRemoveSharedProviderSessionClaim(
  db: DbQueryConnection,
  args: DeleteThreadEventSuffixArgs,
): boolean {
  const [scope] = listStoredProviderThreadIdentityScopes(db, [args.threadId]);
  if (scope === undefined) return false;
  const removedClaims = db
    .select({
      providerThreadId: events.providerThreadId,
      createdAt: sql<number>`min(${events.createdAt})`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
        gte(events.sequence, args.cutoffSequence),
        lte(events.sequence, args.oldMaxSequence),
      ),
    )
    .groupBy(events.providerThreadId)
    .all();
  for (const removed of removedClaims) {
    if (removed.providerThreadId === null) continue;
    const claim = readStoredProviderThreadClaim(
      db,
      scope,
      removed.providerThreadId,
    );
    if (classifyClaim(claim, args.threadId) === "foreign") continue;
    const retained = db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "thread/identity"),
          eq(events.providerThreadId, removed.providerThreadId),
          lte(events.createdAt, removed.createdAt),
          or(
            lt(events.sequence, args.cutoffSequence),
            gt(events.sequence, args.oldMaxSequence),
          ),
        ),
      )
      .limit(1)
      .get();
    if (retained !== undefined) continue;
    const other = db
      .select({ id: events.id })
      .from(events)
      .innerJoin(threads, eq(threads.id, events.threadId))
      .leftJoin(environments, eq(environments.id, threads.environmentId))
      .where(
        and(
          eq(events.type, "thread/identity"),
          eq(events.providerThreadId, removed.providerThreadId),
          sql`${events.threadId} != ${args.threadId}`,
          eq(threads.providerId, scope.providerId),
          scope.hostId === null
            ? undefined
            : or(
                isNull(environments.hostId),
                eq(environments.hostId, scope.hostId),
              ),
        ),
      )
      .limit(1)
      .get();
    if (other !== undefined) return true;
  }
  return false;
}

export function classifyStoredProviderThreadClaim(
  db: DbQueryConnection,
  args: ClassifyStoredProviderThreadClaimArgs,
): StoredProviderThreadClaimClass {
  const [scope] = listStoredProviderThreadIdentityScopes(db, [args.threadId]);
  if (scope === undefined) {
    return "foreign";
  }
  return classifyClaim(
    readStoredProviderThreadClaim(db, scope, args.providerThreadId),
    args.threadId,
  );
}

const prepareStopTurnStarted = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.turnId, placeholder("turnId")),
        eq(events.type, "turn/started"),
      ),
    )
    .limit(1)
    .prepare();

const prepareStopTurnRequest = (db: DbQueryConnection) =>
  db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
      sequence: events.sequence,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "client/turn/requested"),
        lt(events.sequence, placeholder("turnSequence")),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

const earlierStopWindow = and(
  eq(events.threadId, placeholder("threadId")),
  gt(events.sequence, placeholder("requestSequence")),
  lt(events.sequence, placeholder("turnSequence")),
);

const prepareEarlierStop = (db: DbQueryConnection) =>
  db
    .select({ id: events.id })
    .from(events)
    .where(and(earlierStopWindow, eq(events.type, "system/thread/interrupted")))
    .limit(1)
    .prepare();

const prepareEarlierStopResolution = (db: DbQueryConnection) =>
  db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        earlierStopWindow,
        inArray(events.type, ["turn/input/accepted", "client/turn/rejected"]),
        or(
          and(
            eq(events.type, "turn/input/accepted"),
            sql`json_extract(${events.data}, '$.clientRequestId') = ${placeholder("requestId")}`,
          ),
          and(
            eq(events.type, "client/turn/rejected"),
            sql`json_extract(${events.data}, '$.requestId') = ${placeholder("requestId")}`,
          ),
        ),
      ),
    )
    .limit(1)
    .prepare();

export function isTurnAimedAtByEarlierStop(
  db: DbQueryConnection,
  args: { threadId: string; turnId: string },
): boolean {
  const turnStarted = prepareCachedQuery(db, prepareStopTurnStarted).get(args);
  if (!turnStarted) return false;
  const request = prepareCachedQuery(db, prepareStopTurnRequest).get({
    threadId: args.threadId,
    turnSequence: turnStarted.sequence,
  });
  if (!request || request.requestId === null) return false;
  const bindings = {
    threadId: args.threadId,
    turnSequence: turnStarted.sequence,
    requestSequence: request.sequence,
    requestId: request.requestId,
  };
  if (!prepareCachedQuery(db, prepareEarlierStop).get(bindings)) return false;
  return (
    prepareCachedQuery(db, prepareEarlierStopResolution).get(bindings) ===
    undefined
  );
}

export function getLatestThreadStopAim(
  db: DbQueryConnection,
  args: { threadId: string },
): { turnId: string | null; requestIds: string[] } | null {
  const stop = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "system/thread/interrupted"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  if (!stop) {
    return null;
  }
  const [latestRoot, previousRoot] = db
    .select({ sequence: events.sequence, turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        isRootTurnStartedEventData,
        lt(events.sequence, stop.sequence),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(2)
    .all();
  const latestRootCompletion =
    latestRoot?.turnId == null
      ? undefined
      : db.get<{ sequence: number | null }>(sql`
          SELECT MIN(completed.sequence) AS sequence
          FROM ${events} AS completed
            INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE completed.thread_id = ${args.threadId}
            AND completed.turn_id = ${latestRoot.turnId}
            AND completed.type = 'turn/completed'
        `);
  const latestRootEnded =
    latestRootCompletion?.sequence != null &&
    latestRootCompletion.sequence < stop.sequence;
  const runningTurnId = latestRootEnded ? null : (latestRoot?.turnId ?? null);
  const lastEndedRootStartedAt =
    (latestRootEnded ? latestRoot : previousRoot)?.sequence ?? 0;
  const requestIds = db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/requested"),
        gt(events.sequence, lastEndedRootStartedAt),
        lt(events.sequence, stop.sequence),
      ),
    )
    .all()
    .flatMap((row) => (row.requestId === null ? [] : [row.requestId]));
  return { turnId: runningTurnId, requestIds };
}

export function listThreadIdsWithLatestHostDaemonRestartInterruption(
  db: DbConnection,
  args: ListThreadIdsWithLatestHostDaemonRestartInterruptionArgs,
): string[] {
  if (args.threadIds.length === 0) {
    return [];
  }

  return db
    .select({ threadId: events.threadId })
    .from(events)
    .where(
      and(
        inArray(events.threadId, [...args.threadIds]),
        eq(events.type, "system/thread/interrupted"),
        sql`json_extract(${events.data}, '$.reason') = 'host-daemon-restarted'`,
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events AS latest
          WHERE latest.thread_id = ${events.threadId}
        )`,
      ),
    )
    .all()
    .map((row) => row.threadId);
}

const TURN_REQUEST_EVENT_TYPES = [
  { type: "client/turn/requested", requiresInput: false },
  { type: "client/thread/start", requiresInput: true },
  { type: "client/turn/start", requiresInput: true },
] as const satisfies readonly {
  type: ThreadEventType;
  requiresInput: boolean;
}[];

function storedTurnRequestEventRowsSql(args: {
  filter: SQL | null;
  limit: number | Placeholder;
  order: "oldest" | "newest";
  threadId: string | Placeholder;
}) {
  const direction = args.order === "oldest" ? sql`ASC` : sql`DESC`;
  const branches = TURN_REQUEST_EVENT_TYPES.map(
    ({ type, requiresInput }) => sql`SELECT * FROM (
      SELECT
        candidate.data AS data,
        candidate.sequence AS sequence,
        candidate.thread_id AS threadId,
        candidate.type AS type
      FROM ${events} AS candidate INDEXED BY events_thread_type_sequence_idx
      WHERE candidate.thread_id = ${args.threadId}
        AND candidate.type = ${type}
        ${requiresInput ? sql`AND json_type(candidate.data, '$.input') IS NOT NULL` : sql``}
        ${args.filter === null ? sql`` : sql`AND ${args.filter}`}
      ORDER BY candidate.sequence ${direction}
      LIMIT ${args.limit}
    )`,
  );
  return sql`
    SELECT data, sequence, threadId, type
    FROM (${sql.join(branches, sql` UNION ALL `)})
    ORDER BY sequence ${direction}
    LIMIT ${args.limit}
  `;
}

function listStoredTurnRequestEventRowsByType(
  db: DbQueryConnection,
  args: {
    filter: SQL | null;
    limit: number;
    order: "oldest" | "newest";
    threadId: string;
  },
): StoredTurnRequestEventRow[] {
  if (args.filter !== null)
    return db.all<StoredTurnRequestEventRow>(
      storedTurnRequestEventRowsSql(args),
    );
  return prepareCachedQueryVariant(
    db,
    `events.turnRequestRows:${args.order}`,
    (connection) =>
      connection
        .select({
          data: sql<string>`data`,
          sequence: sql<number>`sequence`,
          threadId: sql<string>`threadId`,
          type: sql<ThreadEventType>`type`,
        })
        .from(
          sql`(${storedTurnRequestEventRowsSql({ filter: null, limit: placeholder("limit"), order: args.order, threadId: placeholder("threadId") })})`,
        )
        .prepare(),
  ).all({ limit: args.limit, threadId: args.threadId });
}

export function getLastStoredTurnRequestEvent(
  db: DbQueryConnection,
  threadId: string,
): StoredTurnRequestEventRow | null {
  return (
    listStoredTurnRequestEventRowsByType(db, {
      filter: null,
      limit: 1,
      order: "newest",
      threadId,
    })[0] ?? null
  );
}

export function getStoredTurnRequestEventBefore(
  db: DbQueryConnection,
  args: { beforeSequence: number; threadId: string },
): StoredTurnRequestEventRow | null {
  return (
    listStoredTurnRequestEventRowsByType(db, {
      filter: sql`candidate.sequence < ${args.beforeSequence}`,
      limit: 1,
      order: "newest",
      threadId: args.threadId,
    })[0] ?? null
  );
}

interface ListStoredTaskTurnRequestEventsArgs {
  limit: number;
  order: "oldest" | "newest";
  threadId: string;
}

export function listStoredTaskTurnRequestEvents(
  db: DbQueryConnection,
  args: ListStoredTaskTurnRequestEventsArgs,
): StoredTurnRequestEventRow[] {
  return listStoredTurnRequestEventRowsByType(db, {
    filter: sql`json_extract(candidate.data, '$.systemMessageKind') IS NULL
      AND (
        json_extract(candidate.data, '$.initiator') = 'user'
        OR json_extract(candidate.data, '$.target.kind') = 'thread-start'
        OR candidate.type = 'client/thread/start'
      )`,
    limit: args.limit,
    order: args.order,
    threadId: args.threadId,
  });
}

function pruneUsageSnapshots(
  db: DbQueryConnection,
  args: PruningWindow & {
    eventType:
      "thread/contextWindowUsage/updated" | "thread/tokenUsage/updated";
    threadId: string;
  },
): number {
  const keepers = args.usageKeepers;
  const sequences = [
    ...new Set([keepers.latestRootSequence, keepers.latestContextSequence]),
  ].filter((sequence) => sequence > 0);
  for (const sequence of sequences) {
    if (
      !db.get(
        sql`SELECT 1 FROM events WHERE thread_id = ${args.threadId} AND type = ${args.eventType} AND sequence = ${sequence}`,
      )
    )
      return 0;
  }
  return db.run(sql`DELETE FROM events INDEXED BY sqlite_autoindex_events_1
    WHERE id IN (${pruningCandidates(args)}) AND thread_id = ${args.threadId}
      AND type = ${args.eventType}
      AND ${isBeforeLatestThreadEvent(args.threadId)}
      AND sequence NOT IN (${keepers.latestRootSequence}, ${keepers.latestContextSequence}, ${keepers.boundarySequence})`)
    .changes;
}

export function getContextWindowUsagePruningBoundarySequence(
  db: DbQueryConnection,
  threadId: string,
): number {
  return (
    getLatestContextWindowBoundary(db, { threadId, sequenceStart: 0 })
      ?.sequence ?? 0
  );
}

export function pruneContextWindowUsageEventsInTransaction(
  db: DbQueryConnection,
  args: PruneContextWindowUsageEventsArgs,
): number {
  return pruneUsageSnapshots(db, {
    ...args,
    eventType: "thread/contextWindowUsage/updated",
  });
}

export function pruneTokenUsageEventsInTransaction(
  db: DbQueryConnection,
  args: PruneTokenUsageEventsArgs,
): number {
  return pruneUsageSnapshots(db, {
    ...args,
    eventType: "thread/tokenUsage/updated",
  });
}

export function listOpenBackgroundTaskItemRowsForHost(
  db: DbQueryConnection,
  args: ListOpenBackgroundTaskItemRowsForHostArgs,
): OpenBackgroundTaskItemRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;
  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;
  const settled = alias(events, "settled_background_task");

  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 5,
    values: listRuntimeHostThreadIds(db, args),
    variableCountPerValue: 1,
    queryBatch: (threadIds) =>
      db
        .select({
          data: sql<string>`${events.data}`,
          environmentId: sql<string | null>`${threads.environmentId}`,
          itemId: sql<string | null>`${events.itemId}`,
          providerThreadId: sql<string | null>`${events.providerThreadId}`,
          threadId: sql<string>`${events.threadId}`,
          type: sql<ThreadEventType>`${events.type}`,
        })
        .from(
          sql`${events} INDEXED BY events_background_task_thread_type_item_sequence_idx`,
        )
        .innerJoin(threads, eq(events.threadId, threads.id))
        .where(
          and(
            inArray(events.threadId, threadIds),
            sql`${events.itemKind} = 'backgroundTask'`,
            inArray(events.type, [startedType, progressType]),
            isNotNull(events.itemId),
            notExists(
              db
                .select({ one: sql`1` })
                .from(settled)
                .where(
                  and(
                    eq(settled.threadId, events.threadId),
                    sql`${settled.itemKind} = 'backgroundTask'`,
                    eq(settled.itemId, events.itemId),
                    eq(settled.type, completedType),
                  ),
                ),
            ),
            sql`${events.sequence} = (
              SELECT MAX(latest.sequence)
              FROM events latest
              WHERE latest.thread_id = ${events.threadId}
                AND latest.item_kind = 'backgroundTask'
                AND latest.item_id = ${events.itemId}
                AND latest.type IN (${startedType}, ${progressType})
            )`,
          ),
        )
        .orderBy(events.threadId, events.sequence)
        .all(),
  });

  return rows.flatMap((row) =>
    row.itemId === null ? [] : [{ ...row, itemId: row.itemId }],
  );
}

export function listOwnerStoppedBackgroundTaskRowsSinceLastRequestForHost(
  db: DbQueryConnection,
  args: ListOwnerStoppedBackgroundTaskRowsForHostArgs,
): OwnerStoppedBackgroundTaskRow[] {
  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;
  const requestType = "client/turn/requested" satisfies ThreadEventType;
  const rows = db
    .select({
      data: sql<string>`${events.data}`,
      itemId: sql<string | null>`${events.itemId}`,
      sequence: sql<number>`${events.sequence}`,
      threadId: sql<string>`${events.threadId}`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .innerJoin(threads, eq(events.threadId, threads.id))
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(threads.status, ["active", "idle"]),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
        eq(events.type, completedType),
        sql`${events.sequence} > COALESCE((
          SELECT MAX(request.sequence)
          FROM events request INDEXED BY events_thread_type_sequence_idx
          WHERE request.thread_id = ${threads.id}
            AND request.type = ${requestType}
        ), 0)`,
        sql`${events.itemKind} = 'backgroundTask'`,
        isNotNull(events.itemId),
        gte(events.createdAt, args.settledSinceMs),
        sql`json_extract(${events.data}, '$.item.ownerStopped') = 1`,
      ),
    )
    .orderBy(events.threadId, events.sequence)
    .all();

  return rows.flatMap((row) =>
    row.itemId === null ? [] : [{ ...row, itemId: row.itemId }],
  );
}

export function listOpenBackgroundTaskItemRowsForThread(
  db: DbQueryConnection,
  args: ListOpenBackgroundTaskItemRowsForThreadArgs,
): OpenBackgroundTaskItemRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;
  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;
  const settled = alias(events, "settled_thread_background_task");

  const rows = db
    .select({
      data: sql<string>`${events.data}`,
      environmentId: sql<string | null>`${threads.environmentId}`,
      itemId: sql<string | null>`${events.itemId}`,
      providerThreadId: sql<string | null>`${events.providerThreadId}`,
      threadId: sql<string>`${events.threadId}`,
      type: sql<ThreadEventType>`${events.type}`,
    })
    .from(
      sql`${events} INDEXED BY events_background_task_thread_type_item_sequence_idx`,
    )
    .innerJoin(threads, eq(events.threadId, threads.id))
    .where(
      and(
        eq(events.threadId, args.threadId),
        sql`${events.itemKind} = 'backgroundTask'`,
        inArray(events.type, [startedType, progressType]),
        isNotNull(events.itemId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(settled)
            .where(
              and(
                eq(settled.threadId, events.threadId),
                sql`${settled.itemKind} = 'backgroundTask'`,
                eq(settled.itemId, events.itemId),
                eq(settled.type, completedType),
              ),
            ),
        ),
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events latest
          WHERE latest.thread_id = ${events.threadId}
            AND latest.item_kind = 'backgroundTask'
            AND latest.item_id = ${events.itemId}
            AND latest.type IN (${startedType}, ${progressType})
        )`,
      ),
    )
    .orderBy(events.itemId)
    .all();

  return rows.flatMap((row) =>
    row.itemId === null ? [] : [{ ...row, itemId: row.itemId }],
  );
}

export function getUnfinishedCommandItemData(
  db: DbQueryConnection,
  args: { afterSequence: number; threadId: string },
): string | null {
  const startedType = "item/started" satisfies ThreadEventType;
  const completedType = "item/completed" satisfies ThreadEventType;
  const finished = alias(events, "finished_command");
  const row = db
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, startedType),
        sql`${events.itemKind} = 'commandExecution'`,
        gt(events.sequence, args.afterSequence),
        isNotNull(events.itemId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(finished)
            .where(
              and(
                eq(finished.threadId, events.threadId),
                eq(finished.turnId, events.turnId),
                eq(finished.itemId, events.itemId),
                eq(finished.type, completedType),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  return row?.data ?? null;
}

export function listCommandItemDataByItemIds(
  db: DbQueryConnection,
  args: { itemIds: readonly string[]; threadId: string },
): { data: string; itemId: string }[] {
  if (args.itemIds.length === 0) {
    return [];
  }
  return db.all<{ data: string; itemId: string }>(sql`
    SELECT lifecycle.data AS data, lifecycle.item_id AS itemId
    FROM ${events} AS lifecycle
      INDEXED BY events_item_lifecycle_thread_item_sequence_idx
    WHERE lifecycle.thread_id = ${args.threadId}
      AND lifecycle.item_id IN (${sql.join(
        args.itemIds.map((itemId) => sql`${itemId}`),
        sql`, `,
      )})
      AND lifecycle.type IN (
        'item/started',
        'item/completed',
        'item/backgroundTask/completed'
      )
      AND lifecycle.type IN ('item/started', 'item/completed')
      AND lifecycle.item_kind = 'commandExecution'
    ORDER BY lifecycle.sequence
  `);
}

export interface OpenCommandItemRow {
  data: string;
  itemId: string;
  turnId: string;
}

export function listOpenCommandItemRowsByItemIds(
  db: DbQueryConnection,
  args: { itemIds: readonly string[]; threadId: string },
): OpenCommandItemRow[] {
  if (args.itemIds.length === 0) {
    return [];
  }
  return db.all<OpenCommandItemRow>(sql`
    SELECT started.data AS data, started.item_id AS itemId, started.turn_id AS turnId
    FROM ${events} AS started
      INDEXED BY events_item_lifecycle_thread_item_sequence_idx
    WHERE started.thread_id = ${args.threadId}
      AND started.item_id IN (${sql.join(
        args.itemIds.map((itemId) => sql`${itemId}`),
        sql`, `,
      )})
      AND started.type IN (
        'item/started',
        'item/completed',
        'item/backgroundTask/completed'
      )
      AND started.type = 'item/started'
      AND started.item_kind = 'commandExecution'
      AND started.turn_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM ${events} AS finished
          INDEXED BY events_item_lifecycle_thread_item_sequence_idx
        WHERE finished.thread_id = started.thread_id
          AND finished.item_id = started.item_id
          AND finished.type IN (
            'item/started',
            'item/completed',
            'item/backgroundTask/completed'
          )
          AND finished.type = 'item/completed'
      )
    ORDER BY started.sequence
  `);
}

export function listCommandOutputDeltaTexts(
  db: DbQueryConnection,
  args: { itemId: string; threadId: string; turnId: string },
): string[] {
  return db
    .all<{ delta: string | null }>(
      sql`
        SELECT json_extract(output.data, '$.delta') AS delta
        FROM ${events} AS output
          INDEXED BY events_thread_turn_type_item_sequence_idx
        WHERE output.thread_id = ${args.threadId}
          AND output.turn_id = ${args.turnId}
          AND output.type = 'item/commandExecution/outputDelta'
          AND output.item_id = ${args.itemId}
        ORDER BY output.sequence
      `,
    )
    .flatMap((row) => (typeof row.delta === "string" ? [row.delta] : []));
}

export function findStoredEditMessageOperationRow(
  db: DbQueryConnection,
  args: { operationId: string; threadId: string },
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/operation"),
          sql`json_extract(${events.data}, '$.operation') = 'edit_message'`,
          sql`json_extract(${events.data}, '$.operationId') = ${args.operationId}`,
        ),
      )
      .limit(1)
      .get() ?? null
  );
}

export function findLatestEditableUserTurnRequestRow(
  db: DbQueryConnection,
  args: { beforeSequence: number | null; threadId: string },
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "client/turn/requested"),
          args.beforeSequence === null
            ? undefined
            : lt(events.sequence, args.beforeSequence),
          sql`json_extract(${events.data}, '$.initiator') = 'user'`,
          sql`json_extract(${events.data}, '$.senderThreadId') IS NULL`,
          sql`json_extract(${events.data}, '$.target.kind') IN ('new-turn', 'thread-start')`,
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export function hasStoredThreadInterruptedSince(
  db: DbQueryConnection,
  args: { createdAt: number; threadId: string },
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/thread/interrupted"),
          gte(events.createdAt, args.createdAt),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function hasStoredProviderTurnCompletedSince(
  db: DbQueryConnection,
  args: { createdAt: number; providerThreadId: string; threadId: string },
): boolean {
  const completedType = "turn/completed" satisfies ThreadEventType;
  return (
    db
      .select({ id: sql<string>`${events.id}` })
      .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, completedType),
          sql`${events.sequence} > COALESCE((
            SELECT earlier.sequence
            FROM ${events} AS earlier INDEXED BY events_thread_type_sequence_idx
            WHERE earlier.thread_id = ${args.threadId}
              AND earlier.type = ${completedType}
              AND earlier.created_at < ${args.createdAt}
            ORDER BY earlier.sequence DESC
            LIMIT 1
          ), -1)`,
          eq(events.providerThreadId, args.providerThreadId),
          gte(events.createdAt, args.createdAt),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function hasStoredCancelledThreadProvisioning(
  db: DbQueryConnection,
  args: {
    environmentId: string | null;
    provisioningId: string;
    threadId: string;
  },
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/thread-provisioning"),
          sql`json_extract(${events.data}, '$.status') = 'cancelled'`,
          or(
            sql`json_extract(${events.data}, '$.provisioningId') = ${args.provisioningId}`,
            sql`${events.sequence} = (select max(last.sequence) from events last where last.thread_id = ${args.threadId} and last.environment_id = ${args.environmentId} and last.type = 'system/thread-provisioning')`,
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function hasStoredThreadCommandFailureSystemErrorForTurn(
  db: DbQueryConnection,
  args: { threadId: string; turnId: string },
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.scopeKind, "turn"),
          eq(events.type, "system/error"),
          sql`json_extract(${events.data}, '$.code') = 'thread_command_failed'`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function getStoredTurnStartedSequence(
  db: DbQueryConnection,
  args: { threadId: string; turnId: string },
): number | null {
  return (
    db
      .select({ sequence: events.sequence })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.type, "turn/started"),
        ),
      )
      .limit(1)
      .get()?.sequence ?? null
  );
}

export function getLatestStoredTurnCompletedSequence(
  db: DbQueryConnection,
  args: { threadId: string; turnId: string },
): number | null {
  return (
    db
      .select({ sequence: sql<number>`${events.sequence}` })
      .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.type, "turn/completed"),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get()?.sequence ?? null
  );
}

export function hasStoredManualStopInterruptionAfterSequence(
  db: DbQueryConnection,
  args: { afterSequence: number; threadId: string },
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/thread/interrupted"),
          gt(events.sequence, args.afterSequence),
          sql`json_extract(${events.data}, '$.reason') = 'manual-stop'`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function getLatestStoredThreadInterruptedDataBetweenSequences(
  db: DbQueryConnection,
  args: { afterSequence: number; beforeSequence: number; threadId: string },
): string | null {
  return (
    db
      .select({ data: sql<string>`${events.data}` })
      .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/thread/interrupted"),
          gt(events.sequence, args.afterSequence),
          lt(events.sequence, args.beforeSequence),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get()?.data ?? null
  );
}

export function getLatestStoredTurnSystemOperationData(
  db: DbQueryConnection,
  args: { operation: string; threadId: string; turnId: string },
): string | null {
  return (
    db
      .select({ data: events.data })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.scopeKind, "turn"),
          eq(events.type, "system/operation"),
          sql`json_extract(${events.data}, '$.operation') = ${args.operation}`,
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get()?.data ?? null
  );
}

export function getLatestStoredThreadProvisioningStatus(
  db: DbQueryConnection,
  args: { provisioningId: string; threadId: string },
): unknown {
  return db
    .select({
      status: sql<unknown>`json_extract(${events.data}, '$.status')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "system/thread-provisioning"),
        sql`json_extract(${events.data}, '$.provisioningId') = ${args.provisioningId}`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get()?.status;
}
