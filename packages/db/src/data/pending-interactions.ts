import { and, asc, desc, eq, inArray, isNotNull, or, placeholder } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PendingInteractionStatus } from "@bb/domain";
import {
  prepareCachedQuery,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import { createPendingInteractionId } from "../ids.js";
import { environments, pendingInteractions, threads } from "../schema.js";

type PendingInteractionWriteConnection = DbConnection | DbTransaction;
type PendingInteractionReadConnection = DbConnection | DbTransaction;

export type PendingInteractionRow = typeof pendingInteractions.$inferSelect;

interface CreatePendingInteractionInputBase {
  expiresAt?: number | null;
  payload: string;
  threadId: string;
}

export type CreatePendingInteractionInput =
  | (CreatePendingInteractionInputBase & {
      originKind?: "provider";
      providerId: string;
      providerRequestId: string;
      providerThreadId: string;
      turnId: string;
    })
  | (CreatePendingInteractionInputBase & {
      originKind: "plugin";
      pluginId: string;
      rendererId: string;
      turnId: string | null;
    });

export interface PendingInteractionProviderRequestIdentity {
  providerId: string;
  providerRequestId: string;
  providerThreadId: string;
}

export interface ListPendingInteractionsArgs {
  statuses?: readonly PendingInteractionStatus[];
  threadId: string;
}

export interface SetPendingInteractionTerminalStateArgs {
  allowedCurrentStatuses: readonly PendingInteractionStatus[];
  id: string;
  resolution: string | null;
  status: "interrupted" | "resolved";
  statusReason: string | null;
}

export interface SetPendingInteractionResolvingArgs {
  id: string;
  resolution: string;
}

export interface InterruptPendingInteractionsForThreadsArgs {
  providerId: string;
  statusReason: string;
  threadIds: readonly string[];
}

export interface InterruptPendingInteractionsForThreadIdsArgs {
  statusReason: string;
  threadIds: readonly string[];
}

export interface InterruptPendingInteractionsForPluginArgs {
  pluginId: string;
  statusReason: string;
}

const SQLITE_IN_CLAUSE_BATCH_SIZE = 900;

function sliceInClauseBatches<T>(values: readonly T[]): T[][] {
  const batches: T[][] = [];

  for (
    let offset = 0;
    offset < values.length;
    offset += SQLITE_IN_CLAUSE_BATCH_SIZE
  ) {
    batches.push(values.slice(offset, offset + SQLITE_IN_CLAUSE_BATCH_SIZE));
  }

  return batches;
}

function updatePendingInteractionTerminalState(
  db: PendingInteractionWriteConnection,
  args: SetPendingInteractionTerminalStateArgs,
): PendingInteractionRow | null {
  const now = Date.now();

  return (
    db
      .update(pendingInteractions)
      .set({
        status: args.status,
        resolution: args.resolution,
        statusReason: args.statusReason,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(pendingInteractions.id, args.id),
          inArray(pendingInteractions.status, [...args.allowedCurrentStatuses]),
        ),
      )
      .returning()
      .get() ?? null
  );
}

export function createPendingInteraction(
  db: PendingInteractionWriteConnection,
  input: CreatePendingInteractionInput,
): PendingInteractionRow {
  const now = Date.now();

  return db
    .insert(pendingInteractions)
    .values({
      id: createPendingInteractionId(),
      threadId: input.threadId,
      originKind: input.originKind ?? "provider",
      turnId: input.turnId,
      providerId: input.originKind !== "plugin" ? input.providerId : null,
      providerThreadId:
        input.originKind !== "plugin" ? input.providerThreadId : null,
      providerRequestId:
        input.originKind !== "plugin" ? input.providerRequestId : null,
      pluginId: input.originKind === "plugin" ? input.pluginId : null,
      rendererId: input.originKind === "plugin" ? input.rendererId : null,
      status: "pending",
      payload: input.payload,
      resolution: null,
      statusReason: null,
      createdAt: now,
      expiresAt: input.expiresAt ?? null,
      resolvedAt: null,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function getPendingInteraction(
  db: PendingInteractionReadConnection,
  id: string,
): PendingInteractionRow | null {
  return (
    db
      .select()
      .from(pendingInteractions)
      .where(eq(pendingInteractions.id, id))
      .get() ?? null
  );
}

export function getPendingInteractionByProviderRequest(
  db: PendingInteractionReadConnection,
  args: PendingInteractionProviderRequestIdentity,
): PendingInteractionRow | null {
  return (
    db
      .select()
      .from(pendingInteractions)
      .where(
        and(
          eq(pendingInteractions.originKind, "provider"),
          eq(pendingInteractions.providerId, args.providerId),
          eq(pendingInteractions.providerThreadId, args.providerThreadId),
          eq(pendingInteractions.providerRequestId, args.providerRequestId),
        ),
      )
      .get() ?? null
  );
}

export function listActiveProviderPendingInteractionsForHost(
  db: PendingInteractionReadConnection,
  args: { hostId: string },
): PendingInteractionRow[] {
  return db
    .select({ interaction: pendingInteractions })
    .from(pendingInteractions)
    .innerJoin(threads, eq(pendingInteractions.threadId, threads.id))
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        eq(pendingInteractions.originKind, "provider"),
        inArray(pendingInteractions.status, ["pending", "resolving"]),
      ),
    )
    .all()
    .map((row) => row.interaction);
}

export function listActivePluginPendingInteractions(
  db: PendingInteractionReadConnection,
): PendingInteractionRow[] {
  return db
    .select()
    .from(pendingInteractions)
    .where(
      and(
        eq(pendingInteractions.originKind, "plugin"),
        inArray(pendingInteractions.status, ["pending", "resolving"]),
      ),
    )
    .orderBy(desc(pendingInteractions.createdAt))
    .all();
}

export function getActivePendingInteractionForThread(
  db: PendingInteractionReadConnection,
  threadId: string,
): PendingInteractionRow | null {
  return (
    db
      .select()
      .from(pendingInteractions)
      .where(
        and(
          eq(pendingInteractions.threadId, threadId),
          inArray(pendingInteractions.status, ["pending", "resolving"]),
        ),
      )
      .orderBy(desc(pendingInteractions.createdAt))
      .get() ?? null
  );
}

export function hasTurnBoundActivePendingInteractionForThread(
  db: PendingInteractionReadConnection,
  threadId: string,
): boolean {
  return (
    db
      .select({ id: pendingInteractions.id })
      .from(pendingInteractions)
      .where(
        and(
          eq(pendingInteractions.threadId, threadId),
          inArray(pendingInteractions.status, ["pending", "resolving"]),
          isNotNull(pendingInteractions.turnId),
        ),
      )
      .get() !== undefined
  );
}

const prepareGetOldestPendingInteractionForThread = (db: DbQueryConnection) =>
  db
    .select()
    .from(pendingInteractions)
    .where(
      and(
        eq(pendingInteractions.threadId, placeholder("threadId")),
        eq(pendingInteractions.status, "pending"),
      ),
    )
    .orderBy(asc(pendingInteractions.createdAt))
    .limit(1)
    .prepare();

export function getOldestPendingInteractionForThread(
  db: PendingInteractionReadConnection,
  threadId: string,
): PendingInteractionRow | null {
  return (
    prepareCachedQuery(db, prepareGetOldestPendingInteractionForThread).get({
      threadId,
    }) ?? null
  );
}

const prepareGetOldestTurnBoundPendingInteractionForThread = (
  db: DbQueryConnection,
) =>
  db
    .select()
    .from(pendingInteractions)
    .where(
      and(
        eq(pendingInteractions.threadId, placeholder("threadId")),
        eq(pendingInteractions.status, "pending"),
        isNotNull(pendingInteractions.turnId),
      ),
    )
    .orderBy(asc(pendingInteractions.createdAt))
    .limit(1)
    .prepare();

export function getOldestTurnBoundPendingInteractionForThread(
  db: PendingInteractionReadConnection,
  threadId: string,
): PendingInteractionRow | null {
  return (
    prepareCachedQuery(
      db,
      prepareGetOldestTurnBoundPendingInteractionForThread,
    ).get({ threadId }) ?? null
  );
}

export function listPendingInteractionsByThread(
  db: PendingInteractionReadConnection,
  args: ListPendingInteractionsArgs,
): PendingInteractionRow[] {
  return db
    .select()
    .from(pendingInteractions)
    .where(
      and(
        eq(pendingInteractions.threadId, args.threadId),
        args.statuses && args.statuses.length > 0
          ? inArray(pendingInteractions.status, [...args.statuses])
          : undefined,
      ),
    )
    .orderBy(desc(pendingInteractions.createdAt))
    .all();
}

export function setPendingInteractionResolved(
  db: PendingInteractionWriteConnection,
  args: {
    id: string;
    resolution: string;
  },
): PendingInteractionRow | null {
  return updatePendingInteractionTerminalState(db, {
    id: args.id,
    allowedCurrentStatuses: ["pending", "resolving"],
    resolution: args.resolution,
    status: "resolved",
    statusReason: null,
  });
}

export function setPendingInteractionResolving(
  db: PendingInteractionWriteConnection,
  args: SetPendingInteractionResolvingArgs,
): PendingInteractionRow | null {
  const now = Date.now();

  return (
    db
      .update(pendingInteractions)
      .set({
        status: "resolving",
        resolution: args.resolution,
        statusReason: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(pendingInteractions.id, args.id),
          eq(pendingInteractions.status, "pending"),
        ),
      )
      .returning()
      .get() ?? null
  );
}

export function setPendingInteractionInterrupted(
  db: PendingInteractionWriteConnection,
  args: {
    id: string;
    statusReason: string;
  },
): PendingInteractionRow | null {
  return updatePendingInteractionTerminalState(db, {
    id: args.id,
    allowedCurrentStatuses: ["pending", "resolving"],
    resolution: null,
    status: "interrupted",
    statusReason: args.statusReason,
  });
}

const interruptiblePendingInteraction = or(
  eq(pendingInteractions.status, "pending"),
  and(
    eq(pendingInteractions.status, "resolving"),
    eq(pendingInteractions.originKind, "plugin"),
  ),
);

export function listHostThreadIdsWithInterruptiblePendingInteractions(
  db: PendingInteractionReadConnection,
  args: { hostId: string },
): string[] {
  return db
    .selectDistinct({ threadId: pendingInteractions.threadId })
    .from(pendingInteractions)
    .innerJoin(threads, eq(pendingInteractions.threadId, threads.id))
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(eq(environments.hostId, args.hostId), interruptiblePendingInteraction),
    )
    .all()
    .map((row) => row.threadId);
}

function interruptPendingInteractionsBatched(
  db: PendingInteractionWriteConnection,
  args: {
    extraConditions: SQL[];
    statusReason: string;
    threadIds: readonly string[];
  },
): PendingInteractionRow[] {
  if (args.threadIds.length === 0) {
    return [];
  }

  const now = Date.now();
  const interruptedRows: PendingInteractionRow[] = [];

  for (const threadIdsBatch of sliceInClauseBatches(args.threadIds)) {
    interruptedRows.push(
      ...db
        .update(pendingInteractions)
        .set({
          status: "interrupted",
          statusReason: args.statusReason,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            ...args.extraConditions,
            inArray(pendingInteractions.threadId, threadIdsBatch),
            interruptiblePendingInteraction,
          ),
        )
        .returning()
        .all(),
    );
  }

  return interruptedRows;
}

export function interruptPendingInteractionsForThreads(
  db: PendingInteractionWriteConnection,
  args: InterruptPendingInteractionsForThreadsArgs,
): PendingInteractionRow[] {
  return interruptPendingInteractionsBatched(db, {
    extraConditions: [
      eq(pendingInteractions.originKind, "provider"),
      eq(pendingInteractions.providerId, args.providerId),
    ],
    statusReason: args.statusReason,
    threadIds: args.threadIds,
  });
}

export function interruptPendingInteractionsForPlugin(
  db: PendingInteractionWriteConnection,
  args: InterruptPendingInteractionsForPluginArgs,
): PendingInteractionRow[] {
  const now = Date.now();
  return db
    .update(pendingInteractions)
    .set({
      status: "interrupted",
      statusReason: args.statusReason,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(pendingInteractions.originKind, "plugin"),
        eq(pendingInteractions.pluginId, args.pluginId),
        inArray(pendingInteractions.status, ["pending", "resolving"]),
      ),
    )
    .returning()
    .all();
}

export function interruptPendingInteractionsForThreadIds(
  db: PendingInteractionWriteConnection,
  args: InterruptPendingInteractionsForThreadIdsArgs,
): PendingInteractionRow[] {
  return interruptPendingInteractionsBatched(db, {
    extraConditions: [],
    statusReason: args.statusReason,
    threadIds: args.threadIds,
  });
}
