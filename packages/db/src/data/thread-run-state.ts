import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  placeholder,
  sql,
} from "drizzle-orm";
import type {
  HeldTurnCompletionStatus,
  ThreadFailureKind,
  SystemThreadInterruptedReason,
  ThreadStatus,
  ThreadTurnRequestKind,
  ThreadTurnRequestPhase,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import { prepareCachedQuery } from "../connection.js";
import type { ThreadTurnRequestMessage } from "../thread-turn-request-message.js";
import {
  environments,
  threadRunStates,
  threadTurnRequests,
  threads,
} from "../schema.js";

export interface ThreadTurnRequestState {
  hostId: string;
  kind: ThreadTurnRequestKind;
  messages: ThreadTurnRequestMessage[] | null;
  phase: ThreadTurnRequestPhase;
  requestId: string;
  sentAt: number;
  syncTitle: boolean;
}

export interface HeldTurnCompletion {
  status: HeldTurnCompletionStatus;
  turnId: string;
}

export interface ThreadStopState {
  ackedAt: number | null;
  reason: SystemThreadInterruptedReason;
  requestedAt: number;
  sentAt: number | null;
}

export interface StoredThreadRunState {
  heldCompletion: HeldTurnCompletion | null;
  requests: ThreadTurnRequestState[];
  stop: ThreadStopState | null;
}

type ThreadRow = typeof threads.$inferSelect;

const prepareThreadTurnRequests = (db: DbQueryConnection) =>
  db
    .select({
      hostId: threadTurnRequests.hostId,
      kind: threadTurnRequests.kind,
      messages: threadTurnRequests.messages,
      phase: threadTurnRequests.phase,
      requestId: threadTurnRequests.requestId,
      sentAt: threadTurnRequests.sentAt,
      syncTitle: threadTurnRequests.syncTitle,
    })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.threadId, placeholder("threadId")))
    .orderBy(asc(threadTurnRequests.sentAt), asc(threadTurnRequests.requestId))
    .prepare();

const prepareThreadRunState = (db: DbQueryConnection) =>
  db
    .select()
    .from(threadRunStates)
    .where(eq(threadRunStates.threadId, placeholder("threadId")))
    .prepare();

export function readThreadRunState(
  db: DbQueryConnection,
  threadId: string,
): StoredThreadRunState {
  const requests = prepareCachedQuery(db, prepareThreadTurnRequests).all({
    threadId,
  });
  const run =
    prepareCachedQuery(db, prepareThreadRunState).get({ threadId }) ?? null;
  return {
    heldCompletion:
      run?.heldTurnId != null && run.heldTurnStatus != null
        ? { status: run.heldTurnStatus, turnId: run.heldTurnId }
        : null,
    requests,
    stop:
      run?.stopReason != null && run.stopRequestedAt != null
        ? {
            ackedAt: run.stopAckedAt,
            reason: run.stopReason,
            requestedAt: run.stopRequestedAt,
            sentAt: run.stopSentAt,
          }
        : null,
  };
}

interface WriteThreadLifecycleStateArgs {
  failureKind: ThreadFailureKind | null;
  next: StoredThreadRunState & { status: ThreadStatus };
  previous: StoredThreadRunState;
  thread: ThreadRow;
}

export type WriteThreadLifecycleStateResult =
  | { kind: "conflict" }
  | { kind: "written"; statusChanged: boolean; thread: ThreadRow };

function statusChangeNeedsAttention(args: {
  from: ThreadStatus;
  parentThreadId: string | null;
  to: ThreadStatus;
}): boolean {
  if (args.from === "active" && args.to === "idle") {
    return args.parentThreadId === null;
  }
  if (args.to !== "error") {
    return false;
  }
  return args.from === "active" || args.from === "starting";
}

function sameRequests(
  a: readonly ThreadTurnRequestState[],
  b: readonly ThreadTurnRequestState[],
): boolean {
  return (
    a.length === b.length &&
    a.every((request, index) => {
      const other = b[index]!;
      return (
        request.requestId === other.requestId &&
        request.phase === other.phase &&
        request.kind === other.kind &&
        request.syncTitle === other.syncTitle
      );
    })
  );
}

function sameRunRow(a: StoredThreadRunState, b: StoredThreadRunState): boolean {
  return (
    a.heldCompletion?.turnId === b.heldCompletion?.turnId &&
    a.heldCompletion?.status === b.heldCompletion?.status &&
    a.stop?.reason === b.stop?.reason &&
    a.stop?.requestedAt === b.stop?.requestedAt &&
    a.stop?.sentAt === b.stop?.sentAt &&
    a.stop?.ackedAt === b.stop?.ackedAt
  );
}

const prepareDeleteThreadTurnRequests = (db: DbQueryConnection) =>
  db
    .delete(threadTurnRequests)
    .where(eq(threadTurnRequests.threadId, placeholder("threadId")))
    .prepare();

const prepareDeleteThreadRunState = (db: DbQueryConnection) =>
  db
    .delete(threadRunStates)
    .where(eq(threadRunStates.threadId, placeholder("threadId")))
    .prepare();

export function writeThreadLifecycleStateInTransaction(
  tx: DbTransaction,
  args: WriteThreadLifecycleStateArgs,
): WriteThreadLifecycleStateResult {
  const now = Date.now();
  const current = args.thread;
  const threadId = current.id;
  let thread: ThreadRow = current;
  const statusChanged = args.next.status !== current.status;
  if (statusChanged) {
    const set: Partial<typeof threads.$inferInsert> = {
      status: args.next.status,
      statusChangedAt: now,
      failureKind: args.failureKind,
      updatedAt: now,
    };
    if (args.next.status === "idle" && current.environmentId !== null) {
      set.startupContext = null;
    }
    if (
      statusChangeNeedsAttention({
        from: current.status,
        parentThreadId: current.parentThreadId,
        to: args.next.status,
      })
    ) {
      set.latestAttentionAt = now;
    }
    const updated = tx
      .update(threads)
      .set(set)
      .where(
        and(eq(threads.id, threadId), eq(threads.status, current.status)),
      )
      .returning()
      .get();
    if (!updated) {
      return { kind: "conflict" };
    }
    thread = updated;
  }
  if (!sameRequests(args.previous.requests, args.next.requests)) {
    prepareCachedQuery(tx, prepareDeleteThreadTurnRequests).run({
      threadId,
    });
    if (args.next.requests.length > 0) {
      tx.insert(threadTurnRequests)
        .values(
          args.next.requests.map((request) => ({
            ...request,
            threadId,
          })),
        )
        .run();
    }
  }
  if (!sameRunRow(args.previous, args.next)) {
    if (args.next.heldCompletion === null && args.next.stop === null) {
      prepareCachedQuery(tx, prepareDeleteThreadRunState).run({
        threadId,
      });
    } else {
      const values = {
        heldTurnId: args.next.heldCompletion?.turnId ?? null,
        heldTurnStatus: args.next.heldCompletion?.status ?? null,
        stopReason: args.next.stop?.reason ?? null,
        stopRequestedAt: args.next.stop?.requestedAt ?? null,
        stopSentAt: args.next.stop?.sentAt ?? null,
        stopAckedAt: args.next.stop?.ackedAt ?? null,
        updatedAt: now,
      };
      tx.insert(threadRunStates)
        .values({ threadId, ...values })
        .onConflictDoUpdate({ target: threadRunStates.threadId, set: values })
        .run();
    }
  }
  return { kind: "written", statusChanged, thread };
}

const prepareThreadStartTurnRequest = (db: DbQueryConnection) =>
  db
    .select({ requestId: threadTurnRequests.requestId })
    .from(threadTurnRequests)
    .where(
      and(
        eq(threadTurnRequests.threadId, placeholder("threadId")),
        eq(threadTurnRequests.kind, "thread-start"),
      ),
    )
    .limit(1)
    .prepare();

export function hasThreadStartTurnRequest(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    prepareCachedQuery(db, prepareThreadStartTurnRequest).get({ threadId }) !==
    undefined
  );
}

const preparePendingCoalescedTurnRequest = (db: DbQueryConnection) =>
  db
    .select({ requestId: threadTurnRequests.requestId })
    .from(threadTurnRequests)
    .where(
      and(
        eq(threadTurnRequests.threadId, placeholder("threadId")),
        eq(threadTurnRequests.kind, "steer"),
        inArray(threadTurnRequests.phase, ["sent", "unread"]),
        isNotNull(threadTurnRequests.messages),
        sql`EXISTS (SELECT 1 FROM json_each(${threadTurnRequests.messages}) AS msg WHERE json_extract(msg.value, '$.coalesce.key') = ${placeholder("coalesceKey")})`,
      ),
    )
    .limit(1)
    .prepare();

export function hasPendingCoalescedTurnRequest(
  db: DbQueryConnection,
  args: { coalesceKey: string; threadId: string },
): boolean {
  return (
    prepareCachedQuery(db, preparePendingCoalescedTurnRequest).get({
      coalesceKey: args.coalesceKey,
      threadId: args.threadId,
    }) !== undefined
  );
}

export function listThreadIdsAwaitingTurnRequestAnswers(
  db: DbQueryConnection,
): string[] {
  const awaiting = db
    .selectDistinct({ threadId: threadTurnRequests.threadId })
    .from(threadTurnRequests)
    .where(inArray(threadTurnRequests.phase, ["sent", "accepted"]))
    .all()
    .map((row) => row.threadId);
  const held = db
    .select({ threadId: threadRunStates.threadId })
    .from(threadRunStates)
    .where(
      or(
        isNotNull(threadRunStates.heldTurnId),
        isNotNull(threadRunStates.stopSentAt),
      ),
    )
    .all()
    .map((row) => row.threadId);
  return [...new Set([...awaiting, ...held])];
}

export function listThreadIdsWithOwedStopForHost(
  db: DbQueryConnection,
  args: { hostId: string },
): string[] {
  return db
    .select({ threadId: threadRunStates.threadId })
    .from(threadRunStates)
    .innerJoin(threads, eq(threads.id, threadRunStates.threadId))
    .innerJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        isNotNull(threadRunStates.stopRequestedAt),
        isNull(threadRunStates.stopAckedAt),
        eq(environments.hostId, args.hostId),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export function listThreadIdsWithTurnRequestsForHost(
  db: DbQueryConnection,
  args: { hostId: string },
): string[] {
  return db
    .selectDistinct({ threadId: threadTurnRequests.threadId })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.hostId, args.hostId))
    .all()
    .map((row) => row.threadId);
}

export function listThreadIdsWithOverdueUnreadSteers(
  db: DbQueryConnection,
  args: { before: number },
): string[] {
  return db
    .selectDistinct({ threadId: threadTurnRequests.threadId })
    .from(threadTurnRequests)
    .innerJoin(threads, eq(threads.id, threadTurnRequests.threadId))
    .where(
      and(
        eq(threadTurnRequests.phase, "unread"),
        lt(threadTurnRequests.sentAt, args.before),
        inArray(threads.status, ["idle", "error"]),
        lt(threads.statusChangedAt, args.before),
      ),
    )
    .all()
    .map((row) => row.threadId);
}
