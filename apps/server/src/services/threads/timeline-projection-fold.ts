import {
  resumeEventProjectionFold,
  type EventProjectionFold,
  type ThreadEventWithMeta,
} from "@bb/thread-view";
import type { DbConnection, StoredEventRow } from "@bb/db";
import {
  resetTimelineSelectionFolds,
  type TimelineProjectionFoldSlot,
} from "./timeline-selection-memo.js";

export interface TimelineProjectionFoldArgs {
  decodedRows: readonly ThreadEventWithMeta[];
  key: string;
  rows: readonly StoredEventRow[];
  start: () => EventProjectionFold;
}

function startsWithRows(
  rows: readonly StoredEventRow[],
  prefix: readonly StoredEventRow[],
): boolean {
  if (prefix.length > rows.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (rows[index] !== prefix[index]) return false;
  }
  return true;
}

export function clearTimelineProjectionFolds(db: DbConnection): void {
  resetTimelineSelectionFolds(db);
}

export function forgetTimelineProjectionFolds(
  db: DbConnection,
  threadId: string,
): void {
  resetTimelineSelectionFolds(db, threadId);
}

export function keepTimelineProjectionFold(
  slot: TimelineProjectionFoldSlot,
  stats: { foldedEventCount: number },
  args: TimelineProjectionFoldArgs,
): EventProjectionFold {
  const kept = slot.current;
  slot.current = null;
  const resumed =
    kept !== null &&
    kept.key === args.key &&
    startsWithRows(args.rows, kept.rows) &&
    resumeEventProjectionFold(
      kept.fold,
      args.decodedRows.slice(kept.rows.length),
    );
  const fold = resumed ? kept.fold : args.start();
  stats.foldedEventCount = resumed
    ? args.rows.length - kept.rows.length
    : fold.events.length;
  slot.current = { key: args.key, fold, rows: args.rows };
  return fold;
}
