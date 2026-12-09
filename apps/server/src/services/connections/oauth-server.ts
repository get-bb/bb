import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins/bearer";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  DEVICE_CODE_GRANT_TYPE,
  oauthDeviceAuthorization,
  oauthProvider,
} from "@better-auth/oauth-provider";
import {
  authAccounts,
  authDeviceCodes,
  authOAuthAccessTokens,
  authOAuthClientAssertions,
  authOAuthClientResources,
  authOAuthClients,
  authOAuthConsents,
  authOAuthRefreshTokens,
  authOAuthResources,
  authSessions,
  authUsers,
  authVerifications,
  deleteConnectionGrant,
  deleteExpiredAuthSessions,
  deleteOrphanConnectionClients,
  findConnectionClientIdByTokenHash,
  getActiveConnectionAccessToken,
  getConnectionGrant,
  insertAuthUserIfMissing,
  insertConnectionGrant,
  listConnectionGrants,
  type DbConnection,
  type StoredConnectionGrant,
} from "@bb/db";
import { z } from "zod";
import { peerInterfaceResource } from "./peer.js";
import {
  CONNECTION_SCOPES,
  parseConnectionScopes,
  type ConnectionScope,
} from "./scopes.js";

export { DEVICE_CODE_GRANT_TYPE };

const SHADOW_USER_EMAIL_DOMAIN = "users.bb.invalid";
const OFFLINE_ACCESS = "offline_access";
export const CONNECTION_ACCESS_TOKEN_TTL_MS = 60 * 60_000;
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 60;
const REFRESH_REUSE_INTERVAL_SECONDS = 60;
const APPROVER_BRIDGE_SESSION_SECONDS = 15 * 60;
const APPROVER_SESSION_REUSE_MARGIN_MS = 5 * 60_000;
const ACCESS_TOKEN_PREFIX = "bbwa_";
const REFRESH_TOKEN_PREFIX = "bbwr_";
export const OAUTH_LOGIN_PATH = "/oauth/sign-in";
export const OAUTH_CONSENT_PATH = "/oauth/consent";
export const OAUTH_DEVICE_PATH = "/oauth/device";
export const OAUTH_RESUME_PATH = "/oauth/resume";
export const CONNECTION_CLIENT_IP_HEADER = "x-bb-connection-client-ip";
const ORPHAN_CLIENT_AGE_MS = 60 * 60_000;

export interface OAuthError {
  error: string;
  error_description: string;
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: OAuthError };

export interface ConsentView {
  clientId: string;
  clientName: string;
  redirectHost: string | null;
  scopes: ConnectionScope[];
}

export interface ConnectionGrantInfo {
  id: string;
  clientId: string;
  label: string;
  userId: string;
  scopes: string[];
  remoteServerId: string | null;
  createdAt: number;
  lastUsedAt: number;
}

export interface ConnectionApprovedNotice {
  userId: string;
  clientId: string;
  clientName: string;
  scopes: ConnectionScope[];
}

export interface VerifiedConnectionToken {
  id: string;
  userId: string;
  scopes: ConnectionScope[];
}

export interface OAuthServer {
  handle(request: Request, approverUserId: string | null): Promise<Response>;
  metadata(request: Request): Promise<Record<string, unknown>>;
  consentView(oauthQuery: string): Promise<Result<ConsentView>>;
  decideConsent(
    request: Headers,
    approverUserId: string,
    oauthQuery: string,
    approve: boolean,
  ): Promise<Result<{ url: string }>>;
  deviceConsentView(
    request: Headers,
    approverUserId: string,
    userCode: string,
  ): Promise<Result<ConsentView>>;
  decideDevice(
    request: Headers,
    approverUserId: string,
    userCode: string,
    approve: boolean,
  ): Promise<Result<{ approved: boolean; clientName: string }>>;
  verifyAccessToken(token: string): VerifiedConnectionToken | null;
  getGrant(id: string): StoredConnectionGrant | null;
  listGrants(): ConnectionGrantInfo[];
  revokeGrant(id: string): boolean;
  onGrantRevoked(listener: (grantId: string) => void): void;
  onConnectionApproved(
    listener: (notice: ConnectionApprovedNotice) => void,
  ): void;
  sweep(): void;
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function storedTokenHash(token: string, prefix: string): string {
  return sha256Base64Url(
    token.startsWith(prefix) ? token.slice(prefix.length) : token,
  );
}

const apiErrorSchema = z.object({
  body: z
    .object({
      error: z.string().optional(),
      error_description: z.string().optional(),
      message: z.string().optional(),
      code: z.string().optional(),
    })
    .optional(),
  status: z.union([z.string(), z.number()]).optional(),
});

function toOAuthError(error: unknown): OAuthError {
  const parsed = apiErrorSchema.safeParse(error);
  const body = parsed.success ? parsed.data.body : undefined;
  return {
    error: body?.error ?? body?.code ?? "invalid_request",
    error_description:
      body?.error_description ??
      body?.message ??
      (error instanceof Error ? error.message : "Request failed"),
  };
}

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: toOAuthError(error) };
  }
}

function grantInfo(grant: StoredConnectionGrant): ConnectionGrantInfo {
  return {
    id: grant.id,
    clientId: grant.id,
    label: grant.label,
    userId: grant.userId,
    scopes: connectionScopesOf(grant.scopes.join(" ")),
    remoteServerId: grant.remoteServerId,
    createdAt: grant.createdAt,
    lastUsedAt: grant.lastUsedAt,
  };
}

function connectionScopesOf(scope: string | undefined): ConnectionScope[] {
  return parseConnectionScopes(
    (scope ?? "")
      .split(/\s+/u)
      .filter((value) => value !== OFFLINE_ACCESS)
      .join(" "),
  ).scopes;
}

const RATE_LIMIT_PRUNE_SIZE = 1000;

function createRateLimitStore() {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      const at = Date.now();
      if (windows.size > RATE_LIMIT_PRUNE_SIZE) {
        for (const [entryKey, entry] of windows) {
          if (entry.resetAt <= at) windows.delete(entryKey);
        }
      }
      const entry = windows.get(key);
      if (entry === undefined || entry.resetAt <= at) {
        windows.set(key, { count: 1, resetAt: at + rule.window * 1000 });
        return { allowed: true, retryAfter: null };
      }
      if (entry.count >= rule.max) {
        return {
          allowed: false,
          retryAfter: Math.ceil((entry.resetAt - at) / 1000),
        };
      }
      entry.count += 1;
      return { allowed: true, retryAfter: null };
    },
  };
}

function createConnectionAuth(
  db: DbConnection,
  secret: string,
  peerResource: string,
) {
  return betterAuth({
    baseURL: { allowedHosts: ["*"], protocol: "auto" },
    basePath: "/",
    secret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        oauthClient: authOAuthClients,
        oauthResource: authOAuthResources,
        oauthClientResource: authOAuthClientResources,
        oauthRefreshToken: authOAuthRefreshTokens,
        oauthAccessToken: authOAuthAccessTokens,
        oauthConsent: authOAuthConsents,
        oauthClientAssertion: authOAuthClientAssertions,
        deviceCode: authDeviceCodes,
      },
    }),
    advanced: {
      database: { validateSchema: false },
      ipAddress: { ipAddressHeaders: [CONNECTION_CLIENT_IP_HEADER] },
    },
    rateLimit: { enabled: true, customStorage: createRateLimitStore() },
    session: { expiresIn: APPROVER_BRIDGE_SESSION_SECONDS },
    telemetry: { enabled: false },
    plugins: [
      bearer(),
      oauthProvider({
        loginPage: OAUTH_LOGIN_PATH,
        consentPage: OAUTH_CONSENT_PATH,
        scopes: [...CONNECTION_SCOPES, OFFLINE_ACCESS],
        resources: [
          { identifier: peerResource, name: "bb workspace peer interface" },
        ],
        clientRegistrationDefaultResources: [peerResource],
        enforcePerClientResources: true,
        disableJwtPlugin: true,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        grantTypes: [
          "authorization_code",
          "refresh_token",
          DEVICE_CODE_GRANT_TYPE,
        ],
        accessTokenExpiresIn: CONNECTION_ACCESS_TOKEN_TTL_MS / 1000,
        refreshTokenExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
        refreshTokenReuseInterval: REFRESH_REUSE_INTERVAL_SECONDS,
        rateLimit: { token: { window: 60, max: 120 } },
        prefix: {
          opaqueAccessToken: ACCESS_TOKEN_PREFIX,
          refreshToken: REFRESH_TOKEN_PREFIX,
        },
      }),
      oauthDeviceAuthorization({
        verificationUri: OAUTH_DEVICE_PATH,
        expiresIn: "10m",
        interval: "5s",
      }),
    ],
  });
}

export function createOAuthServer(args: {
  db: DbConnection;
  secret: () => Promise<string>;
  serverId: () => string;
  now?: () => number;
}): OAuthServer {
  const now = args.now ?? Date.now;
  const revokeListeners = new Set<(grantId: string) => void>();
  const approvedListeners = new Set<
    (notice: ConnectionApprovedNotice) => void
  >();
  const announceApproval = (notice: ConnectionApprovedNotice): void => {
    for (const listener of approvedListeners) listener(notice);
  };
  let authPromise: Promise<ReturnType<typeof createConnectionAuth>> | null =
    null;
  const getAuth = () => {
    authPromise ??= args
      .secret()
      .then((secret) =>
        createConnectionAuth(
          args.db,
          secret,
          peerInterfaceResource(args.serverId()),
        ),
      );
    return authPromise;
  };

  const approverSessions = new Map<
    string,
    { token: string; expiresAt: number }
  >();
  const approverHeaders = async (
    request: Headers,
    userId: string,
  ): Promise<Headers> => {
    let session = approverSessions.get(userId);
    if (
      session === undefined ||
      session.expiresAt - APPROVER_SESSION_REUSE_MARGIN_MS <= now()
    ) {
      insertAuthUserIfMissing(args.db, {
        id: userId,
        name: userId,
        email: `${userId}@${SHADOW_USER_EMAIL_DOMAIN}`,
        now: new Date(now()),
      });
      const context = await (await getAuth()).$context;
      const created = await context.internalAdapter.createSession(userId);
      session = {
        token: created.token,
        expiresAt: created.expiresAt.getTime(),
      };
      approverSessions.set(userId, session);
    }
    const headers = new Headers(request);
    headers.set("authorization", `Bearer ${session.token}`);
    return headers;
  };

  const recordApproval = async (
    userId: string,
    clientId: string,
    scope: string | undefined,
  ): Promise<void> => {
    insertConnectionGrant(args.db, { clientId, userId, at: now() });
    announceApproval({
      userId,
      clientId,
      clientName: await clientName(clientId),
      scopes: connectionScopesOf(scope),
    });
  };

  const revokeGrant = (id: string): boolean => {
    const removed = deleteConnectionGrant(args.db, id);
    if (removed) for (const listener of revokeListeners) listener(id);
    return removed;
  };

  const clientName = async (clientId: string): Promise<string> => {
    const context = await (await getAuth()).$context;
    const client = await context.adapter.findOne<{ name: string | null }>({
      model: "oauthClient",
      where: [{ field: "clientId", value: clientId }],
    });
    return client?.name ?? clientId;
  };

  return {
    async handle(request, approverUserId) {
      const path = new URL(request.url).pathname;
      if (path === "/oauth2/revoke" && request.method === "POST") {
        const form = new URLSearchParams(await request.clone().text());
        const token = form.get("token");
        const response = await (await getAuth()).handler(request);
        if (token !== null && response.ok) {
          const clientId =
            findConnectionClientIdByTokenHash(
              args.db,
              storedTokenHash(token, ACCESS_TOKEN_PREFIX),
            ) ??
            findConnectionClientIdByTokenHash(
              args.db,
              storedTokenHash(token, REFRESH_TOKEN_PREFIX),
            );
          if (clientId !== null) revokeGrant(clientId);
        }
        return response;
      }
      if (approverUserId === null) return (await getAuth()).handler(request);
      const headers = await approverHeaders(request.headers, approverUserId);
      return (await getAuth()).handler(new Request(request, { headers }));
    },

    async metadata(request) {
      const response = await (
        await getAuth()
      ).handler(
        new Request(
          new URL("/.well-known/oauth-authorization-server", request.url),
          {
            headers: request.headers,
          },
        ),
      );
      const body: unknown = await response.json();
      return z.record(z.string(), z.unknown()).parse(body);
    },

    async consentView(oauthQuery) {
      const query = new URLSearchParams(oauthQuery);
      const clientId = query.get("client_id");
      if (clientId === null) {
        return {
          ok: false,
          error: {
            error: "invalid_request",
            error_description: "client_id is missing",
          },
        };
      }
      const redirectUri = query.get("redirect_uri");
      return {
        ok: true,
        value: {
          clientId,
          clientName: await clientName(clientId),
          redirectHost: redirectUri === null ? null : new URL(redirectUri).host,
          scopes: connectionScopesOf(query.get("scope") ?? undefined),
        },
      };
    },

    async decideConsent(request, approverUserId, oauthQuery, approve) {
      return attempt(async () => {
        const headers = await approverHeaders(request, approverUserId);
        headers.set("content-type", "application/json");
        headers.delete("content-length");
        const host = headers.get("host") ?? "localhost";
        const protocol = headers.get("x-forwarded-proto") ?? "http";
        const response = await (
          await getAuth()
        ).handler(
          new Request(`${protocol}://${host}/oauth2/consent`, {
            method: "POST",
            headers,
            body: JSON.stringify({ accept: approve, oauth_query: oauthQuery }),
          }),
        );
        const location = response.headers.get("location");
        let url: string;
        if (location !== null) {
          url = location;
        } else {
          const text = await response.text();
          const body: unknown = text.length > 0 ? JSON.parse(text) : null;
          if (!response.ok) {
            throw new Error(
              `consent failed with HTTP ${response.status}: ${text || "(empty)"}`,
            );
          }
          url = z.object({ url: z.string() }).parse(body).url;
        }
        const query = new URLSearchParams(oauthQuery);
        const clientId = query.get("client_id");
        if (
          approve &&
          clientId !== null &&
          new URL(url).searchParams.has("code")
        ) {
          await recordApproval(
            approverUserId,
            clientId,
            query.get("scope") ?? undefined,
          );
        }
        return { url };
      });
    },

    async deviceConsentView(request, approverUserId, userCode) {
      return attempt(async () => {
        const verified = await (
          await getAuth()
        ).api.deviceVerify({
          query: { user_code: userCode },
          headers: await approverHeaders(request, approverUserId),
        });
        const parsed = z
          .object({
            status: z.string(),
            client_id: z.string().optional(),
            scope: z.string().optional(),
          })
          .parse(verified);
        if (parsed.status !== "pending" || parsed.client_id === undefined) {
          throw new Error("That code was already used");
        }
        return {
          clientId: parsed.client_id,
          clientName: await clientName(parsed.client_id),
          redirectHost: null,
          scopes: connectionScopesOf(parsed.scope),
        };
      });
    },

    async decideDevice(request, approverUserId, userCode, approve) {
      return attempt(async () => {
        const headers = await approverHeaders(request, approverUserId);
        const verified = z
          .object({
            client_id: z.string().optional(),
            scope: z.string().optional(),
          })
          .parse(
            await (
              await getAuth()
            ).api.deviceVerify({
              query: { user_code: userCode },
              headers,
            }),
          );
        if (approve) {
          await (
            await getAuth()
          ).api.deviceApprove({ body: { userCode }, headers });
        } else {
          await (
            await getAuth()
          ).api.deviceDeny({ body: { userCode }, headers });
        }
        const name =
          verified.client_id === undefined
            ? "unknown client"
            : await clientName(verified.client_id);
        if (approve && verified.client_id !== undefined) {
          await recordApproval(
            approverUserId,
            verified.client_id,
            verified.scope,
          );
        }
        return { approved: approve, clientName: name };
      });
    },

    verifyAccessToken(token) {
      if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null;
      const row = getActiveConnectionAccessToken(
        args.db,
        storedTokenHash(token, ACCESS_TOKEN_PREFIX),
        now(),
      );
      if (row === null) return null;
      if (!row.resources.includes(peerInterfaceResource(args.serverId()))) {
        return null;
      }
      return {
        id: row.clientId,
        userId: row.userId,
        scopes: connectionScopesOf(row.scopes.join(" ")),
      };
    },

    getGrant(id) {
      return getConnectionGrant(args.db, id, now());
    },

    listGrants() {
      return listConnectionGrants(args.db, now()).map(grantInfo);
    },

    revokeGrant,

    onGrantRevoked(listener) {
      revokeListeners.add(listener);
    },

    onConnectionApproved(listener) {
      approvedListeners.add(listener);
    },

    sweep() {
      deleteExpiredAuthSessions(args.db, now());
      deleteOrphanConnectionClients(args.db, {
        createdBefore: now() - ORPHAN_CLIENT_AGE_MS,
        now: now(),
      });
    },
  };
}
