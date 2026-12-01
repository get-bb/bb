import { placeholder, sql } from "drizzle-orm";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import { threadPruningWork } from "../schema.js";
import type { ThreadPruningPolicy } from "./thread-pruning.js";

export const THREAD_PRUNING_PENDING_POLICY = "pending";

function pendingWorkQuery(db: DbQueryConnection) {
  return db
    .insert(threadPruningWork)
    .values({
      policy: THREAD_PRUNING_PENDING_POLICY,
      threadId: placeholder("threadId"),
    })
    .onConflictDoNothing()
    .prepare();
}

function policyWorkQuery(db: DbQueryConnection) {
  return db
    .insert(threadPruningWork)
    .values({ policy: placeholder("policy"), threadId: placeholder("threadId") })
    .onConflictDoUpdate({
      target: [threadPruningWork.policy, threadPruningWork.threadId],
      set: { revision: sql`${threadPruningWork.revision} + 1` },
    })
    .prepare();
}

export function markThreadPruningWork(
  db: DbQueryConnection,
  threadIds: Iterable<string>,
): void {
  for (const threadId of new Set(threadIds)) {
    prepareCachedQuery(db, pendingWorkQuery).run({ threadId });
  }
}

export function markThreadPruningPolicyWork(
  db: DbQueryConnection,
  threadIds: Iterable<string>,
  policy: ThreadPruningPolicy,
): void {
  for (const threadId of new Set(threadIds)) {
    prepareCachedQuery(db, policyWorkQuery).run({ policy, threadId });
  }
}
