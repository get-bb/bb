import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

export const ID_JAG_TYPE = "urn:ietf:params:oauth:token-type:id-jag";
export const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";
export const TOKEN_EXCHANGE_GRANT =
  "urn:ietf:params:oauth:grant-type:token-exchange";

export interface FakeIdpClient {
  clientId: string;
  clientSecret?: string;
  redirectUris: string[];
}

export interface FakeIdpRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  authorization: string | null;
}

export interface FakeIdpExchange {
  clientId: string;
  audience: string;
  resource: string | null;
  scope: string | null;
}

export interface FakeIdpOptions {
  issuer: string;
  clients: FakeIdpClient[];
  user?: { sub: string; email: string };
  idTokenTtlSeconds?: number;
  idJagTtlSeconds?: number;
  refresh?: "rotate" | "google" | "none";
  clientAt?: Record<string, string>;
  issOnRedirect?: boolean;
  nonceOverride?: string;
  audienceOverride?: string;
  now?: () => number;
}

export interface FakeIdp {
  issuer: string;
  publicKey: KeyObject;
  fetch: typeof fetch;
  requests: FakeIdpRequest[];
  exchanges: FakeIdpExchange[];
  tokenRequests(grantType: string): FakeIdpRequest[];
  issuedSecrets(): string[];
  expireIdTokens(): void;
  endSessions(): void;
  deny(rule: ((exchange: FakeIdpExchange) => string | null) | null): void;
  failExchanges(status: number | null): void;
  issueIdToken(clientId: string): string;
}

function secret(prefix: string): string {
  return `${prefix}_${randomBytes(18).toString("base64url")}`;
}

function oauthError(
  status: number,
  error: string,
  description: string,
): Response {
  return Response.json(
    { error, error_description: description },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function createFakeIdp(options: FakeIdpOptions): FakeIdp {
  const { issuer } = options;
  const now = options.now ?? Date.now;
  const user = options.user ?? { sub: "user-42", email: "ada@acme.example" };
  const idTokenTtl = (options.idTokenTtlSeconds ?? 3600) * 1000;
  const idJagTtl = options.idJagTtlSeconds ?? 300;
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const endpoint = (path: string): string =>
    `${issuer.replace(/\/$/u, "")}${path}`;
  const clients = new Map(
    options.clients.map((client) => [client.clientId, client]),
  );
  const issued = new Set<string>(
    options.clients.flatMap((client) =>
      client.clientSecret === undefined ? [] : [client.clientSecret],
    ),
  );
  const codes = new Map<
    string,
    {
      clientId: string;
      redirectUri: string;
      challenge: string;
      nonce: string | null;
      offline: boolean;
    }
  >();
  const idTokens = new Map<string, { clientId: string; expiresAt: number }>();
  const refreshTokens = new Map<string, { clientId: string }>();
  const requests: FakeIdpRequest[] = [];
  const exchanges: FakeIdpExchange[] = [];
  let rule: ((exchange: FakeIdpExchange) => string | null) | null = null;
  let failWith: number | null = null;

  const jwt = (
    header: Record<string, unknown>,
    claims: Record<string, unknown>,
  ): string => {
    const head = encode({ alg: "ES256", ...header });
    const body = encode(claims);
    const signature = sign("sha256", Buffer.from(`${head}.${body}`), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const token = `${head}.${body}.${signature}`;
    issued.add(token);
    return token;
  };

  const idToken = (clientId: string, nonce: string | null): string => {
    const at = Math.floor(now() / 1000);
    const token = jwt(
      { typ: "JWT" },
      {
        iss: issuer,
        sub: user.sub,
        email: user.email,
        aud: options.audienceOverride ?? clientId,
        iat: at,
        exp: at + idTokenTtl / 1000,
        ...(nonce === null ? {} : { nonce: options.nonceOverride ?? nonce }),
      },
    );
    idTokens.set(token, { clientId, expiresAt: now() + idTokenTtl });
    return token;
  };

  const authenticate = (request: FakeIdpRequest): FakeIdpClient | null => {
    let clientId: string | undefined;
    let presented: string | undefined;
    if (request.authorization?.startsWith("Basic ") === true) {
      const decoded = Buffer.from(
        request.authorization.slice(6),
        "base64",
      ).toString("utf8");
      const at = decoded.indexOf(":");
      if (at < 0) return null;
      clientId = decodeURIComponent(decoded.slice(0, at));
      presented = decodeURIComponent(decoded.slice(at + 1));
    } else {
      clientId = request.params.client_id;
      presented = request.params.client_secret;
    }
    const client = clientId === undefined ? undefined : clients.get(clientId);
    if (client === undefined) return null;
    if (client.clientSecret !== undefined && client.clientSecret !== presented)
      return null;
    return client;
  };

  const tokens = (
    clientId: string,
    nonce: string | null,
    offline: boolean,
  ): Response => {
    const accessToken = secret("idp_at");
    issued.add(accessToken);
    let refreshToken: string | undefined;
    if (offline && options.refresh !== "none") {
      refreshToken = secret("idp_rt");
      issued.add(refreshToken);
      refreshTokens.set(refreshToken, { clientId });
    }
    return Response.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: idTokenTtl / 1000,
        id_token: idToken(clientId, nonce),
        ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
        scope: offline ? "openid email offline_access" : "openid email",
      },
      { headers: { "cache-control": "no-store" } },
    );
  };

  const token = (request: FakeIdpRequest): Response => {
    const { params } = request;
    const client = authenticate(request);
    if (client === null)
      return oauthError(
        401,
        "invalid_client",
        "unknown client or wrong secret",
      );
    if (params.grant_type === "authorization_code") {
      const code = codes.get(params.code ?? "");
      codes.delete(params.code ?? "");
      if (code === undefined || code.clientId !== client.clientId)
        return oauthError(400, "invalid_grant", "unknown or used code");
      if (code.redirectUri !== params.redirect_uri)
        return oauthError(400, "invalid_grant", "redirect_uri does not match");
      const challenge = createHash("sha256")
        .update(params.code_verifier ?? "")
        .digest("base64url");
      if (challenge !== code.challenge)
        return oauthError(400, "invalid_grant", "PKCE check failed");
      return tokens(client.clientId, code.nonce, code.offline);
    }
    if (params.grant_type === "refresh_token") {
      const held = refreshTokens.get(params.refresh_token ?? "");
      if (held === undefined || held.clientId !== client.clientId)
        return oauthError(400, "invalid_grant", "the session ended");
      if (options.refresh === "rotate" || options.refresh === undefined)
        refreshTokens.delete(params.refresh_token ?? "");
      return tokens(client.clientId, null, options.refresh !== "google");
    }
    if (params.grant_type === TOKEN_EXCHANGE_GRANT) {
      if (failWith !== null)
        return oauthError(
          failWith,
          "server_error",
          "the fake is failing on purpose",
        );
      if (params.requested_token_type !== ID_JAG_TYPE)
        return oauthError(
          400,
          "invalid_request",
          "requested_token_type must be id-jag",
        );
      if (params.subject_token_type !== ID_TOKEN_TYPE)
        return oauthError(
          400,
          "invalid_request",
          "subject_token_type must be id_token",
        );
      const subject = idTokens.get(params.subject_token ?? "");
      if (
        subject === undefined ||
        subject.clientId !== client.clientId ||
        subject.expiresAt <= now()
      )
        return oauthError(400, "invalid_grant", "the ID token is not valid");
      if (params.audience === undefined)
        return oauthError(400, "invalid_request", "audience is missing");
      const exchange: FakeIdpExchange = {
        clientId: client.clientId,
        audience: params.audience,
        resource: params.resource ?? null,
        scope: params.scope ?? null,
      };
      exchanges.push(exchange);
      const refusal = rule === null ? null : rule(exchange);
      if (refusal !== null)
        return oauthError(
          400,
          refusal,
          "your organization does not allow this",
        );
      const at = Math.floor(now() / 1000);
      const assertion = jwt(
        { typ: "oauth-id-jag+jwt" },
        {
          jti: secret("jti"),
          iss: issuer,
          sub: user.sub,
          email: user.email,
          aud: params.audience,
          ...(params.resource === undefined
            ? {}
            : { resource: params.resource }),
          client_id: options.clientAt?.[params.audience] ?? client.clientId,
          iat: at,
          exp: at + idJagTtl,
          ...(params.scope === undefined ? {} : { scope: params.scope }),
        },
      );
      return Response.json(
        {
          issued_token_type: ID_JAG_TYPE,
          access_token: assertion,
          token_type: "N_A",
          expires_in: idJagTtl,
          ...(params.scope === undefined ? {} : { scope: params.scope }),
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return oauthError(
      400,
      "unsupported_grant_type",
      "not a grant this fake knows",
    );
  };

  const authorize = (params: URLSearchParams): Response => {
    const client = clients.get(params.get("client_id") ?? "");
    const redirectUri = params.get("redirect_uri") ?? "";
    if (client === undefined || !client.redirectUris.includes(redirectUri))
      return new Response("unknown client or redirect", { status: 400 });
    if (
      params.get("code_challenge_method") !== "S256" ||
      params.get("code_challenge") === null
    )
      return new Response("PKCE is required", { status: 400 });
    const code = secret("idp_code");
    codes.set(code, {
      clientId: client.clientId,
      redirectUri,
      challenge: params.get("code_challenge") ?? "",
      nonce: params.get("nonce"),
      offline:
        options.refresh === "google"
          ? params.get("access_type") === "offline" &&
            params.get("prompt") === "consent"
          : (params.get("scope") ?? "").split(" ").includes("offline_access"),
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    const state = params.get("state");
    if (state !== null) back.searchParams.set("state", state);
    if (options.issOnRedirect !== false) back.searchParams.set("iss", issuer);
    return Response.redirect(back.href, 303);
  };

  return {
    issuer,
    publicKey,
    requests,
    exchanges,
    tokenRequests: (grantType) =>
      requests.filter(
        (request) =>
          request.path === "/token" && request.params.grant_type === grantType,
      ),
    issuedSecrets: () => [...issued],
    expireIdTokens() {
      for (const held of idTokens.values()) held.expiresAt = 0;
    },
    endSessions() {
      refreshTokens.clear();
      idTokens.clear();
    },
    deny(next) {
      rule = next;
    },
    failExchanges(status) {
      failWith = status;
    },
    issueIdToken: (clientId) => idToken(clientId, null),
    async fetch(resource, init) {
      const request = new Request(resource, init);
      const url = new URL(request.url);
      const base = new URL(issuer).pathname.replace(/\/$/u, "");
      const path = url.pathname.startsWith(base)
        ? url.pathname.slice(base.length) || "/"
        : url.pathname;
      const form =
        request.method === "POST" &&
        (request.headers.get("content-type") ?? "").includes(
          "application/x-www-form-urlencoded",
        )
          ? Object.fromEntries(
              new URLSearchParams(await request.clone().text()),
            )
          : {};
      const recorded: FakeIdpRequest = {
        method: request.method,
        path,
        params: { ...Object.fromEntries(url.searchParams), ...form },
        authorization: request.headers.get("authorization"),
      };
      requests.push(recorded);
      if (
        request.method === "GET" &&
        path === "/.well-known/openid-configuration"
      ) {
        return Response.json({
          issuer,
          authorization_endpoint: endpoint("/authorize"),
          token_endpoint: endpoint("/token"),
          jwks_uri: endpoint("/jwks"),
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["ES256"],
          grant_types_supported: [
            "authorization_code",
            "refresh_token",
            TOKEN_EXCHANGE_GRANT,
          ],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["openid", "email", "offline_access"],
          token_endpoint_auth_methods_supported: [
            "client_secret_basic",
            "client_secret_post",
            "none",
          ],
          authorization_response_iss_parameter_supported:
            options.issOnRedirect !== false,
        });
      }
      if (request.method === "GET" && path === "/authorize")
        return authorize(url.searchParams);
      if (request.method === "POST" && path === "/token")
        return token(recorded);
      return new Response("not found", { status: 404 });
    },
  };
}
