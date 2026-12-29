import type { QueueContext } from "./context.js";
import {
  listQueuedThreadMessageWaits,
  releaseStaleQueuedMessageClaims,
  settleQueuedRetriesMissedInTransaction,
  transact,
} from "./store.js";

export function catchUp({ db, delivery, notifier }: QueueContext): void {
  releaseStaleQueuedMessageClaims(db, notifier, {
    claimedBefore: Number.MAX_SAFE_INTEGER,
    protectedClaimTokens: [],
  });
  transact(db, settleQueuedRetriesMissedInTransaction);

  const waits = listQueuedThreadMessageWaits(db);
  for (const { threadId, kind, status } of waits) {
    const over = kind !== null && delivery.isOver(threadId, kind);
    if (!over) continue;
    if (kind === "interaction")
      delivery.wake({ kind: "interaction-settled", threadId });
    else if (kind === "turn-starting" && status === "active")
      delivery.wake({ kind: "turn-started", threadId });
    else if (kind === "provisioning")
      delivery.wake({ kind: "workspace-ready", threadId });
  }
  if (
    waits.some(
      ({ threadId, kind }) =>
        kind === "app-update" && delivery.isOver(threadId, kind),
    )
  )
    delivery.wake({ kind: "app-update-released" });
  showAll({ db, delivery });
}

export function showAll({
  db,
  delivery,
}: Pick<QueueContext, "db" | "delivery">): void {
  for (const threadId of new Set(
    listQueuedThreadMessageWaits(db).map((row) => row.threadId),
  ))
    delivery.changed(threadId);
}
