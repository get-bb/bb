/** Someone signed in, as the OAuth sign-in asks who they are. */
type SessionUser = { id: string; name: string; email: string };

/**
 * The OAuth authorization server that agents outside Do Code sign in to `/mcp` through:
 * RFC 8414 and RFC 9728 metadata, RFC 7591 dynamic registration, and the authorization code
 * flow with PKCE (S256) and refresh tokens, on `/oauth/mcp/*`, with the web app's approval page
 * at `/connect-agent`.
 *
 * Registration keeps nothing: a client id is its own metadata, signed with the deployment's
 * secret, so a caller nobody knows cannot grow what is stored. Redirects go to a loopback
 * address (an agent on someone's computer) or to https (a hosted agent); the approval page
 * names where access goes, and the person decides. What is kept (codes, sign-ins) is the mcp
 * plugin's, asked by name, so a deployment without it has no MCP server.
 */

export const OAUTH_PREFIX = "/oauth/mcp/";
export const MCP_PATH = "/mcp";
const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
/** Where the approval page lives in the web app. */
const APPROVAL_PAGE = "/connect-agent";

const MAX_CLIENT_NAME = 100;
const MAX_REDIRECT_URIS = 5;
const MAX_REDIRECT_URI = 512;
const DEFAULT_CLIENT_NAME = "MCP client";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const SCOPES = ["read", "write"];

export const ACCESS_LEVELS = ["read-only", "full-access"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export type Issued =
  | {
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      access: string;
    }
  | {
      ok: false;
      error: "invalid_grant" | "invalid_request";
      description: string;
    };

/** What the OAuth routes need of the deployment. */
export type OAuthDeps = {
  /** The deployment's secret, which client ids are signed with. Undefined: no sign-in here. */
  secret: string | undefined;
  /** The address the app is reached at, which is the issuer and the resource's origin. */
  origin(request: Request): string;
  user(request: Request): Promise<SessionUser | undefined>;
  /** One of the mcp plugin's operations, as the gateway. */
  call(name: string, input: Record<string, unknown>): Promise<unknown>;
  /** Whether the deployment has the mcp plugin. */
  present(): Promise<boolean>;
};

const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  Response.json(value, {
    status,
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
      ...CORS,
      ...headers,
    },
  });
/** For the approval page alone, which reads the session: no other origin may read it. */
const pageJson = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { "cache-control": "no-store", pragma: "no-cache" },
  });

/**
 * Metadata, registration and tokens are asked by programs, some of them in a browser on another
 * origin (an MCP inspector). None of them reads a cookie, so any origin may ask.
 */
export const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate",
};

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const errorPage = (message: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>Sign-in cannot continue</title>
<body style="font:15px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#222">
<h1 style="font-size:1.3rem">This sign-in cannot continue</h1><p>${escapeHtml(message)}</p>
<p style="color:#666">Close this page and start the sign-in again from your agent.</p></body>`,
    { status: 400, headers: PAGE_HEADERS },
  );

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const fromBase64Url = (text: string) => {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

async function hmac(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64Url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, encoder.encode(message)),
    ),
  );
}

/** Compares two strings in time that does not depend on where they differ. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A redirect URI a client may register: http on a loopback address, or any https. */
function parseRedirect(value: string): URL | undefined {
  // No fragment, not even an empty one (RFC 6749 §3.1.2).
  if (value.length > MAX_REDIRECT_URI || value.includes("#")) return undefined;
  try {
    const url = new URL(value);
    const allowed =
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK.has(url.hostname));
    return allowed && url.username === "" && url.password === ""
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a presented redirect is one the client registered. A loopback redirect matches on
 * everything but the port (RFC 8252 §7.3), since an agent listens on whatever port is free;
 * an https one matches exactly.
 */
export function redirectMatches(
  registered: string,
  presented: string,
): boolean {
  const left = parseRedirect(registered);
  const right = parseRedirect(presented);
  if (left === undefined || right === undefined) return false;
  if (left.protocol === "https:" || right.protocol === "https:")
    return left.href === right.href;
  return (
    left.hostname === right.hostname &&
    left.pathname === right.pathname &&
    left.search === right.search
  );
}

type Client = { clientId: string; name: string; redirectUris: string[] };

/** An authorization request that passed every check. */
export type Authorization = {
  client: Client;
  redirectUri: string;
  codeChallenge: string;
  state: string | undefined;
  resource: string;
  issuer: string;
};

/** A problem shown on the page, never sent to a redirect nobody verified. */
class PageError extends Error {}
/** A problem the agent is told through its (verified) redirect. */
class RedirectError extends Error {
  constructor(
    readonly error:
      | "invalid_request"
      | "unsupported_response_type"
      | "invalid_target",
    readonly description: string,
    readonly redirectUri: string,
    readonly state: string | undefined,
  ) {
    super(description);
  }
}

/** Appends OAuth response parameters, keeping any the client put in its redirect URI. */
const redirectWith = (
  redirectUri: string,
  params: Record<string, string | undefined>,
) => {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return url.toString();
};

const textField = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export function createOAuth(deps: OAuthDeps) {
  const urls = (request: Request) => {
    const issuer = deps.origin(request);
    return { issuer, resource: `${issuer}${MCP_PATH}` };
  };

  const protectedResource = (request: Request) => {
    const { issuer, resource } = urls(request);
    return {
      resource,
      authorization_servers: [issuer],
      scopes_supported: SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Do Code",
    };
  };

  const authorizationServer = (request: Request) => {
    const { issuer } = urls(request);
    return {
      issuer,
      authorization_endpoint: `${issuer}${OAUTH_PREFIX}authorize`,
      token_endpoint: `${issuer}${OAUTH_PREFIX}token`,
      registration_endpoint: `${issuer}${OAUTH_PREFIX}register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: SCOPES,
      authorization_response_iss_parameter_supported: true,
    };
  };

  const sign = (domain: string, payload: string) =>
    hmac(deps.secret ?? "", `${domain}.${payload}`);

  const clientIdOf = async (name: string, redirectUris: string[]) => {
    const body = base64Url(
      new TextEncoder().encode(
        JSON.stringify({ v: 1, n: name, r: redirectUris }),
      ),
    );
    return `${body}.${await sign("mcp-client-id", body)}`;
  };

  const parseClientId = async (
    clientId: string,
  ): Promise<Client | undefined> => {
    const [body, signature, extra] = clientId.split(".");
    if (!body || !signature || extra !== undefined) return undefined;
    if (!same(signature, await sign("mcp-client-id", body))) return undefined;
    try {
      const payload = JSON.parse(
        new TextDecoder().decode(fromBase64Url(body)),
      ) as {
        v?: unknown;
        n?: unknown;
        r?: unknown;
      };
      if (
        payload.v !== 1 ||
        typeof payload.n !== "string" ||
        !Array.isArray(payload.r)
      ) {
        return undefined;
      }
      const redirectUris = payload.r.filter(
        (uri): uri is string => typeof uri === "string",
      );
      return { clientId, name: payload.n, redirectUris };
    } catch {
      return undefined;
    }
  };

  const sameResource = (resource: string, presented: string | undefined) => {
    if (presented === undefined || presented === "") return true;
    try {
      const url = new URL(presented);
      return (
        url.hash === "" &&
        `${url.origin}${url.pathname.replace(/\/+$/u, "")}` === resource
      );
    } catch {
      return false;
    }
  };

  const register = async (request: Request): Promise<Response> => {
    const metadata = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const failRegistration = (error: string, description: string) =>
      json({ error, error_description: description }, 400);
    if (metadata === null || typeof metadata !== "object") {
      return failRegistration(
        "invalid_client_metadata",
        "The body must be a JSON object.",
      );
    }
    const rawName = textField(metadata.client_name)?.trim() ?? "";
    const name = (rawName === "" ? DEFAULT_CLIENT_NAME : rawName).slice(
      0,
      MAX_CLIENT_NAME,
    );
    const redirectUris = Array.isArray(metadata.redirect_uris)
      ? metadata.redirect_uris.filter(
          (uri): uri is string => typeof uri === "string",
        )
      : [];
    if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
      return failRegistration(
        "invalid_redirect_uri",
        `Register between 1 and ${MAX_REDIRECT_URIS} redirect URIs.`,
      );
    }
    if (!redirectUris.every((uri) => parseRedirect(uri) !== undefined)) {
      return failRegistration(
        "invalid_redirect_uri",
        "Redirect URIs must be https, or http on localhost, 127.0.0.1 or [::1].",
      );
    }
    // What a client asks for beyond this (a secret, other grant types) is answered with what
    // is supported, as RFC 7591 allows: every client is public and proves itself with PKCE.
    return json(
      {
        client_id: await clientIdOf(name, redirectUris),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name,
        redirect_uris: redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  };

  /** Checks an authorization request. A page error must never redirect anywhere. */
  const validate = async (
    request: Request,
    params: Record<string, unknown>,
  ): Promise<Authorization> => {
    const { issuer, resource } = urls(request);
    const client = await parseClientId(textField(params.client_id) ?? "");
    if (client === undefined) {
      throw new PageError(
        "This sign-in link names an unknown app. Start the sign-in again from it.",
      );
    }
    const redirectUri = textField(params.redirect_uri);
    if (
      redirectUri === undefined ||
      !client.redirectUris.some((registered) =>
        redirectMatches(registered, redirectUri),
      )
    ) {
      throw new PageError(
        "This sign-in link sends you to an address the app did not register.",
      );
    }
    const state = textField(params.state);
    if (params.response_type !== "code") {
      throw new RedirectError(
        "unsupported_response_type",
        "Only response_type=code is supported.",
        redirectUri,
        state,
      );
    }
    const codeChallenge = textField(params.code_challenge);
    if (
      params.code_challenge_method !== "S256" ||
      codeChallenge === undefined ||
      !CODE_CHALLENGE.test(codeChallenge)
    ) {
      throw new RedirectError(
        "invalid_request",
        "PKCE with code_challenge_method=S256 is required.",
        redirectUri,
        state,
      );
    }
    if (!sameResource(resource, textField(params.resource))) {
      throw new RedirectError(
        "invalid_target",
        `This server only issues tokens for ${resource}.`,
        redirectUri,
        state,
      );
    }
    return { client, redirectUri, codeChallenge, state, resource, issuer };
  };

  const redirectForError = (error: RedirectError, issuer: string) =>
    redirectWith(error.redirectUri, {
      error: error.error,
      error_description: error.description,
      state: error.state,
      iss: issuer,
    });

  /** Ties an approval to the person and to this one request, so no other page can make it. */
  const csrfToken = (userId: string, authorization: Authorization) =>
    sign(
      "mcp-csrf",
      JSON.stringify([
        userId,
        authorization.client.clientId,
        authorization.redirectUri,
        authorization.codeChallenge,
      ]),
    );

  const approvalPath = (search: string) => `${APPROVAL_PAGE}${search}`;
  const signInPath = (returnTo: string) =>
    `/login?next=${encodeURIComponent(returnTo)}`;

  const authorize = async (request: Request, url: URL): Promise<Response> => {
    const headers = {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    };
    try {
      await validate(request, Object.fromEntries(url.searchParams));
    } catch (error) {
      if (error instanceof PageError) return errorPage(error.message);
      if (error instanceof RedirectError) {
        return Response.redirect(
          redirectForError(error, urls(request).issuer),
          302,
        );
      }
      throw error;
    }
    const page = approvalPath(url.search);
    const signedIn = (await deps.user(request)) !== undefined;
    return new Response(null, {
      status: 302,
      headers: { ...headers, location: signedIn ? page : signInPath(page) },
    });
  };

  /** The approval page's errors, as the web app decodes them. */
  const approvalError = (message: string) =>
    pageJson({ _tag: "AuthMcpApprovalError", message }, 400);

  /** The approval page's request, checked again on every call. */
  const forwarded = async (
    request: Request,
    params: unknown,
  ): Promise<Authorization | Response> => {
    try {
      return await validate(
        request,
        typeof params === "object" && params !== null
          ? (params as Record<string, unknown>)
          : {},
      );
    } catch (error) {
      if (error instanceof PageError) return approvalError(error.message);
      if (error instanceof RedirectError) {
        return pageJson({
          redirectTo: redirectForError(error, urls(request).issuer),
        });
      }
      throw error;
    }
  };

  /** A browser's request from the app's own page, never from another site. */
  const fromApp = (request: Request) => {
    const from = request.headers.get("origin");
    return (
      from === null ||
      from === new URL(deps.origin(request)).origin ||
      from === new URL(request.url).origin
    );
  };

  const approval = async (request: Request): Promise<Response> => {
    const payload = await request.json().catch(() => ({}));
    const resolved = await forwarded(request, payload);
    if (resolved instanceof Response) return resolved;
    const user = await deps.user(request);
    if (user === undefined) {
      const search = new URLSearchParams(
        Object.entries(payload as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      return pageJson({ redirectTo: signInPath(approvalPath(`?${search}`)) });
    }
    return pageJson({
      clientName: resolved.client.name,
      redirectHost: new URL(resolved.redirectUri).host,
      environmentHost: new URL(resolved.issuer).host,
      csrfToken: await csrfToken(user.id, resolved),
      oneClickAccess: [...ACCESS_LEVELS],
    });
  };

  const decision = async (request: Request): Promise<Response> => {
    if (!fromApp(request))
      return approvalError("That request came from somewhere else.");
    const payload = (await request.json().catch(() => ({}))) as {
      authorization?: unknown;
      decision?: { _tag?: unknown; access?: unknown; csrfToken?: unknown };
    };
    const resolved = await forwarded(request, payload.authorization);
    if (resolved instanceof Response) return resolved;
    const chosen = payload.decision ?? {};
    if (chosen._tag === "deny") {
      return pageJson({
        redirectTo: redirectWith(resolved.redirectUri, {
          error: "access_denied",
          state: resolved.state,
          iss: resolved.issuer,
        }),
      });
    }
    const user = await deps.user(request);
    if (user === undefined)
      return approvalError("Sign in first, then start again from your agent.");
    if (
      chosen._tag !== "browser-session" ||
      typeof chosen.csrfToken !== "string" ||
      !same(chosen.csrfToken, await csrfToken(user.id, resolved))
    ) {
      return approvalError(
        "This page is out of date. Start the sign-in again from your agent.",
      );
    }
    const access = chosen.access;
    if (
      typeof access !== "string" ||
      !(ACCESS_LEVELS as readonly string[]).includes(access)
    ) {
      return approvalError("Choose what the agent may do.");
    }
    const { code } = (await deps.call("mcp.approve", {
      userId: user.id,
      clientId: resolved.client.clientId,
      clientName: resolved.client.name,
      redirectUri: resolved.redirectUri,
      codeChallenge: resolved.codeChallenge,
      resource: resolved.resource,
      access,
    })) as { code: string };
    return pageJson({
      redirectTo: redirectWith(resolved.redirectUri, {
        code,
        state: resolved.state,
        iss: resolved.issuer,
      }),
    });
  };

  const token = async (request: Request): Promise<Response> => {
    const type = request.headers.get("content-type") ?? "";
    let params: Record<string, string>;
    if (type.includes("application/json")) {
      const body = (await request.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      params = Object.fromEntries(
        Object.entries(body).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } else {
      params = Object.fromEntries(new URLSearchParams(await request.text()));
    }
    const failToken = (error: string, description: string, status = 400) =>
      json({ error, error_description: description }, status);
    const clientId = params.client_id;
    if (
      clientId === undefined ||
      (await parseClientId(clientId)) === undefined
    ) {
      return failToken("invalid_client", "The client is unknown.", 401);
    }
    const { resource } = urls(request);
    let issued: Issued;
    if (params.grant_type === "authorization_code") {
      const {
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      } = params;
      if (!code || !redirectUri || !codeVerifier) {
        return failToken(
          "invalid_request",
          "code, redirect_uri, client_id and code_verifier are required.",
        );
      }
      if (!sameResource(resource, params.resource)) {
        return failToken(
          "invalid_target",
          `This server only issues tokens for ${resource}.`,
        );
      }
      issued = (await deps.call("mcp.exchange", {
        code,
        clientId,
        redirectUri,
        codeVerifier,
        resource,
      })) as Issued;
    } else if (params.grant_type === "refresh_token") {
      if (!params.refresh_token)
        return failToken("invalid_request", "refresh_token is required.");
      issued = (await deps.call("mcp.refresh", {
        refreshToken: params.refresh_token,
        clientId,
      })) as Issued;
    } else {
      return failToken(
        "unsupported_grant_type",
        "Only authorization_code and refresh_token are supported.",
      );
    }
    if (!issued.ok) return failToken(issued.error, issued.description);
    return json({
      access_token: issued.accessToken,
      token_type: "Bearer",
      expires_in: issued.expiresIn,
      refresh_token: issued.refreshToken,
      scope: issued.access === "read-only" ? "read" : "read write",
    });
  };

  /** Whether a path is one of these routes. */
  const handles = (pathname: string) =>
    pathname === PROTECTED_RESOURCE ||
    pathname === `${PROTECTED_RESOURCE}${MCP_PATH}` ||
    pathname === AUTHORIZATION_SERVER ||
    // Some clients look for OpenID metadata first, and take the same document.
    pathname === "/.well-known/openid-configuration" ||
    pathname.startsWith(OAUTH_PREFIX);

  /** Answers one of these routes. */
  const serve = async (request: Request, url: URL): Promise<Response> => {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS });
    const { pathname } = url;
    if (!(await deps.present()))
      return json({ error: "This deployment has no MCP server" }, 404);
    if (pathname.startsWith(PROTECTED_RESOURCE))
      return json(protectedResource(request));
    if (
      pathname === AUTHORIZATION_SERVER ||
      pathname === "/.well-known/openid-configuration"
    ) {
      return json(authorizationServer(request));
    }
    if (deps.secret === undefined) {
      return json(
        { error: "This deployment has no secret to sign sign-ins with" },
        503,
      );
    }
    const route = pathname.slice(OAUTH_PREFIX.length);
    if (route === "authorize" && request.method === "GET")
      return authorize(request, url);
    if (request.method !== "POST") return json({ error: "Not found" }, 404);
    if (route === "register") return register(request);
    if (route === "approval") return approval(request);
    if (route === "decision") return decision(request);
    if (route === "token") return token(request);
    return json({ error: "Not found" }, 404);
  };

  /** Where an agent that was refused finds out how to sign in (RFC 9728 §5.1). */
  const challenge = (request: Request, error?: "invalid_token") =>
    `Bearer resource_metadata="${urls(request).issuer}${PROTECTED_RESOURCE}${MCP_PATH}"${
      error === undefined ? "" : `, error="${error}"`
    }`;

  return { handles, serve, challenge, urls };
}
