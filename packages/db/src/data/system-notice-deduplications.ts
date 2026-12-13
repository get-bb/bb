import type { DbTransaction } from "../connection.js";
import { systemNoticeDeduplications } from "../schema.js";

export function claimSystemNoticeDeduplicationInTransaction(
  tx: DbTransaction,
  args: { threadId: string; key: string },
): boolean {
  return tx.insert(systemNoticeDeduplications)
    .values({ ...args, createdAt: Date.now() })
    .onConflictDoNothing()
    .run().changes === 1;
}
