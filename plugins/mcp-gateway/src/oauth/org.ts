import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { addressLabel } from "../settings-text.js";
import {
  OrganizationNeededError,
  OrganizationPolicyError,
  SignInError,
} from "./errors.js";
import { createAddressGuard, systemResolve } from "./guard.js";
import type { AddressGuard, Resolve } from "./guard.js";
import { requestOfflineAccess } from "./offline-access.js";
import { idpMetadataSchema } from "./store.js";
import type {
  IdpMetadata,
  IdpSession,
  OAuthStore,
  StoredIdp,
} from "./store.js";

export const ID_JAG_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id-jag";
const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";
const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const PENDING_TTL_MS = 10 * 60_000;
const ID_TOKEN_EARLY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const POLICY_CODES = new Set([
  "access_denied",
  "invalid_target",
  "invalid_scope",
  "unauthorized_client",
]);

export interface OrganizationStatus {
  configured: boolean;
  issuer: string | null;
  label: string | null;
  clientId: string | null;
  hasSecret: boolean;
  signedIn: boolean;
  renews: boolean;
  email: string | null;
  subject: string | null;
  signedInAt: number | null;
  endedAt: number | null;
}

export interface OrganizationSetup {
  issuer: string;
  clientId: string;
  clientSecret?: string;
}

export interface Organization {
  configure(setup: OrganizationSetup): Promise<OrganizationStatus>;
  begin(
    redirectUri: string,
  ): Promise<{ authorizationUrl: string; expiresAt: number }>;
  finish(query: URLSearchParams): Promise<OrganizationStatus | null>;
  status(): OrganizationStatus;
  configured(): boolean;
  ready(): boolean;
  label(): string | null;
  idToken(): Promise<string>;
  exchange(request: {
    audience: string;
    resource?: string;
    scope?: string;
  }): Promise<string>;
  signOut(): void;
  forget(): void;
}

export interface OrganizationOptions {
  store: OAuthStore;
  log(event: string, detail?: Record<string, unknown>): void;
  fetch?: typeof fetch;
  resolve?: Resolve;
  now?: () => number;
  onEnded?(): void;
  onSignedIn?(): void;
}

const tokenResponseSchema = z.object({
  access_token: z.string().optional(),
  id_token: z.string().optional(),
  refresh_token: z.string().optional(),
  token_type: z.string().optional(),
  issued_token_type: z.string().optional(),
});

const errorResponseSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

const idClaimsSchema = z.object({
  iss: z.string(),
  sub: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nonce: z.string().optional(),
  email: z.string().optional(),
});

class IdpRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "IdpRequestError";
  }
}

function clip(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
  return flat.length <= 200 ? flat : `${flat.slice(0, 200)}…`;
}

function scrub(text: string, secrets: (string | undefined)[]): string {
  let cleaned = text;
  for (const secret of secrets) {
    if (secret !== undefined && secret.length >= 4)
      cleaned = cleaned.split(secret).join("[hidden]");
  }
  return cleaned;
}

function decodeClaims(token: string): z.infer<typeof idClaimsSchema> | null {
  const [, payload] = token.split(".");
  if (payload === undefined) return null;
  try {
    const parsed = idClaimsSchema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function discover(issuer: string, guard: AddressGuard): Promise<unknown> {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/u, "");
  const candidates = [
    `${url.origin}${path}/.well-known/openid-configuration`,
    ...(path === ""
      ? []
      : [`${url.origin}/.well-known/openid-configuration${path}`]),
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
  ];
  for (const candidate of candidates) {
    const response = await guard.fetch(candidate, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status} from ${candidate}`);
    }
    return response.json();
  }
  return undefined;
}

function sameIssuer(a: string, b: string): boolean {
  return a.replace(/\/+$/u, "") === b.replace(/\/+$/u, "");
}

export function createOrganization(options: OrganizationOptions): Organization {
  const { store, log } = options;
  const now = options.now ?? Date.now;
  const resolve = options.resolve ?? systemResolve;
  let renewing: Promise<string> | null = null;

  const guardFor = (issuer: string): AddressGuard =>
    createAddressGuard({
      serverUrl: issuer,
      resolve,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });

  const labelOf = (issuer: string): string => addressLabel(issuer);

  const statusOf = (stored: StoredIdp | null): OrganizationStatus =>
    stored === null
      ? {
          configured: false,
          issuer: null,
          label: null,
          clientId: null,
          hasSecret: false,
          signedIn: false,
          renews: false,
          email: null,
          subject: null,
          signedInAt: null,
          endedAt: null,
        }
      : {
          configured: true,
          issuer: stored.issuer,
          label: labelOf(stored.issuer),
          clientId: stored.clientId,
          hasSecret: stored.hasSecret,
          signedIn: stored.signedIn,
          renews: stored.session?.refreshToken !== undefined,
          email: stored.email,
          subject: stored.subject,
          signedInAt: stored.signedInAt,
          endedAt: stored.endedAt,
        };

  const required = (): StoredIdp => {
    const stored = store.idp();
    if (stored === null) throw new OrganizationNeededError(null);
    return stored;
  };

  const secretsOf = (stored: StoredIdp, extra: (string | undefined)[] = []) => [
    stored.config.clientSecret,
    stored.session?.idToken,
    stored.session?.refreshToken,
    ...extra,
  ];

  async function post(
    stored: StoredIdp,
    params: URLSearchParams,
    hidden: (string | undefined)[],
  ): Promise<z.infer<typeof tokenResponseSchema>> {
    const { metadata, clientSecret } = stored.config;
    const headers = new Headers({
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    });
    const methods = metadata.token_endpoint_auth_methods_supported;
    if (clientSecret === undefined) params.set("client_id", stored.clientId);
    else if (
      methods === undefined ||
      methods.includes("client_secret_basic") ||
      !methods.includes("client_secret_post")
    )
      headers.set(
        "authorization",
        `Basic ${btoa(`${encodeURIComponent(stored.clientId)}:${encodeURIComponent(clientSecret)}`)}`,
      );
    else {
      params.set("client_id", stored.clientId);
      params.set("client_secret", clientSecret);
    }
    const secrets = [...secretsOf(stored), ...hidden];
    let response: Response;
    try {
      response = await guardFor(stored.issuer).fetch(metadata.token_endpoint, {
        method: "POST",
        headers,
        body: params,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const cause =
        error instanceof Error && error.cause instanceof Error
          ? error.cause
          : error;
      throw new IdpRequestError(
        0,
        null,
        `bb couldn't reach your organization (${labelOf(stored.issuer)}): ${clip(scrub(cause instanceof Error ? cause.message : String(cause), secrets))}`,
      );
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {}
    if (!response.ok) {
      const said = errorResponseSchema.safeParse(body);
      const code = said.success ? clip(said.data.error) : null;
      const description = said.success
        ? said.data.error_description
        : undefined;
      throw new IdpRequestError(
        response.status,
        code,
        code === null
          ? `HTTP ${response.status}`
          : `"${code}"${description === undefined ? "" : `: ${clip(scrub(description, secrets))}`}`,
      );
    }
    const parsed = tokenResponseSchema.safeParse(body);
    if (!parsed.success)
      throw new IdpRequestError(
        response.status,
        null,
        "the answer was not a token response",
      );
    return parsed.data;
  }

  function checkIdToken(
    stored: StoredIdp,
    idToken: string,
    expect: { nonce?: string; subject?: string | null },
  ): z.infer<typeof idClaimsSchema> {
    const claims = decodeClaims(idToken);
    const label = labelOf(stored.issuer);
    const fail = (why: string): never => {
      log("organization-id-token-refused", { why });
      throw new SignInError(
        "exchange_failed",
        `${label} sent an ID token bb cannot use (${why})`,
      );
    };
    if (claims === null)
      return fail("it is not a JWT with iss, sub, aud and exp");
    if (!sameIssuer(claims.iss, stored.issuer)) fail("wrong issuer");
    if (![claims.aud].flat().includes(stored.clientId)) fail("wrong audience");
    if (claims.exp * 1000 <= now()) fail("it has expired");
    if (expect.nonce !== undefined && claims.nonce !== expect.nonce)
      fail("wrong nonce");
    if (
      expect.subject !== undefined &&
      expect.subject !== null &&
      claims.sub !== expect.subject
    )
      fail("another person");
    return claims;
  }

  function end(): void {
    store.endIdpSession();
    log("organization-sign-in-ended");
    options.onEnded?.();
  }

  async function renew(stored: StoredIdp): Promise<string> {
    const session = stored.session;
    const label = labelOf(stored.issuer);
    if (session === null || session.refreshToken === undefined) {
      if (session !== null) end();
      throw new OrganizationNeededError(label);
    }
    let answer: z.infer<typeof tokenResponseSchema>;
    try {
      answer = await post(
        stored,
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: session.refreshToken,
        }),
        [],
      );
    } catch (error) {
      if (
        error instanceof IdpRequestError &&
        (error.code === "invalid_grant" ||
          error.code === "invalid_client" ||
          error.code === "unauthorized_client")
      ) {
        log("organization-refresh-refused", { error: error.code });
        end();
        throw new OrganizationNeededError(label);
      }
      throw new Error(
        error instanceof IdpRequestError && error.status === 0
          ? error.message
          : `bb could not renew the sign-in to your organization (${label}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (answer.id_token === undefined) {
      end();
      throw new OrganizationNeededError(label);
    }
    const claims = checkIdToken(stored, answer.id_token, {
      subject: stored.subject,
    });
    store.saveIdpSession(
      {
        idToken: answer.id_token,
        idTokenExpiresAt: claims.exp * 1000,
        ...(answer.refresh_token === undefined
          ? { refreshToken: session.refreshToken }
          : { refreshToken: answer.refresh_token }),
      },
      { fresh: false },
    );
    log("organization-renewed");
    return answer.id_token;
  }

  function currentIdToken(): Promise<string> {
    const stored = required();
    const session = stored.signedIn ? stored.session : null;
    if (session === null)
      return Promise.reject(
        new OrganizationNeededError(labelOf(stored.issuer)),
      );
    if (session.idTokenExpiresAt - ID_TOKEN_EARLY_MS > now())
      return Promise.resolve(session.idToken);
    if (renewing !== null) return renewing;
    const attempt = renew(stored);
    renewing = attempt;
    const clear = (): void => {
      if (renewing === attempt) renewing = null;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  return {
    async configure(setup) {
      const clientId = setup.clientId.trim();
      if (clientId === "")
        throw new SignInError("bad_input", "Enter the client ID");
      let issuerUrl: URL;
      try {
        issuerUrl = new URL(setup.issuer.trim());
      } catch {
        throw new SignInError(
          "bad_input",
          "Enter the issuer address, like https://acme.okta.com",
        );
      }
      if (issuerUrl.search !== "" || issuerUrl.hash !== "")
        throw new SignInError(
          "bad_input",
          "The issuer address has no query or fragment",
        );
      const issuer = issuerUrl.href.replace(/\/$/u, "");
      const guard = guardFor(issuer);
      let raw: unknown;
      try {
        raw = await discover(issuer, guard);
      } catch (error) {
        if (error instanceof SignInError) throw error;
        throw new SignInError(
          "not_offered",
          `bb could not read the sign-in settings of ${labelOf(issuer)}: ${clip(error instanceof Error ? error.message : String(error))}`,
        );
      }
      const metadata = idpMetadataSchema.safeParse(raw);
      if (raw === undefined || !metadata.success)
        throw new SignInError(
          "not_offered",
          `${labelOf(issuer)} publishes no OpenID Connect settings at ${issuer}/.well-known/openid-configuration`,
        );
      const found: IdpMetadata = metadata.data;
      if (!sameIssuer(found.issuer, issuer))
        throw new SignInError(
          "issuer_mismatch",
          `${labelOf(issuer)} names a different issuer (${clip(found.issuer)}) than the address you entered`,
        );
      const methods = found.code_challenge_methods_supported;
      if (methods !== undefined && !methods.includes("S256"))
        throw new SignInError(
          "not_offered",
          `${labelOf(issuer)} does not support PKCE with S256, so bb will not sign in there`,
        );
      await guard.check(new URL(found.authorization_endpoint));
      const before = store.idp();
      const same =
        before !== null &&
        sameIssuer(before.issuer, found.issuer) &&
        before.clientId === clientId;
      const secret =
        setup.clientSecret === undefined || setup.clientSecret === ""
          ? same
            ? before.config.clientSecret
            : undefined
          : setup.clientSecret;
      const kept = same && before.config.clientSecret === secret;
      if (kept && before.session !== null) {
        store.saveIdp({
          issuer: found.issuer,
          clientId,
          config: {
            ...(secret === undefined ? {} : { clientSecret: secret }),
            metadata: found,
          },
        });
        store.saveIdpSession(before.session, {
          ...(before.subject === null ? {} : { subject: before.subject }),
          email: before.email,
          fresh: false,
        });
      } else {
        store.saveIdp({
          issuer: found.issuer,
          clientId,
          config: {
            ...(secret === undefined ? {} : { clientSecret: secret }),
            metadata: found,
          },
        });
      }
      renewing = null;
      log("organization-set", { issuer: found.issuer });
      return statusOf(store.idp());
    },

    async begin(redirectUri) {
      const stored = required();
      const { metadata } = stored.config;
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(32).toString("base64url");
      const nonce = randomBytes(24).toString("base64url");
      const offered = metadata.scopes_supported;
      const scope = [
        "openid",
        ...(offered === undefined || offered.includes("email")
          ? ["email"]
          : []),
        ...(offered === undefined || offered.includes("offline_access")
          ? ["offline_access"]
          : []),
      ].join(" ");
      const url = new URL(metadata.authorization_endpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", stored.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", scope);
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set(
        "code_challenge",
        createHash("sha256").update(verifier).digest("base64url"),
      );
      url.searchParams.set("code_challenge_method", "S256");
      requestOfflineAccess(url, stored.issuer);
      await guardFor(stored.issuer).check(url);
      const expiresAt = now() + PENDING_TTL_MS;
      store.saveIdpPending(
        state,
        {
          codeVerifier: verifier,
          nonce,
          redirectUri,
          issuer: stored.issuer,
          clientId: stored.clientId,
        },
        expiresAt,
      );
      log("organization-sign-in-started", { issuer: stored.issuer });
      return { authorizationUrl: url.href, expiresAt };
    },

    async finish(query) {
      const state = query.get("state");
      if (state === null || state === "") return null;
      const pending = store.takeIdpPending(state);
      if (pending === null) return null;
      const stored = store.idp();
      if (
        stored === null ||
        stored.issuer !== pending.issuer ||
        stored.clientId !== pending.clientId
      )
        throw new SignInError(
          "bad_callback",
          "The organization sign-in changed while you were signing in. Start it again from bb.",
        );
      const label = labelOf(stored.issuer);
      const iss = query.get("iss");
      if (
        (iss !== null && !sameIssuer(iss, stored.issuer)) ||
        (iss === null &&
          stored.config.metadata
            .authorization_response_iss_parameter_supported === true)
      ) {
        log("organization-issuer-mismatch");
        throw new SignInError(
          "issuer_mismatch",
          `The answer did not come from ${label}, so bb ignored it. Start the sign-in again from bb.`,
        );
      }
      const refusal = query.get("error");
      if (refusal !== null)
        throw new SignInError(
          "denied",
          /^[a-z_]{1,40}$/u.test(refusal)
            ? `The sign-in to your organization (${label}) was not completed (${refusal}).`
            : `The sign-in to your organization (${label}) was not completed.`,
        );
      const code = query.get("code");
      if (code === null || code === "")
        throw new SignInError(
          "bad_callback",
          "This sign-in link is not valid any more. Start the sign-in again from bb.",
        );
      let answer: z.infer<typeof tokenResponseSchema>;
      try {
        answer = await post(
          stored,
          new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: pending.redirectUri,
            code_verifier: pending.codeVerifier,
          }),
          [code, pending.codeVerifier],
        );
      } catch (error) {
        log("organization-exchange-failed", {
          error:
            error instanceof IdpRequestError
              ? (error.code ?? error.status)
              : "unknown",
        });
        throw new SignInError(
          "exchange_failed",
          `${label} did not finish the sign-in: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (answer.id_token === undefined)
        throw new SignInError(
          "exchange_failed",
          `${label} did not send an ID token. Check that bb's app there is an OpenID Connect app.`,
        );
      const claims = checkIdToken(stored, answer.id_token, {
        nonce: pending.nonce,
      });
      const session: IdpSession = {
        idToken: answer.id_token,
        idTokenExpiresAt: claims.exp * 1000,
        ...(answer.refresh_token === undefined
          ? {}
          : { refreshToken: answer.refresh_token }),
      };
      store.saveIdpSession(session, {
        subject: claims.sub,
        email: claims.email ?? null,
        fresh: true,
      });
      renewing = null;
      log("organization-signed-in", {
        issuer: stored.issuer,
        renews: answer.refresh_token !== undefined,
      });
      options.onSignedIn?.();
      return statusOf(store.idp());
    },

    status: () => statusOf(store.idp()),
    configured: () => store.idp() !== null,
    ready: () => store.idp()?.signedIn === true,
    label() {
      const stored = store.idp();
      return stored === null ? null : labelOf(stored.issuer);
    },

    idToken: currentIdToken,

    async exchange(request) {
      const idToken = await currentIdToken();
      const stored = required();
      const label = labelOf(stored.issuer);
      const params = new URLSearchParams({
        grant_type: TOKEN_EXCHANGE,
        requested_token_type: ID_JAG_TOKEN_TYPE,
        subject_token: idToken,
        subject_token_type: ID_TOKEN_TYPE,
        audience: request.audience,
      });
      if (request.resource !== undefined)
        params.set("resource", request.resource);
      if (request.scope !== undefined) params.set("scope", request.scope);
      let answer: z.infer<typeof tokenResponseSchema>;
      try {
        answer = await post(stored, params, [idToken]);
      } catch (error) {
        if (error instanceof IdpRequestError) {
          log("organization-exchange-refused", {
            error: error.code ?? error.status,
          });
          if (error.code === "invalid_grant") {
            end();
            throw new OrganizationNeededError(label);
          }
          if (error.code !== null && POLICY_CODES.has(error.code))
            throw new OrganizationPolicyError(label, error.message);
          throw new Error(
            error.status === 0
              ? error.message
              : `bb couldn't get a grant from your organization (${label}): ${error.message}`,
          );
        }
        throw error;
      }
      if (
        answer.access_token === undefined ||
        answer.issued_token_type !== ID_JAG_TOKEN_TYPE
      )
        throw new Error(
          `${label} answered the token exchange without an identity assertion grant`,
        );
      log("organization-grant", { audience: request.audience });
      return answer.access_token;
    },

    signOut() {
      store.dropIdpSession();
      renewing = null;
      log("organization-signed-out");
    },

    forget() {
      store.dropIdp();
      renewing = null;
      log("organization-forgotten");
    },
  };
}
