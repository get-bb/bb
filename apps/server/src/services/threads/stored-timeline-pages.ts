import {
  getLatestCompletedThreadContextClearSequence,
  isTimelineCursorSequencePresent,
  type DbConnection,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import { ApiError } from "../../errors.js";
import { runEventLoopWorkSync } from "../system/event-loop-work.js";
import { readThreadHeadState } from "./thread-head-state.js";
import { paginateTimelineRows } from "./timeline-pagination.js";
import {
  showTimelineRows,
  type TimelineRowSource,
} from "./timeline-row-source.js";
import type { PlacedTimelineRow } from "./timeline-row-view.js";
import {
  readTimelineContentCursor,
  resolveTimelineSnapshot,
  TIMELINE_CURSOR_UNAVAILABLE_MESSAGE,
  type TimelineContentCursor,
} from "./timeline-snapshot.js";
import {
  describeThreadTimelineWindow,
  resolveThreadTimelineSurface,
  THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
  type BuildThreadTimelineOptions,
  type ThreadTimelineWindow,
} from "./timeline.js";

interface OwnedTimelineRows {
  rows: PlacedTimelineRow[];
  sequenceStart: number;
}

function selectOwnedRows(
  source: TimelineRowSource,
  args: { beforeSequence: number; maxRows: number; segmentLimit: number },
): OwnedTimelineRows | null {
  const sequenceStart = source.segmentStart(args) ?? source.sequenceStart;
  const rows = source.lastRootRows({
    beforeSequence: args.beforeSequence,
    limit: args.maxRows + 1,
    sequenceStart,
  });
  const leftOut = rows[args.maxRows] === undefined ? undefined : rows[0];
  if (leftOut === undefined) return { rows, sequenceStart };
  const owned = rows.filter(
    ({ row }) => row.sourceSeqStart > leftOut.row.sourceSeqStart,
  );
  const first = owned[0];
  return first === undefined
    ? null
    : { rows: owned, sequenceStart: first.row.sourceSeqStart };
}

function rowsAfterCursor(
  source: TimelineRowSource,
  sequenceStart: number,
  { beforeSequence }: TimelineContentCursor,
): OwnedTimelineRows {
  return {
    rows: source.lastRootRows({
      beforeSequence,
      limit: Number.MAX_SAFE_INTEGER,
      sequenceStart,
    }),
    sequenceStart,
  };
}

export function readKeptTimelinePage(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadTimelineOptions,
  source: TimelineRowSource,
): { expiresAt: number | null; response: ThreadTimelineWindow } | null {
  const { page } = options;
  return runEventLoopWorkSync(`timeline-page ${thread.id}`, () => {
    const snapshot = resolveTimelineSnapshot(
      db,
      thread,
      page,
      resolveThreadTimelineSurface(db, thread, options).cursorKey,
    );
    const contextBoundarySeq = getLatestCompletedThreadContextClearSequence(
      db,
      { atOrBeforeSequence: snapshot.maxSeq, threadId: thread.id },
    );
    const epochStart = options.includeClearedContextHistory
      ? 0
      : (contextBoundarySeq ?? 0);
    if (epochStart !== source.sequenceStart) return null;
    const isLatest = page.kind === "latest";
    const isUnchanged =
      snapshot.maxSeq === source.maxSequence &&
      snapshot.status === thread.status;
    if (isLatest && !isUnchanged) return null;
    const anchorSeq = isLatest
      ? snapshot.maxSeq + 1
      : page.beforeCursor.anchorSeq;
    if (
      !isLatest &&
      anchorSeq !== epochStart &&
      !isTimelineCursorSequencePresent(db, {
        sequence: anchorSeq,
        threadId: thread.id,
      })
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        TIMELINE_CURSOR_UNAVAILABLE_MESSAGE,
      );
    }
    const contentCursor = readTimelineContentCursor(page);
    if (contentCursor !== undefined && !isUnchanged) return null;
    const owned =
      contentCursor === undefined
        ? selectOwnedRows(source, {
            beforeSequence: anchorSeq,
            maxRows: Math.ceil(options.eventBudget / 2),
            segmentLimit: page.segmentLimit,
          })
        : rowsAfterCursor(source, anchorSeq, contentCursor);
    if (
      owned === null ||
      owned.rows.some(({ row }) => row.sourceSeqEnd > snapshot.maxSeq)
    ) {
      return null;
    }
    const { expiresAt, rows } = showTimelineRows(
      source,
      isLatest
        ? [...source.rootRowsReaching(owned.sequenceStart), ...owned.rows]
        : owned.rows,
      Date.now(),
    );
    const contents = paginateTimelineRows({
      contentCursor,
      hasOlderSegments:
        source.lastRootRows({
          beforeSequence: owned.sequenceStart,
          limit: 1,
          sequenceStart: epochStart,
        }).length > 0,
      maxBytes:
        options.responseByteBudget ?? THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
      maxLeaves: options.eventBudget,
      ownedSequenceEnd: contentCursor?.beforeSequence ?? anchorSeq,
      ownedSequenceStart: owned.sequenceStart,
      page,
      rows,
    });
    if (contents.contentCursor !== undefined && !isUnchanged) return null;
    return {
      expiresAt,
      response: describeThreadTimelineWindow({
        completedTurnDisplay: options.completedTurnDisplay,
        contextBoundarySeq,
        headState: isLatest
          ? readThreadHeadState(
              db,
              thread,
              {
                compactionOfferEnabled: options.compactionOfferEnabled,
                extensionStateKinds: options.extensionStateKinds ?? [],
                planCommand: options.planCommand ?? null,
              },
              snapshot.maxSeq,
            )
          : null,
        liveStatus: isLatest ? source.liveStatus : null,
        page: contents,
        snapshot,
      }),
    };
  });
}
