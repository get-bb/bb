import { getThread, type DbQueryConnection } from "@bb/db";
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
import type { ClaimedMessage } from "@get-bb/plugin/bb-only";
import { ApiError } from "../../errors.js";
import { emitPluginMessageDispatched } from "../plugins/plugin-thread-events.js";
import { queueOf, requireQueue } from "./message-queue.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import { ensureThreadQueueIsWritable } from "./thread-send.js";

export const QUEUED_MESSAGE_CLAIM_LOST_CODE = "queued_message_claim_lost";
export const QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE =
  "queued_message_auto_send_paused";

function claimLostError(): ApiError {
  return new ApiError(
    409,
    QUEUED_MESSAGE_CLAIM_LOST_CODE,
    "Queued message claim expired before it could be sent",
  );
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
  executionInputSources: ClaimedMessage["executionSources"];
  compactFirst: boolean;
}

export interface RecordQueuedMessageWaitArgs {
  thread: Thread;
  message: QueuedDispatchMessage;
  placement: "back" | "front";
  waitingOn: QueuedMessageWaitingOn;
  /**
   * The sender's time, while it is still ahead, for a message that is not in
   * the queue yet. A message that goes back keeps its own time.
   */
  sendAt: number | null;
  recheckAt: number | null;
  /** The messages that go back. Null for one that is not in the queue yet. */
  claimed: readonly ClaimedMessage[] | null;
  /** Whether messages that go back keep a time that is still ahead. */
  preserveSchedule: boolean;
}

/**
 * Puts a message that cannot go now in the queue, or back in it. Returns null
 * when a message that should go back is no longer there.
 */
export function recordQueuedMessageWait(
  deps: { db: DbQueryConnection },
  args: RecordQueuedMessageWaitArgs,
): ThreadQueuedMessage | null {
  const { claimed, message, thread } = args;
  if (claimed !== null && claimed.length > 0) {
    const queue = queueOf(deps.db);
    if (queue === undefined) throw claimLostError();
    const [lead] = queue.putBack({
      claims: claimed,
      threadId: thread.id,
      waitingOn: args.waitingOn,
      keepTime: args.preserveSchedule,
      recheckAt: args.recheckAt,
      compacted: !message.compactFirst,
    });
    return lead ?? null;
  }
  const queue = requireQueue(deps.db);
  return deps.db.transaction(
    (tx) => {
      const currentThread = getThread(tx, thread.id);
      if (!currentThread) {
        throw new ApiError(404, "thread_not_found", "Thread not found");
      }
      ensureThreadQueueIsWritable(currentThread);
      assertThreadHostAcceptsWork(tx, thread);
      return queue.add({
        threadId: thread.id,
        content: message.input,
        senderThreadId: message.senderThreadId,
        senderUserId: message.senderUserId,
        origin: message.origin,
        originPluginId: message.originPluginId,
        requestedBy: message.requestedBy,
        execution: {
          model: message.execution.model,
          reasoningLevel: message.execution.reasoningLevel,
          permissionMode: message.execution.permissionMode,
          serviceTier: message.execution.serviceTier,
        },
        executionSources: message.executionInputSources,
        payload: message.payload,
        systemNotice: message.systemNotice,
        deliveryMode: message.deliveryMode,
        compactFirst: message.compactFirst,
        waitingOn: args.waitingOn,
        sendAt: args.sendAt,
        recheckAt: args.recheckAt,
        first: args.placement === "front",
      });
    },
    { behavior: "immediate" },
  );
}

/**
 * Takes the messages out of the queue in the same transaction that appends the
 * turn request, so each is sent exactly once: whoever loses the claim finds
 * nothing to take.
 */
export function takeQueuedMessages(
  db: DbQueryConnection,
  args: {
    claimed: readonly ClaimedMessage[];
    threadId: string;
    respectManualStopPause: boolean;
  },
): void {
  const taken = queueOf(db)?.take({
    claims: args.claimed,
    threadId: args.threadId,
    unlessStopped: args.respectManualStopPause,
  });
  if (taken === "taken") return;
  if (taken === "stopped") {
    throw new ApiError(
      409,
      QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE,
      "Queued message auto-send was paused by a manual stop",
    );
  }
  throw claimLostError();
}

/** Called after the messages left the queue, so a plugin sees them gone. */
export function tellQueuedMessagesDispatched(
  claimed: readonly ClaimedMessage[],
): void {
  for (const { message } of claimed) emitPluginMessageDispatched(message);
}
