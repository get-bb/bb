import { escapeHtmlText } from "@bb/text-utils";
import {
  GATE_OAUTH_AUTH_KIND,
  GATE_OAUTH_CLIENT_HEADER,
  GATE_OAUTH_GRANT_HEADER,
  GATE_OAUTH_SCOPE_HEADER,
  MCP_LOCAL_PATH,
  MCP_PUBLIC_PATH,
  RESERVED_HANDLES,
  handleAppLinkAssociationRequest,
  parseVisitorHost,
  sha256Hex,
  type ConnectDb,
} from "@bb/connect-db";
import { openGateDb } from "./connect-db.js";
import {
  getSetCookies,
  refreshAccountSessionCookies,
} from "./account-session.js";
import {
  TUNNEL_OFFLINE_HEADER,
  TUNNEL_RESTART_REASON,
  TunnelDO,
  tunnelOwnerKey,
  type Env,
} from "./tunnel-do.js";
import {
  invalidateSessionCookie,
  parseCookie,
  markMachineSeen,
  resolveLabel,
  verifyMachineCredentialDetails,
  verifySessionCookieDetails,
} from "./session.js";
import {
  handleCreateDesktopSession,
  handleDisconnectServer,
  handleListAccountServers,
} from "./servers.js";
import {
  desktopSessionSetCookie,
  issueDesktopSessionCookie,
  recordDesktopSessionUse,
  verifyDesktopSessionCookie,
} from "./desktop-session.js";
import { serveWithCache } from "./cache.js";
import { isFromForeignPage } from "./foreign-page.js";
import {
  accountName,
  admitServerMember,
  handleSetServerMembers,
  isServerMember,
} from "./members.js";
import {
  withGateDeadline,
  type GateDelay,
  type GateProgress,
} from "./gate-deadline.js";
import { BB_ICON_DATA_URI } from "./bb-icon.js";
import { handleAssignMachineLabel } from "./machine-label.js";
import {
  publicConnectOrigin,
  resolveConnectRequestHost,
  resolveConnectRequestUrl,
  resolveConnectRuntime,
  stripCloudDevHeader,
} from "./cloud-dev.js";
import {
  GATE_ACCOUNT_ID_HEADER,
  GATE_ACCOUNT_NAME_HEADER,
  GATE_AUTH_HEADER,
  GATE_HEADER_PREFIX,
  GATE_JOINED_HEADER,
  GATE_MACHINE_ID_HEADER,
  GATE_OWNER_HEADER,
  MACHINE_CREDENTIAL_HEADER,
  RELAY_CONTENT_LENGTH_HEADER,
  RELAY_HAS_BODY_HEADER,
  RELAY_HEADER,
  RELAY_METHOD_HEADER,
  TUNNEL_TARGET_HEADER,
} from "./protocol-headers.js";
import {
  fetchThroughRelay,
  isWorkerHeldResponse,
  workerHeldResponsesEnabled,
} from "./relay.js";
import {
  RESP_HEAD_MAX_WAIT_MS,
  RESP_HEAD_TIMEOUT_MS,
} from "./response-head-timeout.js";
import {
  authorizeMcpToken,
  isMcpLocalPath,
  isMcpProtectedResourceMetadataPath,
  mcpChallengeResponse,
  mcpProtectedResourceMetadataResponse,
  readBearerToken,
  type McpForwardAuth,
} from "./mcp-gate.js";
import {
  readTunnelLiveness,
  tunnelServing,
  type TunnelLiveness,
} from "./tunnel-liveness.js";

export { TunnelDO };

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function isPlatformCookie(name: string): boolean {
  return (
    name.startsWith("__Secure-better-auth.") ||
    name.startsWith("better-auth.") ||
    name.startsWith("__Secure-bb-connect.") ||
    name.startsWith("bb-connect.")
  );
}

function stripPlatformCookies(headers: Headers): void {
  const cookie = headers.get("cookie");
  if (cookie === null) return;
  const tenantCookies = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => {
      const separator = part.indexOf("=");
      return (
        separator > 0 && !isPlatformCookie(part.slice(0, separator).trim())
      );
    });
  if (tenantCookies.length === 0) headers.delete("cookie");
  else headers.set("cookie", tenantCookies.join("; "));
}

export function responseForVisitor(
  response: Response,
  installerPath: string | null,
  platformSetCookies: readonly string[],
): Response {
  const setCookies = getSetCookies(response.headers);
  const tenantSetCookies = setCookies.filter((cookie) => {
    const separator = cookie.indexOf("=");
    return (
      separator > 0 &&
      !isPlatformCookie(cookie.slice(0, separator).trim()) &&
      !/;\s*domain\s*(?:=|;|$)/iu.test(cookie) &&
      !/,(?=\s*[^;,=\s]+\s*=)/u.test(cookie)
    );
  });
  if (
    installerPath === null &&
    tenantSetCookies.length === setCookies.length &&
    platformSetCookies.length === 0
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  for (const cookie of [...tenantSetCookies, ...platformSetCookies]) {
    headers.append("set-cookie", cookie);
  }
  if (installerPath !== null) {
    headers.set("x-content-type-options", "nosniff");
    headers.set("content-security-policy", "sandbox");
    if (installerPath === "/install/bb-app.tgz") {
      headers.set("content-type", "application/octet-stream");
      headers.set("content-disposition", 'attachment; filename="bb-app.tgz"');
    } else {
      headers.set("content-type", "text/plain; charset=utf-8");
      headers.delete("content-disposition");
    }
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
    webSocket: response.webSocket,
    encodeBody: isWorkerHeldResponse(response) ? "manual" : "automatic",
  });
}

export function dashboardSignInUrl(appUrl: string, returnTo: string): string {
  const url = new URL("/dashboard", appUrl);
  url.searchParams.set("returnTo", returnTo);
  return url.toString();
}

const GATE_STYLE = `
  :root{--canvas:oklch(1 0 0);--ink:oklch(0.3211 0 0);
    --muted:color-mix(in oklch,var(--ink) 55%,var(--canvas));
    --subtle:color-mix(in oklch,var(--ink) 40%,var(--canvas));
    --border:color-mix(in oklch,var(--ink) 14%,var(--canvas));
    --card:color-mix(in oklch,var(--ink) 2%,var(--canvas));
    --warn:oklch(0.72 0.15 66);
    --warn-bg:color-mix(in oklch,var(--warn) 14%,var(--canvas));
    --warn-border:color-mix(in oklch,var(--warn) 38%,var(--canvas));}
  @media (prefers-color-scheme:dark){:root{--canvas:oklch(0.195 0 0);--ink:oklch(0.81 0 0)}}
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;
    background:var(--canvas);color:var(--ink);
    font:15px/1.6 "Inter",-apple-system,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  .wrap{width:100%;max-width:420px;padding:24px}
  .brand{display:flex;align-items:center;gap:10px;margin-bottom:18px}
  .brand img{width:28px;height:28px}
  .brand b{font-weight:600;font-size:15px;letter-spacing:-.01em}
  .brand span{color:var(--muted);font-size:13px}
  .card{border:1px solid var(--border);background:var(--card);border-radius:12px;padding:22px 24px}
  h1{margin:0 0 4px;font-size:18px;font-weight:600;letter-spacing:-.01em}
  p{margin:0 0 16px;color:var(--muted);font-size:14px}
  p.note{color:var(--subtle);font-size:13px}
  code{font-family:"Fira Code",ui-monospace,monospace;font-size:.92em}
  .btn{display:flex;align-items:center;justify-content:center;width:100%;padding:11px 16px;
    border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--ink);
    font:500 14px/1 "Inter",-apple-system,system-ui,sans-serif;text-decoration:none;cursor:pointer}
  .btn.primary{background:var(--ink);border-color:var(--ink);color:var(--canvas)}
  .glyph{width:34px;height:34px;border-radius:999px;background:var(--warn-bg);
    border:1px solid var(--warn-border);color:var(--warn);
    display:flex;align-items:center;justify-content:center;margin-bottom:12px}
  .glyph svg{width:16px;height:16px;stroke:currentColor}
`;

function gatePage(
  cardBody: string,
  status: number,
  metaRefreshSeconds?: number,
): Response {
  const refresh =
    metaRefreshSeconds !== undefined
      ? `<meta http-equiv="refresh" content="${metaRefreshSeconds}">`
      : "";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
     <meta name="viewport" content="width=device-width, initial-scale=1">
     ${refresh}<title>bb connect</title>
     <link rel="preconnect" href="https://fonts.googleapis.com">
     <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
     <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
     <style>${GATE_STYLE}</style></head>
     <body><div class="wrap">
       <div class="brand"><img src="${BB_ICON_DATA_URI}" alt="bb"><div><b>bb connect</b><br><span>Your bb, reachable anywhere</span></div></div>
       <div class="card">${cardBody}</div>
     </div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export function relativeTime(date: Date, now: number = Date.now()): string {
  const diffMs = Math.max(0, now - date.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function wantsHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

const JOIN_PATH = "/join";
/** The app's join page reads the invite from here after signing in. */
const JOIN_STORAGE_KEY = "bb.join-invite";
const JOIN_API_REQUESTS = new Set([
  "GET /api/v1/access/session",
  "POST /api/v1/people/join",
  "POST /api/v1/people/join/preview",
]);

/** What an account without access may ask for while there is an open invite. */
export function isJoinRequest(request: Request, pathname: string): boolean {
  if (JOIN_API_REQUESTS.has(`${request.method} ${pathname}`)) return true;
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (/^\/(?:api|ws|internal)(?:\/|$)/iu.test(pathname)) return false;
  return pathname === JOIN_PATH || !wantsHtml(request);
}

function noAccessPage(label: string, appUrl: string): Response {
  return gatePage(
    `<h1>You can't open this bb</h1>
     <p><code>${escapeHtmlText(label)}</code>'s bb isn't shared with the bb account you are signed in with. Ask its owner for an invite link.</p>
     <a class="btn" href="${escapeHtmlText(new URL("/dashboard", appUrl).toString())}">Open your dashboard</a>`,
    403,
  );
}

function signInPage(label: string, appUrl: string, returnTo: string): Response {
  const host = new URL(appUrl).host;
  const signInUrl = dashboardSignInUrl(appUrl, returnTo);
  if (new URL(returnTo).pathname === JOIN_PATH) {
    // The invite is behind the #, which only the browser has. It stays there.
    return gatePage(
      `<h1>You are invited to <code>${escapeHtmlText(label)}</code>'s bb</h1>
       <p>Sign in with a bb account, or make one, and then join.</p>
       <a class="btn primary" href="${signInUrl}">Sign in at ${escapeHtmlText(host)}</a>
       <script>if(location.hash.length>1)sessionStorage.setItem("${JOIN_STORAGE_KEY}",location.hash.slice(1))</script>`,
      401,
    );
  }
  return gatePage(
    `<h1>This is <code>${escapeHtmlText(label)}</code>'s bb</h1>
     <p>Sign in to your bb account to open it.</p>
     <a class="btn primary" href="${signInUrl}">Sign in at ${escapeHtmlText(host)}</a>`,
    401,
  );
}

function offlinePage(
  lastSeenAt: Date | null,
  kind: "server" | "machine",
): Response {
  const heading =
    kind === "machine" ? "This machine is offline" : "Your bb is offline";
  const lastSeen = lastSeenAt
    ? kind === "machine"
      ? `This machine was last seen ${relativeTime(lastSeenAt)}. `
      : `Last seen ${relativeTime(lastSeenAt)}. `
    : "";
  const note =
    kind === "machine"
      ? "Usually this means the machine is asleep or bb isn't running on it."
      : "Usually this means the machine is asleep or bb isn't running.";
  return gatePage(
    `<div class="glyph"><svg viewBox="0 0 16 16" fill="none" stroke-width="1.5"><path d="M1.5 6.2a9.5 9.5 0 0 1 13 0M3.8 8.7a6 6 0 0 1 8.4 0M6.1 11.2a2.6 2.6 0 0 1 3.8 0" stroke-linecap="round"/><path d="M2 2l12 12" stroke-linecap="round"/><circle cx="8" cy="13.6" r="0.9" fill="currentColor" stroke="none"/></svg></div>
     <h1>${heading}</h1>
     <p>${lastSeen}This page retries automatically when it comes back.</p>
     <p class="note">${note}</p>
     <button class="btn" onclick="location.reload()">Retry now</button>`,
    503,
    10,
  );
}

function machinePage(
  label: string,
  accountHandle: string,
  runtime: ReturnType<typeof resolveConnectRuntime>,
): Response {
  const appOrigin = publicConnectOrigin(accountHandle, runtime);
  const appHost = new URL(appOrigin).host;
  const baseHost = new URL(runtime.accountAppUrl).host;
  return gatePage(
    `<h1><code>${escapeHtmlText(label)}</code> is a machine</h1>
     <p>This machine is on <code>${escapeHtmlText(accountHandle)}</code>'s account. Its shares appear at <code>${escapeHtmlText(label)}--&lt;port&gt;.${escapeHtmlText(baseHost)}</code>.</p>
     <a class="btn primary" href="${escapeHtmlText(appOrigin)}">Open the bb app at ${escapeHtmlText(appHost)}</a>`,
    200,
  );
}

const REPLAYABLE_TUNNEL_METHODS = new Set(["GET", "HEAD"]);
const TUNNEL_DO_RETRY_DELAYS_MS = [50, 250];

const UNREACHABLE_OBJECT_ERROR = "Network connection lost.";

function isRetryableTunnelDoError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.message.includes(TUNNEL_RESTART_REASON)) return true;
  return (
    "retryable" in error &&
    error.retryable === true &&
    !("overloaded" in error && error.overloaded === true) &&
    !error.message.includes(UNREACHABLE_OBJECT_ERROR)
  );
}

async function fetchTunnelDo(
  env: Pick<Env, "TUNNEL_DO" | "WORKER_HELD_RESPONSES">,
  routingKey: string,
  request: Request,
  transport: "direct" | "relay-when-enabled",
  progress: GateProgress,
  signal: AbortSignal,
): Promise<Response> {
  const replayable = REPLAYABLE_TUNNEL_METHODS.has(request.method);
  const relay =
    transport === "relay-when-enabled" &&
    workerHeldResponsesEnabled(env) &&
    request.headers.get("upgrade")?.toLowerCase() !== "websocket";
  for (let attempt = 0; ; attempt += 1) {
    const stub = env.TUNNEL_DO.get(env.TUNNEL_DO.idFromName(routingKey));
    progress.stage = "tunnel-object";
    progress.tunnelObjectAttempts += 1;
    try {
      const response =
        (relay
          ? await fetchThroughRelay(stub, request, progress, signal)
          : null) ??
        (await stub.fetch(replayable ? new Request(request) : request));
      progress.stage = "finishing";
      return response;
    } catch (error) {
      const delayMs = TUNNEL_DO_RETRY_DELAYS_MS[attempt];
      if (
        !replayable ||
        delayMs === undefined ||
        !isRetryableTunnelDoError(error)
      ) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** Somebody else's account. The owner is "session", which every bb knows. */
export interface GateAccount {
  id: string;
  name: string | null;
}

export function requestForTunnelDo(
  request: Request,
  target: string | null,
  authKind?: "machine" | "session" | "account" | typeof GATE_OAUTH_AUTH_KIND,
  machineId?: string,
  oauth?: McpForwardAuth,
  account?: GateAccount,
): Request {
  const headers = new Headers(request.headers);
  stripPlatformCookies(headers);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith(GATE_HEADER_PREFIX)) headers.delete(name);
  }
  headers.delete(TUNNEL_TARGET_HEADER);
  headers.delete(MACHINE_CREDENTIAL_HEADER);
  headers.delete(RELAY_HEADER);
  headers.delete(RELAY_METHOD_HEADER);
  headers.delete(RELAY_HAS_BODY_HEADER);
  headers.delete(RELAY_CONTENT_LENGTH_HEADER);
  stripCloudDevHeader(headers);
  if (target !== null) {
    headers.set(TUNNEL_TARGET_HEADER, target);
  }
  if (authKind !== undefined) {
    headers.set(GATE_AUTH_HEADER, authKind);
  }
  if (machineId !== undefined) {
    headers.set(GATE_MACHINE_ID_HEADER, machineId);
  }
  if (account !== undefined) {
    headers.set(GATE_ACCOUNT_ID_HEADER, account.id);
    if (account.name !== null) {
      headers.set(GATE_ACCOUNT_NAME_HEADER, encodeURIComponent(account.name));
    }
  }
  if (oauth !== undefined) {
    headers.delete("authorization");
    headers.delete("cookie");
    headers.set(GATE_OAUTH_SCOPE_HEADER, oauth.scope);
    headers.set(GATE_OAUTH_GRANT_HEADER, oauth.grantId);
    headers.set(GATE_OAUTH_CLIENT_HEADER, oauth.clientName);
  }
  return new Request(request, { headers });
}

export function mcpRequestForTunnelDo(
  request: Request,
  oauth: McpForwardAuth,
): Request {
  const forward = new URL(request.url);
  forward.pathname = MCP_LOCAL_PATH;
  return requestForTunnelDo(
    new Request(forward, request),
    null,
    GATE_OAUTH_AUTH_KIND,
    undefined,
    oauth,
  );
}

function isHostManagementMutation(request: Request, pathname: string): boolean {
  if (request.method === "POST" && pathname === "/internal/hosts/enroll-key") {
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/hosts/join-codes") {
    return true;
  }
  if (
    request.method === "PATCH" &&
    /^\/api\/v1\/hosts\/[^/]+\/permission-ceiling$/u.test(pathname)
  ) {
    return true;
  }
  return (
    (request.method === "PATCH" || request.method === "DELETE") &&
    /^\/api\/v1\/hosts\/[^/]+$/u.test(pathname)
  );
}

async function firstMember(
  db: ConnectDb,
  serverId: string,
  accounts: readonly string[],
): Promise<string | undefined> {
  for (const userId of accounts) {
    if (await isServerMember(db, serverId, userId)) return userId;
  }
  return undefined;
}

/** Someone may open an invite right after it was made, so ask again. */
async function acceptsJoins(label: string, db: ConnectDb): Promise<boolean> {
  const resolved = await resolveLabel(label, db, { fresh: true });
  return resolved?.kind === "server" && resolved.server.acceptsJoins;
}

export function cacheNamespace(
  routingKey: string,
  target: string | null,
): string {
  return target !== null ? `${routingKey}--${target}` : routingKey;
}

export function gateErrorResponse(request: Request): Response {
  if (wantsHtml(request)) {
    return gatePage(
      `<h1>bb connect hit a temporary problem</h1>
       <p>This page retries automatically in a few seconds.</p>
       <button class="btn" onclick="location.reload()">Retry now</button>`,
      502,
      5,
    );
  }
  return Response.json(
    {
      code: "connect_gate_error",
      message: "bb connect hit a temporary problem. Try again in a moment.",
    },
    { status: 502 },
  );
}

const gate = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
    progress: GateProgress,
    signal: AbortSignal,
  ): Promise<Response> {
    const runtime = resolveConnectRuntime(env);
    const url = resolveConnectRequestUrl(request.url, request.headers, runtime);
    const host = resolveConnectRequestHost(request.headers, runtime);
    const parsed = parseVisitorHost(host, env.BASE_DOMAIN);
    if (parsed === null || parsed.target === null) {
      if (url.pathname === "/api/connect/servers") {
        return handleListAccountServers(request, env);
      }
      if (url.pathname === "/api/connect/members") {
        return handleSetServerMembers(request, env);
      }
      if (url.pathname === "/api/connect/disconnect") {
        return handleDisconnectServer(request, env);
      }
      if (url.pathname === "/api/connect/desktop-session") {
        return handleCreateDesktopSession(request, env);
      }
      if (url.pathname === "/api/connect/machine-label") {
        return handleAssignMachineLabel(request, env);
      }
    }
    if (!parsed) return text("bb connect: unknown host\n", 404);
    if (parsed.target === null) {
      const appLinks = handleAppLinkAssociationRequest(
        { method: request.method, url: url.toString() },
        env,
      );
      if (appLinks) return appLinks;
    }
    const { handle: label, target } = parsed;
    if (RESERVED_HANDLES.has(label)) {
      return Response.redirect(
        `${runtime.accountAppUrl}${url.pathname}${url.search}`,
        301,
      );
    }

    const { db } = openGateDb(env);
    const rpcSocket =
      target === null &&
      url.pathname === "/ws/plugin-rpc-v1" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket";
    const isTunnelDial = url.pathname === "/__tunnel";
    const resolved = await resolveLabel(
      label,
      db,
      isTunnelDial || rpcSocket ? { fresh: true } : undefined,
    );
    if (!resolved) {
      return text(
        `bb connect: no server for "${label}"\n`,
        isTunnelDial ? 403 : 404,
      );
    }

    const routingKey =
      resolved.kind === "machine" ? resolved.routingKey : label;
    progress.routingKey = routingKey;
    const tunnelOwner =
      resolved.kind === "machine"
        ? tunnelOwnerKey("machine", resolved.machine.id)
        : tunnelOwnerKey("server", resolved.server.id);
    const tunnelDo = (doRequest: Request) => {
      const headers = new Headers(doRequest.headers);
      headers.set(GATE_OWNER_HEADER, tunnelOwner);
      return fetchTunnelDo(
        env,
        routingKey,
        new Request(doRequest, { headers }),
        "relay-when-enabled",
        progress,
        signal,
      );
    };

    if (isTunnelDial) {
      if (target !== null) return text("bb connect: not found\n", 404);
      const auth = request.headers.get("authorization") ?? "";
      const credential = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const owner =
        resolved.kind === "server" ? resolved.server : resolved.machine;
      if (owner.revokedAt != null || owner.credentialHash == null) {
        return text(
          resolved.kind === "server"
            ? "bb connect: server not paired\n"
            : "bb connect: machine not paired\n",
          403,
        );
      }
      if ((await sha256Hex(credential)) !== owner.credentialHash) {
        return text("bb connect: invalid credential\n", 401);
      }
      const forward = new URL(request.url);
      forward.searchParams.delete("serverId");
      forward.searchParams.delete("machineId");
      if (resolved.kind === "server") {
        forward.searchParams.set("serverId", owner.id);
      } else {
        forward.searchParams.set("machineId", owner.id);
      }
      const headers = new Headers(request.headers);
      stripCloudDevHeader(headers);
      stripPlatformCookies(headers);
      return fetchTunnelDo(
        env,
        routingKey,
        new Request(new Request(forward, request), { headers }),
        "direct",
        progress,
        signal,
      );
    }

    if (url.pathname.startsWith("/__"))
      return text("bb connect: not found\n", 404);

    if (resolved.kind === "machine" && target === null) {
      return machinePage(label, resolved.accountHandle, runtime);
    }

    if (resolved.kind === "server" && target === null) {
      if (isMcpLocalPath(url.pathname)) {
        return text("bb connect: not found\n", 404);
      }
      if (isMcpProtectedResourceMetadataPath(url.pathname)) {
        if (resolved.server.revokedAt != null) {
          return text("bb connect: not found\n", 404);
        }
        if (request.method === "GET" || request.method === "HEAD") {
          return mcpProtectedResourceMetadataResponse(
            url.origin,
            runtime.accountAppUrl,
          );
        }
      }
      if (url.pathname === MCP_PUBLIC_PATH) {
        const token = readBearerToken(request.headers);
        if (token === null) return mcpChallengeResponse(url.origin, null);
        const authorization = await authorizeMcpToken(token, {
          origin: url.origin,
          userId: resolved.userId,
          server: resolved.server,
          secret: env.BETTER_AUTH_SECRET,
          db,
        });
        if (authorization === null) {
          return mcpChallengeResponse(url.origin, "invalid_token");
        }
        if (authorization.recordUse !== null) {
          ctx.waitUntil(authorization.recordUse());
        }
        return responseForVisitor(
          await tunnelDo(mcpRequestForTunnelDo(request, authorization.forward)),
          null,
          [],
        );
      }
    }

    const isPublicInstallPath =
      url.pathname === "/install.sh" ||
      url.pathname === "/install.ps1" ||
      url.pathname === "/install/version" ||
      url.pathname === "/install/bb-app.tgz";
    if (request.method === "GET" && isPublicInstallPath) {
      if (target !== null) return text("bb connect: not found\n", 404);
      return responseForVisitor(
        await tunnelDo(requestForTunnelDo(request, null)),
        url.pathname,
        [],
      );
    }

    const isMachinePath =
      ((request.method === "GET" || request.method === "HEAD") &&
        url.pathname === "/health") ||
      url.pathname.startsWith("/internal") ||
      url.pathname === "/api/v1" ||
      url.pathname.startsWith("/api/v1/");
    if (target !== null && url.pathname.startsWith("/internal")) {
      return text("bb connect: not found\n", 404);
    }
    const presentedMachineCredential = request.headers.get(
      MACHINE_CREDENTIAL_HEADER,
    );
    if (isMachinePath && presentedMachineCredential !== null) {
      if (target !== null) return text("bb connect: not found\n", 404);
      const verified = await verifyMachineCredentialDetails(
        presentedMachineCredential,
        db,
      );
      const machineOfMember =
        verified != null &&
        verified.userId !== resolved.userId &&
        resolved.kind === "server" &&
        (await isServerMember(db, resolved.server.id, verified.userId));
      if (
        verified == null ||
        (verified.userId !== resolved.userId && !machineOfMember)
      ) {
        return text("bb connect: machine not authorized\n", 403);
      }
      if (isHostManagementMutation(request, url.pathname)) {
        return text("bb connect: machine cannot manage hosts\n", 403);
      }
      ctx.waitUntil(markMachineSeen(verified, db));
      return responseForVisitor(
        await tunnelDo(
          requestForTunnelDo(
            request,
            null,
            "machine",
            verified.machineId,
            undefined,
            machineOfMember ? { id: verified.userId, name: null } : undefined,
          ),
        ),
        null,
        [],
      );
    }
    if (url.pathname.startsWith("/internal")) {
      return text("bb connect: machine not authorized\n", 403);
    }

    const cookieHeader = request.headers.get("cookie");
    const cookie = parseCookie(cookieHeader, runtime.sessionCookieName);
    const desktopCookie = parseCookie(
      cookieHeader,
      runtime.desktopSessionCookieName,
    );
    const appUrl = runtime.accountAppUrl;
    if (!cookie && !desktopCookie)
      return signInPage(label, appUrl, url.toString());
    const checkedAt = Date.now();
    const verifiedSession = cookie
      ? await verifySessionCookieDetails(
          cookie,
          env.BETTER_AUTH_SECRET,
          db,
          rpcSocket,
        )
      : null;
    const sessionUserId = verifiedSession?.userId ?? null;
    const verifiedDesktop = desktopCookie
      ? await verifyDesktopSessionCookie(
          desktopCookie,
          env.BETTER_AUTH_SECRET,
          db,
          checkedAt,
          rpcSocket,
        )
      : null;
    const desktopUserId = verifiedDesktop?.userId ?? null;
    if (verifiedDesktop?.unrecordedUse) {
      ctx.waitUntil(recordDesktopSessionUse(verifiedDesktop.unrecordedUse, db));
    }
    if (!sessionUserId && !desktopUserId) {
      return signInPage(label, appUrl, url.toString());
    }
    if (
      await isFromForeignPage(request, {
        ownOrigin: url.origin,
        ownerUserId: resolved.userId,
        baseDomain: env.BASE_DOMAIN,
        db,
      })
    ) {
      return text("bb connect: request from another server's page\n", 403);
    }
    let visitorUserId = resolved.userId;
    let visitorName: string | null = null;
    if (
      sessionUserId !== resolved.userId &&
      desktopUserId !== resolved.userId
    ) {
      // A port of a machine, or a machine's own address, is its owner's alone.
      const sharedServer =
        resolved.kind === "server" && target === null ? resolved.server : null;
      const accounts = [...new Set([sessionUserId, desktopUserId])].filter(
        (userId) => userId !== null,
      );
      const member =
        sharedServer === null
          ? undefined
          : await firstMember(db, sharedServer.id, accounts);
      if (member !== undefined) {
        visitorUserId = member;
      } else if (
        sharedServer !== null &&
        isJoinRequest(request, url.pathname) &&
        (sharedServer.acceptsJoins || (await acceptsJoins(label, db)))
      ) {
        visitorUserId = accounts[0]!;
        if (url.pathname.startsWith("/api/")) {
          visitorName = await accountName(db, visitorUserId);
        }
      } else {
        return wantsHtml(request)
          ? noAccessPage(label, appUrl)
          : text("bb connect: not your server\n", 403);
      }
    }
    const isOwner = visitorUserId === resolved.userId;

    const doRequest = isOwner
      ? requestForTunnelDo(request, target, "session")
      : requestForTunnelDo(request, target, "account", undefined, undefined, {
          id: visitorUserId,
          name: visitorName,
        });
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (rpcSocket) {
        const currentInBrowser =
          verifiedSession?.userId === resolved.userId &&
          !verifiedSession.needsRefresh;
        const currentInApp =
          verifiedDesktop?.userId === resolved.userId &&
          verifiedDesktop.refreshGrant === null;
        if (
          resolved.kind !== "server" ||
          !isOwner ||
          (!currentInBrowser && !currentInApp) ||
          request.headers.get("origin") !== url.origin
        ) {
          return text(
            "bb connect: plugin calls require a current owner session",
            403,
          );
        }
        doRequest.headers.set(
          "x-bb-gate-rpc-until",
          String(checkedAt + 30_000),
        );
      }
      return responseForVisitor(await tunnelDo(doRequest), null, []);
    }
    // What others get from the API is never taken from the owner's cache.
    const cached =
      !isOwner && url.pathname.startsWith("/api/")
        ? { cacheable: false, response: await tunnelDo(doRequest) }
        : await serveWithCache(
            request,
            cacheNamespace(routingKey, target),
            ctx,
            (init) => {
              if (init === undefined) return tunnelDo(doRequest);
              const headers = new Headers(doRequest.headers);
              headers.set("if-none-match", init.ifNoneMatch);
              return tunnelDo(new Request(doRequest, { headers }));
            },
          );
    let response = cached.response;
    if (
      !isOwner &&
      resolved.kind === "server" &&
      url.pathname === "/api/v1/people/join" &&
      response.ok &&
      response.headers.get(GATE_JOINED_HEADER) === "1"
    ) {
      await admitServerMember(db, {
        serverId: resolved.server.id,
        userId: visitorUserId,
      });
    }
    if (
      response.status === 503 &&
      response.headers.get(TUNNEL_OFFLINE_HEADER) === "1" &&
      wantsHtml(request)
    ) {
      response = offlinePage(
        resolved.kind === "server"
          ? resolved.server.lastSeenAt
          : resolved.machine.lastSeenAt,
        resolved.kind,
      );
    }

    if (cached.cacheable) return responseForVisitor(response, null, []);

    const setCookies: string[] = [];
    const desktopRefreshGrant = verifiedDesktop?.refreshGrant ?? null;
    if (desktopUserId === visitorUserId && desktopRefreshGrant !== null) {
      const renewed = await issueDesktopSessionCookie(
        { userId: desktopUserId, grant: desktopRefreshGrant },
        {
          baseDomain: env.BASE_DOMAIN,
          name: runtime.desktopSessionCookieName,
          secret: env.BETTER_AUTH_SECRET,
        },
      );
      setCookies.push(
        desktopSessionSetCookie(renewed, url.protocol === "https:"),
      );
    }
    if (
      cookie !== null &&
      sessionUserId === visitorUserId &&
      verifiedSession?.needsRefresh === true
    ) {
      invalidateSessionCookie(cookie);
      const refreshed = await refreshAccountSessionCookies(
        `${runtime.sessionCookieName}=${cookie}`,
        runtime.accountAppUrl,
        (authRequest) => fetch(authRequest),
      );
      if (refreshed !== null) setCookies.push(...refreshed);
    }
    return responseForVisitor(response, null, setCookies);
  },
};

const SLOW_TUNNEL_DIAL_MS = 3_000;

const TUNNEL_STATUS_TIMEOUT_MS = 2_000;

function writeGateDelay(
  env: Env,
  delay: GateDelay,
  tunnel: TunnelLiveness | null,
): void {
  console.error(`bb connect: request ${delay.kind}`, { ...delay, tunnel });
  env.GATE_EVENTS.writeDataPoint({
    indexes: [delay.host],
    blobs: [
      delay.kind,
      delay.stage,
      delay.method,
      delay.host,
      delay.path,
      tunnel?.state ?? "",
    ],
    doubles: [
      delay.elapsedMs,
      delay.tunnelObjectAttempts,
      tunnel?.state === "connected" ? (tunnel.lastHeartbeatAgeMs ?? -1) : -1,
    ],
  });
}

function recordGateDelay(
  env: Env,
  ctx: ExecutionContext,
  delay: GateDelay,
  routingKey: string | null,
): void {
  if (
    delay.kind === "slow" ||
    delay.tunnelObjectAttempts === 0 ||
    routingKey === null
  ) {
    writeGateDelay(env, delay, null);
    return;
  }
  ctx.waitUntil(
    readTunnelLiveness(
      env.TUNNEL_DO,
      routingKey,
      TUNNEL_STATUS_TIMEOUT_MS,
    ).then((tunnel) => writeGateDelay(env, delay, tunnel)),
  );
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const progress: GateProgress = {
      stage: "routing",
      tunnelObjectAttempts: 0,
      routingKey: null,
    };
    const requestUrl = new URL(request.url);
    try {
      return await withGateDeadline({
        request,
        deadlineMs: RESP_HEAD_TIMEOUT_MS,
        maxWaitMs: RESP_HEAD_MAX_WAIT_MS,
        slowAfterMs:
          requestUrl.pathname === "/__tunnel" ? SLOW_TUNNEL_DIAL_MS : null,
        progress,
        run: (signal) => gate.fetch(request, env, ctx, progress, signal),
        tunnelServing: async () =>
          progress.routingKey !== null &&
          tunnelServing(
            await readTunnelLiveness(
              env.TUNNEL_DO,
              progress.routingKey,
              TUNNEL_STATUS_TIMEOUT_MS,
            ),
          ),
        onDelay: (delay) =>
          recordGateDelay(env, ctx, delay, progress.routingKey),
      });
    } catch (error) {
      console.error("bb connect: request failed", {
        method: request.method,
        path: new URL(request.url).pathname,
        error: String(error),
      });
      return gateErrorResponse(request);
    }
  },
} satisfies ExportedHandler<Env>;
