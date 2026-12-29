import { getThread } from "@bb/db";
import type { Thread, ThreadQueuedMessage } from "@bb/domain";
import type { ClaimedMessage } from "@get-bb/plugin/bb-only";
import type { AppDeps } from "../../types.js";
import {
  recordQueuedMessageWait,
  type QueuedDispatchMessage,
} from "./queue-waits.js";
import { getActiveTurnId } from "./thread-events.js";

type TurnStartingDeps = Pick<AppDeps, "db" | "logger">;

export type QueueInputForStartingTurnResult =
  | { kind: "dispatched"; messageSequence: null }
  | { kind: "queued"; entry: ThreadQueuedMessage }
  | { kind: "retry"; thread: Thread | null };

export function queueInputForStartingTurn(
  deps: TurnStartingDeps,
  args: {
    claimed: readonly ClaimedMessage[] | null;
    input: QueuedDispatchMessage;
    preserveSchedule: boolean;
    threadId: string;
  },
): QueueInputForStartingTurnResult {
  if (args.input.input.length === 0)
    return { kind: "dispatched", messageSequence: null };
  const outcome: QueueInputForStartingTurnResult = deps.db.transaction(
    (tx) => {
      const thread = getThread(tx, args.threadId);
      if (
        !thread ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.status !== "active"
      ) {
        return { kind: "retry", thread };
      }
      if (getActiveTurnId({ db: tx }, args.threadId) !== null) {
        return { kind: "retry", thread };
      }
      const entry = recordQueuedMessageWait(
        { db: tx },
        {
          thread,
          message: args.input,
          placement: "back",
          waitingOn: { kind: "turn-starting" },
          sendAt: null,
          recheckAt: null,
          claimed: args.claimed,
          preserveSchedule: args.preserveSchedule,
        },
      );
      return entry === null
        ? { kind: "dispatched", messageSequence: null }
        : { kind: "queued", entry };
    },
    { behavior: "immediate" },
  );
  if (outcome.kind === "queued") {
    deps.logger.info(
      { queuedMessageId: outcome.entry.id, threadId: args.threadId },
      "Queued input until the current turn starts",
    );
  }
  return outcome;
}
