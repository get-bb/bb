import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import type {
  TerminalSessionCloseReason,
  TerminalSessionStatus,
} from "@bb/domain";
import type { DbConnection, DbTransaction } from "../connection.js";
import { createTerminalSessionId } from "../ids.js";
import { terminalSessions } from "../schema.js";

type TerminalSessionConnection = DbConnection | DbTransaction;

export type TerminalSessionRow = typeof terminalSessions.$inferSelect;

export interface CreateTerminalSessionInput {
  cols: number;
  daemonSessionId: string | null;
  environmentId: string | null;
  hostId: string;
  id?: string;
  initialCwd: string;
  now?: number;
  rows: number;
  status: TerminalSessionStatus;
  threadId: string | null;
  title: string;
}

interface TerminalStatusScope {
  statuses?: readonly TerminalSessionStatus[];
}

export type TerminalSessionScope = TerminalStatusScope &
  (
    | { kind: "all" }
    | { daemonSessionId: string; kind: "daemon"; terminalId?: string }
    | { environmentId: string; kind: "environment" }
    | { hostId: string; kind: "host" }
    | { hostId: string; kind: "host-unconfirmed-close" }
    | { cwd: string | null; hostId: string; kind: "host-path" }
    | { kind: "terminal"; terminalId: string }
    | { kind: "thread"; threadId: string }
    | { environmentId: string; kind: "threadless-environment" }
  );

export type TerminalSessionSingleScope = TerminalStatusScope &
  (
    | { daemonSessionId: string; kind: "daemon"; terminalId: string }
    | { kind: "terminal"; terminalId: string }
  );

export type TerminalSessionMutation =
  | { kind: "disconnect"; retainDaemonSession: boolean }
  | { daemonSessionId: string; kind: "reconnect" }
  | {
      closeReason: TerminalSessionCloseReason;
      exitCode?: number | null;
      kind: "exit";
    }
  | { closeReason: TerminalSessionCloseReason; kind: "close" }
  | { daemonSessionId: string; kind: "close-resent" }
  | { kind: "close-confirmed" }
  | { kind: "owner-deleted" }
  | {
      cols: number;
      daemonSessionId: string;
      initialCwd: string;
      kind: "running";
      rows: number;
      title: string;
    }
  | { cols: number; kind: "size"; rows: number }
  | { kind: "title"; title: string }
  | { kind: "user-input" };

export interface ListTerminalSessionsArgs {
  scope: TerminalSessionScope;
  visible: boolean;
}

export interface UpdateTerminalSessionArgs {
  now?: number;
  scope: TerminalSessionSingleScope;
  update: TerminalSessionMutation;
}

export interface UpdateTerminalSessionsArgs {
  scope: TerminalSessionScope;
  update: TerminalSessionMutation;
}

export const NON_TERMINAL_SESSION_STATUSES: TerminalSessionStatus[] = [
  "starting",
  "running",
  "disconnected",
];

function terminalScope(
  scope: TerminalSessionScope,
  ...where: (SQL | undefined)[]
): SQL | undefined {
  let scoped: SQL | undefined;
  switch (scope.kind) {
    case "all":
      break;
    case "daemon":
      scoped = and(
        eq(terminalSessions.daemonSessionId, scope.daemonSessionId),
        scope.terminalId
          ? eq(terminalSessions.id, scope.terminalId)
          : undefined,
      );
      break;
    case "environment":
      scoped = eq(terminalSessions.environmentId, scope.environmentId);
      break;
    case "host":
      scoped = eq(terminalSessions.hostId, scope.hostId);
      break;
    case "host-unconfirmed-close":
      scoped = and(
        eq(terminalSessions.hostId, scope.hostId),
        eq(terminalSessions.status, "exited"),
        isNotNull(terminalSessions.daemonSessionId),
      );
      break;
    case "host-path":
      scoped = and(
        eq(terminalSessions.hostId, scope.hostId),
        isNull(terminalSessions.threadId),
        isNull(terminalSessions.environmentId),
        scope.cwd === null
          ? undefined
          : eq(terminalSessions.initialCwd, scope.cwd),
      );
      break;
    case "terminal":
      scoped = eq(terminalSessions.id, scope.terminalId);
      break;
    case "thread":
      scoped = eq(terminalSessions.threadId, scope.threadId);
      break;
    case "threadless-environment":
      scoped = and(
        eq(terminalSessions.environmentId, scope.environmentId),
        isNull(terminalSessions.threadId),
      );
      break;
  }
  return and(
    scoped,
    scope.statuses
      ? inArray(terminalSessions.status, [...scope.statuses])
      : undefined,
    ...where,
  );
}

function mutationValues(
  update: TerminalSessionMutation,
  now: number,
): SQLiteUpdateSetSource<typeof terminalSessions> {
  switch (update.kind) {
    case "disconnect":
      return {
        ...(update.retainDaemonSession ? {} : { daemonSessionId: null }),
        status: "disconnected",
        updatedAt: now,
      };
    case "reconnect":
      return {
        daemonSessionId: update.daemonSessionId,
        status: "running",
        updatedAt: now,
      };
    case "exit":
      return {
        closeReason: update.closeReason,
        daemonSessionId: null,
        ...(update.exitCode === undefined ? {} : { exitCode: update.exitCode }),
        status: "exited",
        updatedAt: now,
      };
    case "close":
      return {
        closeReason: update.closeReason,
        daemonSessionId: sql`coalesce(${terminalSessions.daemonSessionId}, (
          SELECT latest.id
          FROM host_daemon_sessions AS latest
          WHERE latest.host_id = ${terminalSessions.hostId}
          ORDER BY latest.updated_at DESC, latest.created_at DESC, latest.id DESC
          LIMIT 1
        ))`,
        status: "exited",
        updatedAt: now,
      };
    case "close-resent":
      return { daemonSessionId: update.daemonSessionId };
    case "close-confirmed":
      return { daemonSessionId: null };
    case "owner-deleted":
      return { environmentId: null, threadId: null };
    case "running":
      return {
        closeReason: null,
        cols: update.cols,
        daemonSessionId: update.daemonSessionId,
        exitCode: null,
        initialCwd: update.initialCwd,
        rows: update.rows,
        status: "running",
        title: update.title,
        updatedAt: now,
      };
    case "size":
      return { cols: update.cols, rows: update.rows, updatedAt: now };
    case "title":
      return { title: update.title, updatedAt: now };
    case "user-input":
      return { lastUserInputAt: now, updatedAt: now };
  }
}

function mutationWhere(update: TerminalSessionMutation): SQL | undefined {
  switch (update.kind) {
    case "user-input":
      return isNull(terminalSessions.lastUserInputAt);
    case "owner-deleted":
      return isNotNull(terminalSessions.daemonSessionId);
    default:
      return undefined;
  }
}

export function createTerminalSession(
  db: TerminalSessionConnection,
  input: CreateTerminalSessionInput,
): TerminalSessionRow {
  const now = input.now ?? Date.now();
  return db
    .insert(terminalSessions)
    .values({
      id: input.id ?? createTerminalSessionId(),
      threadId: input.threadId,
      environmentId: input.environmentId,
      hostId: input.hostId,
      daemonSessionId: input.daemonSessionId,
      title: input.title,
      initialCwd: input.initialCwd,
      cols: input.cols,
      rows: input.rows,
      status: input.status,
      exitCode: null,
      closeReason: null,
      createdAt: now,
      updatedAt: now,
      lastUserInputAt: null,
    })
    .returning()
    .get();
}

export function listTerminalSessions(
  db: TerminalSessionConnection,
  args: ListTerminalSessionsArgs,
): TerminalSessionRow[] {
  return db
    .select()
    .from(terminalSessions)
    .where(
      terminalScope(
        args.scope,
        args.visible
          ? inArray(terminalSessions.status, NON_TERMINAL_SESSION_STATUSES)
          : undefined,
      ),
    )
    .orderBy(asc(terminalSessions.createdAt), asc(terminalSessions.id))
    .all();
}

export function countTerminalSessions(
  db: TerminalSessionConnection,
  args: ListTerminalSessionsArgs,
): number {
  return db
    .select({ count: count() })
    .from(terminalSessions)
    .where(
      terminalScope(
        args.scope,
        args.visible
          ? inArray(terminalSessions.status, NON_TERMINAL_SESSION_STATUSES)
          : undefined,
      ),
    )
    .get()!.count;
}

export function getTerminalSession(
  db: TerminalSessionConnection,
  scope: TerminalSessionSingleScope,
): TerminalSessionRow | null {
  return (
    db.select().from(terminalSessions).where(terminalScope(scope)).get() ?? null
  );
}

export function updateTerminalSession(
  db: TerminalSessionConnection,
  args: UpdateTerminalSessionArgs,
): TerminalSessionRow | null {
  return (
    db
      .update(terminalSessions)
      .set(mutationValues(args.update, args.now ?? Date.now()))
      .where(terminalScope(args.scope, mutationWhere(args.update)))
      .returning()
      .get() ?? null
  );
}

export function updateTerminalSessions(
  db: TerminalSessionConnection,
  args: UpdateTerminalSessionsArgs,
): TerminalSessionRow[] {
  return db
    .update(terminalSessions)
    .set(mutationValues(args.update, Date.now()))
    .where(terminalScope(args.scope, mutationWhere(args.update)))
    .returning()
    .all();
}

export const EXITED_TERMINAL_SESSION_ROW_RETENTION_MS = 7 * 24 * 60 * 60_000;

export interface PruneExitedTerminalSessionsArgs {
  exitedBefore: number;
  limit: number;
}

export interface PruneExitedTerminalSessionsResult {
  deleted: number;
}

export function pruneExitedTerminalSessions(
  db: DbConnection,
  args: PruneExitedTerminalSessionsArgs,
): PruneExitedTerminalSessionsResult {
  const result = db.$client
    .prepare<[number, number]>(
      `
        DELETE FROM terminal_sessions
        WHERE id IN (
          SELECT id
          FROM terminal_sessions INDEXED BY terminal_sessions_exited_prune_idx
          WHERE status = 'exited'
            AND updated_at < ?
          ORDER BY updated_at, id
          LIMIT ?
        )
      `,
    )
    .run(args.exitedBefore, args.limit);

  return { deleted: result.changes };
}

export function listOpenTerminalSessionIdsOnHost(
  db: TerminalSessionConnection,
  hostId: string,
): string[] {
  return db
    .select({ id: terminalSessions.id })
    .from(terminalSessions)
    .where(
      and(
        eq(terminalSessions.hostId, hostId),
        inArray(terminalSessions.status, ["starting", "running", "disconnected"]),
      ),
    )
    .all()
    .map((row) => row.id);
}
