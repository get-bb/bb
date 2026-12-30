import { constants, createHash, randomBytes, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { z } from "zod";

export interface FakeAuthClient {
  clientId: string;
  clientSecret?: string;
  redirectUris: string[];
}

export interface FakeMachineClient {
  clientId: string;
  clientSecret?: string;
  publicKey?: KeyObject;
}

export type MachineMethod =
  | "client_secret_basic"
  | "client_secret_post"
  | "private_key_jwt";

export interface FakeAuthServerOptions {
  issuer: string;

  resource: string;
  advertise?: {
    registration?: boolean;
    tokenAuthMethods?: ("none" | MachineMethod)[];
    clientDocuments?: boolean;
    pkce?: boolean;
    issParameter?: boolean;
    revocation?: boolean;
    scopes?: string[];
  };

  metadataIssuer?: string;

  issOnRedirect?: string | null;

  audience?: string;
  accessTokenTtlSeconds?: number;
  refresh?: "rotate" | "reuse" | "google" | "none";
  tokenDelayMs?: number;

  tokenRedirect?: string;
  clients?: FakeAuthClient[];
  machines?: FakeMachineClient[];
  machineMethods?: MachineMethod[];
  signingAlgorithms?: string[];
  approve?: "auto" | "page";
  fetchClientDocument?: typeof fetch;
  idJag?: {
    issuer: string;
    publicKey: KeyObject;
    advertise?: "profile" | "grant";
  };
  now?: () => number;
}

export interface FakeAuthRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  authorization: string | null;
}

export type TokenCheck =
  | { ok: true; scope: string[] }
  | { ok: false; reason: "unknown" | "expired" | "revoked" | "wrong_audience" };

export interface FakeAuthServer {
  issuer: string;
  fetch: typeof fetch;

  requests: FakeAuthRequest[];

  tokenRequests(grantType: string): FakeAuthRequest[];

  issuedSecrets(): string[];
  revoked: string[];
  check(token: string, resource: string): TokenCheck;
  expireAccessTokens(): void;
  expireRefreshTokens(): void;
  failTokenRequests(status: number | null): void;
  forgetRegistrations(always?: boolean): void;
  forgetClient(clientId: string): void;
  moveTokenEndpoint(url: string | null): void;
  machineLogins: { clientId: string; method: MachineMethod; scope: string[] }[];
  refuseMachines(): void;
  acceptMachines(): void;
  idJagLogins: { clientId: string; subject: string; scope: string[] }[];
}

interface Grant {
  clientId: string;
  scope: string[];
  audience: string;
}

interface PendingApproval {
  redirectUri: string;
  state: string | null;
  code: string;
}

const clientDocumentSchema = z.object({
  client_id: z.string(),
  redirect_uris: z.array(z.string()),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

const registrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1),
  token_endpoint_auth_method: z.string().optional(),
  client_name: z.string().optional(),
});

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

function page(title: string, body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export function createFakeAuthServer(
  options: FakeAuthServerOptions,
): FakeAuthServer {
  const { issuer } = options;
  const now = options.now ?? Date.now;
  const advertise = {
    registration: true,
    clientDocuments: false,
    pkce: true,
    issParameter: true,
    revocation: true,
    scopes: ["notes.read", "notes.write", "offline_access"],
    ...options.advertise,
  };
  const refreshMode = options.refresh ?? "rotate";
  const ttlMs = (options.accessTokenTtlSeconds ?? 3600) * 1000;
  const endpoint = (path: string): string =>
    `${issuer.replace(/\/$/u, "")}${path}`;

  const clients = new Map<string, FakeAuthClient>(
    (options.clients ?? []).map((client) => [client.clientId, client]),
  );
  const codes = new Map<
    string,
    Grant & {
      redirectUri: string;
      challenge: string;
      resource: string | null;
      offline: boolean;
    }
  >();
  const accessTokens = new Map<string, Grant & { expiresAt: number }>();
  const refreshTokens = new Map<string, Grant & { expired: boolean }>();
  const spentRefreshTokens = new Set<string>();
  const approvals = new Map<string, PendingApproval>();
  const issued = new Set<string>(
    (options.clients ?? []).flatMap((client) =>
      client.clientSecret === undefined ? [] : [client.clientSecret],
    ),
  );
  const requests: FakeAuthRequest[] = [];
  const revoked: string[] = [];
  let failWith: number | null = null;
  let movedTokenEndpoint: string | null = null;
  const machines = new Map(
    (options.machines ?? []).map((machine) => [machine.clientId, machine]),
  );
  const machineMethods: MachineMethod[] = options.machineMethods ?? [
    "client_secret_basic",
    "client_secret_post",
    "private_key_jwt",
  ];
  const tokenAuthMethods: string[] =
    advertise.tokenAuthMethods ??
    (machines.size > 0
      ? machineMethods
      : ["none", "client_secret_basic", "client_secret_post"]);
  const machineLogins: FakeAuthServer["machineLogins"] = [];
  const idJagLogins: FakeAuthServer["idJagLogins"] = [];
  const seenAssertions = new Set<string>();
  let machinesRefused = false;
  for (const machine of options.machines ?? []) {
    if (machine.clientSecret !== undefined) issued.add(machine.clientSecret);
  }

  function assertionClient(assertion: string): string | null {
    const [header, payload, signature] = assertion.split(".");
    if (
      header === undefined ||
      payload === undefined ||
      signature === undefined
    )
      return null;
    const claims = z
      .object({
        iss: z.string(),
        sub: z.string(),
        aud: z.union([z.string(), z.array(z.string())]),
        exp: z.number(),
        jti: z.string(),
      })
      .safeParse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
      );
    const alg = z
      .object({ alg: z.string() })
      .safeParse(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
    if (!claims.success || !alg.success) return null;
    const machine = machines.get(claims.data.sub);
    if (machine?.publicKey === undefined || claims.data.iss !== claims.data.sub)
      return null;
    const audiences = [claims.data.aud].flat();
    if (!audiences.includes(issuer)) return null;
    if (claims.data.exp * 1000 <= Date.now()) return null;
    const allowed = options.signingAlgorithms;
    if (allowed !== undefined && !allowed.includes(alg.data.alg)) return null;
    const digest = `sha${alg.data.alg.slice(2)}`;
    const valid = verify(
      digest,
      Buffer.from(`${header}.${payload}`),
      alg.data.alg.startsWith("ES")
        ? { key: machine.publicKey, dsaEncoding: "ieee-p1363" }
        : alg.data.alg.startsWith("PS")
          ? {
              key: machine.publicKey,
              padding: constants.RSA_PKCS1_PSS_PADDING,
              saltLength: Number(alg.data.alg.slice(2)) / 8,
            }
          : machine.publicKey,
      Buffer.from(signature, "base64url"),
    );
    return valid ? machine.clientId : null;
  }

  function machineToken(request: FakeAuthRequest): Response {
    const { params } = request;
    let clientId: string | null = null;
    let method: MachineMethod | null = null;
    if (params.client_assertion !== undefined) {
      if (
        params.client_assertion_type !==
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
      )
        return oauthError(401, "invalid_client", "wrong assertion type");
      clientId = assertionClient(params.client_assertion);
      method = "private_key_jwt";
    } else {
      const presented = authenticate(request);
      const machine =
        presented === null ? undefined : machines.get(presented.clientId);
      if (
        presented !== null &&
        machine?.clientSecret !== undefined &&
        machine.clientSecret === presented.clientSecret
      ) {
        clientId = machine.clientId;
        method = request.authorization?.startsWith("Basic ")
          ? "client_secret_basic"
          : "client_secret_post";
      }
    }
    if (
      machinesRefused ||
      clientId === null ||
      method === null ||
      !machineMethods.includes(method)
    )
      return oauthError(401, "invalid_client", "unknown client or bad proof");
    if (params.resource === undefined)
      return oauthError(400, "invalid_target", "resource is missing");
    const scope = (params.scope ?? "").split(" ").filter(Boolean);
    machineLogins.push({ clientId, method, scope });
    const accessToken = secret("at");
    issued.add(accessToken);
    accessTokens.set(accessToken, {
      clientId,
      scope,
      audience: params.resource,
      expiresAt: now() + ttlMs,
    });
    return Response.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ttlMs / 1000,
        scope: scope.join(" "),
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  function idJagToken(
    request: FakeAuthRequest,
    client: FakeAuthClient,
  ): Response {
    const trust = options.idJag;
    if (trust === undefined)
      return oauthError(400, "unsupported_grant_type", "no ID-JAG here");
    const assertion = request.params.assertion ?? "";
    const [header, payload, signature] = assertion.split(".");
    if (
      header === undefined ||
      payload === undefined ||
      signature === undefined
    )
      return oauthError(400, "invalid_grant", "not a JWT");
    const head = z
      .object({ alg: z.literal("ES256"), typ: z.literal("oauth-id-jag+jwt") })
      .safeParse(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
    const claims = z
      .object({
        iss: z.string(),
        sub: z.string(),
        aud: z.union([z.string(), z.array(z.string())]),
        resource: z.string().optional(),
        client_id: z.string(),
        exp: z.number(),
        jti: z.string(),
        scope: z.string().optional(),
      })
      .safeParse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
      );
    if (!head.success || !claims.success)
      return oauthError(400, "invalid_grant", "not an ID-JAG");
    const valid = verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      { key: trust.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
    const found = claims.data;
    if (
      !valid ||
      found.iss !== trust.issuer ||
      ![found.aud].flat().includes(issuer) ||
      found.exp * 1000 <= now() ||
      seenAssertions.has(found.jti)
    )
      return oauthError(400, "invalid_grant", "the ID-JAG is not valid here");
    if (found.client_id !== client.clientId)
      return oauthError(
        400,
        "invalid_grant",
        "the ID-JAG is for another client",
      );
    if (found.resource !== undefined && found.resource !== options.resource)
      return oauthError(
        400,
        "invalid_target",
        "the ID-JAG is for another resource",
      );
    seenAssertions.add(found.jti);
    const scope = (found.scope ?? "").split(" ").filter(Boolean);
    idJagLogins.push({ clientId: client.clientId, subject: found.sub, scope });
    const accessToken = secret("at");
    issued.add(accessToken);
    accessTokens.set(accessToken, {
      clientId: client.clientId,
      scope,
      audience: found.resource ?? options.resource,
      expiresAt: now() + ttlMs,
    });
    return Response.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ttlMs / 1000,
        scope: scope.join(" "),
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  function issue(grant: Grant, offline = true): Response {
    const accessToken = secret("at");
    issued.add(accessToken);
    accessTokens.set(accessToken, { ...grant, expiresAt: now() + ttlMs });
    let refreshToken: string | undefined;
    if (refreshMode !== "none" && offline) {
      refreshToken = secret("rt");
      issued.add(refreshToken);
      refreshTokens.set(refreshToken, { ...grant, expired: false });
    }
    return Response.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ttlMs / 1000,
        scope: grant.scope.join(" "),
        ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  async function resolveClient(
    clientId: string,
  ): Promise<FakeAuthClient | null> {
    const known = clients.get(clientId);
    if (known !== undefined) return known;
    if (!advertise.clientDocuments || !clientId.startsWith("https://"))
      return null;
    const fetcher = options.fetchClientDocument;
    if (fetcher === undefined) return null;
    const response = await fetcher(clientId, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const document = clientDocumentSchema.safeParse(await response.json());
    if (!document.success || document.data.client_id !== clientId) return null;
    const {
      token_endpoint_auth_method: one,
      token_endpoint_auth_methods_supported: all,
    } = document.data;
    const methods = all ?? (one === undefined ? ["none"] : [one]);
    if (!methods.includes("none")) return null;
    if (one !== undefined && all !== undefined && !all.includes(one))
      return null;
    return { clientId, redirectUris: document.data.redirect_uris };
  }

  function authenticate(
    request: FakeAuthRequest,
  ): { clientId: string; clientSecret: string | null } | null {
    if (request.authorization?.startsWith("Basic ") === true) {
      const decoded = Buffer.from(
        request.authorization.slice(6),
        "base64",
      ).toString("utf8");
      const at = decoded.indexOf(":");
      if (at < 0) return null;
      return {
        clientId: decodeURIComponent(decoded.slice(0, at)),
        clientSecret: decodeURIComponent(decoded.slice(at + 1)),
      };
    }
    const clientId = request.params.client_id;
    if (clientId === undefined) return null;
    return { clientId, clientSecret: request.params.client_secret ?? null };
  }

  async function authorize(params: URLSearchParams): Promise<Response> {
    const clientId = params.get("client_id") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    const client = await resolveClient(clientId);
    if (client === null)
      return page(
        "Unknown application",
        "<p>This client is not registered.</p>",
        400,
      );
    if (!client.redirectUris.includes(redirectUri)) {
      return page(
        "Redirect address not allowed",
        "<p>The redirect address does not belong to this client.</p>",
        400,
      );
    }
    const back = new URL(redirectUri);
    const state = params.get("state");
    if (state !== null) back.searchParams.set("state", state);
    const iss =
      options.issOnRedirect === undefined
        ? advertise.issParameter
          ? issuer
          : null
        : options.issOnRedirect;
    if (iss !== null) back.searchParams.set("iss", iss);
    const refuse = (error: string): Response => {
      back.searchParams.set("error", error);
      return Response.redirect(back.href, 302);
    };
    if (params.get("response_type") !== "code")
      return refuse("unsupported_response_type");
    const challenge = params.get("code_challenge");
    if (challenge === null || params.get("code_challenge_method") !== "S256")
      return refuse("invalid_request");
    const code = secret("code");
    issued.add(code);
    codes.set(code, {
      clientId,
      redirectUri,
      challenge,
      resource: params.get("resource"),
      scope: (params.get("scope") ?? "").split(" ").filter(Boolean),
      audience: options.audience ?? params.get("resource") ?? options.resource,
      offline:
        refreshMode !== "google" ||
        (params.get("access_type") === "offline" &&
          params.get("prompt") === "consent"),
    });
    if (options.approve !== "page") {
      back.searchParams.set("code", code);
      return Response.redirect(back.href, 302);
    }
    const approval = secret("approval");
    approvals.set(approval, { redirectUri: back.href, state, code });
    return page(
      "Fake sign-in",
      `<p>${client.clientId === clientId && clientId.startsWith("https://") ? "bb" : "An application"} wants to use your notes.</p>
<form method="post" action="${endpoint("/authorize/decision")}">
<input type="hidden" name="approval" value="${approval}">
<button name="decision" value="approve">Approve</button>
<button name="decision" value="deny">Deny</button>
</form>`,
    );
  }

  function decide(params: Record<string, string>): Response {
    const approval = approvals.get(params.approval ?? "");
    if (approval === undefined)
      return page("Expired", "<p>Start again.</p>", 400);
    approvals.delete(params.approval ?? "");
    const back = new URL(approval.redirectUri);
    if (params.decision === "approve")
      back.searchParams.set("code", approval.code);
    else {
      codes.delete(approval.code);
      back.searchParams.set("error", "access_denied");
    }
    return Response.redirect(back.href, 303);
  }

  async function token(request: FakeAuthRequest): Promise<Response> {
    if (options.tokenDelayMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, options.tokenDelayMs));
    }
    if (failWith !== null)
      return oauthError(
        failWith,
        "server_error",
        "the fake is failing on purpose",
      );
    if (request.params.grant_type === "client_credentials")
      return machineToken(request);
    const presented = authenticate(request);
    if (presented === null)
      return oauthError(401, "invalid_client", "no client was named");
    const client = await resolveClient(presented.clientId);
    if (
      client === null ||
      (client.clientSecret !== undefined &&
        client.clientSecret !== presented.clientSecret)
    ) {
      return oauthError(
        401,
        "invalid_client",
        "unknown client or wrong secret",
      );
    }
    const { params } = request;
    if (params.grant_type === "urn:ietf:params:oauth:grant-type:jwt-bearer")
      return idJagToken(request, client);
    if (params.grant_type === "authorization_code") {
      const grant = codes.get(params.code ?? "");
      codes.delete(params.code ?? "");
      if (grant === undefined || grant.clientId !== client.clientId)
        return oauthError(400, "invalid_grant", "unknown or used code");
      if (grant.redirectUri !== params.redirect_uri)
        return oauthError(400, "invalid_grant", "redirect_uri does not match");
      const challenge = createHash("sha256")
        .update(params.code_verifier ?? "", "utf8")
        .digest("base64url");
      if (challenge !== grant.challenge)
        return oauthError(
          400,
          "invalid_grant",
          "the code verifier does not match",
        );
      if (grant.resource === null || params.resource !== grant.resource)
        return oauthError(
          400,
          "invalid_target",
          "resource is missing or changed",
        );
      return issue(
        {
          clientId: grant.clientId,
          scope: grant.scope,
          audience: grant.audience,
        },
        grant.offline,
      );
    }
    if (params.grant_type === "refresh_token") {
      const presentedToken = params.refresh_token ?? "";
      const grant = refreshTokens.get(presentedToken);
      if (spentRefreshTokens.has(presentedToken)) {
        for (const [value, other] of refreshTokens) {
          if (other.clientId === client.clientId) refreshTokens.delete(value);
        }
        return oauthError(
          400,
          "invalid_grant",
          "this refresh token was used before",
        );
      }
      if (
        grant === undefined ||
        grant.expired ||
        grant.clientId !== client.clientId
      ) {
        return oauthError(
          400,
          "invalid_grant",
          "unknown or expired refresh token",
        );
      }
      if (params.resource === undefined)
        return oauthError(400, "invalid_target", "resource is missing");
      if (refreshMode === "rotate") {
        refreshTokens.delete(presentedToken);
        spentRefreshTokens.add(presentedToken);
        return issue({
          clientId: grant.clientId,
          scope: grant.scope,
          audience: grant.audience,
        });
      }
      const accessToken = secret("at");
      issued.add(accessToken);
      accessTokens.set(accessToken, {
        clientId: grant.clientId,
        scope: grant.scope,
        audience: grant.audience,
        expiresAt: now() + ttlMs,
      });
      return Response.json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ttlMs / 1000,
        scope: grant.scope.join(" "),
      });
    }
    return oauthError(
      400,
      "unsupported_grant_type",
      "not a grant this fake knows",
    );
  }

  const registered = new Set<string>();
  let forgetful = false;

  async function register(request: Request): Promise<Response> {
    if (!advertise.registration)
      return oauthError(404, "not_found", "registration is off");
    const body = registrationSchema.safeParse(await request.json());
    if (!body.success)
      return oauthError(
        400,
        "invalid_client_metadata",
        "redirect_uris is required",
      );
    const method =
      body.data.token_endpoint_auth_method ?? "client_secret_basic";
    if (!tokenAuthMethods.includes(method))
      return oauthError(
        400,
        "invalid_client_metadata",
        "unsupported client metadata",
      );
    const clientId = secret("client");
    const clientSecret = method === "none" ? undefined : secret("cs");
    if (clientSecret !== undefined) issued.add(clientSecret);
    registered.add(clientId);
    if (!forgetful)
      clients.set(clientId, {
        clientId,
        redirectUris: body.data.redirect_uris,
        ...(clientSecret === undefined ? {} : { clientSecret }),
      });
    return Response.json(
      {
        client_id: clientId,
        ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
        client_id_issued_at: Math.floor(now() / 1000),
        redirect_uris: body.data.redirect_uris,
        token_endpoint_auth_method: method,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      { status: 201 },
    );
  }

  return {
    issuer,
    requests,
    revoked,
    tokenRequests: (grantType) =>
      requests.filter(
        (request) =>
          request.path === "/token" && request.params.grant_type === grantType,
      ),
    issuedSecrets: () => [...issued],
    check(tokenValue, resource) {
      if (revoked.includes(tokenValue)) return { ok: false, reason: "revoked" };
      const grant = accessTokens.get(tokenValue);
      if (grant === undefined) return { ok: false, reason: "unknown" };
      if (grant.expiresAt <= now()) return { ok: false, reason: "expired" };
      if (grant.audience !== resource)
        return { ok: false, reason: "wrong_audience" };
      return { ok: true, scope: grant.scope };
    },
    expireAccessTokens() {
      for (const grant of accessTokens.values()) grant.expiresAt = 0;
    },
    expireRefreshTokens() {
      for (const grant of refreshTokens.values()) grant.expired = true;
    },
    failTokenRequests(status) {
      failWith = status;
    },
    forgetRegistrations(always = false) {
      for (const clientId of registered) clients.delete(clientId);
      forgetful = always;
    },
    forgetClient(clientId) {
      clients.delete(clientId);
    },
    moveTokenEndpoint(url) {
      movedTokenEndpoint = url;
    },
    machineLogins,
    idJagLogins,
    refuseMachines() {
      machinesRefused = true;
    },
    acceptMachines() {
      machinesRefused = false;
    },
    async fetch(resource, init) {
      const request = new Request(resource, init);
      const url = new URL(request.url);
      const base = new URL(issuer).pathname.replace(/\/$/u, "");
      const wellKnown = `/.well-known/oauth-authorization-server${base}`;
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
      const recorded: FakeAuthRequest = {
        method: request.method,
        path: url.pathname === wellKnown ? wellKnown : path,
        params: { ...Object.fromEntries(url.searchParams), ...form },
        authorization: request.headers.get("authorization"),
      };
      requests.push(recorded);

      if (request.method === "GET" && url.pathname === wellKnown) {
        return Response.json({
          issuer: options.metadataIssuer ?? issuer,
          authorization_endpoint: endpoint("/authorize"),
          token_endpoint: movedTokenEndpoint ?? endpoint("/token"),
          response_types_supported: ["code"],
          grant_types_supported: [
            "authorization_code",
            "refresh_token",
            ...(machines.size > 0 ? ["client_credentials"] : []),
            ...(options.idJag !== undefined &&
            options.idJag.advertise !== "profile"
              ? ["urn:ietf:params:oauth:grant-type:jwt-bearer"]
              : []),
          ],
          ...(options.idJag !== undefined && options.idJag.advertise !== "grant"
            ? {
                authorization_grant_profiles_supported: [
                  "urn:ietf:params:oauth:grant-profile:id-jag",
                ],
              }
            : {}),
          token_endpoint_auth_methods_supported: tokenAuthMethods,
          ...(options.signingAlgorithms === undefined
            ? {}
            : {
                token_endpoint_auth_signing_alg_values_supported:
                  options.signingAlgorithms,
              }),
          scopes_supported: advertise.scopes,
          ...(advertise.pkce
            ? { code_challenge_methods_supported: ["S256"] }
            : {}),
          ...(advertise.registration
            ? { registration_endpoint: endpoint("/register") }
            : {}),
          ...(advertise.revocation
            ? { revocation_endpoint: endpoint("/revoke") }
            : {}),
          ...(advertise.clientDocuments
            ? { client_id_metadata_document_supported: true }
            : {}),
          ...(advertise.issParameter
            ? { authorization_response_iss_parameter_supported: true }
            : {}),
        });
      }
      if (request.method === "GET" && path === "/authorize")
        return authorize(url.searchParams);
      if (request.method === "POST" && path === "/authorize/decision")
        return decide(form);
      if (request.method === "POST" && path === "/register")
        return register(request);
      if (request.method === "POST" && path === "/token") {
        if (options.tokenRedirect !== undefined) {
          return new Response(null, {
            status: 307,
            headers: { location: options.tokenRedirect },
          });
        }
        return token(recorded);
      }
      if (request.method === "POST" && path === "/revoke") {
        if (!advertise.revocation)
          return oauthError(404, "not_found", "revocation is off");
        const value = form.token ?? "";
        revoked.push(value);
        refreshTokens.delete(value);
        return new Response(null, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  };
}

export interface ProtectedServer {
  url: string;
  metadataUrl: string;
  fetch: typeof fetch;

  authorizations: (string | null)[];
  pointAt(authorizationServers: string[]): void;
  trust(other: Pick<FakeAuthServer, "check">): void;
}

const toolCallSchema = z.object({
  method: z.literal("tools/call"),
  params: z.object({ name: z.string() }),
});

export function protectServer(
  server: { url: string; fetch: typeof fetch },
  auth: Pick<FakeAuthServer, "check" | "issuer">,
  options: {
    scopes?: string[];
    challengeScope?: string;
    toolScopes?: Record<string, string>;
    resourceName?: string;
  } = {},
): ProtectedServer {
  const url = new URL(server.url);
  const metadataUrl = `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
  let authorizationServers = [auth.issuer];
  const trusted: Pick<FakeAuthServer, "check">[] = [auth];
  const authorizations: (string | null)[] = [];
  const challenge = (status: number, parts: string[]): Response =>
    new Response(null, {
      status,
      headers: {
        "www-authenticate": `Bearer ${[`resource_metadata="${metadataUrl}"`, ...parts].join(", ")}`,
      },
    });
  return {
    url: server.url,
    metadataUrl,
    authorizations,
    pointAt(next) {
      authorizationServers = next;
    },
    trust(other) {
      trusted.push(other);
    },
    async fetch(resource, init) {
      const request = new Request(resource, init);
      if (request.url === metadataUrl) {
        return Response.json({
          resource: server.url,
          authorization_servers: authorizationServers,
          ...(options.resourceName === undefined
            ? {}
            : { resource_name: options.resourceName }),
          ...(options.scopes === undefined
            ? {}
            : { scopes_supported: options.scopes }),
        });
      }
      const header = request.headers.get("authorization");
      authorizations.push(header);
      const presented =
        header?.startsWith("Bearer ") === true ? header.slice(7) : "";
      const checked =
        trusted
          .map((each) => each.check(presented, server.url))
          .find((result) => result.ok) ?? auth.check(presented, server.url);
      if (!checked.ok) {
        return challenge(401, [
          ...(presented === "" ? [] : ['error="invalid_token"']),
          ...(options.challengeScope === undefined
            ? []
            : [`scope="${options.challengeScope}"`]),
        ]);
      }
      if (options.toolScopes !== undefined && request.method === "POST") {
        const call = toolCallSchema.safeParse(
          await request
            .clone()
            .json()
            .catch(() => null),
        );
        const needed = call.success
          ? options.toolScopes[call.data.params.name]
          : undefined;
        if (needed !== undefined && !checked.scope.includes(needed)) {
          return challenge(403, [
            'error="insufficient_scope"',
            `scope="${needed}"`,
          ]);
        }
      }
      return server.fetch(request);
    },
  };
}
