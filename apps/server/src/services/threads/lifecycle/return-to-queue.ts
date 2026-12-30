import {
  createQueuedThreadMessageInTransaction,
  deleteCoalescedQueuedThreadMessageInTransaction,
  getPendingCoalescedQueuedThreadMessage,
  getQueuedThreadMessage,
  moveQueuedThreadMessageToFrontInTransaction,
  updateCoalescedQueuedThreadMessageInTransaction,
  type DbNotifier,
  type DbTransaction,
  type ThreadTurnRequestMessage,
} from "@bb/db";
import type { ThreadQueuedMessage } from "@bb/domain";
import {
  isMergeableCoalescedNoticeKey,
  mergeReturnedCoalescedNotice,
} from "../coalesced-notice-merge.js";
import { toThreadQueuedMessage } from "../thread-queued-messages.js";

export function returnMessagesToQueueInTransaction(
  deps: { db: DbTransaction; hub: DbNotifier },
  args: { messages: readonly ThreadTurnRequestMessage[]; threadId: string },
): { cancelled: ThreadQueuedMessage[]; queued: ThreadQueuedMessage[] } {
  const createdIds: string[] = [];
  const cancelled: ThreadQueuedMessage[] = [];
  for (const message of [...args.messages].reverse()) {
    if (
      message.coalesce != null &&
      isMergeableCoalescedNoticeKey(message.coalesce.key)
    ) {
      const existing = getPendingCoalescedQueuedThreadMessage(deps.db, {
        coalesceKey: message.coalesce.key,
        threadId: args.threadId,
      });
      if (existing !== null && existing.coalesceState !== null) {
        const merged = mergeReturnedCoalescedNotice({
          coalesceKey: message.coalesce.key,
          existingStoredState: existing.coalesceState,
          returnedStoredState: message.coalesce.state,
        });
        if (merged?.kind === "withdrawn") {
          const deleted = deleteCoalescedQueuedThreadMessageInTransaction(
            deps.db,
            existing,
          );
          if (deleted !== null) {
            const createdIndex = createdIds.indexOf(deleted.id);
            if (createdIndex !== -1) {
              createdIds.splice(createdIndex, 1);
            } else {
              cancelled.push(toThreadQueuedMessage(deleted));
            }
            continue;
          }
        }
        if (merged?.kind === "merged") {
          const updated = updateCoalescedQueuedThreadMessageInTransaction(
            deps.db,
            {
              coalesceState: merged.notice.coalesceState,
              content: merged.notice.content,
              id: existing.id,
              systemNotice: merged.notice.systemNotice,
              threadId: args.threadId,
              windowEndsAt: existing.sendAt ?? Date.now(),
            },
          );
          if (updated !== null) {
            continue;
          }
        }
      }
    }
    const created = moveQueuedThreadMessageToFrontInTransaction(
      deps.db,
      createQueuedThreadMessageInTransaction(deps.db, {
        ...message,
        sendAt: null,
        threadId: args.threadId,
        waitingOn: {
          kind:
            message.deliveryMode === "queue" ? "thread-busy" : "turn-starting",
        },
      }),
    );
    createdIds.push(created.id);
  }
  deps.hub.notifyThread(args.threadId, ["queue-changed"]);
  return {
    cancelled,
    queued: createdIds.reverse().flatMap((id) => {
      const row = getQueuedThreadMessage(deps.db, id);
      return row === null ? [] : [toThreadQueuedMessage(row)];
    }),
  };
}
