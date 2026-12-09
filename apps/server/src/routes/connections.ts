import {
  publicApiRoutes,
  typedRoutes,
  WORKSPACE_CONNECTION_PAGE_PATHS,
  WORKSPACE_CONNECTIONS_DISABLED_CODE,
  WORKSPACE_CONNECTIONS_DISABLED_MESSAGE,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import { ApiError } from "../errors.js";
import {
  getRequestAccess,
  isLoopbackPeer,
  requestOrigin,
  requestUrlForDpop,
  type RequestAccessReader,
} from "../request-access.js";
import {
  getRequestSource,
  getRequestUser,
  getTrustedRemoteAddress,
} from "../request-context.js";
import type { WorkspaceConnectionsService } from "../services/connections/index.js";
import type { ConsentView } from "../services/connections/oauth-server.js";
import type { HttpRequestParams } from "../services/connections/peer.js";
import {
  INSECURE_WORKSPACE_URL_MESSAGE,
  isSecureWorkspaceUrl,
  stripBidiControls,
} from "../services/connections/secure-url.js";
import { CONNECTION_CLIENT_IP_HEADER } from "../services/connections/oauth-server.js";

type UpgradeWebSocket = ReturnType<
  typeof createNodeWebSocket
>["upgradeWebSocket"];

const PROXY_REQUEST_HEADERS = ["accept", "content-type", "x-bb-cli-request"];
const PROXY_RESPONSE_HEADERS = ["content-type", "content-disposition"];
const MAX_PROXY_BODY_BYTES = 8 * 1024 * 1024;

function assertOwner(context: RequestAccessReader): void {
  const access = getRequestAccess(context);
  if (access.kind === "owner") return;
  throw new ApiError(
    403,
    "owner_required",
    "Only this workspace's owner can manage its connections",
  );
}

const SIGNED_IN_SESSION_KINDS = new Set([
  "browser",
  "local-browser",
  "device-browser",
]);

function isSignedInAppSession(context: RequestAccessReader): boolean {
  const access = getRequestAccess(context);
  return (
    access.kind === "owner" &&
    access.via === "credential" &&
    SIGNED_IN_SESSION_KINDS.has(access.credential.kind)
  );
}

function assertSignedInAppSession(context: RequestAccessReader): void {
  if (isSignedInAppSession(context)) return;
  throw new ApiError(
    403,
    "signed_in_session_required",
    "Approving or resuming a workspace connection needs a browser or the bb desktop app signed in to this bb. The local token, the CLI and agents can't do it.",
  );
}

function assertPersonApproves(
  context: Parameters<typeof getRequestSource>[0],
): void {
  const source = getRequestSource(context);
  if (source.kind === "agent" || source.kind === "plugin") {
    throw new ApiError(
      403,
      "connection_needs_person",
      "Agents and plugins can't create or approve workspace connections. Run this yourself.",
    );
  }
}

const GATE_CLIENT_IP_HEADER = "x-bb-gate-client-ip";
const CLIENT_IP_SOURCE_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "forwarded",
  CONNECTION_CLIENT_IP_HEADER,
];

type ClientIpReader = Parameters<typeof getTrustedRemoteAddress>[0] & {
  req: { header(name: string): string | undefined };
};

function clientIpFor(context: ClientIpReader): string {
  const gate = context.req.header(GATE_CLIENT_IP_HEADER)?.trim();
  if (gate) return gate;
  const peer = getTrustedRemoteAddress(context) ?? "";
  if (isLoopbackPeer(peer)) {
    const forwarded = (context.req.header("x-forwarded-for") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .at(-1);
    if (forwarded !== undefined) return forwarded;
  }
  return peer.length > 0 ? peer : "unknown";
}

type IssuerReader = Parameters<typeof requestUrlForDpop>[0] &
  Parameters<typeof getTrustedRemoteAddress>[0];

function approvalHeaders(context: IssuerReader & ClientIpReader): Headers {
  const issuer = new URL(issuerFor(context));
  return new Headers({
    host: issuer.host,
    "x-forwarded-proto": issuer.protocol.slice(0, -1),
    [CONNECTION_CLIENT_IP_HEADER]: clientIpFor(context),
  });
}

function issuerFor(context: IssuerReader): string {
  return new URL(requestUrlForDpop(context, getTrustedRemoteAddress(context)))
    .origin;
}

function requestView(consent: ConsentView) {
  return {
    clientName: stripBidiControls(consent.clientName),
    scopes: consent.scopes,
    redirectHost: consent.redirectHost,
  };
}

function insecureIssuerResponse(context: Context): Response | null {
  if (isSecureWorkspaceUrl(new URL(issuerFor(context)))) return null;
  context.header("cache-control", "no-store");
  return context.json(
    {
      error: "invalid_request",
      error_description: INSECURE_WORKSPACE_URL_MESSAGE,
    },
    400,
  );
}

async function canonicalRequest(context: Context): Promise<Request> {
  const issuer = new URL(issuerFor(context));
  const original = new URL(context.req.url);
  const url = new URL(`${original.pathname}${original.search}`, issuer);
  const headers = new Headers(context.req.raw.headers);
  headers.set("host", issuer.host);
  headers.set("x-forwarded-proto", issuer.protocol.slice(0, -1));
  headers.delete("authorization");
  const clientIp = clientIpFor(context);
  for (const name of CLIENT_IP_SOURCE_HEADERS) headers.delete(name);
  headers.set(CONNECTION_CLIENT_IP_HEADER, clientIp);
  const method = context.req.method;
  const body =
    method === "GET" || method === "HEAD"
      ? undefined
      : await context.req.arrayBuffer();
  return new Request(url, { method, headers, body });
}

export function registerConnectionOAuthRoutes(
  app: Hono,
  connections: WorkspaceConnectionsService,
): void {
  const { oauth } = connections;

  const OAUTH_PATHS = [
    "/.well-known/oauth-authorization-server",
    "/oauth2/*",
    "/device/*",
  ];
  for (const path of OAUTH_PATHS) {
    app.use(path, async (context, next) => {
      if (connections.enabled()) return next();
      context.header("cache-control", "no-store");
      return context.json(
        {
          error: WORKSPACE_CONNECTIONS_DISABLED_CODE,
          error_description: WORKSPACE_CONNECTIONS_DISABLED_MESSAGE,
        },
        403,
      );
    });
  }

  app.use(
    "/.well-known/oauth-authorization-server",
    async (context, next) => insecureIssuerResponse(context) ?? next(),
  );
  app.use(
    "/oauth2/*",
    async (context, next) => insecureIssuerResponse(context) ?? next(),
  );
  app.use(
    "/device/*",
    async (context, next) => insecureIssuerResponse(context) ?? next(),
  );

  app.get("/.well-known/oauth-authorization-server", async (context) => {
    const issuer = issuerFor(context);
    const socket = new URL("/api/v1/connections/socket", issuer);
    socket.protocol = socket.protocol === "https:" ? "wss:" : "ws:";
    const metadata = await oauth.metadata(await canonicalRequest(context));
    context.header("cache-control", "no-store");
    return context.json({
      ...metadata,
      bb_connection_endpoint: socket.toString(),
      bb_server_id: connections.serverId(),
    });
  });

  const forward = async (context: Context): Promise<Response> => {
    const request = await canonicalRequest(context);
    const approverUserId =
      context.req.method === "GET" &&
      context.req.path === "/oauth2/authorize" &&
      isSignedInAppSession(context)
        ? getRequestUser(context)
        : null;
    return oauth.handle(request, approverUserId);
  };
  app.all("/oauth2/*", forward);
  app.all("/device/*", forward);
}

export function registerConnectionRoutes(
  app: Hono,
  connections: WorkspaceConnectionsService,
  upgradeWebSocket: UpgradeWebSocket,
): void {
  const { del, get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.connections;

  const requireEnabled = async (
    _context: Context,
    next: () => Promise<void>,
  ) => {
    if (!connections.enabled()) {
      throw new ApiError(
        403,
        WORKSPACE_CONNECTIONS_DISABLED_CODE,
        WORKSPACE_CONNECTIONS_DISABLED_MESSAGE,
      );
    }
    await next();
  };
  app.use("/connections", requireEnabled);
  app.use("/connections/*", requireEnabled);

  app.get(
    "/connections/socket",
    upgradeWebSocket((context) => {
      const authorization = context.req.header("authorization") ?? "";
      const match = /^Bearer\s+(\S+)\s*$/iu.exec(authorization);
      const grant =
        match === null ? null : connections.oauth.verifyAccessToken(match[1]!);
      if (grant === null) {
        throw new ApiError(
          401,
          "invalid_token",
          "The connection token is invalid, expired or revoked",
        );
      }
      let handlers: ReturnType<typeof connections.incoming.accept> | null =
        null;
      return {
        onOpen: (_event, socket) => {
          handlers = connections.incoming.accept(grant, {
            send: (text) => socket.send(text),
            close: (code, reason) => socket.close(code, reason),
          });
        },
        onMessage: (event) => {
          if (typeof event.data === "string") handlers?.onMessage(event.data);
        },
        onClose: () => {
          handlers?.onClose();
          handlers = null;
        },
      };
    }),
  );

  app.get("/connections/oauth/callback", async (context) => {
    const flowId = context.req.query("state");
    await connections.outgoing.completeBrowserSignIn({
      state: flowId,
      code: context.req.query("code"),
      error: context.req.query("error"),
    });
    const search =
      flowId === undefined ? "" : `?${new URLSearchParams({ flow: flowId })}`;
    context.header("cache-control", "no-store");
    return context.redirect(
      `${WORKSPACE_CONNECTION_PAGE_PATHS.signInResult}${search}`,
      302,
    );
  });

  get(routes.list, (context) => {
    assertOwner(context);
    return context.json({ connections: connections.outgoing.list() });
  });

  post(routes.startSignIn, async (context, payload) => {
    assertOwner(context);
    assertPersonApproves(context);
    context.header("cache-control", "no-store");
    if (payload.method === "browser") {
      const started = await connections.outgoing.beginBrowserSignIn({
        url: payload.url,
        name: payload.name,
        scopes: payload.scopes,
        callbackOrigin: requestOrigin(
          context,
          getTrustedRemoteAddress(context),
        ),
      });
      return context.json({ method: "browser" as const, ...started });
    }
    const started = await connections.outgoing.beginDeviceSignIn({
      url: payload.url,
      name: payload.name,
      scopes: payload.scopes,
    });
    return context.json({ method: "device" as const, ...started });
  });

  get(routes.signInState, (context) => {
    assertOwner(context);
    const state = connections.outgoing.flowState(context.req.param("flowId"));
    if (state === null) {
      throw new ApiError(
        404,
        "sign_in_not_found",
        "That sign-in expired or never existed",
      );
    }
    return context.json(state);
  });

  get(routes.locateThread, async (context, query) => {
    assertOwner(context);
    return context.json({
      connection: await connections.outgoing.locateThread(query.threadId),
    });
  });

  get(routes.listIncoming, (context) => {
    assertOwner(context);
    return context.json({ connections: connections.incoming.list() });
  });

  del(routes.revokeIncoming, (context) => {
    assertOwner(context);
    if (!connections.oauth.revokeGrant(context.req.param("id"))) {
      throw new ApiError(
        404,
        "connection_grant_not_found",
        "No incoming connection has that id",
      );
    }
    return context.json({ revoked: true as const });
  });

  get(routes.consentRequest, async (context, query) => {
    assertSignedInAppSession(context);
    context.header("cache-control", "no-store");
    const consent = await connections.oauth.consentView(query.oauthQuery);
    if (!consent.ok) {
      throw new ApiError(
        400,
        "invalid_connection_request",
        consent.error.error_description,
      );
    }
    return context.json(requestView(consent.value));
  });

  post(routes.decideConsent, async (context, payload) => {
    assertSignedInAppSession(context);
    context.header("cache-control", "no-store");
    const decided = await connections.oauth.decideConsent(
      approvalHeaders(context),
      getRequestUser(context),
      payload.oauthQuery,
      payload.approve,
    );
    if (!decided.ok) {
      throw new ApiError(
        409,
        "connection_request_expired",
        decided.error.error_description,
      );
    }
    return context.json({ redirectUrl: decided.value.url });
  });

  get(routes.deviceSignIn, async (context, query) => {
    assertSignedInAppSession(context);
    context.header("cache-control", "no-store");
    const consent = await connections.oauth.deviceConsentView(
      approvalHeaders(context),
      getRequestUser(context),
      query.userCode,
    );
    if (!consent.ok) {
      throw new ApiError(
        404,
        "device_code_not_found",
        consent.error.error_description,
      );
    }
    return context.json(requestView(consent.value));
  });

  post(routes.approveDeviceSignIn, async (context, payload) => {
    assertSignedInAppSession(context);
    const headers = approvalHeaders(context);
    const approverUserId = getRequestUser(context);
    const consent = await connections.oauth.deviceConsentView(
      headers,
      approverUserId,
      payload.userCode,
    );
    if (!consent.ok) {
      throw new ApiError(
        404,
        "device_code_not_found",
        consent.error.error_description,
      );
    }
    const decided = await connections.oauth.decideDevice(
      headers,
      approverUserId,
      payload.userCode,
      payload.approve,
    );
    if (!decided.ok) {
      throw new ApiError(
        409,
        "device_code_used",
        decided.error.error_description,
      );
    }
    return context.json({
      approved: decided.value.approved,
      clientName: stripBidiControls(decided.value.clientName),
      scopes: consent.value.scopes,
    });
  });

  get(routes.get, (context) => {
    assertOwner(context);
    return context.json(connections.outgoing.get(context.req.param("id")));
  });

  del(routes.remove, async (context) => {
    assertOwner(context);
    const { remoteRevoked } = await connections.outgoing.remove(
      context.req.param("id"),
    );
    return context.json({ removed: true as const, remoteRevoked });
  });

  post(routes.resume, async (context) => {
    assertSignedInAppSession(context);
    return context.json({ connections: await connections.outgoing.resume() });
  });

  post(routes.reconnect, (context) => {
    assertOwner(context);
    return context.json(
      connections.outgoing.reconnect(context.req.param("id")),
    );
  });

  app.all("/connections/:id/proxy/*", async (context) => {
    assertOwner(context);
    const id = context.req.param("id");
    const prefix = `/api/v1/connections/${encodeURIComponent(id)}/proxy`;
    const path = context.req.path.startsWith(prefix)
      ? context.req.path.slice(prefix.length)
      : null;
    if (path === null || !path.startsWith("/api/v1/")) {
      throw new ApiError(
        400,
        "invalid_proxy_path",
        "Proxy requests must target /api/v1/ on the connected workspace",
      );
    }
    const headers: Record<string, string> = {};
    for (const name of PROXY_REQUEST_HEADERS) {
      const value = context.req.header(name);
      if (value !== undefined) headers[name] = value;
    }
    const raw = await context.req.arrayBuffer();
    if (raw.byteLength > MAX_PROXY_BODY_BYTES) {
      throw new ApiError(
        413,
        "proxy_body_too_large",
        "Requests to a connected workspace are limited to 8 MB",
      );
    }
    const url = new URL(context.req.url);
    const request: HttpRequestParams = {
      method: context.req.method,
      path,
      query: url.search,
      headers,
      bodyBase64:
        raw.byteLength === 0 ? null : Buffer.from(raw).toString("base64"),
    };
    const response = await connections.outgoing.request(id, request);
    const responseHeaders = new Headers({ "cache-control": "no-store" });
    for (const name of PROXY_RESPONSE_HEADERS) {
      const value = response.headers[name];
      if (value !== undefined) responseHeaders.set(name, value);
    }
    return new Response(
      response.status === 204 || response.status === 304
        ? null
        : Buffer.from(response.bodyBase64, "base64"),
      { status: response.status, headers: responseHeaders },
    );
  });
}

export const CONNECTION_DISPATCH_REQUEST_HEADERS = PROXY_REQUEST_HEADERS;
export const CONNECTION_DISPATCH_RESPONSE_HEADERS = PROXY_RESPONSE_HEADERS;
