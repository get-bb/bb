import {
  timelineRowChildren,
  withTimelineRowChildren,
  type TimelineRow,
} from "@bb/server-contract";

export interface TimelineContentPage {
  partialRowsSourceSeqEnd: number | null;
  rows: TimelineRow[];
  start: number;
  end: number;
  total: number;
}

function children(row: TimelineRow): readonly TimelineRow[] | null {
  const nested = timelineRowChildren(row);
  return nested?.length ? nested : null;
}

const rowJsonBytes = new WeakMap<TimelineRow, number>();
const rowShellJsonBytes = new WeakMap<TimelineRow, number>();

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function timelineRowShellJsonBytes(row: TimelineRow): number {
  let bytes = rowShellJsonBytes.get(row);
  if (bytes === undefined) {
    bytes = jsonBytes(withTimelineRowChildren(row, []));
    rowShellJsonBytes.set(row, bytes);
  }
  return bytes;
}

function timelineRowJsonBytes(row: TimelineRow, maxBytes = Infinity): number {
  const cached = rowJsonBytes.get(row);
  if (cached !== undefined) return cached;
  const nested = children(row);
  if (nested === null) {
    const bytes = jsonBytes(row);
    rowJsonBytes.set(row, bytes);
    return bytes;
  }
  const shell = timelineRowShellJsonBytes(row);
  const bytes = shell + timelineRowsJsonBytes(nested, maxBytes - shell + 2) - 2;
  if (bytes <= maxBytes) rowJsonBytes.set(row, bytes);
  return bytes;
}

export function measuredTimelineRowJsonBytes(row: TimelineRow): number | null {
  const cached = rowJsonBytes.get(row);
  if (cached !== undefined) return cached;
  const nested = children(row);
  const shell = rowShellJsonBytes.get(row);
  if (nested === null || shell === undefined) return null;
  let bytes = shell + nested.length - 1;
  for (const child of nested) {
    const childBytes = measuredTimelineRowJsonBytes(child);
    if (childBytes === null) return null;
    bytes += childBytes;
  }
  rowJsonBytes.set(row, bytes);
  return bytes;
}

export function timelineRowsJsonBytes(
  rows: readonly TimelineRow[],
  maxBytes = Infinity,
): number {
  let bytes = 2 + Math.max(0, rows.length - 1);
  for (const row of rows) {
    if (bytes > maxBytes) break;
    bytes += timelineRowJsonBytes(row, maxBytes - bytes);
  }
  return bytes;
}

function visitTimelineContentLeaves(
  rows: readonly TimelineRow[],
  visit: (row: TimelineRow, ancestorBytes: number) => void,
  ancestorBytes = 0,
): void {
  for (const row of rows) {
    const nested = children(row);
    if (nested === null) visit(row, ancestorBytes);
    else
      visitTimelineContentLeaves(
        nested,
        visit,
        ancestorBytes + timelineRowShellJsonBytes(row),
      );
  }
}

export function measureTimelineContentLeafBytes(
  rows: readonly TimelineRow[],
): number[] {
  const costs: number[] = [];
  visitTimelineContentLeaves(rows, (row, ancestorBytes) => {
    costs.push(timelineRowJsonBytes(row) + ancestorBytes);
  });
  return costs;
}

export function paginateTimelineContents(
  rows: readonly TimelineRow[],
  before: number | undefined,
  maxLeaves: number,
  maxBytes: number,
  costs?: readonly number[],
): TimelineContentPage {
  const leaves: { row: TimelineRow; ancestorBytes: number }[] = [];
  if (costs === undefined)
    visitTimelineContentLeaves(rows, (row, ancestorBytes) => {
      leaves.push({ row, ancestorBytes });
    });
  const total = costs?.length ?? leaves.length;
  const end = Math.min(before ?? total, total);
  let start = end;
  let bytes = 0;
  while (start > 0 && end - start < Math.max(1, maxLeaves)) {
    const leaf = leaves[start - 1];
    const cost =
      leaf === undefined
        ? costs![start - 1]!
        : timelineRowJsonBytes(leaf.row) + leaf.ancestorBytes;
    if (start < end && bytes + cost > maxBytes) break;
    bytes += cost;
    start -= 1;
  }
  let index = 0;
  let olderRowsSourceSeqEnd: number | null = null;
  const recordOlderRow = (row: TimelineRow): void => {
    olderRowsSourceSeqEnd = Math.max(
      olderRowsSourceSeqEnd ?? 0,
      row.sourceSeqEnd,
    );
  };
  const select = (items: readonly TimelineRow[]): TimelineRow[] =>
    items.flatMap((row) => {
      const nested = children(row);
      if (nested === null) {
        const position = index++;
        if (position < start) recordOlderRow(row);
        return position >= start && position < end ? [row] : [];
      }
      const selected = select(nested);
      if (selected.length === 0 && index <= start) recordOlderRow(row);
      return selected.length === 0
        ? []
        : [withTimelineRowChildren(row, selected)];
    });
  let partialRowsSourceSeqEnd: number | null = null;
  const selectedRows = rows.flatMap((row) => {
    olderRowsSourceSeqEnd = null;
    const selected = select([row]);
    if (selected.length > 0 && olderRowsSourceSeqEnd !== null) {
      partialRowsSourceSeqEnd = Math.max(
        partialRowsSourceSeqEnd ?? 0,
        olderRowsSourceSeqEnd,
      );
    }
    return selected;
  });
  return {
    partialRowsSourceSeqEnd,
    rows: selectedRows,
    start,
    end,
    total,
  };
}
