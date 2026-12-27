import {
  findStoredTimelineSegmentStart,
  listLastStoredTimelineRootRows,
  listStoredTimelineChildRows,
  listStoredTimelineDelegationRows,
  listStoredTimelineMessageKeys,
  listStoredTimelineRootMessageRows,
  listStoredTimelineRootRowsReaching,
  MAX_INLINE_OUTPUT_CHARS,
  TIMELINE_ROOT_PATH,
  type DbConnection,
  type StoredTimelineMessageKey,
} from "@bb/db";
import {
  timelineRowChildren,
  withTimelineRowChildren,
  type TimelineRow,
} from "@bb/server-contract";
import type { ThreadTimelineLiveStatus } from "@bb/thread-view";
import { readFinishedCallOutputs } from "./finished-call-output.js";
import type { FollowedTimeline } from "./followed-timeline.js";
import {
  earliestExpiry,
  fromStoredTimelineRow,
  showTimelineRow,
  startsTimelineSegment,
  threadMessageSeq,
  timelineChildPath,
  viewTimelineRow,
  type PlacedTimelineRow,
  type ShownTimelineRows,
  type TimelineRowView,
} from "./timeline-row-view.js";

export interface TimelineRowSource {
  readonly sequenceStart: number;
  readonly maxSequence: number;
  readonly liveStatus: ThreadTimelineLiveStatus;
  segmentStart(args: {
    beforeSequence: number;
    segmentLimit: number;
  }): number | null;
  lastRootRows(args: {
    beforeSequence: number;
    limit: number;
    sequenceStart: number;
  }): PlacedTimelineRow[];
  rootRowsReaching(sequence: number): PlacedTimelineRow[];
  childRows(args: {
    end: number;
    parentPath: string;
    start: number;
  }): PlacedTimelineRow[];
  delegationRows(itemId: string): PlacedTimelineRow[];
  messageKeys(): StoredTimelineMessageKey[];
  rootMessages(): PlacedTimelineRow[];
  outputs(sequences: readonly number[]): ReadonlyMap<number, string>;
}

interface ExpandedTimelineRow {
  children: ExpandedTimelineRow[];
  placed: PlacedTimelineRow;
}

export function timelineChildRows(
  source: Pick<TimelineRowSource, "childRows">,
  parent: PlacedTimelineRow,
): PlacedTimelineRow[] {
  return source.childRows({
    end: parent.childCount,
    parentPath: timelineChildPath(parent),
    start: 0,
  });
}

export function showTimelineRows(
  source: Pick<TimelineRowSource, "childRows" | "outputs">,
  rows: readonly PlacedTimelineRow[],
  now: number,
): ShownTimelineRows {
  const outputSequences: number[] = [];
  const expand = (placed: PlacedTimelineRow): ExpandedTimelineRow => {
    if (placed.outputSequence !== null) {
      outputSequences.push(placed.outputSequence);
    }
    return {
      children: placed.showsChildren
        ? timelineChildRows(source, placed).map(expand)
        : [],
      placed,
    };
  };
  const expanded = rows.map(expand);
  const outputs = source.outputs(outputSequences);
  let expiresAt: number | null = null;
  const show = ({ children, placed }: ExpandedTimelineRow): TimelineRow => {
    let output: string | null = null;
    if (placed.outputSequence !== null) {
      output = outputs.get(placed.outputSequence) ?? null;
      if (output === null) throw new Error("A timeline row lost its output");
    }
    const shown = showTimelineRow(placed, output, now);
    expiresAt = earliestExpiry(expiresAt, shown.expiresAt);
    return placed.showsChildren
      ? withTimelineRowChildren(shown.row, children.map(show))
      : shown.row;
  };
  return { rows: expanded.map(show), expiresAt };
}

export function savedTimelineRowSource(
  db: DbConnection,
  args: {
    liveStatusJson: string;
    maxSequence: number;
    sequenceStart: number;
    threadId: string;
  },
): TimelineRowSource {
  const { threadId } = args;
  const liveStatus: ThreadTimelineLiveStatus = JSON.parse(args.liveStatusJson);
  return {
    sequenceStart: args.sequenceStart,
    maxSequence: args.maxSequence,
    liveStatus,
    segmentStart: (range) =>
      findStoredTimelineSegmentStart(db, { ...range, threadId }),
    lastRootRows: (range) =>
      listLastStoredTimelineRootRows(db, { ...range, threadId }).map(
        fromStoredTimelineRow,
      ),
    rootRowsReaching: (sequence) =>
      listStoredTimelineRootRowsReaching(db, { sequence, threadId }).map(
        fromStoredTimelineRow,
      ),
    childRows: (range) =>
      listStoredTimelineChildRows(db, { ...range, threadId }).map(
        fromStoredTimelineRow,
      ),
    delegationRows: (itemId) =>
      listStoredTimelineDelegationRows(db, { itemId, threadId }).map(
        fromStoredTimelineRow,
      ),
    messageKeys: () => listStoredTimelineMessageKeys(db, threadId),
    rootMessages: () =>
      listStoredTimelineRootMessageRows(db, threadId).map(
        fromStoredTimelineRow,
      ),
    outputs: (sequences) =>
      readFinishedCallOutputs(db, {
        maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
        sequences,
        threadId,
      }),
  };
}

export function followedTimelineRowSource(args: {
  maxSequence: number;
  outputs: TimelineRowSource["outputs"];
  sequenceStart: number;
  timeline: FollowedTimeline;
  views: WeakMap<TimelineRow, TimelineRowView>;
}): TimelineRowSource {
  const { maxSequence, outputs, sequenceStart, timeline, views } = args;
  const roots = timeline.rows();
  const place = (
    row: TimelineRow,
    parentPath: string,
    position: number,
  ): PlacedTimelineRow => {
    let view = views.get(row);
    if (view === undefined) {
      view = viewTimelineRow(row, timeline.retentionByCallId);
      views.set(row, view);
    }
    return {
      ...view,
      childCount: timelineRowChildren(row)?.length ?? 0,
      parentPath,
      position,
    };
  };
  const firstAtOrAfter = (sequence: number): number => {
    let low = 0;
    let high = roots.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (roots[middle]!.sourceSeqStart < sequence) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const rowsAt = (parentPath: string): readonly TimelineRow[] => {
    let rows: readonly TimelineRow[] = roots;
    if (parentPath === TIMELINE_ROOT_PATH) return rows;
    for (const position of parentPath.split("/")) {
      const parent = rows[Number(position)];
      rows = (parent && timelineRowChildren(parent)) ?? [];
    }
    return rows;
  };
  return {
    sequenceStart,
    maxSequence,
    liveStatus: timeline.liveStatus(),
    outputs,
    segmentStart({ beforeSequence, segmentLimit }) {
      let remaining = segmentLimit;
      for (
        let index = firstAtOrAfter(beforeSequence) - 1;
        index >= 0;
        index -= 1
      ) {
        const row = roots[index]!;
        if (!startsTimelineSegment(row)) continue;
        remaining -= 1;
        if (remaining === 0) return row.sourceSeqStart;
      }
      return null;
    },
    lastRootRows({ beforeSequence, limit, sequenceStart }) {
      const end = firstAtOrAfter(beforeSequence);
      const start = Math.max(firstAtOrAfter(sequenceStart), end - limit);
      return roots
        .slice(start, end)
        .map((row, index) => place(row, TIMELINE_ROOT_PATH, start + index));
    },
    rootRowsReaching(sequence) {
      return roots
        .slice(0, firstAtOrAfter(sequence))
        .flatMap((row, index) =>
          row.sourceSeqEnd >= sequence
            ? [place(row, TIMELINE_ROOT_PATH, index)]
            : [],
        );
    },
    childRows: ({ end, parentPath, start }) =>
      rowsAt(parentPath)
        .slice(start, end)
        .map((row, index) => place(row, parentPath, start + index)),
    delegationRows(itemId) {
      const found: PlacedTimelineRow[] = [];
      const visit = (rows: readonly TimelineRow[], parentPath: string) => {
        rows.forEach((row, position) => {
          if (
            row.kind === "work" &&
            row.workKind === "delegation" &&
            row.callId === itemId
          ) {
            found.push(place(row, parentPath, position));
          }
          const children = timelineRowChildren(row);
          if (children !== null && children.length > 0) {
            visit(children, timelineChildPath({ parentPath, position }));
          }
        });
      };
      visit(roots, TIMELINE_ROOT_PATH);
      return found;
    },
    messageKeys() {
      const keys: StoredTimelineMessageKey[] = [];
      const visit = (rows: readonly TimelineRow[], parentPath: string) => {
        rows.forEach((row, position) => {
          const messageSeq = threadMessageSeq(row);
          if (messageSeq !== null) {
            keys.push({ messageSeq, parentPath, position });
          } else if (row.kind === "turn" && row.children !== null) {
            visit(row.children, timelineChildPath({ parentPath, position }));
          }
        });
      };
      visit(roots, TIMELINE_ROOT_PATH);
      return keys;
    },
    rootMessages: () =>
      roots.flatMap((row, position) =>
        threadMessageSeq(row) === null
          ? []
          : [place(row, TIMELINE_ROOT_PATH, position)],
      ),
  };
}
