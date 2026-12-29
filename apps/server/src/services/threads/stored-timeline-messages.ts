import type { StoredTimelineRowKey } from "@bb/db";
import type {
  ThreadConversationOutlineItem,
  ThreadMessageResponse,
  TimelineConversationRow,
} from "@bb/server-contract";
import type { TimelineRowSource } from "./timeline-row-source.js";
import { timelineChildPath } from "./timeline-row-view.js";
import {
  messageNotFound,
  toConversationOutlineItem,
  type ThreadMessageSelection,
} from "./timeline.js";

function compareTimelinePlaces(
  left: StoredTimelineRowKey,
  right: StoredTimelineRowKey,
): number {
  const leftPath = timelineChildPath(left).split("/").map(Number);
  const rightPath = timelineChildPath(right).split("/").map(Number);
  for (const [depth, position] of leftPath.entries()) {
    const other = rightPath[depth];
    if (other === undefined) return 1;
    if (position !== other) return position - other;
  }
  return leftPath.length - rightPath.length;
}

export function readStoredThreadMessage(
  source: TimelineRowSource,
  threadId: string,
  { after, before, seq }: ThreadMessageSelection,
): ThreadMessageResponse {
  const keys = source.messageKeys().sort(compareTimelinePlaces);
  const { pendingSteers } = source.liveStatus;
  const readAt = (index: number): TimelineConversationRow => {
    const key = keys[index];
    if (key === undefined) {
      const steer = pendingSteers[index - keys.length];
      if (steer !== undefined) return steer;
    } else {
      const [placed] = source.childRows({
        end: key.position + 1,
        parentPath: key.parentPath,
        start: key.position,
      });
      if (placed?.row.kind === "conversation") return placed.row;
    }
    throw new Error(`Message ${index} of thread ${threadId} is missing`);
  };
  const readRange = (start: number, end: number): TimelineConversationRow[] =>
    Array.from({ length: Math.max(0, end - start) }, (_, offset) =>
      readAt(start + offset),
    );
  const saved = keys.findIndex(({ messageSeq }) => messageSeq === seq);
  const index =
    saved === -1
      ? keys.length +
        pendingSteers.findIndex(({ messageSeq }) => messageSeq === seq)
      : saved;
  if (saved === -1 && index < keys.length) throw messageNotFound(threadId, seq);
  return {
    message: readAt(index),
    before: readRange(Math.max(0, index - before), index),
    after: readRange(
      index + 1,
      Math.min(keys.length + pendingSteers.length, index + 1 + after),
    ),
  };
}

export function listStoredConversationOutline(
  source: TimelineRowSource,
): ThreadConversationOutlineItem[] {
  return [
    ...source.rootMessages().map(({ row }) => row),
    ...source.liveStatus.pendingSteers,
  ].flatMap((row) => {
    const item = toConversationOutlineItem(row);
    return item === null ? [] : [item];
  });
}
