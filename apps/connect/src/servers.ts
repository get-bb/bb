import { and, eq, isNull } from "drizzle-orm";
import {
  SERVER_CREDENTIAL_CACHE_TTL_MS,
  SERVER_OFFLINE_AFTER_MS,
  ServerCredentialCache,
  isLive,
  server,
  serverMember,
  sha256Hex,
  tunnelConnectedLookup,
  type ConnectDb,
  type TunnelConnectedLookup,
  first,
  user,
} from "@bb/connect-db";
import { openGateDb } from "./connect-db.js";
import {
  parseCookie,
  verifyMachineCredential,
  verifySessionCookieDetails,
} from "./session.js";
import {
  invalidateDesktopSessionGrant,
  issueDesktopSessionCookie,
  recordDesktopSessionUse,
  type DesktopSessionAccount,
} from "./desktop-session.js";
import { resolveConnectRuntime } from "./cloud-dev.js";
import { jsonResponse, methodNotAllowed } from "./json-response.js";
import { MACHINE_CREDENTIAL_HEADER } from "./protocol-headers.js";
import type { Env } from "./tunnel-do.js";

const serverCredentials = new ServerCredentialCache(
  SERVER_CREDENTIAL_CACHE_TTL_MS,
);

export function resolvePresentedServer(credential: string, db: ConnectDb) {
  return serverCredentials.resolve(db, credential);
}

export async function verifyServerCredential(
  credential: string,
  db: ConnectDb,
): Promise<string | null> {
  return (await serverCredentials.resolve(db, credential))?.userId ?? null;
}

export async function revokeServerCredential(
  credential: string,
  db: ConnectDb,
): Promise<{ subdomain: string } | null> {
  const presented = credential.trim();
  if (!presented) return null;

  const credentialHash = await sha256Hex(presented);
  const revoked = await first(
    db
      .update(server)
      .set({ credentialHash: null, revokedAt: new Date() })
      .where(
        and(
          eq(server.credentialHash, credentialHash),
          isNull(server.revokedAt),
        ),
      )
      .returning({ subdomain: server.subdomain }),
  );
  serverCredentials.forget(presented);
  invalidateDesktopSessionGrant({ kind: "server", credentialHash });
  return revoked ?? null;
}

export async function resolveAccount(
  request: Request,
  secret: string,
  db: ConnectDb,
  sessionCookieName: string,
): Promise<DesktopSessionAccount | null> {
  const presented = request.headers.get(MACHINE_CREDENTIAL_HEADER) ?? "";
  if (presented) {
    const machineUserId = await verifyMachineCredential(presented, db);
    if (machineUserId) {
      return {
        userId: machineUserId,
        grant: { kind: "machine", credentialHash: await sha256Hex(presented) },
      };
    }
    const serverUserId = await verifyServerCredential(presented, db);
    if (serverUserId) {
      return {
        userId: serverUserId,
        grant: { kind: "server", credentialHash: await sha256Hex(presented) },
      };
    }
  }

  const cookie = parseCookie(request.headers.get("cookie"), sessionCookieName);
  if (!cookie) return null;
  const verified = await verifySessionCookieDetails(cookie, secret, db);
  return verified
    ? {
        userId: verified.userId,
        grant: { kind: "session", sessionId: verified.sessionId },
      }
    : null;
}

interface AccountServerListing {
  handle: string;
  name: string;
  live: boolean;
}

const listedColumns = {
  subdomain: server.subdomain,
  name: server.name,
  lastSeenAt: server.lastSeenAt,
  credentialHash: server.credentialHash,
  revokedAt: server.revokedAt,
};

export async function listAccountServers(
  db: ConnectDb,
  userId: string,
  now: number = Date.now(),
  tunnelConnected: TunnelConnectedLookup | null = null,
): Promise<AccountServerListing[]> {
  const rows = await db
    .select(listedColumns)
    .from(server)
    .where(eq(server.userId, userId));
  return listings(rows, now, tunnelConnected);
}

/** Servers of other people that this account may open. */
export async function listSharedServers(
  db: ConnectDb,
  userId: string,
  now: number = Date.now(),
  tunnelConnected: TunnelConnectedLookup | null = null,
): Promise<(AccountServerListing & { owner: string })[]> {
  const rows = await db
    .select({ ...listedColumns, owner: user.name })
    .from(serverMember)
    .innerJoin(server, eq(server.id, serverMember.serverId))
    .innerJoin(user, eq(user.id, server.userId))
    .where(and(eq(serverMember.userId, userId), isNull(server.revokedAt)));
  const listed = await listings(rows, now, tunnelConnected);
  return listed.map((listing, index) => ({
    ...listing,
    owner: rows[index]!.owner,
  }));
}

function listings(
  rows: readonly {
    subdomain: string;
    name: string;
    lastSeenAt: Date | null;
    credentialHash: string | null;
    revokedAt: Date | null;
  }[],
  now: number,
  tunnelConnected: TunnelConnectedLookup | null,
): Promise<AccountServerListing[]> {
  return Promise.all(
    rows.map(async (row) => {
      const handle = row.subdomain;
      const trimmed = row.name.trim();
      const name = trimmed.length > 0 ? trimmed : handle;
      const connected = row.credentialHash != null && row.revokedAt == null;
      const live =
        connected &&
        isLive({
          lastSeenMs: row.lastSeenAt?.getTime() ?? null,
          now,
          offlineAfterMs: SERVER_OFFLINE_AFTER_MS,
          tunnelConnected:
            tunnelConnected === null ? null : await tunnelConnected(handle),
        });
      return { handle, name, live };
    }),
  );
}

async function resolveRequestAccount(request: Request, env: Env) {
  const { db } = openGateDb(env);
  const runtime = resolveConnectRuntime(env);
  const account = await resolveAccount(
    request,
    env.BETTER_AUTH_SECRET,
    db,
    runtime.sessionCookieName,
  );
  return { account, db, runtime };
}

export async function handleListAccountServers(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "GET") {
    return methodNotAllowed("GET");
  }

  const { account, db } = await resolveRequestAccount(request, env);
  if (!account) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const now = Date.now();
  const connected = tunnelConnectedLookup(env, env.TUNNEL_DO);
  const [servers, shared] = await Promise.all([
    listAccountServers(db, account.userId, now, connected),
    listSharedServers(db, account.userId, now, connected),
  ]);
  return jsonResponse({ servers, shared }, 200);
}

export async function handleDisconnectServer(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }

  const { db } = openGateDb(env);
  const credential = request.headers.get(MACHINE_CREDENTIAL_HEADER) ?? "";
  const revoked = await revokeServerCredential(credential, db);
  if (!revoked) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  try {
    const stub = env.TUNNEL_DO.get(env.TUNNEL_DO.idFromName(revoked.subdomain));
    await stub.fetch("https://tunnel/__control/close");
  } catch {}
  return Response.json({ ok: true });
}

export async function handleCreateDesktopSession(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }
  const { account, db, runtime } = await resolveRequestAccount(request, env);
  if (!account) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  await recordDesktopSessionUse(account.grant, db);
  const cookie = await issueDesktopSessionCookie(account, {
    baseDomain: env.BASE_DOMAIN,
    name: runtime.desktopSessionCookieName,
    secret: env.BETTER_AUTH_SECRET,
  });
  return jsonResponse({ cookie }, 200);
}
