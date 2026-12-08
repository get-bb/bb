import type { TimelineRow } from "@bb/server-contract";

export const OPTIMISTIC_TIMELINE_ROW_ID_PREFIX = "optimistic-user-";

export function isOptimisticTimelineRowId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_TIMELINE_ROW_ID_PREFIX);
}

function conversationText(row: TimelineRow): string | null {
  return row.kind === "conversation" ? row.text : null;
}

export function appendPendingSteerRows(
  rows: TimelineRow[],
  pendingSteers: readonly TimelineRow[],
): TimelineRow[] {
  if (pendingSteers.length === 0) {
    return rows;
  }
  const arrived = pendingSteers.map(conversationText);
  const kept = rows.filter((row) => {
    if (!isOptimisticTimelineRowId(row.id)) {
      return true;
    }
    const index = arrived.indexOf(conversationText(row));
    if (index === -1) {
      return true;
    }
    arrived.splice(index, 1);
    return false;
  });
  return [...kept, ...pendingSteers];
}
