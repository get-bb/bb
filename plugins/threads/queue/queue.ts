import type { QueuedMessageWaitingOn } from "@bb/domain";
import type { Client } from "@get-bb/plugin";
import type { MessageQueue, QueueChange } from "@get-bb/plugin/bb-only";
import type {
  ThreadRewound,
  TurnRequested,
} from "@get-bb/plugin/bb-only/tables";
import { threadOf, type QueueContext } from "./context.js";
import {
  describeBlockedChild,
  tellChildEnded,
} from "../notices/child-outcomes.js";
import { tellChildMoved } from "../notices/moved-children.js";
import { catchUp, showAll } from "./catch-up.js";
import { toThreadQueuedMessage } from "./rows.js";
import { sendMessageNow } from "./send.js";
import {
  createQueuedThreadMessageInTransaction,
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  deleteQueuedRetriesForThreadEventSuffixInTransaction,
  deleteQueuedThreadMessage,
  getFirstUnclaimedQueuedRetry,
  getQueuedThreadMessage,
  getQueuedThreadStartMessage,
  hasClaimedQueuedThreadMessages,
  hasLiveQueuedRetry,
  hasQueuedRetryOfTurnRequest,
  holdQueuedThreadMessageForEdit,
  isThreadQueueAutoSendPaused,
  listQueuedThreadMessageCountsByThreadIds,
  listQueuedThreadMessages,
  listQueuedThreadMessagesForApi,
  listThreadIdsWithHostOfflineQueueWaits,
  listThreadIdsWithProvisioningQueueWaitsForProvider,
  moveQueuedThreadMessageToFrontInTransaction,
  releaseQueuedThreadMessageEditHold,
  reorderQueuedThreadMessage,
  requeueClaimedQueuedThreadMessages,
  setQueuedThreadMessageGroupBoundary,
  supersedeQueuedRetriesInTransaction,
  transact,
  updateQueuedThreadMessage,
  type ReorderQueuedThreadMessageResult,
  type SetQueuedThreadMessageGroupBoundaryResult,
} from "./store.js";
import { endWait, runWake } from "./wakes.js";

type Queue = Client<typeof MessageQueue>;

const EDIT_LEASE_MS = 2 * 60_000;

function changeOf(
  result:
    | ReorderQueuedThreadMessageResult
    | SetQueuedThreadMessageGroupBoundaryResult,
): QueueChange {
  return result.kind === "reordered" ||
    result.kind === "updated" ||
    result.kind === "unchanged"
    ? {
        kind: result.kind === "unchanged" ? "unchanged" : "changed",
        messages: result.queuedMessages.map(toThreadQueuedMessage),
      }
    : result;
}

function behindTheTurn(
  ctx: Pick<QueueContext, "db">,
  threadId: string,
): QueuedMessageWaitingOn {
  return threadOf(ctx, threadId)?.status === "stopping" ||
    isThreadQueueAutoSendPaused(ctx.db, threadId)
    ? { kind: "stopping" }
    : { kind: "thread-busy" };
}

function add(ctx: QueueContext, draft: Parameters<Queue["add"]>[0]) {
  const { execution, executionSources, waitingOn, first, ...message } = draft;
  const row = transact(ctx.db, (tx) => {
    const created = createQueuedThreadMessageInTransaction(tx, {
      ...message,
      ...execution,
      waitingOn:
        waitingOn === undefined
          ? behindTheTurn({ db: tx }, draft.threadId)
          : waitingOn,
      recheckAt: draft.recheckAt ?? undefined,
      executionInputSources: executionSources,
    });
    ctx.delivery.keepAttachments(draft.threadId, draft.content);
    return first
      ? moveQueuedThreadMessageToFrontInTransaction(tx, created)
      : created;
  });
  const queued = toThreadQueuedMessage(row);
  ctx.delivery.changed(
    draft.threadId,
    waitingOn === undefined ? undefined : { queued: [queued] },
  );
  return queued;
}

function update(
  ctx: QueueContext,
  input: Parameters<Queue["update"]>[0],
): ReturnType<Queue["update"]> {
  const { db, delivery, notifier } = ctx;
  const { id, threadId } = input;
  const result = transact(db, (tx) => {
    const updated = updateQueuedThreadMessage(tx, notifier, input);
    if (updated.kind === "updated" && input.content !== null)
      delivery.keepAttachments(threadId, input.content);
    return updated;
  });
  if (result.kind !== "updated") return result;
  const message = toThreadQueuedMessage(result.queuedMessage);
  if (result.rescheduled) delivery.changed(threadId, { queued: [message] });
  if (result.releasedEditHold)
    delivery.wake({ kind: "edit-released", queuedMessageId: id, threadId });
  else if (result.rescheduled && message.sendAt === null)
    delivery.wake({ kind: "thread-ready", threadId });
  return { kind: "updated", message };
}

function moveRetry(
  ctx: QueueContext,
  { threadId, sendAt }: Parameters<Queue["moveRetry"]>[0],
) {
  const waiting = getFirstUnclaimedQueuedRetry(ctx.db, threadId);
  if (waiting === null) return null;
  if (waiting.state !== "scheduled" || waiting.sendAt === sendAt)
    return toThreadQueuedMessage(waiting);
  const result = updateQueuedThreadMessage(ctx.db, ctx.notifier, {
    content: null,
    execution: null,
    reschedule: { sendAt },
    expectedUpdatedAt: waiting.updatedAt,
    id: waiting.id,
    threadId,
  });
  if (result.kind !== "updated") return null;
  const message = toThreadQueuedMessage(result.queuedMessage);
  ctx.delivery.changed(threadId, { queued: [message] });
  return message;
}

export function createQueue(ctx: QueueContext) {
  const { db, delivery, notifier } = ctx;

  const service: Queue = {
    ofThread: (threadId) =>
      listQueuedThreadMessages(db, threadId).map(toThreadQueuedMessage),
    list: (filter) =>
      listQueuedThreadMessagesForApi(db, filter).map(toThreadQueuedMessage),
    get(id) {
      const row = getQueuedThreadMessage(db, id);
      return row && toThreadQueuedMessage(row);
    },
    writerOf: (id) => getQueuedThreadMessage(db, id)?.senderUserId ?? null,
    counts: (threadIds) =>
      listQueuedThreadMessageCountsByThreadIds(db, { threadIds }).map(
        (counts) => ({
          threadId: counts.threadId,
          all: counts.queuedMessageCount,
          failed: counts.failedQueuedMessageCount,
          fromPeople: counts.userQueuedMessageCount,
        }),
      ),
    opening(threadId) {
      const row = getQueuedThreadStartMessage(db, threadId);
      return row && toThreadQueuedMessage(row);
    },
    isSending: (threadId) => hasClaimedQueuedThreadMessages(db, threadId),
    threadsWaitingFor: (what) =>
      "hostId" in what
        ? listThreadIdsWithHostOfflineQueueWaits(db, what.hostId)
        : listThreadIdsWithProvisioningQueueWaitsForProvider(
            db,
            what.providerId,
          ),

    add: (draft) => add(ctx, draft),
    putBack(input) {
      const rows = requeueClaimedQueuedThreadMessages(db, notifier, {
        claims: input.claims,
        threadId: input.threadId,
        waitingOn: input.waitingOn,
        preserveSchedule: input.keepTime,
        recheckAt: input.recheckAt,
        compactFirstDone: input.compacted,
      });
      const queued = rows.map(toThreadQueuedMessage);
      if (queued.length) delivery.changed(input.threadId, { queued });
      return queued;
    },
    take: ({ threadId, claims, unlessStopped }) =>
      transact(db, (tx) => {
        if (unlessStopped && isThreadQueueAutoSendPaused(tx, threadId))
          return "stopped";
        return deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: claims,
        })
          ? "taken"
          : "lost";
      }),

    update: (input) => update(ctx, input),
    hold(message) {
      const { kind } = holdQueuedThreadMessageForEdit(db, {
        ...message,
        heldUntil: Date.now() + EDIT_LEASE_MS,
      });
      return kind === "held" ? { kind, leaseMs: EDIT_LEASE_MS } : { kind };
    },
    release({ id, threadId }) {
      if (releaseQueuedThreadMessageEditHold(db, { id, threadId }))
        delivery.wake({ kind: "edit-released", queuedMessageId: id, threadId });
    },
    move: ({ id, threadId, after, before, groupUpTo }) =>
      changeOf(
        reorderQueuedThreadMessage({
          db,
          notifier,
          threadId,
          queuedMessageId: id,
          previousQueuedMessageId: after,
          nextQueuedMessageId: before,
          groupBoundaryQueuedMessageId: groupUpTo,
        }),
      ),
    group: ({ threadId, upTo, expected }) =>
      changeOf(
        setQueuedThreadMessageGroupBoundary({
          db,
          notifier,
          threadId,
          expectedGroupedPrefixQueuedMessageIds: expected,
          groupBoundaryQueuedMessageId: upTo,
        }),
      ),
    remove({ id, threadId }) {
      const row = getQueuedThreadMessage(db, id);
      if (row?.threadId !== threadId) return false;
      if (!deleteQueuedThreadMessage(db, notifier, id)) return false;
      delivery.changed(threadId, { cancelled: [toThreadQueuedMessage(row)] });
      return true;
    },
    async sendNow(input) {
      const result = await sendMessageNow(ctx, input);
      if (result.kind === "waiting") return result;
      if (result.kind !== "done") return { kind: result.kind };
      const message = service.get(input.id);
      return message ? { kind: "queued", message } : { kind: "sent" };
    },

    hasRetryOf: ({ threadId, turnRequestId }) =>
      hasQueuedRetryOfTurnRequest(db, {
        threadId,
        retryOfTurnRequestId: turnRequestId,
      }),
    hasRetry: (threadId) => hasLiveQueuedRetry(db, threadId),
    moveRetry: (input) => moveRetry(ctx, input),
    childEnded: (input) => tellChildEnded(ctx, input),
    childBlocked: describeBlockedChild,
    childMoved: (input) => tellChildMoved(ctx, input),
    endWait: (threadId, wait) => void endWait(ctx, threadId, wait),
    run: (wake) => runWake(ctx, wake),
  };

  return {
    service,
    turnRequested({ threadId, retryOf }: TurnRequested) {
      if (
        supersedeQueuedRetriesInTransaction(db, {
          threadId,
          retryOfTurnRequestId: retryOf,
        }) > 0
      )
        delivery.changed(threadId);
    },
    rewound({ threadId, from, to }: ThreadRewound) {
      const removed = deleteQueuedRetriesForThreadEventSuffixInTransaction(db, {
        cutoffSequence: from,
        oldMaxSequence: to,
        threadId,
      });
      if (removed.length)
        delivery.changed(threadId, {
          cancelled: removed.map(toThreadQueuedMessage),
        });
    },
    catchUp: () => catchUp(ctx),
    showAll: () => showAll(ctx),
  };
}
