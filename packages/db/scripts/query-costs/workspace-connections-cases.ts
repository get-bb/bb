import type { DbConnection } from "../../src/connection.js";
import { getOwnerUserId } from "../../src/data/users.js";
import {
  deleteConnectionGrant,
  deleteExpiredAuthSessions,
  deleteOrphanConnectionClients,
  deleteWorkspaceConnection,
  findConnectionClientIdByTokenHash,
  getActiveConnectionAccessToken,
  getConnectionGrant,
  getWorkspaceConnection,
  getWorkspaceConnectionByName,
  getWorkspaceConnectionByRemoteServerId,
  insertConnectionGrant,
  insertWorkspaceConnection,
  listConnectionGrants,
  listWorkspaceConnections,
  markWorkspaceConnectionRevoked,
  setWorkspaceConnectionRoutes,
  touchConnectionGrant,
  type StoredWorkspaceConnection,
} from "../../src/data/workspace-connections.js";
import {
  authDeviceCodes,
  authOAuthAccessTokens,
  authOAuthClients,
  authOAuthRefreshTokens,
  authSessions,
  authUsers,
} from "../../src/schema.js";
import { registerCostGroup, scaled, type QueryCostCase } from "./case.js";

const WORKSPACE_CONNECTIONS = "packages/db/src/data/workspace-connections.ts";
const GRANTS_AT_FULL_SCALE = 200;
const ORPHAN_CLIENTS_AT_FULL_SCALE = 100;
const SESSIONS_AT_FULL_SCALE = 200;
const CONNECTIONS_AT_FULL_SCALE = 50;
const DAY_MS = 86_400_000;
const NOW = 1_795_000_000_000;
const SCOPES = JSON.stringify(["threads:read", "threads:tell"]);
const RESOURCES = JSON.stringify(["urn:bb:workspace:srv_cost:peer"]);

interface WorkspaceConnectionsSeed {
  clientId: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  connectionId: string;
  connectionName: string;
  remoteServerId: string;
}

function connection(index: number): StoredWorkspaceConnection {
  return {
    id: `wcn_${index}`,
    name: `workspace-${index}`,
    url: `https://bb-${index}.example.ts.net`,
    clientId: `remote-client-${index}`,
    scopes: ["threads:read", "threads:tell"],
    routes: [`https://bb-${index}.example.ts.net`, `http://10.0.0.${index}`],
    remoteServerId: `srv_remote_${index}`,
    revokedAt: null,
    revokedReason: null,
    createdAt: NOW - DAY_MS + index,
  };
}

function insertClient(db: DbConnection, clientId: string, createdAt: Date) {
  db.insert(authOAuthClients)
    .values({
      id: `oc_${clientId}`,
      clientId,
      name: `bb on ${clientId}`,
      scopes: SCOPES,
      redirectUris: JSON.stringify([]),
      createdAt,
      updatedAt: createdAt,
    })
    .run();
}

function seedWorkspaceConnections(
  db: DbConnection,
  _fixture: unknown,
  scale: number,
): WorkspaceConnectionsSeed {
  const userId = getOwnerUserId(db);
  const created = new Date(NOW - 2 * DAY_MS);
  db.insert(authUsers)
    .values({
      id: userId,
      name: "bb owner",
      email: `${userId}@users.bb.invalid`,
      emailVerified: true,
      createdAt: created,
      updatedAt: created,
    })
    .run();
  const grants = scaled(GRANTS_AT_FULL_SCALE, scale);
  for (let index = 0; index < grants; index += 1) {
    const clientId = `client-${index}`;
    insertClient(db, clientId, new Date(NOW - 2 * DAY_MS + index));
    db.insert(authOAuthRefreshTokens)
      .values({
        id: `rt_${index}`,
        token: `refresh-hash-${index}`,
        clientId,
        userId,
        resources: RESOURCES,
        scopes: SCOPES,
        expiresAt: new Date(NOW + 30 * DAY_MS),
        createdAt: new Date(NOW - DAY_MS),
      })
      .run();
    db.insert(authOAuthAccessTokens)
      .values({
        id: `at_${index}`,
        token: `access-hash-${index}`,
        clientId,
        userId,
        refreshId: `rt_${index}`,
        resources: RESOURCES,
        scopes: SCOPES,
        expiresAt: new Date(NOW + 3_600_000),
        createdAt: new Date(NOW - 60_000),
      })
      .run();
    insertConnectionGrant(db, { clientId, userId, at: NOW - DAY_MS });
  }
  const orphans = scaled(ORPHAN_CLIENTS_AT_FULL_SCALE, scale);
  for (let index = 0; index < orphans; index += 1) {
    const clientId = `orphan-${index}`;
    insertClient(db, clientId, new Date(NOW - 2 * DAY_MS));
    if (index % 2 === 0) {
      db.insert(authDeviceCodes)
        .values({
          id: `dc_${index}`,
          deviceCode: `device-code-${index}`,
          userCode: `CODE${index}`,
          expiresAt: new Date(NOW + 600_000),
          status: "pending",
          clientId,
        })
        .run();
    }
  }
  const sessions = scaled(SESSIONS_AT_FULL_SCALE, scale);
  for (let index = 0; index < sessions; index += 1) {
    db.insert(authSessions)
      .values({
        id: `sess_${index}`,
        token: `session-token-${index}`,
        userId,
        expiresAt: new Date(index % 2 === 0 ? NOW - DAY_MS : NOW + DAY_MS),
        createdAt: created,
        updatedAt: created,
      })
      .run();
  }
  const connections = scaled(CONNECTIONS_AT_FULL_SCALE, scale);
  for (let index = 0; index < connections; index += 1) {
    insertWorkspaceConnection(db, connection(index));
  }
  return {
    clientId: "client-0",
    accessTokenHash: "access-hash-0",
    refreshTokenHash: "refresh-hash-0",
    connectionId: "wcn_0",
    connectionName: "workspace-0",
    remoteServerId: "srv_remote_0",
  };
}

const CASES: readonly QueryCostCase<WorkspaceConnectionsSeed>[] = [
  {
    name: `${WORKSPACE_CONNECTIONS}#listConnectionGrants`,
    run: (db) => listConnectionGrants(db, NOW),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#getConnectionGrant`,
    run: (db, _fixture, seed) => getConnectionGrant(db, seed.clientId, NOW),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#getActiveConnectionAccessToken`,
    run: (db, _fixture, seed) =>
      getActiveConnectionAccessToken(db, seed.accessTokenHash, NOW),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#findConnectionClientIdByTokenHash`,
    run: (db, _fixture, seed) =>
      findConnectionClientIdByTokenHash(db, seed.refreshTokenHash),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#insertConnectionGrant`,
    run: (db, _fixture, seed) =>
      insertConnectionGrant(db, {
        clientId: seed.clientId,
        userId: getOwnerUserId(db),
        at: NOW,
      }),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#touchConnectionGrant`,
    run: (db, _fixture, seed) =>
      touchConnectionGrant(db, {
        id: seed.clientId,
        lastUsedAt: NOW,
        remoteServerId: "srv_caller",
      }),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#deleteExpiredAuthSessions`,
    run: (db) => deleteExpiredAuthSessions(db, NOW),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#deleteConnectionGrant`,
    run: (db, _fixture, seed) => deleteConnectionGrant(db, seed.clientId),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#deleteOrphanConnectionClients`,
    run: (db) =>
      deleteOrphanConnectionClients(db, {
        createdBefore: NOW - DAY_MS,
        now: NOW,
      }),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#insertWorkspaceConnection`,
    run: (db) => insertWorkspaceConnection(db, connection(100_000)),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#getWorkspaceConnection`,
    run: (db, _fixture, seed) => getWorkspaceConnection(db, seed.connectionId),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#getWorkspaceConnectionByName`,
    run: (db, _fixture, seed) =>
      getWorkspaceConnectionByName(db, seed.connectionName),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#listWorkspaceConnections`,
    run: (db) => listWorkspaceConnections(db),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#getWorkspaceConnectionByRemoteServerId`,
    run: (db, _fixture, seed) =>
      getWorkspaceConnectionByRemoteServerId(db, seed.remoteServerId),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#setWorkspaceConnectionRoutes`,
    run: (db, _fixture, seed) =>
      setWorkspaceConnectionRoutes(db, {
        id: seed.connectionId,
        routes: ["https://bb.example.ts.net", "http://10.0.0.1"],
      }),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#markWorkspaceConnectionRevoked`,
    run: (db, _fixture, seed) =>
      markWorkspaceConnectionRevoked(db, {
        id: seed.connectionId,
        revokedAt: NOW,
        reason: "Revoked by the workspace",
      }),
  },
  {
    name: `${WORKSPACE_CONNECTIONS}#deleteWorkspaceConnection`,
    run: (db, _fixture, seed) =>
      deleteWorkspaceConnection(db, seed.connectionId),
  },
];

export const WORKSPACE_CONNECTIONS_COST_GROUP = registerCostGroup({
  name: "workspace-connections",
  seed: seedWorkspaceConnections,
  cases: CASES,
});
