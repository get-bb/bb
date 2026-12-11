import {
  IssuerMismatchError,
  OAuthError,
  RegistrationRejectedError,
  auth,
  computeScopeUnion,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  isStrictScopeSuperset,
  refreshAuthorization,
  selectClientAuthMethod,
  validateAuthorizationResponseIssuer,
} from "@modelcontextprotocol/client";
import type {
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthTokens,
} from "@modelcontextprotocol/client";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { NeedsSignInError, SignInError } from "./errors.js";
import { createAddressGuard, systemResolve } from "./guard.js";
import type { AddressGuard, Resolve } from "./guard.js";
import { clientSchema, serverMetadataSchema } from "./store.js";
import type {
  ClientSource,
  OAuthStore,
  PendingSignIn,
  ServerMetadata,
  SignInSummary,
  StoredClient,
  StoredGrant,
} from "./store.js";

export interface OAuthConnection {
  id: string;
  slug: string;
  name: string;
  url: string;
}

export interface SignInRequest {
  redirectUri: string;
  clientDocumentUrl: string | null;
  client?: { id: string; secret?: string };
}

export interface OAuthManager {
  authorize(
    connection: OAuthConnection,
    sendsAuthorization: boolean,
  ): (inner: typeof fetch) => typeof fetch;
  wasChallenged(connectionId: string): boolean;
  begin(
    connection: OAuthConnection,
    request: SignInRequest,
  ): Promise<{ authorizationUrl: string; expiresAt: number }>;
  finish(
    query: URLSearchParams,
    find: (connectionId: string) => OAuthConnection | null,
  ): Promise<OAuthConnection>;
  signOut(
    connection: OAuthConnection,
  ): Promise<{ wasSignedIn: boolean; revoked: boolean }>;
  forget(connectionId: string): void;
  summaries(): Map<string, SignInState>;
  needsSignIn(): Map<string, number | null>;
  renewDue(
    connections: readonly OAuthConnection[],
    plan: { aheadMs: number; renews(connectionId: string): boolean },
  ): Promise<OAuthConnection[]>;
}

export interface SignInState extends SignInSummary {
  needsMoreAccess: boolean;
}

export interface OAuthManagerOptions {
  store: OAuthStore;
  log(event: string, detail?: Record<string, unknown>): void;
  fetch?: typeof fetch;
  resolve?: Resolve;
  now?: () => number;
  onLapsed?(connection: OAuthConnection): void;
}

export const PENDING_TTL_MS = 10 * 60_000;
const REFRESH_EARLY_MS = 60_000;
const REVOKE_TIMEOUT_MS = 10_000;
const NO_SIGN_IN_TTL_MS = 5 * 60_000;
const REFUSED_GRANT_CODES = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
]);
const PREFLIGHT_TIMEOUT_MS = 5_000;
const PREFLIGHT_READ_BYTES = 8_192;
const CLIENT_UNKNOWN =
  /invalid_client|unknown (application|client)|client (is )?(not registered|not found|unknown|does not exist)|not a registered client|client_id[^.]{0,40}(invalid|unknown|not found|not registered)/iu;
const UNKNOWN_CALLBACK =
  "This sign-in link is not valid any more. Start the sign-in again from bb.";

interface Challenge {
  resourceMetadataUrl?: string;
  scope?: string;
}

interface Draft {
  state: string;
  issuer?: string;
  metadata?: ServerMetadata;
  client?: StoredClient;
  clientSource?: ClientSource;
  reused?: boolean;
  codeVerifier?: string;
  resource?: string;
  authorizationUrl?: URL;
}

const registrationRefusalSchema = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export function canonicalResource(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.hash = "";
  return url.pathname === "/" && url.search === "" ? url.origin : url.href;
}

function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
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

function failureCode(error: unknown): string {
  if (OAuthError.isInstance(error)) return String(error.code);
  return error instanceof Error ? error.name : "unknown";
}

function failureReason(
  error: unknown,
  secrets: (string | undefined)[],
): string {
  if (OAuthError.isInstance(error)) {
    const said =
      error.message === "" || error.message === error.code
        ? ""
        : `: ${clip(scrub(error.message, secrets))}`;
    return `"${error.code}"${said}`;
  }
  return clip(
    scrub(error instanceof Error ? error.message : String(error), secrets),
  );
}

function clientMetadata(redirectUri: string): OAuthClientMetadata {
  return {
    client_name: "bb",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

function isReplayable(init: RequestInit | undefined): boolean {
  const body = init?.body;
  return (
    body === undefined ||
    body === null ||
    typeof body === "string" ||
    body instanceof URLSearchParams
  );
}

export function createOAuthManager(options: OAuthManagerOptions): OAuthManager {
  const { store, log } = options;
  const now = options.now ?? Date.now;
  const resolve = options.resolve ?? systemResolve;
  const challenges = new Map<string, Challenge>();
  const moreAccess = new Set<string>();
  const offers = new Map<string, { offered: boolean; until: number }>();
  const refreshing = new Map<string, Promise<StoredGrant>>();
  const lapsed = new Map<string, number>();

  function lapse(connection: OAuthConnection): void {
    if (lapsed.has(connection.id)) return;
    lapsed.set(connection.id, now());
    log("oauth-sign-in-ended", { slug: connection.slug });
    options.onLapsed?.(connection);
  }

  function dropAndLapse(connection: OAuthConnection): void {
    store.dropGrants(connection.id);
    lapse(connection);
  }

  const guardFor = (connection: OAuthConnection): AddressGuard =>
    createAddressGuard({
      serverUrl: connection.url,
      resolve,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });

  function saveTokens(
    connection: OAuthConnection,
    issuer: string,
    tokens: OAuthTokens,
    context: {
      resource: string;
      requestedScope: string | undefined;
      metadata: ServerMetadata;
      fresh: boolean;
    },
  ): void {
    if (tokens.token_type.toLowerCase() !== "bearer") {
      throw new SignInError(
        "exchange_failed",
        `${hostOf(issuer)} issued a "${clip(tokens.token_type)}" token, which bb cannot use`,
      );
    }
    store.saveGrant(
      connection.id,
      issuer,
      {
        accessToken: tokens.access_token,
        tokenType: tokens.token_type,
        ...(tokens.refresh_token === undefined
          ? {}
          : { refreshToken: tokens.refresh_token }),
        serverUrl: connection.url,
        resource: context.resource,
        ...(context.requestedScope === undefined
          ? {}
          : { requestedScope: context.requestedScope }),
        metadata: context.metadata,
      },
      {
        scope: tokens.scope ?? context.requestedScope ?? null,
        expiresAt:
          tokens.expires_in === undefined
            ? null
            : now() + tokens.expires_in * 1000,
        fresh: context.fresh,
      },
    );
    if (context.fresh) lapsed.delete(connection.id);
  }

  async function offersSignIn(connection: OAuthConnection): Promise<boolean> {
    const known = offers.get(connection.id);
    if (known !== undefined && (known.offered || known.until > now()))
      return known.offered;
    let offered = false;
    try {
      const found = await discoverOAuthServerInfo(connection.url, {
        fetchFn: guardFor(connection).fetch,
      });
      offered = found.authorizationServerMetadata !== undefined;
    } catch {}
    offers.set(connection.id, { offered, until: now() + NO_SIGN_IN_TTL_MS });
    return offered;
  }

  function held(connection: OAuthConnection): StoredGrant | null {
    const stored = store.grant(connection.id);
    return stored !== null && stored.grant.serverUrl === connection.url
      ? stored
      : null;
  }

  function refresh(
    connection: OAuthConnection,
    staleToken: string,
  ): Promise<StoredGrant> {
    const running = refreshing.get(connection.id);
    if (running !== undefined) return running;
    const attempt = (async (): Promise<StoredGrant> => {
      const current = held(connection);
      if (current === null) throw new NeedsSignInError(connection);
      if (current.grant.accessToken !== staleToken) return current;
      const registered = store.client(connection.id, current.issuer);
      const refreshToken = current.grant.refreshToken;
      if (registered === null || refreshToken === undefined) {
        dropAndLapse(connection);
        throw new NeedsSignInError(connection);
      }
      try {
        const tokens = await refreshAuthorization(current.issuer, {
          metadata: current.grant.metadata,
          clientInformation: registered.client,
          refreshToken,
          resource: current.grant.resource,
          fetchFn: guardFor(connection).fetch,
        });
        saveTokens(connection, current.issuer, tokens, {
          resource: current.grant.resource,
          requestedScope: current.grant.requestedScope,
          metadata: current.grant.metadata,
          fresh: false,
        });
      } catch (error) {
        const code = failureCode(error);
        log("oauth-refresh-failed", { slug: connection.slug, error: code });
        if (REFUSED_GRANT_CODES.has(code)) {
          if (code === "invalid_client")
            forgetRegistration(connection, current.issuer, "refresh");
          dropAndLapse(connection);
          throw new NeedsSignInError(connection);
        }
        throw new Error(
          `bb could not renew the sign-in for ${connection.name}: ${failureReason(error, [refreshToken, staleToken, registered.client.client_secret])}`,
        );
      }
      const renewed = held(connection);
      if (renewed === null) throw new NeedsSignInError(connection);
      log("oauth-refreshed", { slug: connection.slug });
      return renewed;
    })();
    refreshing.set(connection.id, attempt);
    const clear = (): void => {
      if (refreshing.get(connection.id) === attempt)
        refreshing.delete(connection.id);
    };
    attempt.then(clear, clear);
    return attempt;
  }

  async function usable(
    connection: OAuthConnection,
  ): Promise<StoredGrant | null> {
    const stored = held(connection);
    if (
      stored === null ||
      stored.expiresAt === null ||
      stored.grant.refreshToken === undefined ||
      stored.expiresAt - REFRESH_EARLY_MS > now()
    ) {
      return stored;
    }
    try {
      return await refresh(connection, stored.grant.accessToken);
    } catch (error) {
      if (error instanceof NeedsSignInError || stored.expiresAt <= now())
        throw error;
      return stored;
    }
  }

  async function revoke(
    connection: OAuthConnection,
    stored: StoredGrant,
    client: StoredClient,
    endpoint: string,
  ): Promise<boolean> {
    const method = selectClientAuthMethod(
      client,
      stored.grant.metadata.token_endpoint_auth_methods_supported ?? [],
    );
    const send = async (token: string, hint: string): Promise<boolean> => {
      const headers = new Headers({
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      });
      const body = new URLSearchParams({ token, token_type_hint: hint });
      if (
        method === "client_secret_basic" &&
        client.client_secret !== undefined
      ) {
        headers.set(
          "authorization",
          `Basic ${btoa(`${client.client_id}:${client.client_secret}`)}`,
        );
      } else {
        body.set("client_id", client.client_id);
        if (
          method === "client_secret_post" &&
          client.client_secret !== undefined
        )
          body.set("client_secret", client.client_secret);
      }
      const response = await guardFor(connection).fetch(endpoint, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.ok;
    };
    try {
      const refreshed =
        stored.grant.refreshToken === undefined
          ? true
          : await send(stored.grant.refreshToken, "refresh_token");
      const accessed = await send(stored.grant.accessToken, "access_token");
      return refreshed && accessed;
    } catch (error) {
      log("oauth-revoke-failed", {
        slug: connection.slug,
        error: failureCode(error),
      });
      return false;
    }
  }

  const registeringAgain = new Set<string>();

  function forgetRegistration(
    connection: OAuthConnection,
    issuer: string,
    where: string,
  ): boolean {
    if (store.client(connection.id, issuer)?.source !== "registered")
      return false;
    store.dropClient(connection.id, issuer);
    log("oauth-client-forgotten", { slug: connection.slug, issuer, where });
    return true;
  }

  async function clientUnknown(
    guard: AddressGuard,
    authorizationUrl: URL,
  ): Promise<boolean> {
    try {
      const response = await guard.fetch(authorizationUrl, {
        redirect: "manual",
        signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
      });
      if (response.status !== 400 && response.status !== 401) {
        await response.body?.cancel();
        return false;
      }
      const text = await response.text();
      return CLIENT_UNKNOWN.test(text.slice(0, PREFLIGHT_READ_BYTES));
    } catch {
      return false;
    }
  }

  const manager: OAuthManager = {
    wasChallenged: (connectionId) => challenges.has(connectionId),

    authorize(connection, sendsAuthorization) {
      const origin = new URL(connection.url).origin;
      return (inner) => async (resource, init) => {
        const url = new URL(
          resource instanceof Request ? resource.url : String(resource),
        );
        if (url.origin !== origin) return inner(resource, init);
        const send = (grant: StoredGrant | null): Promise<Response> => {
          if (grant === null) return inner(resource, init);
          const headers = new Headers(
            init?.headers ??
              (resource instanceof Request ? resource.headers : undefined),
          );
          headers.set("authorization", `Bearer ${grant.grant.accessToken}`);
          return inner(resource, { ...init, headers });
        };
        const stepUp = async (
          response: Response,
          grant: StoredGrant | null,
        ): Promise<Response> => {
          if (response.status !== 403 || grant === null) return response;
          const challenge = extractWWWAuthenticateParams(response);
          if (challenge.error !== "insufficient_scope") return response;
          const had = computeScopeUnion(
            grant.grant.requestedScope,
            grant.scope ?? undefined,
          );
          const wanted = computeScopeUnion(had, challenge.scope);
          if (!isStrictScopeSuperset(wanted, had)) return response;
          challenges.set(connection.id, {
            ...(challenge.resourceMetadataUrl === undefined
              ? {}
              : { resourceMetadataUrl: challenge.resourceMetadataUrl.href }),
            ...(wanted === undefined ? {} : { scope: wanted }),
          });
          moreAccess.add(connection.id);
          await response.body?.cancel();
          throw new NeedsSignInError(connection, "more_access");
        };

        const first = await usable(connection);
        let response = await send(first);
        if (response.status !== 401) return stepUp(response, first);

        const challenge = extractWWWAuthenticateParams(response);
        const remember = (): void => {
          challenges.set(connection.id, {
            ...(challenge.resourceMetadataUrl === undefined
              ? {}
              : { resourceMetadataUrl: challenge.resourceMetadataUrl.href }),
            ...(challenge.scope === undefined
              ? {}
              : { scope: challenge.scope }),
          });
        };
        if (first === null) {
          if (sendsAuthorization) return response;
          if (
            challenge.resourceMetadataUrl === undefined &&
            !(await offersSignIn(connection))
          ) {
            return response;
          }
          remember();
          await response.body?.cancel();
          throw new NeedsSignInError(connection);
        }
        remember();
        let rejected = first;
        await response.body?.cancel();
        if (isReplayable(init)) {
          const next = await refresh(connection, first.grant.accessToken);
          response = await send(next);
          if (response.status !== 401) return stepUp(response, next);
          rejected = next;
        }
        if (
          held(connection)?.grant.accessToken === rejected.grant.accessToken
        ) {
          dropAndLapse(connection);
        }
        await response.body?.cancel();
        throw new NeedsSignInError(connection);
      };
    },

    async begin(connection, request) {
      const guard = guardFor(connection);
      const draft: Draft = { state: randomBytes(32).toString("base64url") };
      const challenge = challenges.get(connection.id);
      const offered = request.client;
      const provider: OAuthClientProvider = {
        get redirectUrl() {
          return request.redirectUri;
        },
        get clientMetadata() {
          return clientMetadata(request.redirectUri);
        },
        ...(request.clientDocumentUrl === null
          ? {}
          : { clientMetadataUrl: request.clientDocumentUrl }),
        state: () => draft.state,
        saveDiscoveryState(state) {
          const metadata = serverMetadataSchema.safeParse(
            state.authorizationServerMetadata,
          );
          if (!metadata.success) {
            throw new SignInError(
              "not_offered",
              `${connection.name} does not offer a sign-in bb can use (${hostOf(state.authorizationServerUrl)} publishes no authorization server metadata)`,
            );
          }
          if (
            metadata.data.code_challenge_methods_supported?.includes("S256") !==
            true
          ) {
            throw new SignInError(
              "not_offered",
              `${hostOf(metadata.data.issuer)} does not say it supports PKCE with S256, so bb will not sign in there`,
            );
          }
          draft.metadata = metadata.data;
          draft.issuer = metadata.data.issuer;
        },
        discoveryState: () => undefined,
        saveResourceUrl(resource) {
          draft.resource = resource;
        },
        clientInformation(context) {
          const issuer = context?.issuer ?? draft.issuer;
          if (issuer === undefined) return undefined;
          if (offered !== undefined) {
            draft.clientSource = "preregistered";
            draft.client = {
              client_id: offered.id,
              ...(offered.secret === undefined
                ? {}
                : { client_secret: offered.secret }),
            };
            return { ...draft.client, issuer };
          }
          const known = store.client(connection.id, issuer);
          if (known !== null) {
            const expiry = known.client.client_secret_expires_at ?? 0;
            const usableStill =
              known.source === "preregistered" ||
              ((expiry === 0 || expiry * 1000 > now()) &&
                (known.source === "document"
                  ? known.client.client_id === request.clientDocumentUrl
                  : known.client.redirect_uri === request.redirectUri));
            if (usableStill) {
              draft.reused = known.source === "registered";
              draft.clientSource = known.source;
              draft.client = known.client;
              return { ...known.client, issuer };
            }
          }
          const [elsewhere] = store
            .preregisteredIssuers(connection.id)
            .filter((other) => other !== issuer);
          if (elsewhere !== undefined) {
            throw new SignInError(
              "client_mismatch",
              `${connection.name} now signs in at ${hostOf(issuer)}, but the OAuth app you gave bb belongs to ${hostOf(elsewhere)}. Give bb a client ID for ${hostOf(issuer)}.`,
            );
          }
          const viaDocument =
            request.clientDocumentUrl !== null &&
            draft.metadata?.client_id_metadata_document_supported === true;
          if (
            !viaDocument &&
            draft.metadata?.registration_endpoint === undefined
          ) {
            throw new SignInError(
              "needs_client",
              `${hostOf(issuer)} does not let bb register itself. Create an OAuth app there with the redirect address ${request.redirectUri} and give bb its client ID.`,
            );
          }
          return undefined;
        },
        saveClientInformation(information) {
          draft.clientSource =
            information.client_id === request.clientDocumentUrl
              ? "document"
              : "registered";
          draft.client = {
            ...clientSchema.parse(information),
            redirect_uri: request.redirectUri,
          };
        },
        tokens: () => undefined,
        saveTokens() {
          throw new Error("a sign-in does not finish before the callback");
        },
        redirectToAuthorization(url) {
          draft.authorizationUrl = url;
        },
        saveCodeVerifier(verifier) {
          draft.codeVerifier = verifier;
        },
        codeVerifier() {
          throw new Error("the code verifier is read at the callback");
        },
      };

      try {
        await auth(provider, {
          serverUrl: connection.url,
          ...(challenge?.scope === undefined ? {} : { scope: challenge.scope }),
          ...(challenge?.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }),
          fetchFn: guard.fetch,
          forceReauthorization: true,
        });
      } catch (error) {
        log("oauth-sign-in-refused", {
          slug: connection.slug,
          error: error instanceof SignInError ? error.code : failureCode(error),
        });
        if (error instanceof SignInError) throw error;
        const secrets = [offered?.secret, draft.codeVerifier];
        if (RegistrationRejectedError.isInstance(error)) {
          let said: z.infer<typeof registrationRefusalSchema> = {};
          try {
            said = registrationRefusalSchema.parse(JSON.parse(error.body));
          } catch {}
          const why = said.error_description ?? said.error;
          throw new SignInError(
            "registration_refused",
            `${hostOf(draft.issuer ?? connection.url)} did not let bb register itself (HTTP ${error.status}${why === undefined ? "" : `: ${clip(scrub(why, secrets))}`}). Create an OAuth app there and give bb its client ID.`,
          );
        }
        if (IssuerMismatchError.isInstance(error)) {
          throw new SignInError(
            "issuer_mismatch",
            `${connection.name}'s authorization server names a different issuer than its own address, so bb will not sign in there`,
          );
        }
        throw new SignInError(
          "failed",
          `bb could not start the sign-in to ${connection.name}: ${failureReason(error, secrets)}`,
        );
      }

      const {
        authorizationUrl,
        client,
        clientSource,
        codeVerifier,
        issuer,
        metadata,
      } = draft;
      if (
        authorizationUrl === undefined ||
        client === undefined ||
        clientSource === undefined ||
        codeVerifier === undefined ||
        issuer === undefined ||
        metadata === undefined
      ) {
        throw new SignInError(
          "failed",
          `bb could not start the sign-in to ${connection.name}`,
        );
      }
      await guard.check(authorizationUrl);
      const resource = draft.resource ?? canonicalResource(connection.url);
      if (!authorizationUrl.searchParams.has("resource"))
        authorizationUrl.searchParams.set("resource", resource);
      const requestedScope =
        authorizationUrl.searchParams.get("scope") ?? undefined;
      if (
        draft.reused === true &&
        !registeringAgain.has(connection.id) &&
        (await clientUnknown(guard, authorizationUrl)) &&
        forgetRegistration(connection, issuer, "authorize")
      ) {
        registeringAgain.add(connection.id);
        try {
          return await manager.begin(connection, request);
        } finally {
          registeringAgain.delete(connection.id);
        }
      }
      const expiresAt = now() + PENDING_TTL_MS;
      if (clientSource === "registered")
        store.saveClient(connection.id, issuer, clientSource, client);
      store.savePending(
        draft.state,
        {
          connectionId: connection.id,
          issuer,
          redirectUri: request.redirectUri,
          secrets: {
            codeVerifier,
            serverUrl: connection.url,
            resource,
            ...(requestedScope === undefined ? {} : { requestedScope }),
            metadata,
            client,
            clientSource,
          },
        },
        expiresAt,
      );
      log("oauth-sign-in-started", {
        slug: connection.slug,
        issuer,
        client: clientSource,
      });
      return { authorizationUrl: authorizationUrl.href, expiresAt };
    },

    async finish(query, find) {
      const state = query.get("state");
      if (state === null || state === "")
        throw new SignInError("bad_callback", UNKNOWN_CALLBACK);
      const pending = store.takePending(state);
      if (pending === null)
        throw new SignInError("bad_callback", UNKNOWN_CALLBACK);
      try {
        return await complete(pending, query, find);
      } catch (error) {
        if (error instanceof SignInError)
          error.connectionId = pending.connectionId;
        throw error;
      }
    },

    async signOut(connection) {
      const stored = store.grant(connection.id);
      let revoked = false;
      if (stored !== null) {
        const endpoint = stored.grant.metadata.revocation_endpoint;
        const registered = store.client(connection.id, stored.issuer);
        if (endpoint !== undefined && registered !== null)
          revoked = await revoke(
            connection,
            stored,
            registered.client,
            endpoint,
          );
      }
      store.dropGrants(connection.id);
      store.dropPending(connection.id);
      challenges.delete(connection.id);
      moreAccess.delete(connection.id);
      lapsed.delete(connection.id);
      if (stored !== null)
        log("oauth-signed-out", { slug: connection.slug, revoked });
      return { wasSignedIn: stored !== null, revoked };
    },

    forget(connectionId) {
      store.forget(connectionId);
      challenges.delete(connectionId);
      moreAccess.delete(connectionId);
      offers.delete(connectionId);
      refreshing.delete(connectionId);
      lapsed.delete(connectionId);
    },

    summaries: () =>
      new Map(
        [...store.summaries()].map(([connectionId, summary]) => [
          connectionId,
          { ...summary, needsMoreAccess: moreAccess.has(connectionId) },
        ]),
      ),

    needsSignIn() {
      const needs = new Map<string, number | null>();
      const summaries = store.summaries();
      for (const [connectionId, summary] of summaries) {
        if (
          !summary.renews &&
          summary.expiresAt !== null &&
          summary.expiresAt <= now()
        )
          needs.set(connectionId, summary.expiresAt);
      }
      for (const connectionId of challenges.keys()) {
        if (!summaries.has(connectionId)) needs.set(connectionId, null);
      }
      for (const [connectionId, at] of lapsed) {
        if (!summaries.has(connectionId)) needs.set(connectionId, at);
      }
      return needs;
    },

    async renewDue(connections, plan) {
      const ended: OAuthConnection[] = [];
      for (const connection of connections) {
        const stored = held(connection);
        if (
          stored === null ||
          stored.expiresAt === null ||
          stored.expiresAt - plan.aheadMs > now() ||
          lapsed.has(connection.id)
        )
          continue;
        if (stored.grant.refreshToken === undefined) {
          if (stored.expiresAt <= now()) {
            lapse(connection);
            ended.push(connection);
          }
          continue;
        }
        if (!plan.renews(connection.id)) continue;
        try {
          await refresh(connection, stored.grant.accessToken);
        } catch (error) {
          if (lapsed.has(connection.id)) ended.push(connection);
          else
            log("oauth-renew-failed", {
              slug: connection.slug,
              error: failureCode(error),
            });
        }
      }
      return ended;
    },
  };
  return manager;

  async function complete(
    pending: PendingSignIn,
    query: URLSearchParams,
    find: (connectionId: string) => OAuthConnection | null,
  ): Promise<OAuthConnection> {
    const connection = find(pending.connectionId);
    const { secrets } = pending;
    if (connection === null || connection.url !== secrets.serverUrl) {
      throw new SignInError(
        "bad_callback",
        "The connection changed while you were signing in. Start the sign-in again from bb.",
      );
    }
    const iss = query.get("iss") ?? undefined;
    try {
      validateAuthorizationResponseIssuer({
        iss,
        expectedIssuer: pending.issuer,
        issParameterSupported:
          secrets.metadata.authorization_response_iss_parameter_supported ===
          true,
      });
    } catch {
      log("oauth-issuer-mismatch", { slug: connection.slug });
      throw new SignInError(
        "issuer_mismatch",
        `The answer did not come from ${connection.name}'s authorization server, so bb ignored it. Start the sign-in again from bb.`,
      );
    }
    const refusal = query.get("error");
    if (refusal !== null) {
      log("oauth-sign-in-denied", { slug: connection.slug });
      if (
        (refusal === "invalid_client" || refusal === "unauthorized_client") &&
        secrets.clientSource === "registered" &&
        forgetRegistration(connection, pending.issuer, "callback")
      ) {
        throw new SignInError(
          "denied",
          `${hostOf(pending.issuer)} no longer knows bb's registration. bb registers again: start the sign-in again.`,
        );
      }
      throw new SignInError(
        "denied",
        /^[a-z_]{1,40}$/u.test(refusal)
          ? `The sign-in to ${connection.name} was not completed (${refusal}).`
          : `The sign-in to ${connection.name} was not completed.`,
      );
    }
    const code = query.get("code");
    if (code === null || code === "")
      throw new SignInError("bad_callback", UNKNOWN_CALLBACK);
    let tokens: OAuthTokens;
    try {
      tokens = await exchangeAuthorization(pending.issuer, {
        metadata: secrets.metadata,
        clientInformation: secrets.client,
        authorizationCode: code,
        ...(iss === undefined ? {} : { iss }),
        codeVerifier: secrets.codeVerifier,
        redirectUri: pending.redirectUri,
        resource: secrets.resource,
        fetchFn: guardFor(connection).fetch,
      });
    } catch (error) {
      log("oauth-exchange-failed", {
        slug: connection.slug,
        error: failureCode(error),
      });
      if (
        failureCode(error) === "invalid_client" &&
        secrets.clientSource === "registered" &&
        forgetRegistration(connection, pending.issuer, "token")
      ) {
        throw new SignInError(
          "exchange_failed",
          `${hostOf(pending.issuer)} no longer knows bb's registration. bb registers again: start the sign-in again.`,
        );
      }
      throw new SignInError(
        "exchange_failed",
        `${hostOf(pending.issuer)} did not finish the sign-in: ${failureReason(error, [code, secrets.codeVerifier, secrets.client.client_secret])}`,
      );
    }
    store.saveClient(
      connection.id,
      pending.issuer,
      secrets.clientSource,
      secrets.client,
    );
    saveTokens(connection, pending.issuer, tokens, {
      resource: secrets.resource,
      requestedScope: secrets.requestedScope,
      metadata: secrets.metadata,
      fresh: true,
    });
    challenges.delete(connection.id);
    moreAccess.delete(connection.id);
    log("oauth-signed-in", {
      slug: connection.slug,
      issuer: pending.issuer,
      renews: tokens.refresh_token !== undefined,
    });
    return connection;
  }
}
