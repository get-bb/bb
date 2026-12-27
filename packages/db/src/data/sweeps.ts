import { markThreadPruningPolicyWork } from "./thread-pruning-work.js";
import { and, eq, inArray } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import type { ThreadEventItemType } from "@bb/domain";
import {
  COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
  RETAINED_EVENT_OUTPUT_TARGETS,
  type RetainedEventOutputPath,
  type RetainedEventOutputTarget,
} from "../retained-event-output.js";
import { events, maintenanceScanCursors } from "../schema.js";
import { bumpThreadEventRewriteGeneration } from "./event-rewrite-generation.js";
import { resetThreadTimeline } from "./thread-timelines.js";
import {
  insertPreparedRetainedEventOutput,
  prepareCompletedEventOutputData,
  prepareCompletedTextOutputData,
  prepareLegacyImageGenerationOutputData,
  type PreparedCompletedEventOutputData,
} from "./retained-event-outputs.js";

export const CLOSED_SESSION_ROW_RETENTION_MS = 7 * 24 * 60 * 60_000;

const COMPLETED_EVENT_OUTPUT_MIGRATION_CURSOR_VERSION = 1;
const COMPLETED_EVENT_OUTPUT_MIGRATION_COMPLETED_AT = -1;
export const DEFAULT_CLOSED_SESSION_PRUNE_BATCH_SIZE = 1_000;
export const DEFAULT_COMPLETED_EVENT_OUTPUT_MIGRATION_SCAN_LIMIT = 25;
export const DEFAULT_LEGACY_IMAGE_GENERATION_MIGRATION_SCAN_LIMIT = 250;
export const DEFAULT_FILE_CHANGE_DIFF_MIGRATION_SCAN_LIMIT = 25;
export const MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES =
  8 * 1024 * 1024;
export const MAX_FILE_CHANGE_DIFF_MIGRATION_EVENT_DATA_BYTES =
  32 * 1024 * 1024;

const COMPLETED_EVENT_OUTPUT_MIGRATION_CURSOR_POLICY =
  "legacy_completed_event_output_sidecar";
const COMPLETED_EVENT_OUTPUT_MIGRATION_WINDOW_POLICY =
  "legacy_completed_event_output_sidecar_window";
const LEGACY_IMAGE_GENERATION_MIGRATION_CURSOR_POLICY =
  "legacy_image_generation_output_sidecar";
const LEGACY_IMAGE_GENERATION_MIGRATION_WINDOW_POLICY =
  "legacy_image_generation_output_sidecar_window";
const FILE_CHANGE_DIFF_MIGRATION_CURSOR_POLICY = "legacy_file_change_diff_sidecar";
const FILE_CHANGE_DIFF_MIGRATION_WINDOW_POLICY =
  "legacy_file_change_diff_sidecar_window";

interface CompletedEventOutputMigrationTarget {
  itemKind: ThreadEventItemType;
  outputPath: RetainedEventOutputPath;
}

const FILE_CHANGE_DIFF_TARGET: CompletedEventOutputMigrationTarget = {
  itemKind: "fileChange",
  outputPath: "changes",
};

const LEGACY_IMAGE_GENERATION_TARGET: RetainedEventOutputTarget = (() => {
  const target = RETAINED_EVENT_OUTPUT_TARGETS.find(
    (target) => target.itemKind === "imageGeneration",
  );
  if (!target) {
    throw new Error("Missing retained image generation output target");
  }
  return target;
})();

type ClosedSessionState = "closed";
type ClosedSessionDeleteParameters = [ClosedSessionState, number, number];
type CompletedEventOutputScanParameters = [
  "item/completed",
  ThreadEventItemType,
  number,
  number,
  string,
  number,
];
type CompletedEventOutputCandidateParameters = [
  "item/completed",
  ThreadEventItemType,
  number,
  number,
  string,
  number,
  string,
  number,
  string,
  string,
  string,
  ThreadEventItemType,
  string,
  number,
];
type FileChangeDiffCandidateParameters = [
  "item/completed",
  "fileChange",
  number,
  number,
  string,
  number,
  string,
  number,
  number,
];
interface CompletedEventOutputScanCursor {
  lastCreatedAt: number;
  lastEventId: string;
  updatedAt: number;
}

interface CompletedEventOutputScanState {
  cursor: CompletedEventOutputScanCursor;
  window: CompletedEventOutputScanCursor | null;
}

interface CompletedEventOutputScanRow {
  created_at: number;
  id: string;
}

interface CompletedEventOutputCandidateRow {
  created_at: number;
  data: string;
  id: string;
  scan_created_at: number;
  thread_id: string;
}

interface CompletedEventOutputMigrationStrategy {
  cursorPolicy: string;
  eventChangedError: string;
  findCandidate: (
    db: DbConnection,
    args: CompletedEventOutputMigrationArgs,
    cursor: CompletedEventOutputScanCursor,
    window: CompletedEventOutputScanCursor,
  ) => CompletedEventOutputCandidateRow | undefined;
  listScanRows: (
    db: DbConnection,
    args: CompletedEventOutputMigrationArgs,
    cursor: CompletedEventOutputScanCursor,
  ) => CompletedEventOutputScanRow[];
  missingScanRowError: string;
  prepare: (
    candidate: CompletedEventOutputCandidateRow,
    args: CompletedEventOutputMigrationArgs,
  ) => PreparedCompletedEventOutputData;
  windowPolicy: string;
}

type LegacyImageGenerationScanParameters = [string, number];
type LegacyImageGenerationCandidateParameters = [
  string,
  string,
  "provider/unhandled",
  number,
  number,
  "item/completed",
  "item/completed",
  "imageGeneration",
  number,
];

interface AdvanceCompletedEventOutputMigrationCursorArgs extends CompletedEventOutputMigrationTarget {
  lastCreatedAt: number;
  lastEventId: string;
  updatedAt: number;
}

export interface PruneClosedSessionsArgs {
  closedBefore: number;
  limit: number;
}

export interface PruneClosedSessionsResult {
  deleted: number;
}

export interface MigrateNextCompletedEventItemOutputArgs extends RetainedEventOutputTarget {
  limit: number;
  migratedAt: number;
}

interface CompletedEventOutputMigrationArgs extends CompletedEventOutputMigrationTarget {
  limit: number;
  migratedAt: number;
}

export interface MigrateNextCompletedEventItemOutputResult {
  action: "complete" | "idle" | "migrated" | "scanned";
  eventId: string | null;
  migratedBytes: number;
  migratedRows: number;
  retained: boolean;
  scanRows: number;
  threadId: string | null;
}

export interface MigrateNextLegacyImageGenerationOutputArgs {
  limit: number;
  migratedAt: number;
}

export interface MigrateNextFileChangeDiffOutputArgs {
  limit: number;
  migratedAt: number;
}

export function pruneClosedSessions(
  db: DbConnection,
  args: PruneClosedSessionsArgs,
): PruneClosedSessionsResult {
  const result = db.$client
    .prepare<ClosedSessionDeleteParameters>(
      `
        DELETE FROM host_daemon_sessions
        WHERE id IN (
          SELECT id
          FROM host_daemon_sessions INDEXED BY host_daemon_sessions_closed_prune_idx
          WHERE status = ?
            AND closed_at IS NOT NULL
            AND closed_at < ?
          ORDER BY closed_at
          LIMIT ?
        )
      `,
    )
    .run("closed", args.closedBefore, args.limit);

  return { deleted: result.changes };
}

function buildCompletedEventOutputCursorId(
  args: CompletedEventOutputMigrationTarget,
  policy: string,
): string {
  return [
    policy,
    `v${COMPLETED_EVENT_OUTPUT_MIGRATION_CURSOR_VERSION}`,
    args.itemKind,
    args.outputPath,
  ].join(":");
}

function getCompletedEventOutputScanState(
  db: DbQueryConnection,
  args: CompletedEventOutputMigrationTarget,
  cursorPolicy: string,
  windowPolicy: string,
): CompletedEventOutputScanState {
  const cursorId = buildCompletedEventOutputCursorId(args, cursorPolicy);
  const windowId = buildCompletedEventOutputCursorId(args, windowPolicy);
  const rows = db
    .select({
      id: maintenanceScanCursors.id,
      lastCreatedAt: maintenanceScanCursors.lastCreatedAt,
      lastEventId: maintenanceScanCursors.lastEventId,
      updatedAt: maintenanceScanCursors.updatedAt,
    })
    .from(maintenanceScanCursors)
    .where(inArray(maintenanceScanCursors.id, [cursorId, windowId]))
    .all();
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const cursor = rowsById.get(cursorId);
  const window = rowsById.get(windowId);

  return {
    cursor: cursor ?? { lastCreatedAt: 0, lastEventId: "", updatedAt: 0 },
    window: window ?? null,
  };
}

function listCompletedEventOutputScanRows(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  cursor: CompletedEventOutputScanCursor,
): CompletedEventOutputScanRow[] {
  if (args.limit <= 0) {
    return [];
  }

  return db.$client
    .prepare<CompletedEventOutputScanParameters, CompletedEventOutputScanRow>(
      `
        SELECT id, created_at
        FROM events
        WHERE type = ?
          AND item_kind = ?
          AND created_at < ?
          AND (created_at, id) > (?, ?)
        ORDER BY created_at, id
        LIMIT ?
      `,
    )
    .all(
      "item/completed",
      args.itemKind,
      args.migratedAt,
      cursor.lastCreatedAt,
      cursor.lastEventId,
      args.limit,
    );
}

function findCompletedEventOutputCandidate(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  cursor: CompletedEventOutputScanCursor,
  window: CompletedEventOutputScanCursor,
): CompletedEventOutputCandidateRow | undefined {
  const valuePath = `$.item.${args.outputPath}`;
  const truncationPath = `$.item.truncation.${args.outputPath}`;
  return db.$client
    .prepare<
      CompletedEventOutputCandidateParameters,
      CompletedEventOutputCandidateRow
    >(
      `
        SELECT id, created_at, created_at AS scan_created_at, data, thread_id
        FROM events
        WHERE type = ?
          AND item_kind = ?
          AND created_at < ?
          AND (created_at, id) > (?, ?)
          AND (created_at, id) <= (?, ?)
          AND CASE
          WHEN octet_length(data) > ? THEN 0
          WHEN json_valid(data) THEN
            json_type(data, ?) = 'text'
            AND json_type(data, ?) IS NULL
            AND json_extract(data, ?) = ?
            AND octet_length(json_extract(data, ?)) > ?
          ELSE 0 END
        ORDER BY created_at, id
        LIMIT 1
      `,
    )
    .get(
      "item/completed",
      args.itemKind,
      args.migratedAt,
      cursor.lastCreatedAt,
      cursor.lastEventId,
      window.lastCreatedAt,
      window.lastEventId,
      MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES,
      valuePath,
      truncationPath,
      "$.item.type",
      args.itemKind,
      valuePath,
      COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
    );
}

function findFileChangeDiffCandidate(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  cursor: CompletedEventOutputScanCursor,
  window: CompletedEventOutputScanCursor,
): CompletedEventOutputCandidateRow | undefined {
  return db.$client
    .prepare<FileChangeDiffCandidateParameters, CompletedEventOutputCandidateRow>(
      `
        SELECT id, created_at, created_at AS scan_created_at, data, thread_id
        FROM events
        WHERE type = ?
          AND item_kind = ?
          AND created_at < ?
          AND (created_at, id) > (?, ?)
          AND (created_at, id) <= (?, ?)
          AND CASE
          WHEN octet_length(data) <= ? THEN 0
          WHEN octet_length(data) > ? THEN 0
          WHEN json_valid(data) THEN EXISTS (
            SELECT 1 FROM json_each(data, '$.item.changes') AS change
            WHERE json_type(change.value, '$.diff') = 'text'
              AND json_type(change.value, '$.truncation') IS NULL
          )
          ELSE 0 END
        ORDER BY created_at, id
        LIMIT 1
      `,
    )
    .get(
      "item/completed",
      "fileChange",
      args.migratedAt,
      cursor.lastCreatedAt,
      cursor.lastEventId,
      window.lastCreatedAt,
      window.lastEventId,
      COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
      MAX_FILE_CHANGE_DIFF_MIGRATION_EVENT_DATA_BYTES,
    );
}

function listLegacyImageGenerationScanRows(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  cursor: CompletedEventOutputScanCursor,
): CompletedEventOutputScanRow[] {
  if (args.limit <= 0) {
    return [];
  }
  return db.$client
    .prepare<LegacyImageGenerationScanParameters, CompletedEventOutputScanRow>(
      `
        SELECT id, 0 AS created_at
        FROM events
        WHERE id > ?
        ORDER BY id
        LIMIT ?
      `,
    )
    .all(cursor.lastEventId, args.limit);
}

function findLegacyImageGenerationCandidate(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  cursor: CompletedEventOutputScanCursor,
  window: CompletedEventOutputScanCursor,
): CompletedEventOutputCandidateRow | undefined {
  return db.$client
    .prepare<
      LegacyImageGenerationCandidateParameters,
      CompletedEventOutputCandidateRow
    >(
      `
        SELECT id, created_at, 0 AS scan_created_at, data, thread_id
        FROM events
        WHERE id > ?
          AND id <= ?
          AND type = ?
          AND created_at < ?
          AND CASE
          WHEN octet_length(data) > ? THEN 0
          WHEN json_valid(data) THEN
            json_extract(data, '$.rawType') = ?
            AND json_extract(data, '$.rawEvent.method') = ?
            AND json_extract(data, '$.rawEvent.params.item.type') = ?
            AND json_type(data, '$.rawEvent.params.item.result') = 'text'
            AND json_type(data, '$.rawEvent.params.item.truncation.result') IS NULL
            AND octet_length(json_extract(data, '$.rawEvent.params.item.result')) > ?
          ELSE 0 END
        ORDER BY id
        LIMIT 1
      `,
    )
    .get(
      cursor.lastEventId,
      window.lastEventId,
      "provider/unhandled",
      args.migratedAt,
      MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES,
      "item/completed",
      "item/completed",
      "imageGeneration",
      COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
    );
}

function advanceCompletedEventOutputMigrationCursor(
  db: DbQueryConnection,
  args: AdvanceCompletedEventOutputMigrationCursorArgs,
  policy: string,
): void {
  db.insert(maintenanceScanCursors)
    .values({
      id: buildCompletedEventOutputCursorId(args, policy),
      policy,
      version: COMPLETED_EVENT_OUTPUT_MIGRATION_CURSOR_VERSION,
      itemKind: args.itemKind,
      outputPath: args.outputPath,
      lastCreatedAt: args.lastCreatedAt,
      lastEventId: args.lastEventId,
      updatedAt: args.updatedAt,
    })
    .onConflictDoUpdate({
      target: maintenanceScanCursors.id,
      set: {
        lastCreatedAt: args.lastCreatedAt,
        lastEventId: args.lastEventId,
        updatedAt: args.updatedAt,
      },
    })
    .run();
}

function clearCompletedEventOutputMigrationWindow(
  db: DbQueryConnection,
  args: CompletedEventOutputMigrationTarget,
  windowPolicy: string,
): void {
  db.delete(maintenanceScanCursors)
    .where(
      eq(
        maintenanceScanCursors.id,
        buildCompletedEventOutputCursorId(args, windowPolicy),
      ),
    )
    .run();
}

function sameCompletedEventOutputScanPosition(
  left: CompletedEventOutputScanCursor,
  right: CompletedEventOutputScanCursor,
): boolean {
  return (
    left.lastCreatedAt === right.lastCreatedAt &&
    left.lastEventId === right.lastEventId
  );
}

function completedEventOutputScanPositionAfter(
  left: CompletedEventOutputScanCursor,
  right: CompletedEventOutputScanCursor,
): boolean {
  return (
    left.lastCreatedAt > right.lastCreatedAt ||
    (left.lastCreatedAt === right.lastCreatedAt &&
      left.lastEventId > right.lastEventId)
  );
}

function persistCompletedEventOutputMigrationPosition(
  db: DbQueryConnection,
  args: CompletedEventOutputMigrationArgs,
  position: CompletedEventOutputScanCursor,
  window: CompletedEventOutputScanCursor,
  cursorPolicy: string,
  windowPolicy: string,
): void {
  advanceCompletedEventOutputMigrationCursor(
    db,
    {
      ...args,
      lastCreatedAt: position.lastCreatedAt,
      lastEventId: position.lastEventId,
      updatedAt: args.migratedAt,
    },
    cursorPolicy,
  );
  if (sameCompletedEventOutputScanPosition(position, window)) {
    clearCompletedEventOutputMigrationWindow(db, args, windowPolicy);
    return;
  }
  advanceCompletedEventOutputMigrationCursor(
    db,
    {
      ...args,
      lastCreatedAt: window.lastCreatedAt,
      lastEventId: window.lastEventId,
      updatedAt: args.migratedAt,
    },
    windowPolicy,
  );
}

function emptyCompletedEventOutputMigrationResult(
  action: "complete" | "idle" | "scanned",
  scanRows: number,
): MigrateNextCompletedEventItemOutputResult {
  return {
    action,
    eventId: null,
    migratedBytes: 0,
    migratedRows: 0,
    retained: false,
    scanRows,
    threadId: null,
  };
}

export function migrateNextCompletedEventItemOutput(
  db: DbConnection,
  args: MigrateNextCompletedEventItemOutputArgs,
): MigrateNextCompletedEventItemOutputResult {
  return migrateNextCompletedEventOutput(
    db,
    args,
    COMPLETED_EVENT_ITEM_OUTPUT_MIGRATION_STRATEGY,
  );
}

export function migrateNextLegacyImageGenerationOutput(
  db: DbConnection,
  args: MigrateNextLegacyImageGenerationOutputArgs,
): MigrateNextCompletedEventItemOutputResult {
  return migrateNextCompletedEventOutput(
    db,
    {
      ...LEGACY_IMAGE_GENERATION_TARGET,
      ...args,
    },
    LEGACY_IMAGE_GENERATION_OUTPUT_MIGRATION_STRATEGY,
  );
}

export function migrateNextFileChangeDiffOutput(
  db: DbConnection,
  args: MigrateNextFileChangeDiffOutputArgs,
): MigrateNextCompletedEventItemOutputResult {
  return migrateNextCompletedEventOutput(
    db,
    { ...FILE_CHANGE_DIFF_TARGET, ...args },
    FILE_CHANGE_DIFF_MIGRATION_STRATEGY,
  );
}

const COMPLETED_EVENT_ITEM_OUTPUT_MIGRATION_STRATEGY: CompletedEventOutputMigrationStrategy =
  {
    cursorPolicy: COMPLETED_EVENT_OUTPUT_MIGRATION_CURSOR_POLICY,
    eventChangedError:
      "Completed output migration event changed during advance",
    findCandidate: findCompletedEventOutputCandidate,
    listScanRows: listCompletedEventOutputScanRows,
    missingScanRowError: "Expected completed output migration scan row",
    prepare: (candidate, args) =>
      prepareCompletedTextOutputData({
        createdAt: candidate.created_at,
        data: candidate.data,
        itemKind: args.itemKind,
      }),
    windowPolicy: COMPLETED_EVENT_OUTPUT_MIGRATION_WINDOW_POLICY,
  };

const LEGACY_IMAGE_GENERATION_OUTPUT_MIGRATION_STRATEGY: CompletedEventOutputMigrationStrategy =
  {
    cursorPolicy: LEGACY_IMAGE_GENERATION_MIGRATION_CURSOR_POLICY,
    eventChangedError:
      "Legacy image generation migration event changed during advance",
    findCandidate: findLegacyImageGenerationCandidate,
    listScanRows: listLegacyImageGenerationScanRows,
    missingScanRowError: "Expected legacy image generation migration scan row",
    prepare: (candidate) =>
      prepareLegacyImageGenerationOutputData({
        createdAt: candidate.created_at,
        data: candidate.data,
      }),
    windowPolicy: LEGACY_IMAGE_GENERATION_MIGRATION_WINDOW_POLICY,
  };

const FILE_CHANGE_DIFF_MIGRATION_STRATEGY: CompletedEventOutputMigrationStrategy =
  {
    cursorPolicy: FILE_CHANGE_DIFF_MIGRATION_CURSOR_POLICY,
    eventChangedError: "File change diff migration event changed during advance",
    findCandidate: findFileChangeDiffCandidate,
    listScanRows: listCompletedEventOutputScanRows,
    missingScanRowError: "Expected file change diff migration scan row",
    prepare: (candidate) =>
      prepareCompletedEventOutputData({
        createdAt: candidate.created_at,
        data: candidate.data,
        itemKind: "fileChange",
        type: "item/completed",
      }),
    windowPolicy: FILE_CHANGE_DIFF_MIGRATION_WINDOW_POLICY,
  };

function migrateNextCompletedEventOutput(
  db: DbConnection,
  args: CompletedEventOutputMigrationArgs,
  strategy: CompletedEventOutputMigrationStrategy,
): MigrateNextCompletedEventItemOutputResult {
  if (args.limit <= 0) {
    return emptyCompletedEventOutputMigrationResult("idle", 0);
  }
  const state = getCompletedEventOutputScanState(
    db,
    args,
    strategy.cursorPolicy,
    strategy.windowPolicy,
  );
  const cursor = state.cursor;
  if (cursor.lastCreatedAt === COMPLETED_EVENT_OUTPUT_MIGRATION_COMPLETED_AT) {
    return emptyCompletedEventOutputMigrationResult("complete", 0);
  }

  let window =
    state.window && completedEventOutputScanPositionAfter(state.window, cursor)
      ? state.window
      : null;
  let initialWindowScanRows: number | null = null;
  if (!window) {
    const rows = strategy.listScanRows(db, args, cursor);
    if (rows.length === 0) {
      if (cursor.lastCreatedAt === 0 && cursor.lastEventId === "") {
        if (state.window) {
          clearCompletedEventOutputMigrationWindow(
            db,
            args,
            strategy.windowPolicy,
          );
        }
        return emptyCompletedEventOutputMigrationResult("idle", 0);
      }
      db.transaction(
        (tx) => {
          advanceCompletedEventOutputMigrationCursor(
            tx,
            {
              ...args,
              lastCreatedAt: COMPLETED_EVENT_OUTPUT_MIGRATION_COMPLETED_AT,
              lastEventId: "",
              updatedAt: args.migratedAt,
            },
            strategy.cursorPolicy,
          );
          clearCompletedEventOutputMigrationWindow(
            tx,
            args,
            strategy.windowPolicy,
          );
        },
        { behavior: "immediate" },
      );
      return emptyCompletedEventOutputMigrationResult("complete", 0);
    }
    const lastRow = rows.at(-1);
    if (!lastRow) {
      throw new Error(strategy.missingScanRowError);
    }
    window = {
      lastCreatedAt: lastRow.created_at,
      lastEventId: lastRow.id,
      updatedAt: args.migratedAt,
    };
    initialWindowScanRows = rows.length;
  }

  const candidate = strategy.findCandidate(db, args, cursor, window);
  const candidatePosition = candidate
    ? {
        lastCreatedAt: candidate.scan_created_at,
        lastEventId: candidate.id,
        updatedAt: args.migratedAt,
      }
    : window;
  const scanRows = initialWindowScanRows ?? 0;
  if (!candidate) {
    db.transaction(
      (tx) =>
        persistCompletedEventOutputMigrationPosition(
          tx,
          args,
          candidatePosition,
          window,
          strategy.cursorPolicy,
          strategy.windowPolicy,
        ),
      { behavior: "immediate" },
    );
    return emptyCompletedEventOutputMigrationResult("scanned", scanRows);
  }

  const prepared = strategy.prepare(candidate, args);
  if (!prepared.retainedOutput) {
    db.transaction(
      (tx) =>
        persistCompletedEventOutputMigrationPosition(
          tx,
          args,
          candidatePosition,
          window,
          strategy.cursorPolicy,
          strategy.windowPolicy,
        ),
      { behavior: "immediate" },
    );
    return emptyCompletedEventOutputMigrationResult("scanned", scanRows);
  }
  const retainedOutput = prepared.retainedOutput;
  const retained = retainedOutput.expiresAt > args.migratedAt;
  db.transaction(
    (tx) => {
      const update = tx
        .update(events)
        .set({ data: prepared.data })
        .where(
          and(eq(events.id, candidate.id), eq(events.data, candidate.data)),
        )
        .run();
      if (update.changes !== 1) {
        throw new Error(strategy.eventChangedError);
      }
      if (prepared.data !== candidate.data)
        markThreadPruningPolicyWork(tx, [candidate.thread_id], "resolved-items");
      bumpThreadEventRewriteGeneration(tx, candidate.thread_id);
      resetThreadTimeline(tx, candidate.thread_id);
      if (retained) {
        insertPreparedRetainedEventOutput(tx, {
          eventId: candidate.id,
          output: retainedOutput,
        });
      }
      persistCompletedEventOutputMigrationPosition(
        tx,
        args,
        candidatePosition,
        window,
        strategy.cursorPolicy,
        strategy.windowPolicy,
      );
    },
    { behavior: "immediate" },
  );

  return {
    action: "migrated",
    eventId: candidate.id,
    migratedBytes: Buffer.byteLength(
      retainedOutput.outputPath === "changes"
        ? JSON.stringify(retainedOutput.value)
        : retainedOutput.value,
    ),
    migratedRows: 1,
    retained,
    scanRows,
    threadId: candidate.thread_id,
  };
}
