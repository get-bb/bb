import {
  publicApiRoutes,
  typedRoutes,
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
import {
  OAUTH_CONSENT_PATH,
  OAUTH_DEVICE_PATH,
  OAUTH_LOGIN_PATH,
  OAUTH_RESUME_PATH,
  type ConsentView,
} from "../services/connections/oauth-server.js";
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
const SCOPE_DESCRIPTIONS: Record<string, string> = {
  "threads:read": "See your threads, their timelines and status",
  "threads:tell": "Send messages to your threads",
};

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

function clientIpFor(context: Context): string {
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

function issuerHeaders(context: IssuerReader): Headers {
  const issuer = new URL(issuerFor(context));
  return new Headers({
    host: issuer.host,
    "x-forwarded-proto": issuer.protocol.slice(0, -1),
  });
}

function issuerFor(context: IssuerReader): string {
  return new URL(requestUrlForDpop(context, getTrustedRemoteAddress(context)))
    .origin;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(context: Context, title: string, body: string, status = 200) {
  context.header("cache-control", "no-store");
  context.header("x-frame-options", "DENY");
  context.header(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http: https:; frame-ancestors 'none'",
  );
  return context.html(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.4rem 1rem;margin-right:.5rem}code{font-size:1.1em}</style></head><body>${body}</body></html>`,
    status as 200,
  );
}

function signInFirstPage(context: Context): Response {
  return page(
    context,
    "Sign in first",
    `<h1>Open this page in a signed-in bb</h1><p>Connections are approved only from a browser or the bb desktop app signed in to this bb. Open this link there, or sign this browser in to <a href="/">this bb</a> and come back.</p>`,
    401,
  );
}

function consentPage(
  context: Context,
  consent: ConsentView,
  action: string,
  hidden: Record<string, string>,
): Response {
  const scopes = consent.scopes
    .map(
      (scope) =>
        `<li><code>${escapeHtml(scope)}</code>: ${escapeHtml(SCOPE_DESCRIPTIONS[scope] ?? scope)}</li>`,
    )
    .join("");
  const redirect =
    consent.redirectHost === null
      ? ""
      : `<p>After you decide, this browser returns to <code>${escapeHtml(consent.redirectHost)}</code>.</p>`;
  const fields = Object.entries(hidden)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  return page(
    context,
    "Connect a workspace",
    `<h1>Connect a workspace</h1><p><strong>${escapeHtml(stripBidiControls(consent.clientName))}</strong> wants to connect to this bb as you. It will be able to:</p><ul>${scopes}</ul>${redirect}<form method="post" action="${escapeHtml(action)}">${fields}<button name="decision" value="approve" type="submit">Allow</button><button name="decision" value="deny" type="submit">Deny</button></form>`,
  );
}

function sameOriginForm(context: Context): boolean {
  const origin = context.req.header("origin");
  if (origin === undefined || origin === issuerFor(context)) return true;
  const access = getRequestAccess(context);
  const viaConnect =
    (access.kind === "owner" || access.kind === "anonymous") &&
    access.via === "connect";
  return viaConnect && origin === `http://${context.req.header("host") ?? ""}`;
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

async function readForm(context: Context): Promise<URLSearchParams> {
  const contentType = context.req.header("content-type") ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    return new URLSearchParams();
  }
  return new URLSearchParams(await context.req.text());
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
    "/oauth/*",
  ];
  for (const path of OAUTH_PATHS) {
    app.use(path, async (context, next) => {
      if (connections.enabled()) return next();
      context.header("cache-control", "no-store");
      if (context.req.path.startsWith("/oauth/")) {
        return page(
          context,
          "Workspace connections are off",
          `<h1>Workspace connections are off</h1><p>${escapeHtml(WORKSPACE_CONNECTIONS_DISABLED_MESSAGE)}</p>`,
          403,
        );
      }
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
  app.use(
    "/oauth/*",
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

  app.get(OAUTH_LOGIN_PATH, (context) => signInFirstPage(context));

  app.get(OAUTH_CONSENT_PATH, async (context) => {
    if (!isSignedInAppSession(context)) {
      return signInFirstPage(context);
    }
    const oauthQuery = new URL(context.req.url).search.slice(1);
    const consent = await oauth.consentView(oauthQuery);
    if (!consent.ok) {
      return page(
        context,
        "Cannot connect",
        `<h1>This connection request is invalid</h1><p>${escapeHtml(consent.error.error_description)}</p>`,
        400,
      );
    }
    return consentPage(context, consent.value, OAUTH_CONSENT_PATH, {
      oauth_query: oauthQuery,
    });
  });

  app.post(OAUTH_CONSENT_PATH, async (context) => {
    if (!isSignedInAppSession(context)) {
      return signInFirstPage(context);
    }
    if (!sameOriginForm(context)) {
      return page(
        context,
        "Refused",
        "<h1>Cross-site request refused</h1>",
        403,
      );
    }
    const form = await readForm(context);
    const decided = await oauth.decideConsent(
      (await canonicalRequest(context)).headers,
      getRequestUser(context),
      form.get("oauth_query") ?? "",
      form.get("decision") === "approve",
    );
    if (!decided.ok) {
      return page(
        context,
        "Expired",
        `<h1>Start again</h1><p>${escapeHtml(decided.error.error_description)}</p>`,
        400,
      );
    }
    return context.redirect(decided.value.url, 302);
  });

  app.get(OAUTH_RESUME_PATH, (context) => {
    if (!isSignedInAppSession(context)) return signInFirstPage(context);
    const held = connections.outgoing
      .list()
      .filter((connection) => connection.status === "held");
    const items = held
      .map(
        (connection) =>
          `<li><strong>${escapeHtml(connection.name)}</strong> (<code>${escapeHtml(connection.url)}</code>)</li>`,
      )
      .join("");
    return page(
      context,
      "Resume connections",
      held.length === 0
        ? "<h1>Nothing is held</h1><p>This bb's workspace connections are already dialing.</p>"
        : `<h1>Resume workspace connections</h1><p>This bb's data directory was copied or restored, so these connections are held:</p><ul>${items}</ul><p>Resume them only on the copy you keep using. The other copy must stay stopped or be removed.</p><form method="post" action="${OAUTH_RESUME_PATH}"><button type="submit">Resume</button></form>`,
    );
  });

  app.post(OAUTH_RESUME_PATH, async (context) => {
    if (!isSignedInAppSession(context)) return signInFirstPage(context);
    if (!sameOriginForm(context)) {
      return page(
        context,
        "Refused",
        "<h1>Cross-site request refused</h1>",
        403,
      );
    }
    const resumed = await connections.outgoing.resume();
    return page(
      context,
      "Resumed",
      `<h1>Resumed</h1><p>${resumed.length} connection${resumed.length === 1 ? "" : "s"} will dial again. You can close this tab.</p>`,
    );
  });

  app.get(OAUTH_DEVICE_PATH, async (context) => {
    if (!isSignedInAppSession(context)) {
      return signInFirstPage(context);
    }
    const userCode = context.req.query("user_code");
    if (userCode === undefined || userCode.trim().length === 0) {
      return page(
        context,
        "Connect a workspace",
        `<h1>Connect a workspace</h1><form method="get" action="${OAUTH_DEVICE_PATH}"><p>Enter the code the other workspace shows:</p><input name="user_code" autocomplete="off" autofocus> <button type="submit">Continue</button></form>`,
      );
    }
    const consent = await oauth.deviceConsentView(
      (await canonicalRequest(context)).headers,
      getRequestUser(context),
      userCode,
    );
    if (!consent.ok) {
      return page(
        context,
        "Unknown code",
        `<h1>Unknown code</h1><p>${escapeHtml(consent.error.error_description)}</p><p><a href="${OAUTH_DEVICE_PATH}">Try another code</a></p>`,
        400,
      );
    }
    return consentPage(context, consent.value, OAUTH_DEVICE_PATH, {
      user_code: userCode,
    });
  });

  app.post(OAUTH_DEVICE_PATH, async (context) => {
    if (!isSignedInAppSession(context)) {
      return signInFirstPage(context);
    }
    if (!sameOriginForm(context)) {
      return page(
        context,
        "Refused",
        "<h1>Cross-site request refused</h1>",
        403,
      );
    }
    const form = await readForm(context);
    const decided = await oauth.decideDevice(
      (await canonicalRequest(context)).headers,
      getRequestUser(context),
      form.get("user_code") ?? "",
      form.get("decision") === "approve",
    );
    if (!decided.ok) {
      return page(
        context,
        "Expired",
        `<h1>Start again</h1><p>${escapeHtml(decided.error.error_description)}</p>`,
        400,
      );
    }
    return page(
      context,
      decided.value.approved ? "Connected" : "Denied",
      decided.value.approved
        ? `<h1>Allowed</h1><p>${escapeHtml(stripBidiControls(decided.value.clientName))} is connecting. You can close this tab.</p>`
        : `<h1>Denied</h1><p>${escapeHtml(stripBidiControls(decided.value.clientName))} was not connected.</p>`,
    );
  });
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
    const state = await connections.outgoing.completeBrowserSignIn({
      state: context.req.query("state"),
      code: context.req.query("code"),
      error: context.req.query("error"),
    });
    return state.status === "connected"
      ? page(
          context,
          "Connected",
          `<h1>Connected</h1><p>This bb is now connected to <code>${escapeHtml(state.connection.url)}</code> as <strong>${escapeHtml(state.connection.name)}</strong>. You can close this tab.</p>`,
        )
      : page(
          context,
          "Not connected",
          `<h1>Not connected</h1><p>${escapeHtml(state.status === "failed" ? state.message : "Still waiting.")}</p>`,
          400,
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

  post(routes.approveDeviceSignIn, async (context, payload) => {
    assertSignedInAppSession(context);
    const headers = issuerHeaders(context);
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
      clientName: decided.value.clientName,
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
