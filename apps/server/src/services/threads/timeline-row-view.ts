import {
  MAX_INLINE_OUTPUT_CHARS,
  type StoredTimelineRow,
  type StoredTimelineRowKey,
} from "@bb/db";
import {
  timelineRowChildren,
  withTimelineRowChildren,
  type TimelineRow,
} from "@bb/server-contract";
import { isProviderInputRow } from "@bb/thread-view";
import {
  deferSettledTimelineRow,
  hidesTimelineRowChildren,
  TIMELINE_DEFERRED_CONTENT_MIN_CHARS,
} from "./timeline-deferred-content.js";
import {
  previewTimelineRowOutput,
  shortenTimelineRowOutput,
} from "./timeline-output-shortening.js";

const OUTPUT_LEFT_OUT = "\u0000bb-output-left-out\u0000".padEnd(
  TIMELINE_DEFERRED_CONTENT_MIN_CHARS + 1,
  " ",
);

export function outputLeftOutAt(sequence: number): string {
  return `${OUTPUT_LEFT_OUT}${sequence}`;
}

function sequenceOfOutputLeftOut(output: string): number | null {
  if (!output.startsWith(OUTPUT_LEFT_OUT)) return null;
  const sequence = Number(output.slice(OUTPUT_LEFT_OUT.length));
  if (!Number.isInteger(sequence)) {
    throw new Error("A timeline row adds to an output that was left out");
  }
  return sequence;
}

export interface OutputRetention {
  expiresAt: number;
  totalChars: number;
}

export interface PlacedTimelineRow
  extends TimelineRowView, StoredTimelineRowKey {
  childCount: number;
}

export interface TimelineRowView {
  row: TimelineRow;
  showsChildren: boolean;
  outputRetention: OutputRetention | null;
  outputSequence: number | null;
}

export interface ShownTimelineRow {
  expiresAt: number | null;
  row: TimelineRow;
}

export interface ShownTimelineRows {
  rows: TimelineRow[];
  expiresAt: number | null;
}

export function earliestExpiry(
  left: number | null,
  right: number | null,
): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.min(left, right);
}

function withoutTimelineRowChildren(row: TimelineRow): TimelineRow {
  if (row.kind === "turn") return { ...row, children: null };
  if (row.kind === "work" && row.workKind === "delegation") {
    return { ...row, childRows: null };
  }
  return row;
}

export function viewTimelineRow(
  row: TimelineRow,
  retentionByCallId: ReadonlyMap<string, OutputRetention>,
): TimelineRowView {
  const hasChildren = (timelineRowChildren(row)?.length ?? 0) > 0;
  const showsChildren = hasChildren && !hidesTimelineRowChildren(row);
  const bare = !hasChildren
    ? row
    : showsChildren
      ? withTimelineRowChildren(row, [])
      : withoutTimelineRowChildren(row);
  const shown = shortenTimelineRowOutput(
    deferSettledTimelineRow(
      row.kind === "turn" ? withoutTimelineRowChildren(bare) : bare,
    ),
    { maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS, preview: true },
  );
  const outputSequence =
    shown.kind === "work" && "output" in shown
      ? sequenceOfOutputLeftOut(shown.output)
      : null;
  const showsOutput =
    shown.kind === "work" &&
    (shown.workKind === "command" || shown.workKind === "tool") &&
    shown.contentDeferred !== true;
  return {
    row: outputSequence === null ? shown : withOutput(shown, ""),
    showsChildren,
    outputRetention: showsOutput
      ? (retentionByCallId.get(shown.callId) ?? null)
      : null,
    outputSequence,
  };
}

function withOutput(row: TimelineRow, output: string): TimelineRow {
  return row.kind === "work" && "output" in row ? { ...row, output } : row;
}

export function showTimelineRow(
  view: TimelineRowView,
  output: string | null,
  now: number,
): ShownTimelineRow {
  const retention = view.outputRetention;
  const available = retention !== null && retention.expiresAt > now;
  const withRetention =
    retention === null ||
    view.row.kind !== "work" ||
    (view.row.workKind !== "command" && view.row.workKind !== "tool")
      ? view.row
      : {
          ...view.row,
          outputPreview: {
            experimental_fullOutputAvailability: available
              ? ("available" as const)
              : ("retention-expired" as const),
            totalChars: retention.totalChars,
          },
        };
  return {
    expiresAt: available ? retention.expiresAt : null,
    row:
      output === null
        ? withRetention
        : previewTimelineRowOutput(withOutput(withRetention, output)),
  };
}

export function timelineChildPath({
  parentPath,
  position,
}: StoredTimelineRowKey): string {
  return parentPath === "" ? `${position}` : `${parentPath}/${position}`;
}

export function startsTimelineSegment(row: TimelineRow): boolean {
  return row.kind === "conversation" && row.role === "user";
}

export function threadMessageSeq(row: TimelineRow): number | null {
  return row.kind === "conversation" && !isProviderInputRow(row)
    ? row.messageSeq
    : null;
}

export function toStoredTimelineRow(
  row: TimelineRow,
  place: StoredTimelineRowKey & { isMessageOfThread: boolean },
  retentionByCallId: ReadonlyMap<string, OutputRetention>,
): StoredTimelineRow {
  const view = viewTimelineRow(row, retentionByCallId);
  return {
    parentPath: place.parentPath,
    position: place.position,
    sourceSeqStart: row.sourceSeqStart,
    sourceSeqEnd: row.sourceSeqEnd,
    startsSegment: startsTimelineSegment(row),
    childCount: timelineRowChildren(row)?.length ?? 0,
    showsChildren: view.showsChildren,
    messageSeq: place.isMessageOfThread ? threadMessageSeq(row) : null,
    delegationItemId:
      row.kind === "work" && row.workKind === "delegation" ? row.callId : null,
    outputSequence: view.outputSequence,
    outputRetentionJson:
      view.outputRetention === null
        ? null
        : JSON.stringify(view.outputRetention),
    data: JSON.stringify(view.row),
  };
}

export function fromStoredTimelineRow(
  stored: StoredTimelineRow,
): PlacedTimelineRow {
  const row: TimelineRow = JSON.parse(stored.data);
  const outputRetention: OutputRetention | null =
    stored.outputRetentionJson === null
      ? null
      : JSON.parse(stored.outputRetentionJson);
  return {
    childCount: stored.childCount,
    outputRetention,
    outputSequence: stored.outputSequence,
    parentPath: stored.parentPath,
    position: stored.position,
    row,
    showsChildren: stored.showsChildren,
  };
}
