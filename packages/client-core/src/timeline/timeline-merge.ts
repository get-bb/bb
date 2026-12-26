import type {
  ThreadTimelineResponse,
  TimelinePaginationCursor,
  TimelineRow,
} from "@bb/server-contract";
import { isOptimisticTimelineRowId } from "./optimistic-timeline-row.js";

type NullableTimelinePaginationCursor = TimelinePaginationCursor | null;

export interface LoadedTimelineState {
  historySnapshot: string | null;
  latestWindowEndSequence: number | null;
  olderCursor: NullableTimelinePaginationCursor;
  rows: TimelineRow[];
  scrollbackRowIds: ReadonlySet<string>;
  surfaceKey: string;
}

interface BuildLoadedTimelineStateArgs {
  historySnapshot: string | null;
  latestWindowEndSequence: number | null;
  latestRows: TimelineRow[];
  olderCursor: NullableTimelinePaginationCursor;
  surfaceKey: string;
}

interface AreTimelinePaginationCursorsEqualArgs {
  left: NullableTimelinePaginationCursor;
  right: NullableTimelinePaginationCursor;
}

interface MergeRetainedTimelineRowsArgs {
  latestRows: readonly TimelineRow[];
  loadedRowCount: number;
  rowsToRetain: readonly TimelineRow[];
  sharedLoadedRowsById: ReadonlyMap<string, TimelineRow>;
}

interface TimelineRowsMergeResult {
  canMerge: boolean;
  droppedLoadedRows: boolean;
  rows: TimelineRow[];
}

interface PreserveTimelineRowIdentityArgs {
  nextRows: readonly TimelineRow[];
  previousRowsById: ReadonlyMap<string, TimelineRow>;
}

interface AreTimelineRowReferencesEqualArgs {
  left: readonly TimelineRow[];
  right: readonly TimelineRow[];
}

interface PrependOlderTimelineRowsArgs {
  loadedRows: readonly TimelineRow[];
  olderRows: readonly TimelineRow[];
}

interface MergeLoadedTimelineWithLatestArgs {
  current: LoadedTimelineState;
  latestTimeline: ThreadTimelineResponse;
  surfaceKey: string;
}

interface MergeLatestIntoLoadedRowsArgs {
  current: LoadedTimelineState;
  latestRows: readonly TimelineRow[];
  latestTimeline: ThreadTimelineResponse;
}

interface RecoverLoadedTimelineAfterStaleCursorArgs {
  current: LoadedTimelineState;
  latestTimeline: ThreadTimelineResponse;
  surfaceKey: string;
}

export function resolveLoadedTimelineSurfaceKey(
  baseSurfaceKey: string,
  latestTimeline:
    | Pick<
        ThreadTimelineResponse,
        "completedTurnDisplay" | "contextBoundarySeq"
      >
    | undefined,
): string {
  if (latestTimeline === undefined) {
    return baseSurfaceKey;
  }
  const displaySurfaceKey = `${baseSurfaceKey}:completed-turns:${latestTimeline.completedTurnDisplay}`;
  return latestTimeline.contextBoundarySeq === null
    ? displaySurfaceKey
    : `${displaySurfaceKey}:context-boundary:${latestTimeline.contextBoundarySeq}`;
}

export function buildLoadedTimelineState({
  historySnapshot,
  latestWindowEndSequence,
  latestRows,
  olderCursor,
  surfaceKey,
}: BuildLoadedTimelineStateArgs): LoadedTimelineState {
  return {
    historySnapshot,
    latestWindowEndSequence,
    olderCursor,
    rows: latestRows,
    scrollbackRowIds: new Set(),
    surfaceKey,
  };
}

export function areTimelinePaginationCursorsEqual({
  left,
  right,
}: AreTimelinePaginationCursorsEqualArgs): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.anchorSeq === right.anchorSeq && left.anchorId === right.anchorId;
}

function appendTimelineRowsPreservingOrder(
  target: TimelineRow[],
  rows: readonly TimelineRow[],
): void {
  const seenIds = new Set(target.map((row) => row.id));
  for (const row of rows) {
    if (seenIds.has(row.id)) {
      continue;
    }
    seenIds.add(row.id);
    target.push(row);
  }
}

function timelineValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === "number" && !Number.isFinite(left)) left = null;
  if (typeof right === "number" && !Number.isFinite(right)) right = null;
  if (left === null || right === null) return left === right;

  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!timelineValuesEqual(left[i] ?? null, right[i] ?? null)) return false;
    }
    return true;
  }
  if (!isTimelineRecord(left) || !isTimelineRecord(right)) return false;

  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    const other = Object.prototype.propertyIsEnumerable.call(right, key)
      ? right[key]
      : undefined;
    if (!timelineValuesEqual(left[key], other)) return false;
  }
  for (const key in right) {
    if (
      Object.hasOwn(right, key) &&
      !Object.prototype.propertyIsEnumerable.call(left, key) &&
      right[key] !== undefined
    ) {
      return false;
    }
  }
  return true;
}

function isTimelineRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const equivalentRowCopies = new WeakMap<TimelineRow, WeakSet<TimelineRow>>();

function preserveTimelineRowIdentity({
  nextRows,
  previousRowsById,
}: PreserveTimelineRowIdentityArgs): TimelineRow[] {
  return nextRows.map((row) => {
    const previous = previousRowsById.get(row.id);
    if (previous === undefined || previous === row) return row;
    const copies = equivalentRowCopies.get(previous);
    if (copies?.has(row)) return previous;
    if (!timelineValuesEqual(previous, row)) return row;
    if (copies) copies.add(row);
    else equivalentRowCopies.set(previous, new WeakSet([row]));
    return previous;
  });
}

function areTimelineRowReferencesEqual({
  left,
  right,
}: AreTimelineRowReferencesEqualArgs): boolean {
  if (left.length !== right.length) return false;
  return left.every((row, index) => row === right[index]);
}

const selfJoinedTimelineRows = new WeakSet<TimelineRow>();

function joinOlderTimelineRowChildren(
  older: TimelineRow,
  loaded: TimelineRow,
): TimelineRow {
  if (older === loaded && selfJoinedTimelineRows.has(loaded)) {
    return loaded;
  }
  let joined = loaded;
  if (
    older.kind === "turn" &&
    loaded.kind === "turn" &&
    older.children !== null &&
    loaded.children !== null
  ) {
    const children = prependOlderTimelineRows({
      olderRows: older.children,
      loadedRows: loaded.children,
    });
    if (
      !areTimelineRowReferencesEqual({
        left: children,
        right: loaded.children,
      })
    ) {
      joined = {
        ...loaded,
        children,
      };
    }
  } else if (
    older.kind === "work" &&
    older.workKind === "delegation" &&
    loaded.kind === "work" &&
    loaded.workKind === "delegation" &&
    older.childRows !== null &&
    loaded.childRows !== null
  ) {
    const childRows = prependOlderTimelineRows({
      olderRows: older.childRows,
      loadedRows: loaded.childRows,
    });
    if (
      !areTimelineRowReferencesEqual({
        left: childRows,
        right: loaded.childRows,
      })
    ) {
      joined = {
        ...loaded,
        childRows,
      };
    }
  }
  if (older === loaded) {
    selfJoinedTimelineRows.add(joined);
  }
  return joined;
}

export function prependOlderTimelineRows({
  loadedRows,
  olderRows,
}: PrependOlderTimelineRowsArgs): TimelineRow[] {
  const uniqueLoadedRows: TimelineRow[] = [];
  appendTimelineRowsPreservingOrder(uniqueLoadedRows, loadedRows);
  const loadedIds = new Set(uniqueLoadedRows.map((row) => row.id));
  const olderById = new Map<string, TimelineRow>();
  const rows: TimelineRow[] = [];
  for (const row of olderRows) {
    if (olderById.has(row.id)) {
      continue;
    }
    olderById.set(row.id, row);
    if (!loadedIds.has(row.id)) {
      rows.push(row);
    }
  }
  for (const loaded of uniqueLoadedRows) {
    const older = olderById.get(loaded.id);
    rows.push(
      older === undefined
        ? loaded
        : joinOlderTimelineRowChildren(older, loaded),
    );
  }
  return rows;
}

interface PrependLoadedTimelinePageArgs {
  current: LoadedTimelineState;
  olderCursor: NullableTimelinePaginationCursor;
  olderRows: readonly TimelineRow[];
}

export function prependLoadedTimelinePage({
  current,
  olderCursor,
  olderRows,
}: PrependLoadedTimelinePageArgs): LoadedTimelineState {
  const loadedIds = new Set(current.rows.map((row) => row.id));
  const scrollbackRowIds = new Set(current.scrollbackRowIds);
  for (const row of olderRows) {
    if (!loadedIds.has(row.id)) scrollbackRowIds.add(row.id);
  }
  return {
    ...current,
    olderCursor,
    rows: prependOlderTimelineRows({ loadedRows: current.rows, olderRows }),
    scrollbackRowIds,
  };
}

function mergeRetainedTimelineRows({
  latestRows,
  loadedRowCount,
  rowsToRetain,
  sharedLoadedRowsById,
}: MergeRetainedTimelineRowsArgs): TimelineRowsMergeResult {
  const identityPreservedLatestRows = preserveTimelineRowIdentity({
    nextRows: latestRows,
    previousRowsById: sharedLoadedRowsById,
  });
  const latestRowsById = new Map(
    identityPreservedLatestRows.map((row) => [row.id, row]),
  );
  const loadedSharedIds = [...sharedLoadedRowsById.keys()];
  const latestSharedIds = identityPreservedLatestRows.flatMap((row) =>
    sharedLoadedRowsById.has(row.id) ? [row.id] : [],
  );
  if (
    loadedSharedIds.length !== latestSharedIds.length ||
    loadedSharedIds.some((id, index) => id !== latestSharedIds[index])
  ) {
    return {
      canMerge: false,
      droppedLoadedRows: true,
      rows: identityPreservedLatestRows,
    };
  }

  const rowsBeforeSharedId = new Map<string, TimelineRow[]>();
  let pendingRows: TimelineRow[] = [];
  for (const row of identityPreservedLatestRows) {
    if (!sharedLoadedRowsById.has(row.id)) {
      pendingRows.push(row);
      continue;
    }
    if (pendingRows.length > 0) {
      rowsBeforeSharedId.set(row.id, pendingRows);
      pendingRows = [];
    }
  }

  const rows: TimelineRow[] = [];
  for (const row of rowsToRetain) {
    const rowsBefore = rowsBeforeSharedId.get(row.id);
    if (rowsBefore) {
      rows.push(...rowsBefore);
    }
    rows.push(latestRowsById.get(row.id) ?? row);
  }
  rows.push(...pendingRows);
  return {
    canMerge: true,
    droppedLoadedRows: rowsToRetain.length < loadedRowCount,
    rows,
  };
}

function timelineWindowStartSequence(timeline: ThreadTimelineResponse): number {
  return timeline.timelinePage.olderCursor?.anchorSeq ?? 0;
}

function timelineWindowsAreContiguous(
  current: LoadedTimelineState,
  latestTimeline: ThreadTimelineResponse,
): boolean {
  return (
    current.latestWindowEndSequence !== null &&
    latestTimeline.maxSeq >= current.latestWindowEndSequence &&
    timelineWindowStartSequence(latestTimeline) <=
      current.latestWindowEndSequence + 1
  );
}

function mergeLoadedTimelineOlderCursor(
  current: NullableTimelinePaginationCursor,
  latest: NullableTimelinePaginationCursor,
): NullableTimelinePaginationCursor {
  if (current === null || latest === null) {
    return null;
  }
  return latest.anchorSeq < current.anchorSeq ? latest : current;
}

function applyOlderRowUpdates(
  rows: TimelineRow[],
  updates: readonly TimelineRow[] | undefined,
): TimelineRow[] {
  if (updates === undefined) {
    return rows;
  }
  const updatesById = new Map(updates.map((row) => [row.id, row]));
  return rows.map((row) => {
    const update = updatesById.get(row.id);
    return update === undefined
      ? row
      : joinOlderTimelineRowChildren(row, update);
  });
}

function mergeLatestIntoLoadedRows({
  current,
  latestRows,
  latestTimeline,
}: MergeLatestIntoLoadedRowsArgs): TimelineRowsMergeResult {
  const { olderCursor, olderRowUpdates, olderRowsSourceSeqEnd } =
    latestTimeline.timelinePage;
  const loadedEnd = current.latestWindowEndSequence ?? 0;
  if (olderRowsSourceSeqEnd !== null && olderRowsSourceSeqEnd > loadedEnd) {
    return { canMerge: false, droppedLoadedRows: true, rows: [...latestRows] };
  }
  const loadedRows = applyOlderRowUpdates(current.rows, olderRowUpdates).filter(
    (row) => !isOptimisticTimelineRowId(row.id),
  );
  const windowStart = timelineWindowStartSequence(latestTimeline);
  const latestRowIds = new Set(latestRows.map((row) => row.id));
  const updatedRowIds = new Set(olderRowUpdates?.map((row) => row.id));
  const isOlderThanWindow = (row: TimelineRow) =>
    olderCursor !== null &&
    (row.sourceSeqEnd < windowStart ||
      (olderRowsSourceSeqEnd !== null &&
        row.sourceSeqEnd <= olderRowsSourceSeqEnd) ||
      updatedRowIds.has(row.id));
  const rowsToRetain: TimelineRow[] = [];
  const sharedLoadedRowsById = new Map<string, TimelineRow>();
  for (const row of loadedRows) {
    if (latestRowIds.has(row.id)) {
      sharedLoadedRowsById.set(row.id, row);
      rowsToRetain.push(row);
    } else if (isOlderThanWindow(row)) {
      rowsToRetain.push(row);
    }
  }
  if (sharedLoadedRowsById.size === 0) {
    return windowStart > loadedEnd
      ? {
          canMerge: true,
          droppedLoadedRows: false,
          rows: [...loadedRows, ...latestRows],
        }
      : { canMerge: false, droppedLoadedRows: true, rows: [...latestRows] };
  }
  const merge = mergeRetainedTimelineRows({
    latestRows,
    loadedRowCount: loadedRows.length,
    rowsToRetain,
    sharedLoadedRowsById,
  });
  return merge.canMerge &&
    areTimelineRowReferencesEqual({ left: current.rows, right: merge.rows })
    ? { ...merge, rows: current.rows }
    : merge;
}

function loadedTimelineStateFromLatest(
  latestTimeline: ThreadTimelineResponse,
  surfaceKey: string,
): LoadedTimelineState {
  return buildLoadedTimelineState({
    historySnapshot: latestTimeline.timelinePage.historySnapshot,
    latestWindowEndSequence: latestTimeline.maxSeq,
    olderCursor: latestTimeline.timelinePage.olderCursor,
    latestRows: latestTimeline.rows,
    surfaceKey,
  });
}

function retainScrollbackRowIds(
  current: ReadonlySet<string>,
  latestRows: readonly TimelineRow[],
  merge: TimelineRowsMergeResult,
): ReadonlySet<string> {
  if (
    current.size === 0 ||
    (!merge.droppedLoadedRows && !latestRows.some((row) => current.has(row.id)))
  ) {
    return current;
  }
  const retained = new Set(current);
  for (const row of latestRows) retained.delete(row.id);
  return merge.droppedLoadedRows
    ? new Set(merge.rows.flatMap(({ id }) => (retained.has(id) ? [id] : [])))
    : retained;
}

export function mergeLoadedTimelineWithLatest({
  current,
  latestTimeline,
  surfaceKey,
}: MergeLoadedTimelineWithLatestArgs): LoadedTimelineState {
  const latestHistorySnapshot = latestTimeline.timelinePage.historySnapshot;
  if (
    current.surfaceKey !== surfaceKey ||
    !timelineWindowsAreContiguous(current, latestTimeline)
  ) {
    return loadedTimelineStateFromLatest(latestTimeline, surfaceKey);
  }

  const currentRowsById = new Map(current.rows.map((row) => [row.id, row]));
  const latestRows = latestTimeline.rows.map((row) => {
    const loaded = currentRowsById.get(row.id);
    return loaded === undefined
      ? row
      : joinOlderTimelineRowChildren(loaded, row);
  });
  const latestMerge = mergeLatestIntoLoadedRows({
    current,
    latestRows,
    latestTimeline,
  });
  if (!latestMerge.canMerge) {
    return loadedTimelineStateFromLatest(latestTimeline, surfaceKey);
  }

  return {
    ...current,
    historySnapshot: latestHistorySnapshot,
    latestWindowEndSequence: latestTimeline.maxSeq,
    olderCursor: latestMerge.droppedLoadedRows
      ? latestTimeline.timelinePage.olderCursor
      : mergeLoadedTimelineOlderCursor(
          current.olderCursor,
          latestTimeline.timelinePage.olderCursor,
        ),
    rows: latestMerge.rows,
    scrollbackRowIds: retainScrollbackRowIds(
      current.scrollbackRowIds,
      latestRows,
      latestMerge,
    ),
  };
}

export const MAX_LOADED_ROWS_ABOVE_LATEST_WINDOW = 200;

interface ReleaseLoadedRowsAboveLatestWindowArgs {
  current: LoadedTimelineState;
  latestTimeline: ThreadTimelineResponse;
  surfaceKey: string;
}

export function releaseLoadedRowsAboveLatestWindow({
  current,
  latestTimeline,
  surfaceKey,
}: ReleaseLoadedRowsAboveLatestWindowArgs): LoadedTimelineState {
  const liveBacklog =
    current.rows.length -
    current.scrollbackRowIds.size -
    latestTimeline.rows.length;
  if (
    current.surfaceKey !== surfaceKey ||
    current.latestWindowEndSequence !== latestTimeline.maxSeq ||
    liveBacklog <= MAX_LOADED_ROWS_ABOVE_LATEST_WINDOW
  ) {
    return current;
  }
  return loadedTimelineStateFromLatest(latestTimeline, surfaceKey);
}

export function recoverLoadedTimelineAfterStaleCursor({
  current,
  latestTimeline,
  surfaceKey,
}: RecoverLoadedTimelineAfterStaleCursorArgs): LoadedTimelineState {
  if (current.historySnapshot !== latestTimeline.timelinePage.historySnapshot) {
    return loadedTimelineStateFromLatest(latestTimeline, surfaceKey);
  }
  return {
    ...mergeLoadedTimelineWithLatest({ current, latestTimeline, surfaceKey }),
    olderCursor: latestTimeline.timelinePage.olderCursor,
  };
}
