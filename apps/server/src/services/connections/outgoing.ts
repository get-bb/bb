import { createHash, randomBytes } from "node:crypto";
import {
  createWorkspaceConnectionId,
  deleteWorkspaceConnection,
  getWorkspaceConnection,
  getWorkspaceConnectionByName,
  getWorkspaceConnectionByRemoteServerId,
  insertWorkspaceConnection,
  listWorkspaceConnections,
  markWorkspaceConnectionRevoked,
  setWorkspaceConnectionRoutes,
  type DbConnection,
  type StoredWorkspaceConnection,
} from "@bb/db";
import { WORKSPACE_CONNECTIONS_DISABLED_CODE } from "@bb/server-contract";
import { WebSocket } from "ws";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { ServerLogger } from "../../types.js";
import type { ConnectionLocalState, ConnectionTokens } from "./local-state.js";
import { DEVICE_CODE_GRANT_TYPE } from "./oauth-server.js";
import { parseConnectionScopes } from "./scopes.js";
import {
  CONNECTION_REVOKED_CLOSE_CODE,
  PeerRequestError,
  createConnectionPeer,
  httpResponseResultSchema,
  peerInterfaceResource,
  type ConnectionPeer,
  type HttpRequestParams,
  type HttpResponseResult,
  type PeerHello,
} from "./peer.js";
import {
  INSECURE_WORKSPACE_URL_MESSAGE,
  isSecureWorkspaceUrl,
} from "./secure-url.js";

const FLOW_TTL_MS = 10 * 60_000;
const PING_INTERVAL_MS = 20_000;
const PING_TIMEOUT_MS = 10_000;
const REFRESH_SKEW_MS = 60_000;
const MAX_RETRY_DELAY_MS = 30_000;
const HTTP_TIMEOUT_MS = 15_000;
const PROXY_TIMEOUT_MS = 5 * 60_000;
const LOCATE_CACHE_MAX = 500;
export const CONNECTION_CALLBACK_PATH = "/api/v1/connections/oauth/callback";

const metadataSchema = z.object({
  issuer: z.string().url(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  device_authorization_endpoint: z.string().url(),
  registration_endpoint: z.string().url(),
  revocation_endpoint: z.string().url(),
  bb_connection_endpoint: z.string().url(),
  bb_server_id: z.string().min(1),
  scopes_supported: z.array(z.string()),
});
type AuthorizationServerMetadata = z.infer<typeof metadataSchema>;

const OFFLINE_ACCESS_SCOPE = "offline_access";
const DEVICE_CLIENT_REDIRECT_URI = "http://127.0.0.1/unused";

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  scope: z.string(),
});
type TokenSet = z.infer<typeof tokenResponseSchema>;

const oauthErrorSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

const deviceAuthorizationSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  verification_uri_complete: z.string().url(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive(),
});

const registeredClientSchema = z.object({ client_id: z.string().min(1) });

export type ConnectionStatus =
  | "connecting"
  | "connected"
  | "offline"
  | "revoked"
  | "held";

export const CONNECTIONS_HELD_MESSAGE =
  "This bb's data directory was copied or restored, so its workspace connections are held. If this is the copy you keep, run `bb connection resume` and open the link it prints in a signed-in browser or the desktop app.";

const routesNoteSchema = z.object({ urls: z.array(z.string()) });

export interface WorkspaceConnectionInfo {
  id: string;
  name: string;
  url: string;
  scopes: string[];
  status: ConnectionStatus;
  lastError: string | null;
  remoteServerId: string;
  remoteLabel: string | null;
  remoteVersion: string | null;
  createdAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
}

export type SignInFlowState =
  | { status: "pending" }
  | { status: "connected"; connection: WorkspaceConnectionInfo }
  | { status: "failed"; message: string };

interface PendingFlow {
  id: string;
  name: string;
  scopes: string[];
  metadata: AuthorizationServerMetadata;
  clientId: string;
  expiresAt: number;
  state: SignInFlowState;
  browser: { verifier: string; redirectUri: string } | null;
}

interface LiveConnection {
  id: string;
  status: ConnectionStatus;
  lastError: string | null;
  socket: WebSocket | null;
  peer: ConnectionPeer | null;
  hello: PeerHello | null;
  attempts: number;
  retryTimer: NodeJS.Timeout | null;
  pingTimer: NodeJS.Timeout | null;
  dialing: boolean;
  forceRefresh: boolean;
  candidateOffset: number;
  url: string | null;
}

class OAuthRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface OutgoingConnections {
  start(): void;
  resume(): Promise<WorkspaceConnectionInfo[]>;
  stop(): void;
  beginBrowserSignIn(args: {
    url: string;
    name: string | null;
    scopes: readonly string[];
    callbackOrigin: string;
  }): Promise<{ flowId: string; authorizationUrl: string }>;
  completeBrowserSignIn(args: {
    state: string | undefined;
    code: string | undefined;
    error: string | undefined;
  }): Promise<SignInFlowState>;
  beginDeviceSignIn(args: {
    url: string;
    name: string | null;
    scopes: readonly string[];
  }): Promise<{
    flowId: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string;
    expiresAt: number;
  }>;
  flowState(flowId: string): SignInFlowState | null;
  list(): WorkspaceConnectionInfo[];
  get(idOrName: string): WorkspaceConnectionInfo;
  remove(idOrName: string): Promise<{ remoteRevoked: boolean }>;
  reconnect(idOrName: string): WorkspaceConnectionInfo;
  request(
    idOrName: string,
    params: HttpRequestParams,
  ): Promise<HttpResponseResult>;
  locateThread(threadId: string): Promise<WorkspaceConnectionInfo | null>;
}

function parseWorkspaceUrl(raw: string): URL {
  if (raw.includes("://")) return new URL(raw);
  const secure = new URL(`https://${raw}`);
  return isSecureWorkspaceUrl(new URL(`http://${secure.host}`))
    ? new URL(`http://${raw}`)
    : secure;
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = parseWorkspaceUrl(raw);
  } catch {
    throw new ApiError(400, "invalid_workspace_url", `"${raw}" is not a URL`);
  }
  if (!isSecureWorkspaceUrl(url)) {
    throw new ApiError(
      400,
      "insecure_workspace_url",
      INSECURE_WORKSPACE_URL_MESSAGE,
    );
  }
  return url.origin;
}

function sameOriginEndpoints(metadata: AuthorizationServerMetadata): boolean {
  const socket = new URL(metadata.bb_connection_endpoint);
  socket.protocol = socket.protocol === "wss:" ? "https:" : "http:";
  return [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.device_authorization_endpoint,
    metadata.registration_endpoint,
    metadata.revocation_endpoint,
    socket.toString(),
  ].every((endpoint) => new URL(endpoint).origin === metadata.issuer);
}

function defaultName(url: string): string {
  const parsed = new URL(url);
  return parsed.port ? `${parsed.hostname}-${parsed.port}` : parsed.hostname;
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new OAuthRequestError(
      "invalid_response",
      `Expected JSON from ${response.url} (HTTP ${response.status})`,
    );
  }
}

async function postForm(
  url: string,
  form: Record<string, string>,
): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const body = await readJson(response);
  if (!response.ok) {
    const parsed = oauthErrorSchema.safeParse(body);
    throw new OAuthRequestError(
      parsed.success ? parsed.data.error : "http_error",
      parsed.success
        ? (parsed.data.error_description ?? parsed.data.error)
        : `HTTP ${response.status}`,
    );
  }
  return body;
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (!(cause instanceof Error)) return error.message;
  const code = Reflect.get(cause, "code");
  const detail =
    cause.message.length > 0
      ? cause.message
      : typeof code === "string"
        ? code
        : cause.name;
  return `${error.message} (${detail})`;
}

export function createOutgoingConnections(args: {
  db: DbConnection;
  logger: ServerLogger;
  localState: ConnectionLocalState;
  self: () => Omit<PeerHello, "t" | "interface">;
}): OutgoingConnections {
  const flows = new Map<string, PendingFlow>();
  let held = false;
  const live = new Map<string, LiveConnection>();
  const metadataCache = new Map<string, AuthorizationServerMetadata>();
  const located = new Map<string, string>();
  let stopped = true;

  const discover = async (
    baseUrl: string,
    useCache: boolean,
  ): Promise<AuthorizationServerMetadata> => {
    const cached = useCache ? metadataCache.get(baseUrl) : undefined;
    if (cached !== undefined) return cached;
    let response: Response;
    try {
      response = await fetch(
        `${baseUrl}/.well-known/oauth-authorization-server`,
        { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) },
      );
    } catch (error) {
      throw new ApiError(
        502,
        "workspace_unreachable",
        `Could not reach ${baseUrl}: ${describeError(error)}`,
      );
    }
    if (!response.ok) {
      const refusal = oauthErrorSchema.safeParse(
        await response.json().catch(() => null),
      );
      if (
        refusal.success &&
        refusal.data.error === WORKSPACE_CONNECTIONS_DISABLED_CODE
      ) {
        throw new ApiError(
          502,
          WORKSPACE_CONNECTIONS_DISABLED_CODE,
          `${baseUrl} has workspace connections turned off: its owner must turn on the workspaceConnections experiment there.`,
        );
      }
      throw new ApiError(
        502,
        "workspace_metadata_missing",
        `${baseUrl} did not serve OAuth authorization-server metadata (HTTP ${response.status}). Is it a bb workspace new enough to accept connections?`,
      );
    }
    const parsed = metadataSchema.safeParse(await readJson(response));
    if (!parsed.success) {
      throw new ApiError(
        502,
        "workspace_metadata_invalid",
        `${baseUrl} served metadata without a bb connection endpoint`,
      );
    }
    if (parsed.data.issuer !== baseUrl) {
      throw new ApiError(
        502,
        "workspace_issuer_mismatch",
        `${baseUrl} says its issuer is ${parsed.data.issuer}. Connect with that URL instead.`,
      );
    }
    if (!sameOriginEndpoints(parsed.data)) {
      throw new ApiError(
        502,
        "workspace_metadata_invalid",
        `${baseUrl} advertised endpoints on another origin`,
      );
    }
    metadataCache.set(baseUrl, parsed.data);
    return parsed.data;
  };

  const register = async (
    metadata: AuthorizationServerMetadata,
    redirectUris: string[],
  ): Promise<string> => {
    const response = await fetch(metadata.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: args.self().label,
        redirect_uris:
          redirectUris.length > 0 ? redirectUris : [DEVICE_CLIENT_REDIRECT_URI],
        grant_types:
          redirectUris.length > 0
            ? ["authorization_code", "refresh_token"]
            : [DEVICE_CODE_GRANT_TYPE, "refresh_token"],
        token_endpoint_auth_method: "none",
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const body = await readJson(response);
    const parsed = registeredClientSchema.safeParse(body);
    if (!response.ok || !parsed.success) {
      const error = oauthErrorSchema.safeParse(body);
      throw new ApiError(
        502,
        "workspace_registration_failed",
        `The workspace refused client registration: ${error.success ? (error.data.error_description ?? error.data.error) : `HTTP ${response.status}`}`,
      );
    }
    return parsed.data.client_id;
  };

  const resolveRow = (idOrName: string): StoredWorkspaceConnection => {
    const row =
      getWorkspaceConnection(args.db, idOrName) ??
      getWorkspaceConnectionByName(args.db, idOrName);
    if (row === null) {
      throw new ApiError(
        404,
        "workspace_connection_not_found",
        `No connected workspace is named or has id "${idOrName}". Run \`bb connection list\`.`,
      );
    }
    return row;
  };

  const liveFor = (id: string): LiveConnection => {
    let entry = live.get(id);
    if (entry === undefined) {
      entry = {
        id,
        status: "offline",
        lastError: null,
        socket: null,
        peer: null,
        hello: null,
        attempts: 0,
        retryTimer: null,
        pingTimer: null,
        dialing: false,
        forceRefresh: false,
        candidateOffset: 0,
        url: null,
      };
      live.set(id, entry);
    }
    return entry;
  };

  const info = (row: StoredWorkspaceConnection): WorkspaceConnectionInfo => {
    const entry = live.get(row.id);
    return {
      id: row.id,
      name: row.name,
      url: entry?.url ?? row.url,
      scopes: parseConnectionScopes(row.scopes.join(" ")).scopes,
      status:
        row.revokedAt !== null
          ? "revoked"
          : held
            ? "held"
            : (entry?.status ?? "offline"),
      lastError: held ? CONNECTIONS_HELD_MESSAGE : (entry?.lastError ?? null),
      remoteServerId: row.remoteServerId,
      remoteLabel: entry?.hello?.label ?? null,
      remoteVersion: entry?.hello?.version ?? null,
      createdAt: row.createdAt,
      revokedAt: row.revokedAt,
      revokedReason: row.revokedReason,
    };
  };

  const teardown = (entry: LiveConnection): void => {
    if (entry.retryTimer !== null) clearTimeout(entry.retryTimer);
    if (entry.pingTimer !== null) clearInterval(entry.pingTimer);
    entry.retryTimer = null;
    entry.pingTimer = null;
    entry.peer?.close("connection closed");
    entry.peer = null;
    const socket = entry.socket;
    entry.socket = null;
    if (socket !== null) {
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.terminate();
    }
  };

  const markRevoked = (id: string, reason: string): void => {
    const entry = liveFor(id);
    teardown(entry);
    entry.status = "revoked";
    entry.lastError = reason;
    if (getWorkspaceConnection(args.db, id)?.revokedAt === null) {
      markWorkspaceConnectionRevoked(args.db, {
        id,
        revokedAt: Date.now(),
        reason,
      });
      args.logger.info(
        { connectionId: id, reason },
        "Workspace connection revoked",
      );
    }
    for (const [threadId, connectionId] of located) {
      if (connectionId === id) located.delete(threadId);
    }
  };

  const scheduleRetry = (entry: LiveConnection, error: string): void => {
    teardown(entry);
    entry.status = "offline";
    entry.lastError = error;
    if (stopped) return;
    const delay = Math.min(1000 * 2 ** entry.attempts, MAX_RETRY_DELAY_MS);
    entry.attempts += 1;
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      void dial(entry.id);
    }, delay);
    entry.retryTimer.unref();
  };

  const storedTokens = (tokens: TokenSet): ConnectionTokens => ({
    accessToken: tokens.access_token,
    accessExpiresAt: Date.now() + tokens.expires_in * 1000,
    refreshToken: tokens.refresh_token,
  });

  const freshAccessToken = async (
    row: StoredWorkspaceConnection,
    metadata: AuthorizationServerMetadata,
    force: boolean,
  ): Promise<string> => {
    const current = await args.localState.readTokens(row.id);
    if (current === null) {
      throw new OAuthRequestError(
        "invalid_grant",
        "This bb has no tokens for the connection",
      );
    }
    if (!force && current.accessExpiresAt - REFRESH_SKEW_MS > Date.now()) {
      return current.accessToken;
    }
    const tokens = tokenResponseSchema.parse(
      await postForm(metadata.token_endpoint, {
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: row.clientId,
        resource: peerInterfaceResource(metadata.bb_server_id),
      }),
    );
    await args.localState.writeTokens(row.id, storedTokens(tokens));
    return tokens.access_token;
  };

  const candidateUrls = (
    row: StoredWorkspaceConnection,
    entry: LiveConnection,
  ): string[] => {
    const unique = [...new Set([row.url, ...row.routes])].filter((url) =>
      isSecureWorkspaceUrl(new URL(url)),
    );
    const offset = entry.candidateOffset % Math.max(unique.length, 1);
    return [...unique.slice(offset), ...unique.slice(0, offset)];
  };

  const reachTarget = async (
    row: StoredWorkspaceConnection,
    entry: LiveConnection,
  ): Promise<{ url: string; metadata: AuthorizationServerMetadata }> => {
    const failures: string[] = [];
    for (const [index, url] of candidateUrls(row, entry).entries()) {
      try {
        const metadata = await discover(url, entry.attempts === 0);
        if (metadata.bb_server_id !== row.remoteServerId) {
          throw new Error(
            `${url} is a different bb than the one you connected`,
          );
        }
        entry.candidateOffset += index;
        return { url, metadata };
      } catch (error) {
        failures.push(describeError(error));
      }
    }
    throw new Error(failures.join("; "));
  };

  const handleOpen = (
    entry: LiveConnection,
    socket: WebSocket,
    row: StoredWorkspaceConnection,
  ): void => {
    entry.status = "connected";
    entry.lastError = null;
    entry.attempts = 0;
    const peer = createConnectionPeer(
      { send: (text) => socket.send(text) },
      {
        onHello(hello) {
          if (hello.serverId !== row.remoteServerId) {
            scheduleRetry(
              entry,
              "the workspace answered as a different bb than the one you connected",
            );
            return;
          }
          entry.hello = hello;
        },
        async onRequest(method) {
          if (method === "ping") return { at: Date.now() };
          throw new PeerRequestError(
            "forbidden",
            "This workspace grants the connected workspace nothing beyond ping",
          );
        },
        onNote(method, params) {
          if (method === "routes") {
            const routes = routesNoteSchema.safeParse(params);
            if (!routes.success) return;
            const urls = routes.data.urls.flatMap((raw) => {
              try {
                const url = new URL(raw);
                return isSecureWorkspaceUrl(url) ? [url.origin] : [];
              } catch {
                return [];
              }
            });
            setWorkspaceConnectionRoutes(args.db, { id: row.id, routes: urls });
            return;
          }
          if (method === "revoked") {
            const reason = z.object({ reason: z.string() }).safeParse(params);
            markRevoked(
              row.id,
              reason.success ? reason.data.reason : "Revoked by the workspace",
            );
          }
        },
        onProtocolError(message) {
          scheduleRetry(entry, `protocol error: ${message}`);
        },
      },
    );
    entry.peer = peer;
    peer.hello(args.self());
    entry.pingTimer = setInterval(() => {
      peer.request("ping", null, PING_TIMEOUT_MS).catch((error: unknown) => {
        if (entry.peer === peer) {
          scheduleRetry(entry, `heartbeat failed: ${describeError(error)}`);
        }
      });
    }, PING_INTERVAL_MS);
    entry.pingTimer.unref();
    args.logger.info(
      { connectionId: row.id, name: row.name },
      "Workspace connection established",
    );
  };

  const dial = async (id: string): Promise<void> => {
    const entry = liveFor(id);
    if (stopped || held || entry.dialing || entry.socket !== null) return;
    const row = getWorkspaceConnection(args.db, id);
    if (row === null) {
      live.delete(id);
      return;
    }
    if (row.revokedAt !== null) {
      entry.status = "revoked";
      return;
    }
    entry.dialing = true;
    entry.status = "connecting";
    let token: string;
    let metadata: AuthorizationServerMetadata;
    try {
      const reached = await reachTarget(row, entry);
      metadata = reached.metadata;
      entry.url = reached.url;
      token = await freshAccessToken(row, metadata, entry.forceRefresh);
      entry.forceRefresh = false;
    } catch (error) {
      entry.dialing = false;
      if (
        error instanceof OAuthRequestError &&
        (error.code === "invalid_grant" || error.code === "invalid_client")
      ) {
        markRevoked(
          id,
          "The workspace no longer accepts this connection's sign-in. It was revoked there.",
        );
        return;
      }
      scheduleRetry(entry, describeError(error));
      return;
    }
    entry.dialing = false;
    if (stopped || getWorkspaceConnection(args.db, id) === null) return;
    const socket = new WebSocket(metadata.bb_connection_endpoint, {
      headers: { authorization: `Bearer ${token}` },
    });
    entry.socket = socket;
    socket.on("unexpected-response", (_request, response) => {
      if (entry.socket !== socket) return;
      if (response.statusCode === 401) {
        entry.forceRefresh = true;
      } else {
        entry.candidateOffset += 1;
      }
      scheduleRetry(
        entry,
        `the workspace refused the connection (HTTP ${response.statusCode})`,
      );
    });
    socket.on("open", () => {
      if (entry.socket !== socket) return;
      handleOpen(entry, socket, getWorkspaceConnection(args.db, id) ?? row);
    });
    socket.on("message", (data) => {
      if (entry.socket !== socket) return;
      entry.peer?.receive(data.toString());
    });
    socket.on("close", (code: number, reason: Buffer) => {
      if (entry.socket !== socket) return;
      if (code === CONNECTION_REVOKED_CLOSE_CODE) {
        markRevoked(id, "Revoked by the workspace");
        return;
      }
      scheduleRetry(
        entry,
        `socket closed (${code}${reason.length > 0 ? ` ${reason.toString()}` : ""})`,
      );
    });
    socket.on("error", (error) => {
      if (entry.socket !== socket) return;
      entry.lastError = describeError(error);
    });
  };

  const request = async (
    idOrName: string,
    params: HttpRequestParams,
  ): Promise<HttpResponseResult> => {
    const row = resolveRow(idOrName);
    if (row.revokedAt !== null) {
      throw new ApiError(
        409,
        "workspace_connection_revoked",
        `The connection to "${row.name}" was revoked (${row.revokedReason ?? "no reason given"}). Sign in again with \`bb connection add ${row.url} --name ${row.name}\`.`,
      );
    }
    const entry = live.get(row.id);
    if (entry?.peer == null || entry.status !== "connected") {
      throw new ApiError(
        503,
        "workspace_offline",
        `"${row.name}" is not connected${entry?.lastError ? ` (${entry.lastError})` : ""}.`,
        { retryable: true },
      );
    }
    try {
      return httpResponseResultSchema.parse(
        await entry.peer.request("http", params, PROXY_TIMEOUT_MS),
      );
    } catch (error) {
      if (error instanceof PeerRequestError) {
        throw new ApiError(
          error.code === "connection_revoked" ? 409 : 502,
          `workspace_${error.code}`,
          `"${row.name}": ${error.message}`,
        );
      }
      throw error;
    }
  };

  const forget = async (id: string): Promise<void> => {
    const entry = live.get(id);
    if (entry !== undefined) teardown(entry);
    live.delete(id);
    deleteWorkspaceConnection(args.db, id);
    await args.localState.deleteTokens(id);
    for (const [threadId, connectionId] of located) {
      if (connectionId === id) located.delete(threadId);
    }
  };

  const saveConnection = async (
    flow: PendingFlow,
    tokens: TokenSet,
  ): Promise<WorkspaceConnectionInfo> => {
    const row: StoredWorkspaceConnection = {
      id: createWorkspaceConnectionId(),
      name: flow.name,
      url: flow.metadata.issuer,
      clientId: flow.clientId,
      scopes: tokens.scope
        .split(/\s+/u)
        .filter((scope) => scope.length > 0 && scope !== OFFLINE_ACCESS_SCOPE),
      routes: [],
      remoteServerId: flow.metadata.bb_server_id,
      revokedAt: null,
      revokedReason: null,
      createdAt: Date.now(),
    };
    for (const existing of [
      getWorkspaceConnectionByName(args.db, flow.name),
      getWorkspaceConnectionByRemoteServerId(args.db, row.remoteServerId),
    ]) {
      if (existing !== null) await forget(existing.id);
    }
    await args.localState.writeTokens(row.id, storedTokens(tokens));
    insertWorkspaceConnection(args.db, row);
    if ((await args.localState.placement()) === "unrecorded") {
      await args.localState.recordPlacement();
    }
    void dial(row.id);
    return info(row);
  };

  const sweepFlows = (): void => {
    const at = Date.now();
    for (const [id, flow] of flows) {
      if (flow.expiresAt <= at) flows.delete(id);
    }
  };

  const prepareFlow = async (input: {
    url: string;
    name: string | null;
    scopes: readonly string[];
  }) => {
    sweepFlows();
    const baseUrl = normalizeBaseUrl(input.url);
    const name = (input.name ?? defaultName(baseUrl)).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(name)) {
      throw new ApiError(
        400,
        "invalid_connection_name",
        "Connection names use letters, digits, '.', '_' and '-' (up to 63 characters)",
      );
    }
    const existing = getWorkspaceConnectionByName(args.db, name);
    if (existing !== null && existing.revokedAt === null) {
      throw new ApiError(
        409,
        "connection_name_taken",
        `A connection named "${name}" already exists. Remove it first or choose another --name.`,
      );
    }
    const metadata = await discover(baseUrl, false);
    const sameServer = getWorkspaceConnectionByRemoteServerId(
      args.db,
      metadata.bb_server_id,
    );
    if (sameServer !== null && sameServer.revokedAt === null) {
      throw new ApiError(
        409,
        "workspace_already_connected",
        `This bb is already connected to that workspace as "${sameServer.name}". Remove it first to sign in again.`,
      );
    }
    const unsupported = input.scopes.filter(
      (scope) => !metadata.scopes_supported.includes(scope),
    );
    if (unsupported.length > 0) {
      throw new ApiError(
        400,
        "unsupported_scope",
        `${baseUrl} does not offer ${unsupported.join(", ")}`,
      );
    }
    return { name, metadata };
  };

  return {
    start() {
      stopped = false;
      void (async () => {
        const rows = listWorkspaceConnections(args.db);
        const placement = await args.localState.placement();
        if (placement === "unrecorded" && rows.length === 0) {
          await args.localState.recordPlacement();
        }
        held =
          placement === "moved" ||
          (placement === "unrecorded" && rows.length > 0);
        if (held) {
          args.logger.warn(
            { connections: rows.length },
            "Workspace connections are held because the data directory was copied or restored",
          );
          return;
        }
        for (const row of rows) {
          if (row.revokedAt === null) void dial(row.id);
        }
      })().catch((error: unknown) => {
        args.logger.error(
          { err: error },
          "Could not start workspace connections",
        );
      });
    },

    async resume() {
      await args.localState.recordPlacement();
      held = false;
      for (const row of listWorkspaceConnections(args.db)) {
        if (row.revokedAt === null) void dial(row.id);
      }
      return listWorkspaceConnections(args.db).map(info);
    },

    stop() {
      stopped = true;
      for (const entry of live.values()) teardown(entry);
      live.clear();
    },

    async beginBrowserSignIn(input) {
      const { name, metadata } = await prepareFlow(input);
      const redirectUri = `${input.callbackOrigin}${CONNECTION_CALLBACK_PATH}`;
      const clientId = await register(metadata, [redirectUri]);
      const { verifier, challenge } = pkcePair();
      const flowId = randomBytes(24).toString("base64url");
      flows.set(flowId, {
        id: flowId,
        name,
        scopes: [...input.scopes],
        metadata,
        clientId,
        expiresAt: Date.now() + FLOW_TTL_MS,
        state: { status: "pending" },
        browser: { verifier, redirectUri },
      });
      const authorizationUrl = new URL(metadata.authorization_endpoint);
      authorizationUrl.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: [...input.scopes, OFFLINE_ACCESS_SCOPE].join(" "),
        resource: peerInterfaceResource(metadata.bb_server_id),
        state: flowId,
      }).toString();
      return { flowId, authorizationUrl: authorizationUrl.toString() };
    },

    async completeBrowserSignIn(input) {
      sweepFlows();
      const flow =
        input.state === undefined ? undefined : flows.get(input.state);
      if (flow === undefined || flow.browser === null) {
        return {
          status: "failed",
          message:
            "This sign-in expired or was already used. Run `bb connection add` again.",
        };
      }
      if (flow.state.status !== "pending") return flow.state;
      if (input.error !== undefined || input.code === undefined) {
        flow.state = {
          status: "failed",
          message:
            input.error === "access_denied"
              ? "The sign-in was denied on the other workspace."
              : `The other workspace returned ${input.error ?? "no code"}.`,
        };
        return flow.state;
      }
      try {
        const tokens = tokenResponseSchema.parse(
          await postForm(flow.metadata.token_endpoint, {
            grant_type: "authorization_code",
            code: input.code,
            code_verifier: flow.browser.verifier,
            client_id: flow.clientId,
            redirect_uri: flow.browser.redirectUri,
            resource: peerInterfaceResource(flow.metadata.bb_server_id),
          }),
        );
        flow.state = {
          status: "connected",
          connection: await saveConnection(flow, tokens),
        };
      } catch (error) {
        flow.state = { status: "failed", message: describeError(error) };
      }
      return flow.state;
    },

    async beginDeviceSignIn(input) {
      const { name, metadata } = await prepareFlow(input);
      const clientId = await register(metadata, []);
      let device: z.infer<typeof deviceAuthorizationSchema>;
      try {
        device = deviceAuthorizationSchema.parse(
          await postForm(metadata.device_authorization_endpoint, {
            client_id: clientId,
            scope: [...input.scopes, OFFLINE_ACCESS_SCOPE].join(" "),
            resource: peerInterfaceResource(metadata.bb_server_id),
          }),
        );
      } catch (error) {
        throw new ApiError(
          502,
          "device_authorization_failed",
          `The workspace refused device sign-in: ${describeError(error)}`,
        );
      }
      const flowId = randomBytes(24).toString("base64url");
      const expiresAt = Date.now() + device.expires_in * 1000;
      const flow: PendingFlow = {
        id: flowId,
        name,
        scopes: [...input.scopes],
        metadata,
        clientId,
        expiresAt: Math.max(expiresAt, Date.now() + FLOW_TTL_MS),
        state: { status: "pending" },
        browser: null,
      };
      flows.set(flowId, flow);
      let intervalMs = device.interval * 1000;
      const poll = async (): Promise<void> => {
        if (flow.state.status !== "pending") return;
        if (Date.now() >= expiresAt) {
          flow.state = { status: "failed", message: "The code expired." };
          return;
        }
        try {
          const tokens = tokenResponseSchema.parse(
            await postForm(metadata.token_endpoint, {
              grant_type: DEVICE_CODE_GRANT_TYPE,
              device_code: device.device_code,
              client_id: clientId,
              resource: peerInterfaceResource(metadata.bb_server_id),
            }),
          );
          flow.state = {
            status: "connected",
            connection: await saveConnection(flow, tokens),
          };
          return;
        } catch (error) {
          if (error instanceof OAuthRequestError) {
            if (error.code === "slow_down") intervalMs += 1000;
            if (
              error.code !== "authorization_pending" &&
              error.code !== "slow_down"
            ) {
              flow.state = {
                status: "failed",
                message:
                  error.code === "access_denied"
                    ? "The sign-in was denied on the other workspace."
                    : error.message,
              };
              return;
            }
          } else {
            args.logger.warn(
              { err: error, flowId },
              "Device sign-in poll failed; retrying",
            );
          }
        }
        setTimeout(() => void poll(), intervalMs).unref();
      };
      setTimeout(() => void poll(), intervalMs).unref();
      return {
        flowId,
        userCode: device.user_code,
        verificationUri: device.verification_uri,
        verificationUriComplete: device.verification_uri_complete,
        expiresAt,
      };
    },

    flowState(flowId) {
      sweepFlows();
      return flows.get(flowId)?.state ?? null;
    },

    list() {
      return listWorkspaceConnections(args.db).map(info);
    },

    get(idOrName) {
      return info(resolveRow(idOrName));
    },

    async remove(idOrName) {
      const row = resolveRow(idOrName);
      const entry = live.get(row.id);
      let remoteRevoked = false;
      const tokens = await args.localState.readTokens(row.id);
      if (row.revokedAt === null && tokens !== null && !held) {
        try {
          const { metadata } = await reachTarget(row, liveFor(row.id));
          const response = await fetch(metadata.revocation_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              token: tokens.refreshToken,
              token_type_hint: "refresh_token",
              client_id: row.clientId,
            }).toString(),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
          });
          if (!response.ok) {
            throw new Error(`revocation returned HTTP ${response.status}`);
          }
          remoteRevoked = true;
        } catch (error) {
          args.logger.warn(
            { err: error, connectionId: row.id },
            "Could not revoke the connection on the other workspace",
          );
        }
      }
      if (
        !remoteRevoked &&
        entry?.peer != null &&
        entry.status === "connected"
      ) {
        entry.peer.notify("revoked", { reason: "Removed by the caller" });
      }
      await forget(row.id);
      return { remoteRevoked };
    },

    reconnect(idOrName) {
      const row = resolveRow(idOrName);
      const entry = liveFor(row.id);
      if (
        !held &&
        row.revokedAt === null &&
        entry.socket === null &&
        !entry.dialing
      ) {
        if (entry.retryTimer !== null) clearTimeout(entry.retryTimer);
        entry.retryTimer = null;
        entry.attempts = 0;
        void dial(row.id);
      }
      return info(row);
    },

    request,

    async locateThread(threadId) {
      const cached = located.get(threadId);
      if (cached !== undefined) {
        const row = getWorkspaceConnection(args.db, cached);
        if (row !== null && row.revokedAt === null) return info(row);
        located.delete(threadId);
      }
      const candidates = listWorkspaceConnections(args.db).filter(
        (row) =>
          row.revokedAt === null &&
          live.get(row.id)?.status === "connected" &&
          parseConnectionScopes(row.scopes.join(" ")).scopes.includes(
            "threads:read",
          ),
      );
      const results = await Promise.all(
        candidates.map(async (row) => {
          try {
            const response = await request(row.id, {
              method: "GET",
              path: `/api/v1/threads/${encodeURIComponent(threadId)}`,
              query: "",
              headers: { accept: "application/json" },
              bodyBase64: null,
            });
            return response.status === 200 ? row : null;
          } catch {
            return null;
          }
        }),
      );
      const owner = results.find((row) => row !== null) ?? null;
      if (owner === null) return null;
      located.set(threadId, owner.id);
      while (located.size > LOCATE_CACHE_MAX) {
        const oldest = located.keys().next();
        if (!oldest.done) located.delete(oldest.value);
      }
      return info(owner);
    },
  };
}
