import type { PromptInput, QueuedMessageSystemNotice } from "@bb/domain";
import type { QueuedExecution } from "@get-bb/plugin/bb-only";
import { isLive, threadOf, type QueueContext } from "./context.js";
import { toThreadQueuedMessage } from "./rows.js";
import {
  createQueuedThreadMessageInTransaction,
  deleteCoalescedQueuedThreadMessageInTransaction,
  getPendingCoalescedQueuedThreadMessage,
  transact,
  updateCoalescedQueuedThreadMessageInTransaction,
} from "./store.js";

export interface NoticeInput<State> {
  threadId: string;
  key: string;
  windowMs: number;
  execution: QueuedExecution;
  parse: (stored: unknown) => State;
  merge: (earlier: State | null) => {
    content: PromptInput[];
    notice: QueuedMessageSystemNotice;
    state: State;
  } | null;
}

export function postNotice<State>(
  ctx: QueueContext,
  input: NoticeInput<State>,
): void {
  const { db, delivery } = ctx;
  const { threadId, key } = input;
  const sendAt = Date.now() + input.windowMs;
  const written = transact(db, (tx) => {
    if (!isLive(threadOf({ db: tx }, threadId))) return null;
    const pending = getPendingCoalescedQueuedThreadMessage(tx, {
      coalesceKey: key,
      threadId,
    });
    const stored = pending?.coalesceState ?? null;
    const next = input.merge(
      stored === null ? null : input.parse(JSON.parse(stored)),
    );
    if (next === null) {
      const row =
        pending && deleteCoalescedQueuedThreadMessageInTransaction(tx, pending);
      return row && { kind: "cancelled" as const, row };
    }
    const state = JSON.stringify(next.state);
    delivery.keepAttachments(threadId, next.content);
    const merged =
      pending &&
      updateCoalescedQueuedThreadMessageInTransaction(tx, {
        coalesceState: state,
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
        coalesce: { key, state },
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
