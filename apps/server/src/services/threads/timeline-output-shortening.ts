import { mapTimelineRowTree, type TimelineRow } from "@bb/server-contract";
import {
  endsWithTruncationMarker,
  sliceUtf16HeadAndTail,
  truncateWithMarker,
} from "@bb/text-utils";
import type { ThreadTimelineWindow } from "./timeline.js";

function truncateString(value: string, max: number): string {
  return endsWithTruncationMarker(value)
    ? value
    : truncateWithMarker(value, max);
}

function truncateRowOutputs(row: TimelineRow, max: number): TimelineRow {
  if (row.kind !== "work") {
    return row;
  }

  switch (row.workKind) {
    case "command":
    case "tool": {
      const output = truncateString(row.output, max);
      return output === row.output ? row : { ...row, output };
    }
    case "file-change": {
      const diff =
        row.change.diff === null ? null : truncateString(row.change.diff, max);
      const stdout =
        row.stdout === null ? null : truncateString(row.stdout, max);
      const stderr =
        row.stderr === null ? null : truncateString(row.stderr, max);
      if (
        diff === row.change.diff &&
        stdout === row.stdout &&
        stderr === row.stderr
      ) {
        return row;
      }
      return {
        ...row,
        change: diff === row.change.diff ? row.change : { ...row.change, diff },
        stdout,
        stderr,
      };
    }
    case "delegation": {
      const output = truncateString(row.output, max);
      return output === row.output ? row : { ...row, output };
    }
    default:
      return row;
  }
}

export const TIMELINE_INLINE_OUTPUT_PREVIEW_THRESHOLD_CHARS = 4_000;
export const TIMELINE_INLINE_OUTPUT_PREVIEW_HEAD_CHARS = 2_000;
export const TIMELINE_INLINE_OUTPUT_PREVIEW_TAIL_CHARS = 1_000;

function buildTimelineOutputPreview(output: string): string {
  const { head, tail } = sliceUtf16HeadAndTail(
    output,
    TIMELINE_INLINE_OUTPUT_PREVIEW_HEAD_CHARS,
    TIMELINE_INLINE_OUTPUT_PREVIEW_TAIL_CHARS,
  );
  const omitted = output.length - head.length - tail.length;
  return [
    head,
    `\n…[${omitted.toLocaleString("en-US")} characters omitted from preview]\n`,
    tail,
  ].join("");
}

export function previewTimelineRowOutput(row: TimelineRow): TimelineRow {
  if (row.kind !== "work") {
    return row;
  }
  if (
    (row.workKind !== "command" && row.workKind !== "tool") ||
    row.output.length <= TIMELINE_INLINE_OUTPUT_PREVIEW_THRESHOLD_CHARS
  ) {
    return row;
  }
  return {
    ...row,
    output: buildTimelineOutputPreview(row.output),
    outputPreview: row.outputPreview ?? {
      experimental_fullOutputAvailability: "available",
      totalChars: row.output.length,
    },
  };
}

interface ShortenTimelineRowOutputOptions {
  maxInlineOutputChars: number;
  preview: boolean;
}

export function shortenTimelineRowOutput(
  row: TimelineRow,
  { maxInlineOutputChars, preview }: ShortenTimelineRowOutputOptions,
): TimelineRow {
  const truncated = truncateRowOutputs(row, maxInlineOutputChars);
  return preview ? previewTimelineRowOutput(truncated) : truncated;
}

export function shortenTimelineResponseOutputs(
  response: ThreadTimelineWindow,
  options: ShortenTimelineRowOutputOptions,
): ThreadTimelineWindow {
  const shorten = (rows: TimelineRow[]) =>
    mapTimelineRowTree(rows, (row) => shortenTimelineRowOutput(row, options));
  const rows = shorten(response.rows);
  const updates = response.timelinePage.olderRowUpdates;
  const olderRowUpdates = updates && shorten(updates);
  if (rows === response.rows && olderRowUpdates === updates) {
    return response;
  }
  return {
    ...response,
    rows,
    timelinePage: { ...response.timelinePage, olderRowUpdates },
  };
}
