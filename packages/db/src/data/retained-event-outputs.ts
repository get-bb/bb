import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  parseLegacyImageGenerationCompletion,
  type ThreadEventItemType,
  type ThreadEventType,
} from "@bb/domain";
import {
  getFileChangeDiffStats,
  sliceUtf16Head,
  sliceUtf16HeadAndTail,
} from "@bb/text-utils";
import type { DbQueryConnection } from "../connection.js";
import {
  COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
  COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
  COMPLETED_EVENT_OUTPUT_RETENTION_MS,
  COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
  FILE_CHANGE_DIFF_RETAINED_HEAD_CHARS,
  FILE_CHANGE_EVENT_DIFF_BUDGET_CHARS,
  RETAINED_EVENT_OUTPUT_TARGETS,
  type RetainedEventOutputPath,
  type RetainedEventOutputTarget,
  type RetainedEventTextOutputPath,
} from "../retained-event-output.js";
import { events, retainedEventOutputs } from "../schema.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";

const COMPLETED_EVENT_OUTPUT_TRUNCATION_MARKER =
  "\n\n[... output truncated by retention policy; showing beginning and end ...]\n\n";

interface PreparedRetainedTextOutput {
  expiresAt: number;
  outputPath: RetainedEventTextOutputPath;
  value: string;
}

interface PreparedRetainedFileChanges {
  expiresAt: number;
  outputPath: "changes";
  value: unknown[];
}

type PreparedRetainedEventOutput =
  | PreparedRetainedTextOutput
  | PreparedRetainedFileChanges;

interface TruncatedOutput {
  retainedHeadLength: number;
  retainedTailLength: number;
  value: string;
}

interface PreparedEventOutputData<TOutput extends PreparedRetainedEventOutput> {
  data: string;
  retainedOutput: TOutput | null;
}

export type PreparedCompletedEventOutputData =
  PreparedEventOutputData<PreparedRetainedEventOutput>;

export type PreparedCompletedTextOutputData =
  PreparedEventOutputData<PreparedRetainedTextOutput>;

interface PrepareCompletedEventOutputDataArgs {
  createdAt: number;
  data: string;
  itemKind: ThreadEventItemType | null;
  type: ThreadEventType;
}

interface InsertPreparedRetainedEventOutputArgs {
  eventId: string;
  output: PreparedRetainedEventOutput;
}

interface CopyRetainedEventOutputsArgs {
  copiedAt: number;
  events: readonly { sourceEventId: string; targetEventId: string }[];
}

interface HydratableStoredEventRow {
  data: string;
  id: string;
  type: ThreadEventType;
}

interface RetainedEventOutputHydrationRow {
  encodedValue: string;
  eventId: string;
  outputPath: RetainedEventOutputPath;
}

interface RetainedEventOutputSizeRow {
  eventId: string;
  outputPath: RetainedEventOutputPath;
  valueBytes: number;
}

interface DeleteExpiredRetainedEventOutputsArgs {
  expiredAtOrBefore: number;
  limit: number;
}

export interface DeleteExpiredRetainedEventOutputsResult {
  deleted: number;
  threadIds: string[];
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function targetForItemKind(
  itemKind: ThreadEventItemType | null,
): RetainedEventOutputTarget | null {
  return (
    RETAINED_EVENT_OUTPUT_TARGETS.find(
      (target) => target.itemKind === itemKind,
    ) ?? null
  );
}

function truncateOutput(value: string): TruncatedOutput {
  const { head, tail } = sliceUtf16HeadAndTail(
    value,
    COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
    COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
  );
  return {
    retainedHeadLength: head.length,
    retainedTailLength: tail.length,
    value: head + COMPLETED_EVENT_OUTPUT_TRUNCATION_MARKER + tail,
  };
}

function prepareRetainedOutputData(args: {
  createdAt: number;
  data: string;
  item: Record<string, unknown>;
  outputPath: RetainedEventTextOutputPath;
  payload: Record<string, unknown>;
}): PreparedCompletedTextOutputData {
  const value = args.item[args.outputPath];
  if (
    typeof value !== "string" ||
    value.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS
  ) {
    return { data: args.data, retainedOutput: null };
  }
  const existingTruncation = args.item.truncation;
  if (
    isJsonObject(existingTruncation) &&
    existingTruncation[args.outputPath] !== undefined
  ) {
    return { data: args.data, retainedOutput: null };
  }

  const expiresAt = args.createdAt + COMPLETED_EVENT_OUTPUT_RETENTION_MS;
  const truncation = isJsonObject(existingTruncation) ? existingTruncation : {};
  const preview = truncateOutput(value);
  args.item[args.outputPath] = preview.value;
  truncation[args.outputPath] = {
    originalLength: value.length,
    retainedHeadLength: preview.retainedHeadLength,
    retainedTailLength: preview.retainedTailLength,
    truncatedAt: expiresAt,
  };
  args.item.truncation = truncation;

  return {
    data: JSON.stringify(args.payload),
    retainedOutput: {
      expiresAt,
      outputPath: args.outputPath,
      value,
    },
  };
}

function capFileChangeDiff(diff: string, headChars: number): string {
  const head = sliceUtf16Head(diff, headChars);
  const dropped = (diff.length - head.length).toLocaleString("en-US");
  return `${head}\n…[${dropped} more characters truncated]`;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function prepareFileChangeDiffData(
  args: PrepareCompletedEventOutputDataArgs,
): PreparedCompletedEventOutputData {
  let payload: unknown;
  try {
    payload = JSON.parse(args.data);
  } catch {
    return { data: args.data, retainedOutput: null };
  }
  if (
    !isJsonObject(payload) ||
    !isJsonObject(payload.item) ||
    payload.item.type !== "fileChange" ||
    !Array.isArray(payload.item.changes)
  ) {
    return { data: args.data, retainedOutput: null };
  }
  const changes: unknown[] = payload.item.changes;
  let remainingChars = FILE_CHANGE_EVENT_DIFF_BUDGET_CHARS;
  let capped = false;
  payload.item.changes = changes.map((change) => {
    if (!isJsonObject(change) || typeof change.diff !== "string") {
      return change;
    }
    const diff = change.diff;
    if (
      change.truncation !== undefined ||
      (diff.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS &&
        diff.length <= remainingChars)
    ) {
      remainingChars = Math.max(0, remainingChars - diff.length);
      return change;
    }
    capped = true;
    const storedDiff = capFileChangeDiff(
      diff,
      Math.min(FILE_CHANGE_DIFF_RETAINED_HEAD_CHARS, remainingChars),
    );
    remainingChars = Math.max(0, remainingChars - storedDiff.length);
    return {
      ...change,
      diff: storedDiff,
      truncation: {
        originalLength: diff.length,
        diffStats: getFileChangeDiffStats({
          path: optionalString(change.path) ?? "",
          kind: optionalString(change.kind),
          movePath: optionalString(change.movePath),
          diff,
        }),
      },
    };
  });
  if (!capped) {
    return { data: args.data, retainedOutput: null };
  }
  return {
    data: JSON.stringify(payload),
    retainedOutput: {
      expiresAt: args.createdAt + COMPLETED_EVENT_OUTPUT_RETENTION_MS,
      outputPath: "changes",
      value: changes,
    },
  };
}

function capsFileChangeDiffs(args: {
  itemKind: ThreadEventItemType | null;
  type: ThreadEventType;
}): boolean {
  return (
    args.itemKind === "fileChange" &&
    (args.type === "item/started" || args.type === "item/completed")
  );
}

export function storedEventOutputMayBeCapped(args: {
  itemKind: ThreadEventItemType | null;
  type: ThreadEventType;
}): boolean {
  return (
    capsFileChangeDiffs(args) ||
    (args.type === "item/completed" && targetForItemKind(args.itemKind) !== null)
  );
}

export function prepareCompletedTextOutputData(args: {
  createdAt: number;
  data: string;
  itemKind: ThreadEventItemType | null;
}): PreparedCompletedTextOutputData {
  const target = targetForItemKind(args.itemKind);
  if (
    target === null ||
    args.data.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS
  ) {
    return { data: args.data, retainedOutput: null };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(args.data);
  } catch {
    return { data: args.data, retainedOutput: null };
  }
  if (!isJsonObject(payload) || !isJsonObject(payload.item)) {
    return { data: args.data, retainedOutput: null };
  }
  const item = payload.item;
  if (item.type !== target.itemKind) {
    return { data: args.data, retainedOutput: null };
  }
  return prepareRetainedOutputData({
    createdAt: args.createdAt,
    data: args.data,
    item,
    outputPath: target.outputPath,
    payload,
  });
}

export function prepareCompletedEventOutputData(
  args: PrepareCompletedEventOutputDataArgs,
): PreparedCompletedEventOutputData {
  if (capsFileChangeDiffs(args)) {
    return args.data.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS
      ? { data: args.data, retainedOutput: null }
      : prepareFileChangeDiffData(args);
  }
  if (args.type !== "item/completed") {
    return { data: args.data, retainedOutput: null };
  }
  return prepareCompletedTextOutputData(args);
}

export function prepareLegacyImageGenerationOutputData(args: {
  createdAt: number;
  data: string;
}): PreparedCompletedTextOutputData {
  let payload: unknown;
  try {
    payload = JSON.parse(args.data);
  } catch {
    return { data: args.data, retainedOutput: null };
  }
  const imageGeneration = parseLegacyImageGenerationCompletion(payload);
  if (!isJsonObject(payload) || imageGeneration === null) {
    return { data: args.data, retainedOutput: null };
  }
  return prepareRetainedOutputData({
    createdAt: args.createdAt,
    data: args.data,
    item: imageGeneration.item,
    outputPath: "result",
    payload,
  });
}

export function insertPreparedRetainedEventOutput(
  db: DbQueryConnection,
  args: InsertPreparedRetainedEventOutputArgs,
): void {
  db.insert(retainedEventOutputs)
    .values({
      eventId: args.eventId,
      expiresAt: args.output.expiresAt,
      outputPath: args.output.outputPath,
      value: JSON.stringify(args.output.value),
    })
    .onConflictDoNothing()
    .run();
}

export function copyRetainedEventOutputs(
  db: DbQueryConnection,
  args: CopyRetainedEventOutputsArgs,
): void {
  if (args.events.length === 0) {
    return;
  }
  db.run(sql`INSERT INTO retained_event_outputs
    (event_id, output_path, value, expires_at)
    SELECT
      copied.value ->> '$.targetEventId',
      source.output_path,
      source.value,
      source.expires_at
    FROM json_each(${JSON.stringify(args.events)}) AS copied
    JOIN retained_event_outputs AS source
      ON source.event_id = copied.value ->> '$.sourceEventId'
    WHERE source.expires_at > ${args.copiedAt}
    ORDER BY copied.key`);
}

function decodeRetainedOutputValue(
  output: RetainedEventOutputHydrationRow,
): string | unknown[] {
  const value: unknown = JSON.parse(output.encodedValue);
  if (output.outputPath === "changes") {
    if (!Array.isArray(value)) {
      throw new Error("Retained file changes are not an encoded array");
    }
    return value;
  }
  if (typeof value !== "string") {
    throw new Error("Retained output value is not an encoded string");
  }
  return value;
}

function hydratableOutputItem(
  row: HydratableStoredEventRow,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (
    (row.type === "item/completed" || row.type === "item/started") &&
    isJsonObject(payload.item)
  ) {
    return payload.item;
  }
  if (
    row.type === "provider/unhandled" &&
    payload.rawType === "item/completed" &&
    isJsonObject(payload.rawEvent) &&
    payload.rawEvent.method === "item/completed" &&
    isJsonObject(payload.rawEvent.params) &&
    isJsonObject(payload.rawEvent.params.item) &&
    payload.rawEvent.params.item.type === "imageGeneration"
  ) {
    return payload.rawEvent.params.item;
  }
  throw new Error("Retained output event payload has no hydratable item");
}

function hydrateEventData(
  row: HydratableStoredEventRow,
  output: RetainedEventOutputHydrationRow,
): string {
  const payload: unknown = JSON.parse(row.data);
  if (!isJsonObject(payload)) {
    throw new Error("Retained output event payload is not an object");
  }
  const item = hydratableOutputItem(row, payload);
  item[output.outputPath] = decodeRetainedOutputValue(output);
  removeOutputTruncation(item, output.outputPath);
  return JSON.stringify(payload);
}

function removeOutputTruncation(
  item: Record<string, unknown>,
  outputPath: RetainedEventOutputPath,
): void {
  const truncation = item.truncation;
  if (isJsonObject(truncation)) {
    delete truncation[outputPath];
    if (Object.keys(truncation).length === 0) {
      delete item.truncation;
    }
  }
}

export function hydrateRetainedEventOutputRows<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  now: number = Date.now(),
): TRow[] {
  if (rows.length === 0) {
    return [];
  }
  const outputs = queryInSqliteVariableBatches({
    dedupeKey: (eventId) => eventId,
    fixedVariableCount: 1,
    variableCountPerValue: 1,
    values: rows.map((row) => row.id),
    queryBatch: (batch) =>
      db
        .select({
          encodedValue: retainedEventOutputs.value,
          eventId: retainedEventOutputs.eventId,
          outputPath: retainedEventOutputs.outputPath,
        })
        .from(retainedEventOutputs)
        .where(
          and(
            inArray(retainedEventOutputs.eventId, [...batch]),
            gt(retainedEventOutputs.expiresAt, now),
          ),
        )
        .all(),
  });
  if (outputs.length === 0) {
    return [...rows];
  }
  const outputsByEventId = new Map(
    outputs.map((output) => [output.eventId, output]),
  );
  return rows.map((row) => {
    const output = outputsByEventId.get(row.id);
    return output ? { ...row, data: hydrateEventData(row, output) } : row;
  });
}

function listRetainedEventOutputSizes(
  db: DbQueryConnection,
  eventIds: readonly string[],
  now: number,
): RetainedEventOutputSizeRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (eventId) => eventId,
    fixedVariableCount: 1,
    variableCountPerValue: 1,
    values: eventIds,
    queryBatch: (batch) =>
      db
        .select({
          eventId: retainedEventOutputs.eventId,
          outputPath: retainedEventOutputs.outputPath,
          valueBytes: sql<number>`octet_length(${retainedEventOutputs.value})`,
        })
        .from(retainedEventOutputs)
        .where(
          and(
            inArray(retainedEventOutputs.eventId, [...batch]),
            gt(retainedEventOutputs.expiresAt, now),
          ),
        )
        .all(),
  });
}

function retainedOutputSizeTotal(
  sizes: readonly RetainedEventOutputSizeRow[],
  rowCountsByEventId: ReadonlyMap<string, number>,
): number {
  return sizes.reduce(
    (total, size) =>
      total + size.valueBytes * (rowCountsByEventId.get(size.eventId) ?? 0),
    0,
  );
}

function hydratedEventDataBaseBytes(
  row: HydratableStoredEventRow,
  outputPath: RetainedEventOutputPath,
): number {
  const payload: unknown = JSON.parse(row.data);
  if (!isJsonObject(payload)) {
    throw new Error("Retained output event payload is not an object");
  }
  const item = hydratableOutputItem(row, payload);
  item[outputPath] = outputPath === "changes" ? [] : "";
  removeOutputTruncation(item, outputPath);
  return Buffer.byteLength(JSON.stringify(payload)) - 2;
}

function projectedHydratedDataBytes<TRow extends HydratableStoredEventRow>(
  rows: readonly TRow[],
  sizes: readonly RetainedEventOutputSizeRow[],
): number {
  const sizesByEventId = new Map(sizes.map((size) => [size.eventId, size]));
  return rows.reduce((total, row) => {
    const size = sizesByEventId.get(row.id);
    if (!size) {
      return total + Buffer.byteLength(row.data);
    }
    return (
      total + hydratedEventDataBaseBytes(row, size.outputPath) + size.valueBytes
    );
  }, 0);
}

export function canHydrateRetainedEventOutputRowsWithinDataByteLimit<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  maxDataBytes: number,
  now: number = Date.now(),
): boolean {
  if (rows.length === 0) {
    return true;
  }
  const storedDataBytes = rows.reduce(
    (total, row) => total + Buffer.byteLength(row.data),
    0,
  );
  if (storedDataBytes > maxDataBytes) {
    return false;
  }
  const rowCountsByEventId = new Map<string, number>();
  for (const row of rows) {
    rowCountsByEventId.set(row.id, (rowCountsByEventId.get(row.id) ?? 0) + 1);
  }
  const eventIds = [...rowCountsByEventId.keys()];
  const sizes = listRetainedEventOutputSizes(db, eventIds, now);
  if (sizes.length === 0) {
    return true;
  }
  if (retainedOutputSizeTotal(sizes, rowCountsByEventId) > maxDataBytes) {
    return false;
  }
  return projectedHydratedDataBytes(rows, sizes) <= maxDataBytes;
}

export function hydrateRetainedEventOutputRowsWithinDataByteLimit<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  maxDataBytes: number,
  now: number = Date.now(),
): TRow[] {
  if (
    !canHydrateRetainedEventOutputRowsWithinDataByteLimit(
      db,
      rows,
      maxDataBytes,
      now,
    )
  ) {
    return [...rows];
  }
  return hydrateRetainedEventOutputRows(db, rows, now);
}

export function deleteExpiredRetainedEventOutputs(
  db: DbQueryConnection,
  args: DeleteExpiredRetainedEventOutputsArgs,
): DeleteExpiredRetainedEventOutputsResult {
  if (args.limit <= 0) {
    return { deleted: 0, threadIds: [] };
  }
  const rows = db
    .select({
      eventId: retainedEventOutputs.eventId,
      threadId: events.threadId,
    })
    .from(retainedEventOutputs)
    .innerJoin(events, eq(events.id, retainedEventOutputs.eventId))
    .where(lte(retainedEventOutputs.expiresAt, args.expiredAtOrBefore))
    .orderBy(retainedEventOutputs.expiresAt, retainedEventOutputs.eventId)
    .limit(args.limit)
    .all();
  if (rows.length === 0) {
    return { deleted: 0, threadIds: [] };
  }
  const eventIds = rows.map((row) => row.eventId);
  const result = db
    .delete(retainedEventOutputs)
    .where(inArray(retainedEventOutputs.eventId, eventIds))
    .run();
  return {
    deleted: result.changes,
    threadIds: [...new Set(rows.map((row) => row.threadId))],
  };
}
