import { and, asc, eq, ne, placeholder, sql } from "drizzle-orm";
import type {
  EnvironmentStatus,
  ThreadEnvironmentLinkOrigin,
} from "@bb/domain";
import {
  prepareCachedQuery,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import { environments, threadEnvironmentLinks, threads } from "../schema.js";
import { threadHoldsEnvironment } from "./threads.js";

type Connection = DbConnection | DbTransaction;

export interface ThreadEnvironmentLinkRow {
  environmentId: string;
  origin: ThreadEnvironmentLinkOrigin;
  createdAt: number;
}

/**
 * Links a thread to an environment it works in. Many threads can link one
 * environment. Returns false when the link already exists, and leaves that
 * link's origin as it was.
 */
export function linkThreadEnvironment(
  db: Connection,
  args: {
    threadId: string;
    environmentId: string;
    origin: ThreadEnvironmentLinkOrigin;
  },
): boolean {
  return (
    db
      .insert(threadEnvironmentLinks)
      .values({ ...args, createdAt: Date.now() })
      .onConflictDoNothing()
      .run().changes > 0
  );
}

export function unlinkThreadEnvironment(
  db: Connection,
  args: { threadId: string; environmentId: string },
): boolean {
  return (
    db
      .delete(threadEnvironmentLinks)
      .where(
        and(
          eq(threadEnvironmentLinks.threadId, args.threadId),
          eq(threadEnvironmentLinks.environmentId, args.environmentId),
        ),
      )
      .run().changes > 0
  );
}

function byReadyThenNewest(
  left: { id: string; status: string; createdAt: number },
  right: { id: string; status: string; createdAt: number },
): number {
  return (
    Number(right.status === "ready") - Number(left.status === "ready") ||
    right.createdAt - left.createdAt ||
    (left.id < right.id ? 1 : -1)
  );
}

const linkedEnvironmentIsListed = and(
  ne(environments.status, "destroyed"),
  sql`${threads.environmentId} is not ${environments.id}`,
);

/**
 * The links of one thread, in the order of `workEnvironmentIds`: ready
 * environments before the rest, the newest first within each. A destroyed
 * environment and the environment the thread runs in are left out.
 */
export function listThreadEnvironmentLinks(
  db: Connection,
  threadId: string,
): ThreadEnvironmentLinkRow[] {
  return db
    .select({
      id: environments.id,
      status: environments.status,
      createdAt: environments.createdAt,
      origin: threadEnvironmentLinks.origin,
      linkedAt: threadEnvironmentLinks.createdAt,
    })
    .from(threadEnvironmentLinks)
    .innerJoin(threads, eq(threads.id, threadEnvironmentLinks.threadId))
    .innerJoin(
      environments,
      eq(environments.id, threadEnvironmentLinks.environmentId),
    )
    .where(
      and(eq(threadEnvironmentLinks.threadId, threadId), linkedEnvironmentIsListed),
    )
    .all()
    .sort(byReadyThenNewest)
    .map((row) => ({
      environmentId: row.id,
      origin: row.origin,
      createdAt: row.linkedAt,
    }));
}

const prepareListLinkedEnvironments = (db: DbQueryConnection) =>
  db
    .select({
      threadId: threadEnvironmentLinks.threadId,
      id: environments.id,
      status: environments.status,
      createdAt: environments.createdAt,
    })
    .from(threadEnvironmentLinks)
    .innerJoin(threads, eq(threads.id, threadEnvironmentLinks.threadId))
    .innerJoin(
      environments,
      eq(environments.id, threadEnvironmentLinks.environmentId),
    )
    .where(
      and(
        sql`${threadEnvironmentLinks.threadId} IN (SELECT value FROM json_each(${placeholder("threadIds")}))`,
        linkedEnvironmentIsListed,
      ),
    )
    .prepare();

/**
 * For each thread, the environments it links that are not destroyed, leaving
 * out the one it runs in: ready ones before the rest, the newest first within
 * each. A thread that links none is absent. One indexed read, whatever the
 * number of threads.
 */
export function listWorkEnvironmentIdsByThreadIds(
  db: DbQueryConnection,
  args: { threadIds: readonly string[] },
): Map<string, string[]> {
  if (args.threadIds.length === 0) return new Map();
  const rows = prepareCachedQuery(db, prepareListLinkedEnvironments).all({
    threadIds: JSON.stringify(args.threadIds),
  });
  rows.sort(byReadyThenNewest);
  const result = new Map<string, string[]>();
  for (const row of rows) {
    const ids = result.get(row.threadId);
    if (ids) ids.push(row.id);
    else result.set(row.threadId, [row.id]);
  }
  return result;
}

/**
 * Every thread that links the environment, whatever the state of either, so
 * that each can be told when the environment changes or is destroyed.
 */
export function listThreadIdsLinkedToEnvironment(
  db: Connection,
  environmentId: string,
): string[] {
  return db
    .select({ threadId: threadEnvironmentLinks.threadId })
    .from(threadEnvironmentLinks)
    .where(eq(threadEnvironmentLinks.environmentId, environmentId))
    .orderBy(asc(threadEnvironmentLinks.threadId))
    .all()
    .map((row) => row.threadId);
}

/**
 * Whether a thread that still holds environments (not archived or deleted, or
 * still running a turn) links this one. `exceptThreadId` leaves one thread out
 * of the count.
 */
export function environmentHasLiveThreadLink(
  db: Connection,
  args: { environmentId: string; exceptThreadId: string | null },
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threadEnvironmentLinks)
      .innerJoin(threads, eq(threads.id, threadEnvironmentLinks.threadId))
      .where(
        and(
          eq(threadEnvironmentLinks.environmentId, args.environmentId),
          args.exceptThreadId === null
            ? undefined
            : ne(threads.id, args.exceptThreadId),
          threadHoldsEnvironment,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

/** The environments a thread links that are not destroyed. */
export function listEnvironmentsLinkedToThread(
  db: Connection,
  threadId: string,
) {
  return db
    .select({ environment: environments })
    .from(threadEnvironmentLinks)
    .innerJoin(
      environments,
      eq(environments.id, threadEnvironmentLinks.environmentId),
    )
    .where(
      and(
        eq(threadEnvironmentLinks.threadId, threadId),
        ne(environments.status, "destroyed"),
      ),
    )
    .all()
    .map((row) => row.environment);
}

const prepareListLinkedEnvironmentStatuses = (db: DbQueryConnection) =>
  db
    .select({
      threadId: threadEnvironmentLinks.threadId,
      environmentId: environments.id,
      status: environments.status,
    })
    .from(threadEnvironmentLinks)
    .innerJoin(
      environments,
      eq(environments.id, threadEnvironmentLinks.environmentId),
    )
    .where(
      and(
        sql`${threadEnvironmentLinks.threadId} IN (SELECT value FROM json_each(${placeholder("threadIds")}))`,
        ne(environments.status, "destroyed"),
      ),
    )
    .prepare();

export function listLinkedEnvironmentStatusesByThreadIds(
  db: DbQueryConnection,
  args: { threadIds: readonly string[] },
): Map<string, Array<{ environmentId: string; status: EnvironmentStatus }>> {
  if (args.threadIds.length === 0) return new Map();
  const rows = prepareCachedQuery(
    db,
    prepareListLinkedEnvironmentStatuses,
  ).all({
    threadIds: JSON.stringify(args.threadIds),
  });
  const result = new Map<
    string,
    Array<{ environmentId: string; status: EnvironmentStatus }>
  >();
  for (const row of rows) {
    const entry = { environmentId: row.environmentId, status: row.status };
    const list = result.get(row.threadId);
    if (list) list.push(entry);
    else result.set(row.threadId, [entry]);
  }
  return result;
}
