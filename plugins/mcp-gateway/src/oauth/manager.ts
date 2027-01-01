import {
  AuthorizationServerMismatchError,
  IssuerMismatchError,
  OAuthError,
  RegistrationRejectedError,
  auth,
  computeScopeUnion,
  discoverAuthorizationServerMetadata,
  createPrivateKeyJwtAuth,
  discoverOAuthProtectedResourceMetadata,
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
  OAuthDiscoveryState,
  OAuthProtectedResourceMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/client";
import { createPrivateKey, randomBytes } from "node:crypto";
import { z } from "zod";
import { serverLabel } from "../settings-text.js";
import {
  ChooseServerError,
  CredentialsRefusedError,
  MachineTokenError,
  NeedsSignInError,
  OrganizationDeniedError,
  OrganizationNeededError,
  OrganizationPolicyError,
  OrganizationTokenError,
  SignInError,
} from "./errors.js";
import type { ServerOption } from "./errors.js";
import { createAddressGuard, systemResolve } from "./guard.js";
import type { AddressGuard, Resolve } from "./guard.js";
import { requestOfflineAccess } from "./offline-access.js";
import type { Organization } from "./org.js";
import { clientSchema, serverMetadataSchema } from "./store.js";
import type {
  ClientSource,
  MachineKind,
  MachineSummary,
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

export interface ServerRequest {
  authorizationServer?: string;
  chooseAgain?: boolean;
}

export interface SignInRequest extends ServerRequest {
  redirectUri: string;
  clientDocumentUrl: string | null;
  client?: { id: string; secret?: string };
}

export interface ServerChoice {
  authorizationServer: string;
  listed: number;
}

export interface ServerOptions {
  options: ServerOption[];
  current: string | null;
  previous: ServerOption | null;
  resourceName: string | null;
}

export interface ChosenServer extends ServerChoice {
  label: string;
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
  setMachine(
    connection: OAuthConnection,
    input: MachineInput,
    choice?: ServerChoice | null,
  ): void;
  chooseServer(
    connection: OAuthConnection,
    request: ServerRequest,
  ): Promise<ServerChoice | null>;
  serverOptions(connection: OAuthConnection): Promise<ServerOptions>;
  choices(): Map<string, ChosenServer>;
  machines(): Map<string, MachineState>;
  organizationUse(connectionId: string): boolean;
  signInThroughOrganization(
    connection: OAuthConnection,
    request: ServerRequest & { client?: { id: string; secret?: string } },
  ): Promise<"signed_in" | "not_supported">;
  useOrganization(connection: OAuthConnection, use: boolean): void;
  annotate(
    connection: OAuthConnection,
    options: ServerOption[],
  ): Promise<ServerOption[]>;
  renewDue(
    connections: readonly OAuthConnection[],
    plan: { aheadMs: number; renews(connectionId: string): boolean },
  ): Promise<OAuthConnection[]>;
}

export interface SignInState extends SignInSummary {
  needsMoreAccess: boolean;
  organization: boolean;
}

export type MachineInput =
  | { clientId: string; secret: string }
  | { clientId: string; privateKey: string };

export interface MachineState extends MachineSummary {
  refusedAt: number | null;
  hasToken: boolean;
}

export interface OAuthManagerOptions {
  store: OAuthStore;
  log(event: string, detail?: Record<string, unknown>): void;
  fetch?: typeof fetch;
  resolve?: Resolve;
  now?: () => number;
  onLapsed?(connection: OAuthConnection): void;
  organization?: Organization;
  clientDocument?: () => Promise<string | null>;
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
const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const ID_JAG_PROFILE = "urn:ietf:params:oauth:grant-profile:id-jag";
const UNKNOWN_CALLBACK =
  "This sign-in link is not valid any more. Start the sign-in again from bb.";

interface Challenge {
  resourceMetadataUrl?: string;
  scope?: string;
}

interface Listing {
  servers: string[];
  resourceName: string | null;
  metadata?: OAuthProtectedResourceMetadata;
  resourceMetadataUrl?: string;
}

function sameServer(a: string, b: string): boolean {
  return a.replace(/\/+$/u, "") === b.replace(/\/+$/u, "");
}

function serverOption(url: string): ServerOption {
  return { url, label: serverLabel(url) };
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

function originOf(address: string): string {
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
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

function networkReason(
  error: unknown,
  secrets: (string | undefined)[],
): string {
  return failureReason(
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error,
    secrets,
  );
}

const CURVE_ALGORITHMS: Record<string, string> = {
  prime256v1: "ES256",
  secp384r1: "ES384",
  secp521r1: "ES512",
};
const RSA_ALGORITHMS = ["RS256", "PS256", "RS384", "PS384", "RS512", "PS512"];
const KEY_PROBLEM =
  "The private key must be an unencrypted PKCS#8 PEM (-----BEGIN PRIVATE KEY-----) for an EC P-256, P-384 or P-521 key or an RSA key";

function keyAlgorithms(pem: string): string[] {
  if (!pem.includes("-----BEGIN PRIVATE KEY-----")) return [];
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    return [];
  }
  if (key.asymmetricKeyType === "rsa") return RSA_ALGORITHMS;
  if (key.asymmetricKeyType === "rsa-pss")
    return RSA_ALGORITHMS.filter((algorithm) => algorithm.startsWith("PS"));
  const curve = key.asymmetricKeyDetails?.namedCurve;
  const algorithm =
    key.asymmetricKeyType === "ec" && curve !== undefined
      ? CURVE_ALGORITHMS[curve]
      : undefined;
  return algorithm === undefined ? [] : [algorithm];
}

function clientMetadata(
  redirectUri: string,
  supportedMethods: string[] | undefined,
): OAuthClientMetadata {
  const method = ["none", "client_secret_basic", "client_secret_post"].find(
    (candidate) => supportedMethods?.includes(candidate),
  );
  return {
    client_name: "bb",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    ...(method === undefined ? {} : { token_endpoint_auth_method: method }),
  };
}

export function supportsIdJag(metadata: {
  grant_types_supported?: string[] | undefined;
  authorization_grant_profiles_supported?: string[] | undefined;
}): boolean {
  return (
    metadata.authorization_grant_profiles_supported?.includes(
      ID_JAG_PROFILE,
    ) === true || metadata.grant_types_supported?.includes(JWT_BEARER) === true
  );
}

class NotEnterpriseError extends Error {
  constructor() {
    super("the authorization server does not take organization grants");
    this.name = "NotEnterpriseError";
  }
}

class GrantRefusedError extends Error {
  constructor() {
    super("the authorization server refused the grant");
    this.name = "GrantRefusedError";
  }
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
  const refused = new Map<string, number>();
  const org = options.organization;
  const notEnterprise = new Map<string, number>();
  const idJagSupport = new Map<string, { supported: boolean; until: number }>();

  function organizationUse(connectionId: string): boolean {
    if (org === undefined || !org.configured()) return false;
    if (store.machine(connectionId) !== null) return false;
    const row = store.enterprise(connectionId);
    if (row !== null) return row;
    return store.grant(connectionId) === null;
  }

  function throughOrganization(connectionId: string): boolean {
    return (
      organizationUse(connectionId) &&
      store.enterprise(connectionId) === true &&
      store.grant(connectionId) !== null
    );
  }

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

  async function listing(connection: OAuthConnection): Promise<Listing> {
    const challenge = challenges.get(connection.id);
    try {
      const metadata = await discoverOAuthProtectedResourceMetadata(
        connection.url,
        challenge?.resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: challenge.resourceMetadataUrl },
        guardFor(connection).fetch,
      );
      const servers: string[] = [];
      for (const server of metadata.authorization_servers ?? []) {
        if (!servers.some((known) => sameServer(known, server)))
          servers.push(server);
      }
      return {
        servers,
        resourceName: metadata.resource_name ?? null,
        metadata,
        ...(challenge?.resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: challenge.resourceMetadataUrl }),
      };
    } catch {
      return { servers: [], resourceName: null };
    }
  }

  function remembered(
    connectionId: string,
    servers: readonly string[],
  ): { url: string; listed: string | undefined } | null {
    const saved =
      store.choice(connectionId)?.authorizationServer ??
      store.grant(connectionId)?.issuer ??
      store.machine(connectionId)?.issuer ??
      null;
    if (saved === null) return null;
    return {
      url: saved,
      listed: servers.find((server) => sameServer(server, saved)),
    };
  }

  function optionsOf(connectionId: string, found: Listing): ServerOptions {
    const before = remembered(connectionId, found.servers);
    return {
      options: found.servers.map(serverOption),
      current: before?.listed ?? null,
      previous:
        before === null || before.listed !== undefined
          ? null
          : serverOption(before.url),
      resourceName: found.resourceName,
    };
  }

  function pick(
    connection: OAuthConnection,
    found: Listing,
    request: ServerRequest,
  ): string | undefined {
    const { servers } = found;
    const asked = request.authorizationServer;
    if (asked !== undefined) {
      const match = servers.find((server) => sameServer(server, asked));
      if (match === undefined) {
        throw new SignInError(
          "bad_input",
          servers.length === 0
            ? `${connection.name} lists no authorization servers to choose from`
            : `${serverLabel(asked)} is not one of the authorization servers ${connection.name} lists: ${servers.map(serverLabel).join(", ")}`,
        );
      }
      return match;
    }
    if (servers.length === 0) return undefined;
    const options = optionsOf(connection.id, found);
    if (request.chooseAgain !== true) {
      if (options.current !== null) return options.current;
      if (options.previous === null && servers.length === 1) return servers[0];
    }
    const [only] = options.options;
    throw new ChooseServerError(
      options.previous === null
        ? `${connection.name} lists ${servers.length === 1 ? "one authorization server" : `${servers.length} authorization servers`}. Choose where to sign in.`
        : servers.length === 1 && only !== undefined
          ? `${connection.name} now signs in at ${only.label} instead of ${options.previous.label}.`
          : `${connection.name} no longer signs in at ${options.previous.label}. Choose where to sign in.`,
      options.options,
      options.current,
      options.previous,
      options.resourceName,
    );
  }

  function discoveryFor(
    found: Listing,
    chosen: string | undefined,
  ): OAuthDiscoveryState | undefined {
    if (chosen === undefined) return undefined;
    return {
      authorizationServerUrl: chosen,
      ...(found.metadata === undefined
        ? {}
        : { resourceMetadata: found.metadata }),
      ...(found.resourceMetadataUrl === undefined
        ? {}
        : { resourceMetadataUrl: found.resourceMetadataUrl }),
    };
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

  function refuse(connection: OAuthConnection, detail?: string): never {
    store.dropGrants(connection.id);
    if (!refused.has(connection.id)) {
      refused.set(connection.id, now());
      log("oauth-machine-refused", { slug: connection.slug });
      options.onLapsed?.(connection);
    }
    throw new CredentialsRefusedError(connection, detail);
  }

  async function machineGrant(
    connection: OAuthConnection,
    staleToken: string | null,
  ): Promise<StoredGrant> {
    const current = held(connection);
    if (
      current !== null &&
      staleToken !== null &&
      current.grant.accessToken !== staleToken
    )
      return current;
    const credentials = store.machine(connection.id);
    if (credentials === null) throw new NeedsSignInError(connection);
    if (refused.has(connection.id))
      throw new CredentialsRefusedError(connection);
    const guard = guardFor(connection);
    const challenge = challenges.get(connection.id);
    const listed = await listing(connection);
    let chosen: string | undefined;
    try {
      chosen = pick(connection, listed, {});
    } catch (error) {
      if (!(error instanceof ChooseServerError)) throw error;
      const labels = error.options.map((option) => option.label).join(", ");
      log("oauth-machine-needs-choice", { slug: connection.slug });
      throw new MachineTokenError(
        connection,
        error.previous === null
          ? `${connection.name} lists several authorization servers (${labels}). Choose one for the machine sign-in in Settings → MCP connections.`
          : `${connection.name} now lists ${labels} instead of ${error.previous.label}, where bb's client credentials were set up. bb did not send them there: enter them again in Settings → MCP connections to choose where bb signs in.`,
      );
    }
    const found: {
      metadata?: ServerMetadata;
      resource?: string;
      scope?: string;
      tokens?: OAuthTokens;
    } = {};
    const signWith = (offered: readonly string[] | undefined): string => {
      const usable = keyAlgorithms(credentials.secret);
      const algorithm =
        offered === undefined || offered.length === 0
          ? usable[0]
          : usable.find((candidate) => offered.includes(candidate));
      if (algorithm === undefined)
        refuse(
          connection,
          `${connection.name}'s authorization server accepts no signature the private key bb has can make (it accepts ${(offered ?? []).join(", ")}). Enter another key in Settings → MCP connections`,
        );
      return algorithm;
    };
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return undefined;
      },
      get clientMetadata() {
        return {
          client_name: "bb",
          redirect_uris: [],
          grant_types: ["client_credentials"],
        };
      },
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
        const methods = metadata.data.token_endpoint_auth_methods_supported;
        const accepts =
          methods === undefined ||
          (credentials.kind === "key"
            ? methods.includes("private_key_jwt")
            : methods.includes("client_secret_basic") ||
              methods.includes("client_secret_post"));
        if (!accepts) {
          refuse(
            connection,
            `${hostOf(metadata.data.issuer)} does not accept a ${credentials.kind === "key" ? "signed assertion" : "client secret"} (it accepts ${(methods ?? []).join(", ")}). Enter other client credentials in Settings → MCP connections`,
          );
        }
        found.metadata = metadata.data;
      },
      discoveryState: () => discoveryFor(listed, chosen),
      saveResourceUrl(resource) {
        found.resource = resource;
      },
      clientInformation(context) {
        const issuer = credentials.issuer ?? context?.issuer;
        return {
          client_id: credentials.clientId,
          ...(credentials.kind === "secret"
            ? { client_secret: credentials.secret }
            : {}),
          ...(issuer === undefined ? {} : { issuer }),
        };
      },
      tokens: () => undefined,
      saveTokens(tokens) {
        found.tokens = tokens;
      },
      redirectToAuthorization() {
        throw new Error("a machine sign-in never opens a browser");
      },
      saveCodeVerifier() {},
      codeVerifier() {
        throw new Error("a machine sign-in has no code verifier");
      },
      invalidateCredentials() {
        refuse(connection);
      },
      prepareTokenRequest(scope) {
        if (scope !== undefined) found.scope = scope;
        const params = new URLSearchParams({
          grant_type: "client_credentials",
        });
        if (scope !== undefined) params.set("scope", scope);
        return params;
      },
      ...(credentials.kind === "key"
        ? {
            addClientAuthentication: (headers, params, url, metadata) =>
              createPrivateKeyJwtAuth({
                issuer: credentials.clientId,
                subject: credentials.clientId,
                privateKey: credentials.secret,
                alg: signWith(
                  metadata?.token_endpoint_auth_signing_alg_values_supported,
                ),
              })(headers, params, url, metadata),
          }
        : {}),
    };
    try {
      await auth(provider, {
        serverUrl: connection.url,
        ...(challenge?.scope === undefined ? {} : { scope: challenge.scope }),
        ...(challenge?.resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }),
        fetchFn: guard.fetch,
      });
    } catch (error) {
      if (error instanceof CredentialsRefusedError) throw error;
      const code = failureCode(error);
      log("oauth-machine-token-failed", { slug: connection.slug, error: code });
      if (AuthorizationServerMismatchError.isInstance(error)) {
        refuse(
          connection,
          `${connection.name} now gets its tokens from another authorization server than the one bb's client credentials were used with, so bb did not send them there. Enter them again in Settings → MCP connections to trust it`,
        );
      }
      if (REFUSED_GRANT_CODES.has(code)) refuse(connection);
      if (error instanceof SignInError)
        throw new MachineTokenError(connection, error.message);
      const endpoint = found.metadata?.token_endpoint;
      const server =
        endpoint === undefined
          ? `${connection.name}'s sign-in server`
          : `the sign-in server ${originOf(endpoint)}`;
      const secrets = [credentials.secret];
      throw new MachineTokenError(
        connection,
        OAuthError.isInstance(error)
          ? `bb couldn't get a token from ${server}: ${failureReason(error, secrets)}. bb will try again on the next call.`
          : `bb couldn't reach ${server} to get a token: ${networkReason(error, secrets)}. bb will try again on the next call.`,
      );
    }
    const { metadata, tokens } = found;
    if (metadata === undefined || tokens === undefined)
      throw new Error(`bb could not get a token for ${connection.name}`);
    saveTokens(connection, metadata.issuer, tokens, {
      resource: found.resource ?? canonicalResource(connection.url),
      requestedScope: found.scope,
      metadata,
      fresh: current === null,
    });
    store.bindMachine(connection.id, metadata.issuer);
    if (
      chosen !== undefined &&
      store.choice(connection.id)?.authorizationServer !== chosen
    )
      store.saveChoice(connection.id, chosen, listed.servers.length);
    log("oauth-machine-token", {
      slug: connection.slug,
      issuer: metadata.issuer,
      method:
        credentials.kind === "key"
          ? "private_key_jwt"
          : selectClientAuthMethod(
              { client_id: credentials.clientId, client_secret: "x" },
              metadata.token_endpoint_auth_methods_supported ?? [],
            ),
    });
    const renewed = held(connection);
    if (renewed === null)
      throw new Error(`bb could not get a token for ${connection.name}`);
    return renewed;
  }

  async function enterpriseGrant(
    connection: OAuthConnection,
    staleToken: string | null,
    request: ServerRequest & { client?: { id: string; secret?: string } } = {},
  ): Promise<StoredGrant> {
    if (org === undefined || !org.configured()) throw new NotEnterpriseError();
    const current = held(connection);
    if (
      current !== null &&
      staleToken !== null &&
      current.grant.accessToken !== staleToken
    )
      return current;
    const guard = guardFor(connection);
    const challenge = challenges.get(connection.id);
    const listed = await listing(connection);
    const chosen = pick(connection, listed, request);
    const label = org.label() ?? "your organization";
    const found: {
      metadata?: ServerMetadata;
      resource?: string;
      scope?: string;
      tokens?: OAuthTokens;
      client?: StoredClient;
    } = {};
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return undefined;
      },
      get clientMetadata() {
        return {
          client_name: "bb",
          redirect_uris: [],
          grant_types: [JWT_BEARER],
        };
      },
      saveDiscoveryState(state) {
        const metadata = serverMetadataSchema.safeParse(
          state.authorizationServerMetadata,
        );
        const supported = metadata.success && supportsIdJag(metadata.data);
        idJagSupport.set(state.authorizationServerUrl, {
          supported,
          until: now() + NO_SIGN_IN_TTL_MS,
        });
        if (!metadata.success || !supported) throw new NotEnterpriseError();
        found.metadata = metadata.data;
      },
      discoveryState: () => discoveryFor(listed, chosen),
      saveResourceUrl(resource) {
        found.resource = resource;
      },
      async clientInformation(context) {
        const issuer = context?.issuer ?? found.metadata?.issuer;
        if (issuer === undefined) return undefined;
        if (request.client !== undefined) {
          found.client = {
            client_id: request.client.id,
            ...(request.client.secret === undefined
              ? {}
              : { client_secret: request.client.secret }),
          };
          store.saveClient(
            connection.id,
            issuer,
            "preregistered",
            found.client,
          );
          return { ...found.client, issuer };
        }
        const known = store.client(connection.id, issuer);
        if (known !== null && known.source === "preregistered") {
          found.client = known.client;
          return { ...known.client, issuer };
        }
        const document =
          found.metadata?.client_id_metadata_document_supported === true
            ? ((await options.clientDocument?.()) ?? null)
            : null;
        if (document !== null) {
          found.client = { client_id: document };
          return { client_id: document, issuer };
        }
        throw new SignInError(
          "needs_client",
          `${connection.name} signs in through your organization (${label}), but bb has no client at ${hostOf(issuer)}. Give bb the client ID your organization set up for ${hostOf(issuer)}.`,
        );
      },
      tokens: () => undefined,
      saveTokens(tokens) {
        found.tokens = tokens;
      },
      redirectToAuthorization() {
        throw new Error("an organization sign-in never opens a browser here");
      },
      saveCodeVerifier() {},
      codeVerifier() {
        throw new Error("an organization sign-in has no code verifier");
      },
      invalidateCredentials() {
        throw new GrantRefusedError();
      },
      async prepareTokenRequest(scope) {
        if (scope !== undefined) found.scope = scope;
        const metadata = found.metadata;
        if (metadata === undefined) throw new NotEnterpriseError();
        const assertion = await org.exchange({
          audience: metadata.issuer,
          resource: found.resource ?? canonicalResource(connection.url),
          ...(scope === undefined ? {} : { scope }),
        });
        const params = new URLSearchParams({
          grant_type: JWT_BEARER,
          assertion,
        });
        if (scope !== undefined) params.set("scope", scope);
        return params;
      },
    };
    const wasEnterprise = store.enterprise(connection.id) === true;
    const expired =
      current === null ||
      (current.expiresAt !== null && current.expiresAt <= now());
    try {
      await auth(provider, {
        serverUrl: connection.url,
        ...(challenge?.scope === undefined ? {} : { scope: challenge.scope }),
        ...(challenge?.resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }),
        fetchFn: guard.fetch,
      });
    } catch (error) {
      if (error instanceof NotEnterpriseError) {
        notEnterprise.set(connection.id, now() + NO_SIGN_IN_TTL_MS);
        throw error;
      }
      if (error instanceof OrganizationNeededError) {
        log("oauth-organization-needed", { slug: connection.slug });
        if (wasEnterprise && expired) dropAndLapse(connection);
        throw new NeedsSignInError(connection, "organization", org.label());
      }
      if (error instanceof OrganizationPolicyError) {
        log("oauth-organization-denied", { slug: connection.slug });
        throw new OrganizationDeniedError(
          connection,
          error.organization,
          error.reason,
        );
      }
      if (error instanceof SignInError) throw error;
      const code = failureCode(error);
      log("oauth-organization-token-failed", {
        slug: connection.slug,
        error: code,
      });
      const issuer = found.metadata?.issuer;
      const server =
        issuer === undefined
          ? `${connection.name}'s sign-in server`
          : hostOf(issuer);
      const secrets = [found.client?.client_secret, request.client?.secret];
      if (error instanceof GrantRefusedError || REFUSED_GRANT_CODES.has(code))
        throw new OrganizationTokenError(
          connection,
          `${server} did not accept the grant from your organization (${label}). Check that your organization maps bb's client ${found.client?.client_id ?? ""} at ${server}.`,
        );
      throw new OrganizationTokenError(
        connection,
        OAuthError.isInstance(error)
          ? `bb couldn't get a token from ${server} with your organization's grant: ${failureReason(error, secrets)}`
          : `bb couldn't get a token for ${connection.name} through your organization (${label}): ${networkReason(error, secrets)}`,
      );
    }
    const { metadata, tokens } = found;
    if (metadata === undefined || tokens === undefined)
      throw new Error(`bb could not get a token for ${connection.name}`);
    const kept: OAuthTokens = { ...tokens };
    delete kept.refresh_token;
    saveTokens(connection, metadata.issuer, kept, {
      resource: found.resource ?? canonicalResource(connection.url),
      requestedScope: found.scope,
      metadata,
      fresh: current === null,
    });
    lapsed.delete(connection.id);
    notEnterprise.delete(connection.id);
    if (!wasEnterprise) store.saveEnterprise(connection.id, true);
    if (
      chosen !== undefined &&
      store.choice(connection.id)?.authorizationServer !== chosen
    )
      store.saveChoice(connection.id, chosen, listed.servers.length);
    log("oauth-organization-token", {
      slug: connection.slug,
      issuer: metadata.issuer,
    });
    const renewed = held(connection);
    if (renewed === null)
      throw new Error(`bb could not get a token for ${connection.name}`);
    return renewed;
  }

  function refresh(
    connection: OAuthConnection,
    staleToken: string,
  ): Promise<StoredGrant> {
    const running = refreshing.get(connection.id);
    if (running !== undefined) return running;
    const attempt = (async (): Promise<StoredGrant> => {
      if (store.machine(connection.id) !== null)
        return machineGrant(connection, staleToken);
      if (organizationUse(connection.id)) {
        try {
          return await enterpriseGrant(connection, staleToken);
        } catch (error) {
          if (
            error instanceof SignInError ||
            error instanceof NotEnterpriseError
          )
            throw new NeedsSignInError(connection);
          throw error;
        }
      }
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
    if (store.machine(connection.id) !== null) {
      if (
        stored !== null &&
        (stored.expiresAt === null ||
          stored.expiresAt - REFRESH_EARLY_MS > now())
      )
        return stored;
      try {
        return await refresh(connection, stored?.grant.accessToken ?? "");
      } catch (error) {
        if (
          stored === null ||
          stored.expiresAt === null ||
          stored.expiresAt <= now() ||
          error instanceof CredentialsRefusedError
        )
          throw error;
        return stored;
      }
    }
    if (stored !== null && organizationUse(connection.id)) {
      if (
        stored.expiresAt === null ||
        stored.expiresAt - REFRESH_EARLY_MS > now()
      )
        return stored;
      try {
        return await refresh(connection, stored.grant.accessToken);
      } catch (error) {
        if (
          stored.expiresAt <= now() ||
          error instanceof OrganizationDeniedError
        )
          throw error;
        return stored;
      }
    }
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
          if (
            response.status !== 403 ||
            grant === null ||
            store.machine(connection.id) !== null ||
            throughOrganization(connection.id)
          )
            return response;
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
          if (
            organizationUse(connection.id) &&
            (notEnterprise.get(connection.id) ?? 0) <= now() &&
            isReplayable(init)
          ) {
            const next = await refresh(connection, "");
            response = await send(next);
            if (response.status !== 401) return stepUp(response, next);
            await response.body?.cancel();
            if (held(connection)?.grant.accessToken === next.grant.accessToken)
              store.dropGrants(connection.id);
            throw new Error(
              `${connection.name} turned away a fresh token it got through your organization`,
            );
          }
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
        const machine =
          store.machine(connection.id) !== null ||
          organizationUse(connection.id);
        if (
          held(connection)?.grant.accessToken === rejected.grant.accessToken
        ) {
          if (machine) store.dropGrants(connection.id);
          else dropAndLapse(connection);
        }
        await response.body?.cancel();
        if (machine)
          throw new Error(
            `${connection.name} turned away a fresh token from its own authorization server`,
          );
        throw new NeedsSignInError(connection);
      };
    },

    async begin(connection, request) {
      const guard = guardFor(connection);
      const listed = await listing(connection);
      const chosen = pick(connection, listed, request);
      const draft: Draft = { state: randomBytes(32).toString("base64url") };
      const challenge = challenges.get(connection.id);
      const offered = request.client;
      const discovery: OAuthDiscoveryState = discoveryFor(listed, chosen) ?? {
        authorizationServerUrl: new URL("/", connection.url).href,
        resourceMetadata: listed.metadata,
      };
      const provider = {
        get redirectUrl() {
          return request.redirectUri;
        },
        get clientMetadata() {
          return clientMetadata(
            request.redirectUri,
            draft.metadata?.token_endpoint_auth_methods_supported,
          );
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
        discoveryState: () => discovery,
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
      } satisfies OAuthClientProvider;

      try {
        discovery.authorizationServerMetadata =
          await discoverAuthorizationServerMetadata(
            discovery.authorizationServerUrl,
            {
              fetchFn: guard.fetch,
            },
          );
        provider.saveDiscoveryState(discovery);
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
      requestOfflineAccess(authorizationUrl, issuer);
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
            ...(chosen === undefined
              ? {}
              : { authorizationServer: chosen, listed: listed.servers.length }),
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
      const machine = store.machine(connection.id) !== null;
      if (store.enterprise(connection.id) === true)
        store.saveEnterprise(connection.id, false);
      store.dropGrants(connection.id);
      store.dropPending(connection.id);
      store.dropMachine(connection.id);
      store.dropChoice(connection.id);
      challenges.delete(connection.id);
      moreAccess.delete(connection.id);
      lapsed.delete(connection.id);
      refused.delete(connection.id);
      if (machine) log("oauth-machine-forgotten", { slug: connection.slug });
      if (stored !== null)
        log("oauth-signed-out", { slug: connection.slug, revoked });
      return { wasSignedIn: stored !== null || machine, revoked };
    },

    forget(connectionId) {
      store.forget(connectionId);
      challenges.delete(connectionId);
      moreAccess.delete(connectionId);
      offers.delete(connectionId);
      refreshing.delete(connectionId);
      lapsed.delete(connectionId);
      refused.delete(connectionId);
      notEnterprise.delete(connectionId);
    },

    organizationUse,

    async signInThroughOrganization(connection, request) {
      if (org === undefined || !org.configured()) return "not_supported";
      if (request.chooseAgain === true) {
        const listed = await listing(connection);
        pick(connection, listed, request);
      }
      try {
        await enterpriseGrant(connection, null, request);
      } catch (error) {
        if (error instanceof NotEnterpriseError) return "not_supported";
        throw error;
      }
      challenges.delete(connection.id);
      moreAccess.delete(connection.id);
      return "signed_in";
    },

    useOrganization(connection, use) {
      const was = store.enterprise(connection.id);
      if (use) {
        if (was !== true) {
          store.dropGrants(connection.id);
          store.dropPending(connection.id);
        }
        store.saveEnterprise(connection.id, true);
        notEnterprise.delete(connection.id);
      } else {
        if (was === true) store.dropGrants(connection.id);
        store.saveEnterprise(connection.id, false);
      }
      lapsed.delete(connection.id);
      refreshing.delete(connection.id);
      log("oauth-organization-use", { slug: connection.slug, use });
    },

    async annotate(connection, serverOptions) {
      if (org === undefined || !org.configured()) return serverOptions;
      return Promise.all(
        serverOptions.map(async (option) => {
          const known = idJagSupport.get(option.url);
          let supported =
            known !== undefined && known.until > now() ? known.supported : null;
          if (supported === null) {
            supported = false;
            try {
              const metadata = await discoverAuthorizationServerMetadata(
                option.url,
                {
                  fetchFn: guardFor(connection).fetch,
                },
              );
              supported = metadata !== undefined && supportsIdJag(metadata);
            } catch {}
            idJagSupport.set(option.url, {
              supported,
              until: now() + NO_SIGN_IN_TTL_MS,
            });
          }
          return supported ? { ...option, organization: true } : option;
        }),
      );
    },

    async chooseServer(connection, request) {
      const listed = await listing(connection);
      const chosen = pick(connection, listed, request);
      return chosen === undefined
        ? null
        : { authorizationServer: chosen, listed: listed.servers.length };
    },

    async serverOptions(connection) {
      const found = optionsOf(connection.id, await listing(connection));
      return {
        ...found,
        options: await this.annotate(connection, found.options),
      };
    },

    choices: () =>
      new Map(
        [...store.choices()].map(([connectionId, row]) => [
          connectionId,
          {
            authorizationServer: row.authorizationServer,
            listed: row.listed,
            label: serverLabel(row.authorizationServer),
          },
        ]),
      ),

    setMachine(connection, input, choice) {
      const clientId = input.clientId.trim();
      if (clientId === "")
        throw new SignInError("bad_input", "Enter the client ID");
      const kind: MachineKind = "privateKey" in input ? "key" : "secret";
      const secret =
        "privateKey" in input ? input.privateKey.trim() : input.secret;
      if (secret.trim() === "")
        throw new SignInError(
          "bad_input",
          kind === "key" ? "Paste the private key" : "Enter the client secret",
        );
      if (kind === "key" && keyAlgorithms(secret).length === 0)
        throw new SignInError("bad_input", KEY_PROBLEM);
      store.dropGrants(connection.id);
      store.dropPending(connection.id);
      store.saveMachine(connection.id, { clientId, kind, secret });
      if (choice === undefined || choice === null)
        store.dropChoice(connection.id);
      else
        store.saveChoice(
          connection.id,
          choice.authorizationServer,
          choice.listed,
        );
      challenges.delete(connection.id);
      moreAccess.delete(connection.id);
      lapsed.delete(connection.id);
      refused.delete(connection.id);
      refreshing.delete(connection.id);
      log("oauth-machine-set", { slug: connection.slug, kind });
    },

    machines: () =>
      new Map(
        [...store.machineSummaries()].map(([connectionId, summary]) => [
          connectionId,
          {
            ...summary,
            refusedAt: refused.get(connectionId) ?? null,
            hasToken: store.grant(connectionId) !== null,
          },
        ]),
      ),

    summaries: () =>
      new Map(
        [...store.summaries()].map(([connectionId, summary]) => [
          connectionId,
          {
            ...summary,
            ...(throughOrganization(connectionId) && org?.ready() === true
              ? { renews: true }
              : {}),
            needsMoreAccess: moreAccess.has(connectionId),
            organization: throughOrganization(connectionId),
          },
        ]),
      ),

    needsSignIn() {
      const needs = new Map<string, number | null>();
      const summaries = store.summaries();
      const machines = store.machineSummaries();
      for (const [connectionId, summary] of summaries) {
        if (machines.has(connectionId)) continue;
        if (throughOrganization(connectionId) && org?.ready() === true)
          continue;
        if (
          !summary.renews &&
          summary.expiresAt !== null &&
          summary.expiresAt <= now()
        )
          needs.set(connectionId, summary.expiresAt);
      }
      for (const connectionId of challenges.keys()) {
        if (!summaries.has(connectionId) && !machines.has(connectionId))
          needs.set(connectionId, null);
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
        if (stored !== null && organizationUse(connection.id)) {
          if (
            stored.expiresAt === null ||
            stored.expiresAt - plan.aheadMs > now() ||
            lapsed.has(connection.id) ||
            !plan.renews(connection.id)
          )
            continue;
          try {
            await refresh(connection, stored.grant.accessToken);
          } catch (error) {
            if (
              error instanceof NeedsSignInError &&
              error.need === "organization"
            )
              lapse(connection);
            if (lapsed.has(connection.id)) ended.push(connection);
            else
              log("oauth-renew-failed", {
                slug: connection.slug,
                error: failureCode(error),
              });
          }
          continue;
        }
        if (store.machine(connection.id) !== null) {
          if (
            stored === null ||
            stored.expiresAt === null ||
            stored.expiresAt - plan.aheadMs > now() ||
            !plan.renews(connection.id)
          )
            continue;
          try {
            await refresh(connection, stored.grant.accessToken);
          } catch (error) {
            log("oauth-renew-failed", {
              slug: connection.slug,
              error: failureCode(error),
            });
          }
          continue;
        }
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
    if (secrets.authorizationServer !== undefined)
      store.saveChoice(
        connection.id,
        secrets.authorizationServer,
        secrets.listed ?? 1,
      );
    if (store.enterprise(connection.id) !== null)
      store.saveEnterprise(connection.id, false);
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
