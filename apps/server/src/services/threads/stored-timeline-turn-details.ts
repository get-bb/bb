import type { DbConnection } from "@bb/db";
import type { Thread } from "@bb/domain";
import { withTimelineRowChildren } from "@bb/server-contract";
import { runEventLoopWorkSync } from "../system/event-loop-work.js";
import { readWholeFinishedCallOutputs } from "./finished-call-output.js";
import {
  showTimelineRows,
  timelineChildRows,
  type TimelineRowSource,
} from "./timeline-row-source.js";
import type { PlacedTimelineRow } from "./timeline-row-view.js";
import {
  THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
  type TimelineTurnDetailsRows,
  type TimelineTurnDetailsSelection,
} from "./timeline.js";

function findTurn(
  source: TimelineRowSource,
  { sourceSeqEnd, sourceSeqStart, turnId }: TimelineTurnDetailsSelection,
): PlacedTimelineRow | undefined {
  return source
    .lastRootRows({
      beforeSequence: sourceSeqStart + 1,
      limit: Number.MAX_SAFE_INTEGER,
      sequenceStart: sourceSeqStart,
    })
    .find(
      ({ row }) =>
        row.kind === "turn" &&
        row.turnId === turnId &&
        row.sourceSeqEnd === sourceSeqEnd,
    );
}

function findSubagent(
  source: TimelineRowSource,
  itemId: string,
  { sourceSeqEnd, sourceSeqStart, turnId }: TimelineTurnDetailsSelection,
): PlacedTimelineRow | undefined {
  const [found, ...others] = source.delegationRows(itemId);
  if (found === undefined || others.length > 0) return undefined;
  const { row } = found;
  return row.kind === "work" &&
    row.workKind === "delegation" &&
    row.turnId === turnId &&
    row.sourceSeqStart >= sourceSeqStart &&
    row.sourceSeqEnd <= sourceSeqEnd &&
    found.childCount > 0
    ? found
    : undefined;
}

export function readKeptTurnDetails(
  db: DbConnection,
  thread: Thread,
  selection: TimelineTurnDetailsSelection,
  source: TimelineRowSource,
): TimelineTurnDetailsRows | null {
  return runEventLoopWorkSync(`timeline-turn ${thread.id}`, () => {
    const parent =
      selection.itemId === null
        ? findTurn(source, selection)
        : findSubagent(source, selection.itemId, selection);
    if (parent === undefined) return null;
    const children = timelineChildRows(source, parent);
    const shown = showTimelineRows(
      {
        childRows: (range) => source.childRows(range),
        outputs: (sequences) =>
          readWholeFinishedCallOutputs(db, {
            maxBytes: THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
            sequences,
            threadId: thread.id,
          }),
      },
      selection.itemId === null ? children : [parent, ...children],
      Date.now(),
    );
    if (selection.itemId === null) return shown;
    const [subagent, ...rows] = shown.rows;
    return subagent === undefined
      ? null
      : {
          expiresAt: shown.expiresAt,
          rows: [withTimelineRowChildren(subagent, rows)],
        };
  });
}
