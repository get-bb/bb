import { and, asc, desc, eq, gt, isNull, lt, notExists } from "drizzle-orm";
import type { DbConnection } from "../connection.js";
import {
  authDeviceCodes,
  authOAuthAccessTokens,
  authOAuthClients,
  authOAuthRefreshTokens,
  authSessions,
  connectionGrants,
  workspaceConnections,
} from "../schema.js";

export interface StoredConnectionGrant {
  id: string;
  label: string;
  userId: string;
  scopes: string[];
  remoteServerId: string | null;
  createdAt: number;
  lastUsedAt: number;
}

export interface ConnectionAccessTokenRow {
  clientId: string;
  userId: string;
  scopes: string[];
  resources: string[];
  expiresAt: number;
}

function parseStringList(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed)
    ? parsed.filter((scope): scope is string => typeof scope === "string")
    : [];
}

export function listConnectionGrants(
  db: DbConnection,
  now: number,
): StoredConnectionGrant[] {
  const rows = db
    .select({
      clientId: authOAuthClients.clientId,
      name: authOAuthClients.name,
      clientCreatedAt: authOAuthClients.createdAt,
      userId: connectionGrants.userId,
      scopes: authOAuthRefreshTokens.scopes,
      tokenCreatedAt: authOAuthRefreshTokens.createdAt,
      remoteServerId: connectionGrants.remoteServerId,
      lastUsedAt: connectionGrants.lastUsedAt,
    })
    .from(authOAuthRefreshTokens)
    .innerJoin(
      authOAuthClients,
      eq(authOAuthClients.clientId, authOAuthRefreshTokens.clientId),
    )
    .innerJoin(
      connectionGrants,
      and(
        eq(connectionGrants.clientId, authOAuthClients.clientId),
        eq(connectionGrants.userId, authOAuthRefreshTokens.userId),
      ),
    )
    .where(
      and(
        isNull(authOAuthRefreshTokens.revoked),
        gt(authOAuthRefreshTokens.expiresAt, new Date(now)),
      ),
    )
    .orderBy(
      asc(authOAuthClients.createdAt),
      desc(authOAuthRefreshTokens.createdAt),
    )
    .all();
  const grants = new Map<string, StoredConnectionGrant>();
  for (const row of rows) {
    if (grants.has(row.clientId)) continue;
    const createdAt = (row.clientCreatedAt ?? row.tokenCreatedAt).getTime();
    grants.set(row.clientId, {
      id: row.clientId,
      label: row.name ?? row.clientId,
      userId: row.userId,
      scopes: parseStringList(row.scopes),
      remoteServerId: row.remoteServerId,
      createdAt,
      lastUsedAt: row.lastUsedAt,
    });
  }
  return [...grants.values()];
}

export function getConnectionGrant(
  db: DbConnection,
  clientId: string,
  now: number,
): StoredConnectionGrant | null {
  const row = db
    .select({ clientId: authOAuthRefreshTokens.clientId })
    .from(authOAuthRefreshTokens)
    .where(
      and(
        eq(authOAuthRefreshTokens.clientId, clientId),
        isNull(authOAuthRefreshTokens.revoked),
        gt(authOAuthRefreshTokens.expiresAt, new Date(now)),
      ),
    )
    .get();
  if (row === undefined) return null;
  return (
    listConnectionGrants(db, now).find((grant) => grant.id === clientId) ?? null
  );
}

export function getActiveConnectionAccessToken(
  db: DbConnection,
  tokenHash: string,
  now: number,
): ConnectionAccessTokenRow | null {
  const row = db
    .select({
      clientId: authOAuthAccessTokens.clientId,
      userId: connectionGrants.userId,
      scopes: authOAuthAccessTokens.scopes,
      resources: authOAuthAccessTokens.resources,
      expiresAt: authOAuthAccessTokens.expiresAt,
    })
    .from(authOAuthAccessTokens)
    .innerJoin(
      connectionGrants,
      and(
        eq(connectionGrants.clientId, authOAuthAccessTokens.clientId),
        eq(connectionGrants.userId, authOAuthAccessTokens.userId),
      ),
    )
    .where(
      and(
        eq(authOAuthAccessTokens.token, tokenHash),
        isNull(authOAuthAccessTokens.revoked),
        gt(authOAuthAccessTokens.expiresAt, new Date(now)),
      ),
    )
    .get();
  if (row === undefined) return null;
  return {
    clientId: row.clientId,
    userId: row.userId,
    scopes: parseStringList(row.scopes),
    resources: row.resources === null ? [] : parseStringList(row.resources),
    expiresAt: row.expiresAt.getTime(),
  };
}

export function findConnectionClientIdByTokenHash(
  db: DbConnection,
  tokenHash: string,
): string | null {
  const access = db
    .select({ clientId: authOAuthAccessTokens.clientId })
    .from(authOAuthAccessTokens)
    .where(eq(authOAuthAccessTokens.token, tokenHash))
    .get();
  if (access !== undefined) return access.clientId;
  const refresh = db
    .select({ clientId: authOAuthRefreshTokens.clientId })
    .from(authOAuthRefreshTokens)
    .where(eq(authOAuthRefreshTokens.token, tokenHash))
    .get();
  return refresh?.clientId ?? null;
}

export function insertConnectionGrant(
  db: DbConnection,
  args: { clientId: string; userId: string; at: number },
): void {
  db.insert(connectionGrants)
    .values({
      clientId: args.clientId,
      userId: args.userId,
      lastUsedAt: args.at,
      remoteServerId: null,
    })
    .onConflictDoUpdate({
      target: connectionGrants.clientId,
      set: { userId: args.userId, lastUsedAt: args.at },
    })
    .run();
}

export function touchConnectionGrant(
  db: DbConnection,
  args: { id: string; lastUsedAt: number; remoteServerId: string },
): void {
  db.update(connectionGrants)
    .set({ lastUsedAt: args.lastUsedAt, remoteServerId: args.remoteServerId })
    .where(eq(connectionGrants.clientId, args.id))
    .run();
}

export function deleteExpiredAuthSessions(db: DbConnection, now: number): void {
  db.delete(authSessions)
    .where(lt(authSessions.expiresAt, new Date(now)))
    .run();
}

export function deleteConnectionGrant(
  db: DbConnection,
  clientId: string,
): boolean {
  return (
    db
      .delete(authOAuthClients)
      .where(eq(authOAuthClients.clientId, clientId))
      .run().changes > 0
  );
}

export function deleteOrphanConnectionClients(
  db: DbConnection,
  args: { createdBefore: number; now: number },
): number {
  return db
    .delete(authOAuthClients)
    .where(
      and(
        lt(authOAuthClients.createdAt, new Date(args.createdBefore)),
        notExists(
          db
            .select({ id: authOAuthAccessTokens.id })
            .from(authOAuthAccessTokens)
            .where(eq(authOAuthAccessTokens.clientId, authOAuthClients.clientId)),
        ),
        notExists(
          db
            .select({ id: authOAuthRefreshTokens.id })
            .from(authOAuthRefreshTokens)
            .where(
              eq(authOAuthRefreshTokens.clientId, authOAuthClients.clientId),
            ),
        ),
        notExists(
          db
            .select({ id: authDeviceCodes.id })
            .from(authDeviceCodes)
            .where(
              and(
                eq(authDeviceCodes.clientId, authOAuthClients.clientId),
                gt(authDeviceCodes.expiresAt, new Date(args.now)),
              ),
            ),
        ),
      ),
    )
    .run().changes;
}

export interface StoredWorkspaceConnection {
  id: string;
  name: string;
  url: string;
  clientId: string;
  scopes: string[];
  routes: string[];
  remoteServerId: string;
  revokedAt: number | null;
  revokedReason: string | null;
  createdAt: number;
}

export function insertWorkspaceConnection(
  db: DbConnection,
  connection: StoredWorkspaceConnection,
): void {
  db.insert(workspaceConnections).values(connection).run();
}

export function getWorkspaceConnection(
  db: DbConnection,
  id: string,
): StoredWorkspaceConnection | null {
  return (
    db
      .select()
      .from(workspaceConnections)
      .where(eq(workspaceConnections.id, id))
      .get() ?? null
  );
}

export function getWorkspaceConnectionByName(
  db: DbConnection,
  name: string,
): StoredWorkspaceConnection | null {
  return (
    db
      .select()
      .from(workspaceConnections)
      .where(eq(workspaceConnections.name, name))
      .get() ?? null
  );
}

export function listWorkspaceConnections(
  db: DbConnection,
): StoredWorkspaceConnection[] {
  return db
    .select()
    .from(workspaceConnections)
    .orderBy(asc(workspaceConnections.createdAt), asc(workspaceConnections.id))
    .all();
}

export function getWorkspaceConnectionByRemoteServerId(
  db: DbConnection,
  remoteServerId: string,
): StoredWorkspaceConnection | null {
  return (
    db
      .select()
      .from(workspaceConnections)
      .where(eq(workspaceConnections.remoteServerId, remoteServerId))
      .get() ?? null
  );
}

export function setWorkspaceConnectionRoutes(
  db: DbConnection,
  args: { id: string; routes: string[] },
): void {
  db.update(workspaceConnections)
    .set({ routes: args.routes })
    .where(eq(workspaceConnections.id, args.id))
    .run();
}

export function markWorkspaceConnectionRevoked(
  db: DbConnection,
  args: { id: string; revokedAt: number; reason: string },
): void {
  db.update(workspaceConnections)
    .set({ revokedAt: args.revokedAt, revokedReason: args.reason })
    .where(eq(workspaceConnections.id, args.id))
    .run();
}

export function deleteWorkspaceConnection(
  db: DbConnection,
  id: string,
): boolean {
  return (
    db.delete(workspaceConnections).where(eq(workspaceConnections.id, id)).run()
      .changes > 0
  );
}
