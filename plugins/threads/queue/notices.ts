import type { MessageQueue } from "@get-bb/plugin/bb-only";
import type { Client } from "@get-bb/plugin";
import { isLive, threadOf, type QueueContext } from "./context.js";
import { toThreadQueuedMessage } from "./rows.js";
import {
  createQueuedThreadMessageInTransaction,
  deleteCoalescedQueuedThreadMessageInTransaction,
  getPendingCoalescedQueuedThreadMessage,
  transact,
  updateCoalescedQueuedThreadMessageInTransaction,
} from "./store.js";

type NoticeInput = Parameters<Client<typeof MessageQueue>["notice"]>[0];

export function postNotice(ctx: QueueContext, input: NoticeInput): void {
  const { db, delivery } = ctx;
  const { threadId, key } = input;
  const sendAt = Date.now() + input.windowMs;
  const written = transact(db, (tx) => {
    if (!isLive(threadOf({ db: tx }, threadId))) return null;
    const pending = getPendingCoalescedQueuedThreadMessage(tx, {
      coalesceKey: key,
      threadId,
    });
    const next = input.merge(pending?.coalesceState ?? null);
    if (next === null) {
      const row =
        pending && deleteCoalescedQueuedThreadMessageInTransaction(tx, pending);
      return row && { kind: "cancelled" as const, row };
    }
    delivery.keepAttachments(threadId, next.content);
    const merged =
      pending &&
      updateCoalescedQueuedThreadMessageInTransaction(tx, {
        coalesceState: next.state,
        content: next.content,
        id: pending.id,
        systemNotice: next.notice,
        threadId,
        windowEndsAt: sendAt,
      });
    if (merged) return { kind: "merged" as const, row: merged };
    return {
      kind: "queued" as const,
      row: createQueuedThreadMessageInTransaction(tx, {
        threadId,
        content: next.content,
        senderThreadId: null,
        senderUserId: null,
        ...input.execution,
        waitingOn: { kind: "time" },
        sendAt,
        payload: { kind: "inline" },
        systemNotice: next.notice,
        deliveryMode: "steer-if-supported",
        coalesce: { key, state: next.state },
      }),
    };
  });
  if (written === null) return;
  const { kind, row } = written;
  delivery.changed(
    threadId,
    kind === "merged" ? undefined : { [kind]: [toThreadQueuedMessage(row)] },
  );
  if (kind !== "cancelled" && row.state === "scheduled" && row.sendAt !== null)
    delivery.wake({ kind: "time-reached", now: row.sendAt }, row.sendAt);
}
