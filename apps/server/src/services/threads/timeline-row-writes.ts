import type { StoredTimelineRow, StoredTimelineRowKey } from "@bb/db";
import { TIMELINE_ROOT_PATH } from "@bb/db";
import { timelineRowChildren, type TimelineRow } from "@bb/server-contract";
import {
  timelineChildPath,
  toStoredTimelineRow,
  type OutputRetention,
} from "./timeline-row-view.js";

export interface TimelineRowWrites {
  changed: Generator<StoredTimelineRow>;
  removed: StoredTimelineRowKey[];
}

const NO_ROWS: readonly TimelineRow[] = [];

function childrenOf(row: TimelineRow | undefined): readonly TimelineRow[] {
  return (row && timelineRowChildren(row)) ?? NO_ROWS;
}

function* changedRows(
  rows: readonly TimelineRow[],
  saved: readonly TimelineRow[],
  retentionByCallId: ReadonlyMap<string, OutputRetention>,
  parentPath: string,
  isOfThread: boolean,
): Generator<StoredTimelineRow> {
  for (const [position, row] of rows.entries()) {
    const previous = saved[position];
    if (row === previous) continue;
    const place = { parentPath, position };
    yield toStoredTimelineRow(
      row,
      { ...place, isMessageOfThread: isOfThread },
      retentionByCallId,
    );
    yield* changedRows(
      childrenOf(row),
      childrenOf(previous),
      retentionByCallId,
      timelineChildPath(place),
      isOfThread && row.kind === "turn",
    );
  }
}

function collectRemovedRows(
  rows: readonly TimelineRow[],
  saved: readonly TimelineRow[],
  parentPath: string,
  removed: StoredTimelineRowKey[],
): void {
  for (const [position, previous] of saved.entries()) {
    const row = rows[position];
    if (row === previous) continue;
    const place = { parentPath, position };
    if (row === undefined) removed.push(place);
    collectRemovedRows(
      childrenOf(row),
      childrenOf(previous),
      timelineChildPath(place),
      removed,
    );
  }
}

export function planTimelineRowWrites(
  rows: readonly TimelineRow[],
  saved: readonly TimelineRow[],
  retentionByCallId: ReadonlyMap<string, OutputRetention>,
): TimelineRowWrites {
  const removed: StoredTimelineRowKey[] = [];
  collectRemovedRows(rows, saved, TIMELINE_ROOT_PATH, removed);
  return {
    changed: changedRows(
      rows,
      saved,
      retentionByCallId,
      TIMELINE_ROOT_PATH,
      true,
    ),
    removed,
  };
}

export function listMissingTimelineRowKeys(
  rows: readonly TimelineRow[],
  savedKeys: readonly StoredTimelineRowKey[],
): StoredTimelineRowKey[] {
  return savedKeys.filter(({ parentPath, position }) => {
    let level: readonly TimelineRow[] = rows;
    if (parentPath !== TIMELINE_ROOT_PATH) {
      for (const parent of parentPath.split("/")) {
        level = childrenOf(level[Number(parent)]);
      }
    }
    return position >= level.length;
  });
}
