import {
  clearQueuedThreadMessageWaitingOn,
  createQueuedThreadMessageInTransaction,
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  deleteCoalescedQueuedThreadMessageInTransaction,
  getPendingCoalescedQueuedThreadMessage,
  getQueuedThreadMessage,
  getThread,
  moveQueuedThreadMessageToFrontInTransaction,
  requeueClaimedQueuedThreadMessageWithContentInTransaction,
  requeueClaimedQueuedThreadMessages,
  type ClaimedQueuedThreadMessageRow,
  type DbConnection,
  type DbNotifier,
  type DbQueryConnection,
  type QueuedThreadMessageRow,
} from "@bb/db";
import type {
  PromptInput,
  QueuedMessageDeliveryMode,
  QueuedMessagePayload,
  QueuedMessageSystemNotice,
  QueuedMessageWaitingOn,
  ResolvedThreadExecutionOptions,
  StartedOnBehalfOf,
  Thread,
  ThreadCreateOrigin,
  ThreadQueuedMessage,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import {
  emitPluginMessageCancelled,
  emitPluginMessageDispatched,
  emitPluginMessageQueued,
} from "../plugins/plugin-thread-events.js";
import {
  isMergeableCoalescedNoticeKey,
  mergeReturnedCoalescedNotice,
} from "./coalesced-notice-merge.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import { ensureThreadQueueIsWritable } from "./thread-send.js";

type QueueWaitDeps = { db: DbQueryConnection; hub: DbNotifier };

export const QUEUED_MESSAGE_CLAIM_LOST_CODE = "queued_message_claim_lost";
export const QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE =
  "queued_message_auto_send_paused";

export function createQueuedMessageClaimLostError(): ApiError {
  return new ApiError(
    409,
    QUEUED_MESSAGE_CLAIM_LOST_CODE,
    "Queued message claim expired before it could be sent",
  );
}

export function createQueuedMessageAutoSendPausedError(): ApiError {
  return new ApiError(
    409,
    QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE,
    "Queued message auto-send was paused by a manual stop",
  );
}

/**
 * A settling row, for the plugin event its transition raises.
 *
 * A wait is narrated by the queue rows above the composer, which read the
 * row's own columns — so a settle has nothing to write down, only somebody to
 * tell.
 */
export interface SettleQueueRowArgs {
  rows: readonly QueuedThreadMessageRow[];
}

/** The message a queued row will carry, as the queueing site supplies it. */
export interface QueuedDispatchMessage {
  input: PromptInput[];
  execution: ResolvedThreadExecutionOptions;
  senderThreadId: string | null;
  /**
   * The provenance of the dispatch being queued, written onto the row so the
   * drain re-decides on what the first attempt saw rather than on null.
   */
  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  senderUserId: string | null;
  requestedBy: StartedOnBehalfOf | null;
  payload: QueuedMessagePayload;
  /** Non-null only when core is queueing one of its own system notices. */
  systemNotice: QueuedMessageSystemNotice | null;
  deliveryMode: QueuedMessageDeliveryMode;
  executionInputSources: QueuedThreadMessageRow["executionInputSources"];
  compactFirst: boolean;
}

export interface RecordQueuedMessageWaitArgs {
  thread: Thread;
  message: QueuedDispatchMessage;
  placement: "back" | "front";
  waitingOn: QueuedMessageWaitingOn;
  /**
   * The sender's time, while it is still ahead, for the row this call CREATES
   * (`claimed` is null). Only the sender's time lives here, so whatever the
   * row waits on, it never dispatches before it. Ignored on a re-queue: each
   * claimed row keeps its own time (see `preserveSchedule`), because the rows
   * of a group can carry different times and one shared value would overwrite
   * them.
   */
  sendAt: number | null;
  recheckAt: number | null;
  /**
   * Rows already claimed from the queue that this call is RETURNING rather
   * than creating. Present on every drain re-attempt; absent when an inline
   * send is queued for the first time.
   */
  claimed: readonly ClaimedQueuedThreadMessageRow[] | null;
  /**
   * On a re-queue (`claimed` present), whether each claimed row keeps its own
   * time while that time is still ahead. False for an explicit Send now, which
   * clears it. Ignored when the row is created.
   */
  preserveSchedule: boolean;
}

/**
 * Records that a dispatch is waiting: the single place a queued row comes into
 * existence or has its wait rewritten.
 *
 * Creating and re-queueing are one function because they are one concept —
 * "this message is waiting, and here is why" — and because every caller reaches
 * it from the same place in {@link attemptDispatch}. The difference is only
 * whether a row already exists: a drain re-attempt hands back the rows it
 * claimed, an inline attempt has none yet.
 *
 * Returns the row the wait now sits on, or null when a re-queue lost its row
 * (deleted under the drain), which the caller treats as "nothing to do".
 */
export function recordQueuedMessageWait(
  deps: QueueWaitDeps,
  args: RecordQueuedMessageWaitArgs,
): ThreadQueuedMessage | null {
  const claimed = args.claimed ?? [];
  const leadClaim = claimed[0];
  let rows: QueuedThreadMessageRow[];

  if (leadClaim === undefined) {
    const queued = deps.db.transaction(
      (tx) => {
        const currentThread = getThread(tx, args.thread.id);
        if (!currentThread) {
          throw new ApiError(404, "thread_not_found", "Thread not found");
        }
        ensureThreadQueueIsWritable(currentThread);
        assertThreadHostAcceptsWork(tx, args.thread);
        const created = createQueuedThreadMessageInTransaction(tx, {
          threadId: args.thread.id,
          content: args.message.input,
          senderThreadId: args.message.senderThreadId,
          senderUserId: args.message.senderUserId,
          origin: args.message.origin,
          originPluginId: args.message.originPluginId,
          requestedBy: args.message.requestedBy,
          model: args.message.execution.model,
          reasoningLevel: args.message.execution.reasoningLevel,
          permissionMode: args.message.execution.permissionMode,
          serviceTier: args.message.execution.serviceTier,
          waitingOn: args.waitingOn,
          sendAt: args.sendAt,
          ...(args.recheckAt === null ? {} : { recheckAt: args.recheckAt }),
          payload: args.message.payload,
          systemNotice: args.message.systemNotice,
          deliveryMode: args.message.deliveryMode,
          executionInputSources: args.message.executionInputSources,
          compactFirst: args.message.compactFirst,
        });
        return args.placement === "front"
          ? moveQueuedThreadMessageToFrontInTransaction(tx, created)
          : created;
      },
      { behavior: "immediate" },
    );
    rows = [queued];
  } else {
    if (
      claimed.length === 1 &&
      leadClaim.coalesceKey !== null &&
      isMergeableCoalescedNoticeKey(leadClaim.coalesceKey) &&
      leadClaim.coalesceState !== null
    ) {
      const mergeResult = deps.db.transaction(
        (tx) => {
          const current = getQueuedThreadMessage(tx, leadClaim.id);
          if (
            !current ||
            current.threadId !== args.thread.id ||
            current.claimToken !== leadClaim.claimToken
          ) {
            return { kind: "not-merged" as const };
          }
          const existing = getPendingCoalescedQueuedThreadMessage(tx, {
            coalesceKey: leadClaim.coalesceKey!,
            threadId: args.thread.id,
          });
          if (
            existing === null ||
            existing.id === leadClaim.id ||
            existing.coalesceState === null
          ) {
            return { kind: "not-merged" as const };
          }
          const merged = mergeReturnedCoalescedNotice({
            coalesceKey: leadClaim.coalesceKey!,
            existingStoredState: existing.coalesceState,
            returnedStoredState: leadClaim.coalesceState!,
          });
          if (merged === null) {
            return { kind: "not-merged" as const };
          }
          if (merged.kind === "withdrawn") {
            const deletedExisting =
              deleteCoalescedQueuedThreadMessageInTransaction(tx, existing);
            if (deletedExisting === null) {
              throw new Error(
                `Failed to delete coalesced queued message ${existing.id} while withdrawing claimed row ${leadClaim.id}`,
              );
            }
            const consumed = deleteClaimedQueuedThreadMessageBatchInTransaction(
              tx,
              { queuedMessages: [leadClaim] },
            );
            if (!consumed) {
              throw new Error(
                `Failed to delete claimed coalesced message ${leadClaim.id} while withdrawing with ${existing.id}`,
              );
            }
            return {
              kind: "withdrawn" as const,
              cancelled: [deletedExisting, current],
            };
          }
          const deletedExisting =
            deleteCoalescedQueuedThreadMessageInTransaction(tx, existing);
          if (deletedExisting === null) {
            return { kind: "not-merged" as const };
          }
          const requeued =
            requeueClaimedQueuedThreadMessageWithContentInTransaction(tx, {
              claim: { id: leadClaim.id, claimToken: leadClaim.claimToken },
              coalesceState: merged.notice.coalesceState,
              compactFirstDone: !args.message.compactFirst,
              content: merged.notice.content,
              preserveSchedule: args.preserveSchedule,
              recheckAt: args.recheckAt,
              systemNotice: merged.notice.systemNotice,
              threadId: args.thread.id,
              waitingOn: args.waitingOn,
            });
          if (requeued === null) {
            throw new Error(
              `Failed to requeue claimed coalesced message ${leadClaim.id} after deleting ${existing.id}`,
            );
          }
          return {
            kind: "merged" as const,
            cancelled: deletedExisting,
            row: requeued,
          };
        },
        { behavior: "immediate" },
      );
      if (mergeResult.kind === "withdrawn") {
        for (const cancelled of mergeResult.cancelled) {
          emitPluginMessageCancelled(toThreadQueuedMessage(cancelled));
        }
        deps.hub.notifyThread(args.thread.id, ["queue-changed"]);
        return null;
      }
      if (mergeResult.kind === "merged") {
        emitPluginMessageCancelled(
          toThreadQueuedMessage(mergeResult.cancelled),
        );
        const survivor = toThreadQueuedMessage(mergeResult.row);
        emitPluginMessageQueued(survivor);
        deps.hub.notifyThread(args.thread.id, ["queue-changed"]);
        return survivor;
      }
    }
    rows = requeueClaimedQueuedThreadMessages(deps.db, deps.hub, {
      claims: claimed.map((claim) => ({
        id: claim.id,
        claimToken: claim.claimToken,
      })),
      threadId: args.thread.id,
      waitingOn: args.waitingOn,
      preserveSchedule: args.preserveSchedule,
      recheckAt: args.recheckAt,
      compactFirstDone: !args.message.compactFirst,
    });
  }

  const entries = rows.map(toThreadQueuedMessage);
  const entry = entries[0];
  if (entry === undefined) {
    // The claim no longer holds: the row was deleted under the drain, or a
    // stale-claim sweep reclaimed it. Either way there is no row left to queue.
    return null;
  }
  for (const queued of entries) emitPluginMessageQueued(queued);
  deps.hub.notifyThread(args.thread.id, ["queue-changed"]);
  return entry;
}

/**
 * Records that a queued row's waits all cleared and it dispatched. Called
 * AFTER the row is consumed, so a plugin listening on `message.dispatched` sees
 * the row leave the queue rather than a row that is about to.
 */
export function settleQueueRowDispatched(args: SettleQueueRowArgs): void {
  for (const row of args.rows) {
    emitPluginMessageDispatched(toThreadQueuedMessage(row));
  }
}

/**
 * Drops a row's wait so the next drain re-attempts it. The row stays exactly
 * where it is in the queue; only its eligibility changes.
 */
export function clearQueuedMessageWait(
  deps: { db: DbConnection; hub: DbNotifier },
  args: { queuedMessageId: string; threadId: string },
): QueuedThreadMessageRow | null {
  return clearQueuedThreadMessageWaitingOn(deps.db, deps.hub, {
    id: args.queuedMessageId,
    threadId: args.threadId,
  });
}
