import { prepareCachedQuery } from "../connection.js";
import { and, desc, eq, inArray, isNull, ne, placeholder } from "drizzle-orm";
import {
  resolveEnvironmentHostLifecycle,
  type HostChangeKind,
  type HostOs,
  type HostType,
  type JsonValue,
  type MachineKind,
  type PermissionMode,
} from "@bb/domain";
import type {
  DbConnection,
  DbTransaction,
  DbQueryConnection,
} from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import { environments, hosts } from "../schema.js";
import { createHostId } from "../ids.js";

export type HostRow = typeof hosts.$inferSelect;

type HostWriteConnection = DbConnection | DbTransaction;

export interface UpsertHostInput {
  connectMachineId?: string | null;
  id?: string;
  name: string;
  type?: HostType;
  destroyedAt?: number | null;
}

export interface UpdateHostInput {
  type?: HostType;
  machineOperationId?: string | null;
  launchKey?: string | null;
  inputs?: JsonValue | null;
  pendingLog?: string;
  destroyedAt?: number | null;
  lastRejectedProtocolVersion?: number | null;
  machineKind?: MachineKind | null;
  machineKindOverride?: MachineKind | null;
  machineModel?: string | null;
  maxPermissionMode?: PermissionMode;
  name?: string;
  machineProviderId?: string | null;
  notifyWhenOffline?: boolean | null;
  os?: HostOs | null;
  phase?:
    | "creating"
    | "active"
    | "suspending"
    | "suspended"
    | "resuming"
    | "removing"
    | "destroyed";
  resource?: JsonValue | null;
  removeRetryAt?: number | null;
  statusMessage?: string | null;
  suspendedAt?: number | null;
  teardownAttempt?: number;
  teardownBlockedByEnvironmentId?: string | null;
  teardownStatus?: "running" | "failed" | "removed" | null;
}

function notifyHostMutation(
  db: HostWriteConnection,
  notifier: DbNotifier,
  previous: ReturnType<typeof getHost>,
  next: ReturnType<typeof getHost>,
): void {
  if (!previous || !next) {
    return;
  }

  if (
    resolveEnvironmentHostLifecycle(previous) !==
    resolveEnvironmentHostLifecycle(next)
  ) {
    for (const environment of db
      .select({ id: environments.id })
      .from(environments)
      .where(eq(environments.hostId, next.id))
      .all()) {
      notifier.notifyEnvironment(environment.id, ["status-changed"]);
    }
  }

  const hostChange = getHostConnectionChange(previous, next);
  if (!hostChange) {
    return;
  }

  notifier.notifyHost(next.id, [hostChange]);
}

function getHostConnectionChange(
  previous: NonNullable<ReturnType<typeof getHost>>,
  next: NonNullable<ReturnType<typeof getHost>>,
): HostChangeKind | null {
  if (previous.destroyedAt === null && next.destroyedAt !== null) {
    return "host-disconnected";
  }

  if (previous.destroyedAt !== null && next.destroyedAt === null) {
    return "host-connected";
  }

  return null;
}

export function upsertHost(
  db: HostWriteConnection,
  notifier: DbNotifier,
  input: UpsertHostInput,
) {
  const now = Date.now();
  const id = input.id ?? createHostId();
  const existing = db.select().from(hosts).where(eq(hosts.id, id)).get();

  if (existing) {
    const updated = db
      .update(hosts)
      .set({
        type: input.type ?? existing.type,
        connectMachineId:
          input.connectMachineId !== undefined
            ? input.connectMachineId
            : existing.connectMachineId,
        destroyedAt:
          input.destroyedAt !== undefined
            ? input.destroyedAt
            : existing.destroyedAt,
        lastSeenAt: existing.lastSeenAt,
        lastRejectedProtocolVersion: existing.lastRejectedProtocolVersion,
        updatedAt: now,
      })
      .where(eq(hosts.id, id))
      .returning()
      .get()!;
    notifyHostMutation(db, notifier, existing, updated);
    return updated;
  } else {
    const row = db
      .insert(hosts)
      .values({
        id,
        name: input.name,
        type: input.type ?? "persistent",
        connectMachineId: input.connectMachineId ?? null,
        machineProviderId: null,
        resource: null,
        phase: "active",
        suspendedAt: null,
        statusMessage: null,
        removeRetryAt: null,
        teardownAttempt: 0,
        teardownBlockedByEnvironmentId: null,
        teardownStatus: null,
        destroyedAt: input.destroyedAt ?? null,
        lastSeenAt: null,
        lastRejectedProtocolVersion: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    notifier.notifyHost(id, ["host-connected"]);
    return row;
  }
}

export function markHostSeen(
  db: HostWriteConnection,
  hostId: string,
  at: number = Date.now(),
): void {
  db.update(hosts)
    .set({ lastSeenAt: at, updatedAt: at })
    .where(eq(hosts.id, hostId))
    .run();
}

const prepareGetHost = (db: DbQueryConnection) =>
  db
    .select()
    .from(hosts)
    .where(eq(hosts.id, placeholder("id")))
    .prepare();

export function getHost(db: HostWriteConnection, id: string) {
  return prepareCachedQuery(db, prepareGetHost).get({ id }) ?? null;
}

const prepareGetNonDestroyedHost = (db: DbQueryConnection) =>
  db
    .select()
    .from(hosts)
    .where(and(eq(hosts.id, placeholder("id")), isNull(hosts.destroyedAt)))
    .prepare();

export function getNonDestroyedHost(db: DbConnection, id: string) {
  return prepareCachedQuery(db, prepareGetNonDestroyedHost).get({ id }) ?? null;
}

export function getNonDestroyedHostByLaunchKey(
  db: HostWriteConnection,
  launchKey: string,
) {
  return (
    db
      .select()
      .from(hosts)
      .where(and(eq(hosts.launchKey, launchKey), isNull(hosts.destroyedAt)))
      .get() ?? null
  );
}

export function hostIdForConnectMachine(db: DbConnection, connectMachineId: string): string | null {
  const matches = db.select({ id: hosts.id }).from(hosts)
    .where(and(eq(hosts.connectMachineId, connectMachineId), isNull(hosts.destroyedAt)))
    .limit(2).all();
  return matches.length === 1 ? matches[0]!.id : null;
}

export function listHosts(db: DbConnection) {
  return db.select().from(hosts).all();
}

export function listPublicHosts(
  db: DbConnection,
  options?: {
    includeCreating?: boolean;
    ownerThreadId?: string;
    type?: HostType;
  },
) {
  return db
    .select()
    .from(hosts)
    .where(
      and(
        isNull(hosts.destroyedAt),
        ...(options?.includeCreating ? [] : [ne(hosts.phase, "creating")]),
        ...(options?.ownerThreadId
          ? [eq(hosts.ownerThreadId, options.ownerThreadId)]
          : []),
        ...(options?.type ? [eq(hosts.type, options.type)] : []),
      ),
    )
    .all();
}

export function listHostsOwnedByThread(db: DbConnection, threadId: string) {
  return db
    .select()
    .from(hosts)
    .where(and(eq(hosts.ownerThreadId, threadId), isNull(hosts.destroyedAt)))
    .all();
}

export function listHostsByIds(db: DbConnection, hostIds: readonly string[]) {
  if (hostIds.length === 0) return [];
  return db
    .select()
    .from(hosts)
    .where(inArray(hosts.id, [...hostIds]))
    .all();
}

export function listNonDestroyedHostsByIds(
  db: DbConnection,
  hostIds: readonly string[],
) {
  if (hostIds.length === 0) {
    return [];
  }

  return db
    .select()
    .from(hosts)
    .where(and(inArray(hosts.id, [...hostIds]), isNull(hosts.destroyedAt)))
    .all();
}

export function updateHost(
  db: DbConnection,
  notifier: DbNotifier,
  hostId: string,
  input: UpdateHostInput,
) {
  const existing = getHost(db, hostId);
  if (!existing) {
    return null;
  }

  const now = Date.now();
  db.update(hosts)
    .set({
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.destroyedAt !== undefined
        ? { destroyedAt: input.destroyedAt }
        : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.maxPermissionMode !== undefined
        ? { maxPermissionMode: input.maxPermissionMode }
        : {}),
      ...(input.lastRejectedProtocolVersion !== undefined
        ? { lastRejectedProtocolVersion: input.lastRejectedProtocolVersion }
        : {}),
      ...(input.machineProviderId !== undefined
        ? { machineProviderId: input.machineProviderId }
        : {}),
      ...(input.machineKind !== undefined
        ? { machineKind: input.machineKind }
        : {}),
      ...(input.os !== undefined ? { os: input.os } : {}),
      ...(input.machineModel !== undefined
        ? { machineModel: input.machineModel }
        : {}),
      ...(input.machineKindOverride !== undefined
        ? { machineKindOverride: input.machineKindOverride }
        : {}),
      ...(input.notifyWhenOffline !== undefined
        ? { notifyWhenOffline: input.notifyWhenOffline }
        : {}),
      ...(input.machineOperationId !== undefined
        ? { machineOperationId: input.machineOperationId }
        : {}),
      ...(input.launchKey !== undefined ? { launchKey: input.launchKey } : {}),
      ...(input.inputs !== undefined ? { inputs: input.inputs } : {}),
      ...(input.pendingLog !== undefined
        ? { pendingLog: input.pendingLog }
        : {}),
      ...(input.phase !== undefined ? { phase: input.phase } : {}),
      ...(input.resource !== undefined ? { resource: input.resource } : {}),
      ...(input.removeRetryAt !== undefined
        ? { removeRetryAt: input.removeRetryAt }
        : {}),
      ...(input.suspendedAt !== undefined
        ? { suspendedAt: input.suspendedAt }
        : {}),
      ...(input.statusMessage !== undefined
        ? { statusMessage: input.statusMessage }
        : {}),
      ...(input.teardownAttempt !== undefined
        ? { teardownAttempt: input.teardownAttempt }
        : {}),
      ...(input.teardownBlockedByEnvironmentId !== undefined
        ? {
            teardownBlockedByEnvironmentId:
              input.teardownBlockedByEnvironmentId,
          }
        : {}),
      ...(input.teardownStatus !== undefined
        ? { teardownStatus: input.teardownStatus }
        : {}),
      updatedAt: now,
    })
    .where(eq(hosts.id, hostId))
    .run();

  const updated = getHost(db, hostId);
  notifyHostMutation(db, notifier, existing, updated);
  return updated;
}

export function setHostColumns(
  db: DbQueryConnection,
  hostId: string,
  change: Partial<HostRow>,
): void {
  db.update(hosts).set(change).where(eq(hosts.id, hostId)).run();
}

export function getLatestHostAttemptForLaunchKey(
  db: DbQueryConnection,
  launchKey: string,
): number | null {
  return (
    db
      .select({ attempt: hosts.attempt })
      .from(hosts)
      .where(eq(hosts.launchKey, launchKey))
      .orderBy(desc(hosts.attempt))
      .limit(1)
      .get()?.attempt ?? null
  );
}

export function insertHost(
  db: DbQueryConnection,
  values: typeof hosts.$inferInsert,
): void {
  db.insert(hosts).values(values).run();
}
