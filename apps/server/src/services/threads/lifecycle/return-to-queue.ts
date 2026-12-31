import {
  createQueuedThreadMessageInTransaction,
  moveQueuedThreadMessageToFrontInTransaction,
  type DbNotifier,
  type DbTransaction,
  type ThreadTurnRequestMessage,
} from "@bb/db";
import type { ThreadQueuedMessage } from "@bb/domain";
import { toThreadQueuedMessage } from "../thread-queued-messages.js";

export function returnMessagesToQueueInTransaction(
  deps: { db: DbTransaction; hub: DbNotifier },
  args: { messages: readonly ThreadTurnRequestMessage[]; threadId: string },
): ThreadQueuedMessage[] {
  const queued = [...args.messages].reverse().map((message) =>
    toThreadQueuedMessage(
      moveQueuedThreadMessageToFrontInTransaction(
        deps.db,
        createQueuedThreadMessageInTransaction(deps.db, {
          ...message,
          sendAt: null,
          threadId: args.threadId,
          waitingOn: {
            kind:
              message.deliveryMode === "queue"
                ? "thread-busy"
                : "turn-starting",
          },
        }),
      ),
    ),
  );
  deps.hub.notifyThread(args.threadId, ["queue-changed"]);
  return queued.reverse();
}
