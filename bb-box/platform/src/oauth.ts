/**
 * The box as its own OAuth 2.1 authorization server, for its own MCP server (`/mcp`) and nothing
 * else (docs/protocol/2-calls.md, "Signing in an MCP client"): the MCP authorization
 * specification, revision 2025-11-25 (what clients implement today), which 2026-07-28 keeps. An
 * MCP client is given only `<public address>/mcp`; it is refused there with where to sign in
 * (RFC 9728), finds this server's endpoints (RFC 8414), becomes known to it (a metadata document
 * at an https address it names as its id, or registration, RFC 7591), sends the person to the
 * shell's page that asks them (`/approve/<id>`), and turns the code it is sent back with, and its
 * PKCE verifier, into tokens.
 *
 * A grant acts as the person who approved it, with their reach, as a person's own token does
 * (personal-tokens.ts): every public API, through the platform's own app `box`, a backend told
 * `via: "personal"`. It is taken on `/mcp` only. Its access token (`bbma_`) lives an hour; its
 * refresh token (`bbmr_`) is turned in for a new pair, and a refresh token turned in again
 * later than half a minute after ends the grant (whoever holds the other copy, it is not safe to
 * go on; within the half minute it is a client asking twice, and is given a pair again). Only their SHA-256
 * is kept, as for personal tokens. A grant ends when its person or the owner ends it in Settings,
 * when the client revokes it, when 90 days pass without a refresh, and when its member is removed
 * (each use checks the member, as for personal tokens: access.ts). What it holds open is tracked
 * under `token:<grant id>` (`og_...`).
 *
 * Every grant is asked for: the page asks the person each time a client asks, never skipping
 * because the client was approved before, and only the page's own request answers it (the
 * shell's routes refuse any other origin; the page cannot be framed).
 *
 * Kept in memory, as they live minutes: the questions waiting on the page (ten minutes) and the
 * codes (a minute, single use). Kept in platform.sqlite: registered clients (`oc_...`), grants and
 * the tokens' hashes. A client that was never approved is forgotten after a day; one that was,
 * 30 days after its last grant is gone; there are at most `maxClients`.
 */
import { Context, Data, Effect, Layer } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { Access, tokenSession } from "./access.ts";
import {
  clientIdProblem,
  fetchClientMetadata,
  FetchFailed,
} from "./client-metadata.ts";
import { Db, type DbShape } from "./db.ts";
import { notFound, type Refused } from "./errors.ts";
import { type Member, Members } from "./members.ts";
import { hashOf, lastUsedStepMs } from "./personal-tokens.ts";
import { Settings, type SettingsShape } from "./settings.ts";

/** What an access token and a refresh token begin with: a leaked one is known by it. */
export const accessPrefix = "bbma_";
export const refreshPrefix = "bbmr_";

/** A grant ends when its refresh token has not been turned in for this long. */
export const refreshLifeMs = 90 * 24 * 60 * 60 * 1000;
/** A question on the page waits ten minutes for its answer. */
export const askLifeMs = 10 * 60 * 1000;
/** Registered clients kept at most; one never approved is forgotten after a day. */
export const maxClients = 1000;
export const unapprovedKeptMs = 24 * 60 * 60 * 1000;
/** A grant's row is kept this long after it ended, so that a use of it can say it has ended. */
const endedKeptMs = 30 * 24 * 60 * 60 * 1000;
/** Questions and codes held in memory at most: the oldest goes first. */
const maxHeld = 1000;
/** Redirect addresses a client may have. */
export const maxRedirectUris = 10;

/**
 * Requests allowed per address (the one every limit counts, remote.ts) in a window: registering
 * a client, the token and revocation endpoints together, and the authorization endpoint (which
 * may fetch a client's document).
 */
export const limits = {
  register: { max: 20, windowMs: 60 * 60 * 1000 },
  token: { max: 60, windowMs: 60 * 1000 },
  authorize: { max: 60, windowMs: 60 * 1000 },
} as const;

/** An OAuth error, as the RFCs name it, with a sentence a person can act on. */
export class OAuthError extends Data.TaggedError("OAuthError")<{
  readonly status: number;
  readonly error: string;
  readonly description: string;
}> {}

const oauthError = (status: number, error: string, description: string) =>
  new OAuthError({ status, error, description });

/** The MCP server's address: the one resource this server gives tokens for. */
export const mcpResource = (settings: Pick<SettingsShape, "publicUrl">) =>
  `${settings.publicUrl}/mcp`;

/** Where the MCP server's protected resource metadata is (RFC 9728, with its path). */
export const resourceMetadataUrl = (
  settings: Pick<SettingsShape, "publicUrl">,
) => `${settings.publicUrl}/.well-known/oauth-protected-resource/mcp`;

/**
 * Whether `given` names the MCP server: its address, or the box's own address (the box serves
 * one MCP server). Scheme and host in any case; a trailing slash taken; nothing else.
 */
export const isOurResource = (
  settings: Pick<SettingsShape, "publicUrl">,
  given: string,
) => {
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return false;
  }
  if (url.search !== "" || url.hash !== "" || given.includes("#")) return false;
  if (url.username !== "" || url.password !== "") return false;
  const path = url.pathname.replace(/\/$/, "");
  return url.origin === settings.publicUrl && (path === "" || path === "/mcp");
};

/**
 * The `WWW-Authenticate` of a `401` from `/mcp`: where to sign in, and, for a token that was
 * sent, why it was not taken (RFC 6750: no `"` or `\` in a description).
 */
export const challenge = (
  settings: Pick<SettingsShape, "publicUrl">,
  why?: string,
) =>
  `Bearer resource_metadata="${resourceMetadataUrl(settings)}"` +
  (why === undefined
    ? ""
    : `, error="invalid_token", error_description="${why.replace(/[^\x20-\x21\x23-\x5b\x5d-\x7e]/g, "'")}"`);

/** Schemes that can never be a client's way back: the web's own, and ones a browser runs. */
const refusedSchemes = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "about:",
  "blob:",
  "filesystem:",
  "ftp:",
  "ws:",
  "wss:",
  "view-source:",
  "chrome:",
  "chrome-extension:",
  "moz-extension:",
  "safari-extension:",
  "intent:",
  "mailto:",
  "tel:",
  "sms:",
]);

/** The names of this computer that a native client listens on (RFC 8252, 7.3). */
const loopbackHosts = ["127.0.0.1", "[::1]", "localhost"];

/** What a redirect address is: a site, a program on the person's computer, or an app's scheme. */
export type RedirectKind = "https" | "loopback" | "app";

/** Why `text` cannot be a client's redirect address, or undefined when it can. */
export const redirectProblem = (text: unknown): string | undefined => {
  if (typeof text !== "string" || text === "") return "is not an address";
  if (text.length > 2000) return "is longer than 2000 characters";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "is not an address";
  }
  if (url.hash !== "" || text.includes("#")) return "has a fragment";
  if (url.username !== "" || url.password !== "")
    return "has a user or password in it";
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:") {
    return loopbackHosts.includes(url.hostname)
      ? undefined
      : "is plain http on a host that is not the person's own computer (127.0.0.1, [::1] or localhost): use https";
  }
  if (
    !/^[a-z][a-z0-9+.-]*:$/.test(url.protocol) ||
    refusedSchemes.has(url.protocol)
  )
    return `uses ${url.protocol}, which cannot send a person back to a client`;
  return undefined;
};

export const redirectKind = (uri: string): RedirectKind => {
  const url = new URL(uri);
  if (url.protocol === "https:") return "https";
  return url.protocol === "http:" ? "loopback" : "app";
};

/**
 * Whether `given` is one of a client's addresses: exactly, or, for a program on the person's
 * computer (http on a loopback name), the same but for the port, which such a program picks as it
 * starts (RFC 8252, 7.3).
 */
export const redirectMatches = (registered: string, given: string) => {
  if (registered === given) return true;
  let a: URL;
  let b: URL;
  try {
    a = new URL(registered);
    b = new URL(given);
  } catch {
    return false;
  }
  return (
    a.protocol === "http:" &&
    b.protocol === "http:" &&
    loopbackHosts.includes(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search &&
    // As written past the authority: nothing the parser would have changed.
    given.endsWith(`${b.pathname}${b.search}`)
  );
};

/**
 * A name a client gave, as the page shows it: no control character and no character that turns
 * text around (so it cannot show as another name), at most 100 characters; undefined for none.
 */
export const cleanName = (name: unknown): string | undefined => {
  if (typeof name !== "string") return undefined;
  const clean = [...name]
    .filter((c) => {
      const code = c.codePointAt(0)!;
      return !(
        code < 0x20 ||
        (code >= 0x7f && code < 0xa0) ||
        (code >= 0x200b && code <= 0x200f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069) ||
        code === 0xfeff
      );
    })
    .join("")
    .trim()
    .slice(0, 100)
    .trim();
  return clean === "" ? undefined : clean;
};

/** A client this server knows: registered here, or by the document at its id. */
export interface Client {
  readonly id: string;
  /** The name it gave, unverified. */
  readonly name: string | undefined;
  readonly redirectUris: ReadonlyArray<string>;
  /** For a client known by its document: the host that publishes it. */
  readonly documentHost: string | undefined;
}

/** What the page shows of a question. */
export interface AskView {
  readonly client: {
    readonly name: string | undefined;
    /** The host whose document says who it is, for a client known by its document. */
    readonly documentHost: string | undefined;
  };
  /** Where the person is sent back to: the fact that cannot be faked. */
  readonly redirect: {
    readonly uri: string;
    readonly kind: RedirectKind;
    /** The host for a site or a loopback address; the scheme (`cursor:`) for an app. */
    readonly host: string;
  };
  readonly expiresAt: number;
}

/** A grant, as Settings lists it: never a token. */
export interface GrantView {
  readonly id: string;
  readonly client: AskView["client"];
  readonly redirect: AskView["redirect"];
  readonly member: { readonly id: string; readonly name: string };
  /** Milliseconds since 1970. */
  readonly approvedAt: number;
  /** When it was last used on /mcp, to within an hour; null if never. */
  readonly lastUsedAt: number | null;
}

/** A grant's row, with its access token's, as the check on `/mcp` reads it. */
export interface GrantTokenRow {
  readonly grant_id: string;
  readonly member: string;
  readonly client_name: string;
  readonly expires_at: number;
  readonly last_used_at: number | null;
}

/** The row of this access token and its grant, by the token's hash. */
export const grantTokenRow = (db: DbShape, token: string) =>
  db.get<GrantTokenRow>(
    `select t.grant_id, g.member, g.client_name, t.expires_at, g.last_used_at
     from oauth_tokens t join oauth_grants g on g.id = t.grant_id
     where t.hash = ? and t.kind = 'access'`,
    hashOf(token),
  );

/** Writes "last used" for a grant that was just used, unless it was written lately. */
export const markGrantUsed = (db: DbShape, row: GrantTokenRow) => {
  const now = Date.now();
  if (row.last_used_at !== null && now - row.last_used_at < lastUsedStepMs)
    return;
  db.run(
    "update oauth_grants set last_used_at = ? where id = ?",
    now,
    row.grant_id,
  );
};

/** What the page is told of a question that is not there. */
export const askEnded =
  "This request was answered already, or its ten minutes are up. Go back to the client and connect again.";

/** What a use of an access token that has ended is told. */
export const grantEnded =
  "This client's approval has ended: it was ended in Settings or by the client, it went unused for 90 days, or the person who approved it is no longer in the workspace. Connect the client again.";

const view = (
  clientName: string | undefined,
  documentHost: string | undefined,
  redirectUri: string,
): Pick<AskView, "client" | "redirect"> => {
  const kind = redirectKind(redirectUri);
  const url = new URL(redirectUri);
  return {
    client: { name: clientName, documentHost },
    redirect: {
      uri: redirectUri,
      kind,
      host: kind === "app" ? url.protocol : url.hostname,
    },
  };
};

/** `uri` with these parameters added to its query, those already there kept. */
const withParams = (
  uri: string,
  params: Record<string, string | undefined>,
) => {
  const url = new URL(uri);
  for (const [name, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(name, value);
  return url.href;
};

const secret = () => randomBytes(32).toString("base64url");
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("base64url");

/** A count of requests per key in a sliding window. */
export class Limit {
  private readonly seen = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  /** Counts one more for `key`: true when that is more than allowed. */
  tooMany(key: string) {
    const now = Date.now();
    if (this.seen.size > 10_000) this.seen.clear();
    const recent = (this.seen.get(key) ?? []).filter(
      (at) => at > now - this.windowMs,
    );
    recent.push(now);
    this.seen.set(key, recent);
    return recent.length > this.max;
  }
}

/** Keeps at most `maxHeld` entries: the oldest is dropped first. */
const hold = <V>(map: Map<string, V>, key: string, value: V) => {
  map.set(key, value);
  while (map.size > maxHeld) map.delete(map.keys().next().value!);
};

type Ask =
  | {
      readonly kind: "ask";
      readonly client: Client;
      readonly redirectUri: string;
      readonly codeChallenge: string;
      readonly state: string | undefined;
      readonly until: number;
    }
  | {
      readonly kind: "refused";
      readonly message: string;
      readonly until: number;
    };

interface Code {
  readonly member: string;
  readonly client: Client;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly until: number;
  used: boolean;
  /** The grant it was turned into. */
  grantId?: string;
}

export interface OAuthShape {
  /** Registers a client (RFC 7591): its answer, or an OAuth error. */
  readonly register: (
    body: unknown,
    address: string,
  ) => Effect.Effect<Record<string, unknown>, OAuthError>;
  /**
   * An authorization request: where to send the browser. To the page that asks the person, to
   * the client with an error, or, when the client or its way back cannot be trusted, to the
   * page with a sentence and nowhere else.
   */
  readonly authorize: (
    query: URLSearchParams,
    address: string,
  ) => Effect.Effect<string, OAuthError>;
  /** A question waiting on the page; a sentence for one that was refused; undefined if none. */
  readonly ask: (
    id: string,
  ) => { readonly refused: string } | AskView | undefined;
  /** The person's answer to a question: where to send the browser back to the client. */
  readonly answer: (
    id: string,
    member: Member,
    approve: boolean,
  ) => Effect.Effect<{ readonly url: string }, Refused>;
  /** The token endpoint: `authorization_code` and `refresh_token`. */
  readonly token: (
    form: URLSearchParams,
    address: string,
    authorization: string | undefined,
  ) => Effect.Effect<Record<string, unknown>, OAuthError>;
  /** The revocation endpoint (RFC 7009): ends the grant of the token given, if it is one. */
  readonly revoke: (
    form: URLSearchParams,
    address: string,
  ) => Effect.Effect<void, OAuthError>;
  /** The grants that hold: the owner's list has every member's, a member's their own. */
  readonly grants: (viewer: Member) => ReadonlyArray<GrantView>;
  /** Ends one: the owner any, a member their own. */
  readonly end: (viewer: Member, id: string) => Effect.Effect<void, Refused>;
}

export class OAuth extends Context.Service<OAuth, OAuthShape>()(
  "bb-box/OAuth",
) {
  static readonly layer = Layer.effect(
    OAuth,
    Effect.gen(function* () {
      const db = yield* Db;
      const settings = yield* Settings;
      const members = yield* Members;
      const access = yield* Access;
      const issuer = settings.publicUrl;
      const resource = mcpResource(settings);
      const asks = new Map<string, Ask>();
      const codes = new Map<string, Code>();
      const documents = new Map<string, { client: Client; until: number }>();
      const limit = {
        register: new Limit(limits.register.max, limits.register.windowMs),
        token: new Limit(limits.token.max, limits.token.windowMs),
        authorize: new Limit(limits.authorize.max, limits.authorize.windowMs),
      };
      const tooMany = (
        kind: keyof typeof limit,
        address: string,
        what: string,
      ) =>
        limit[kind].tooMany(address)
          ? oauthError(
              429,
              "temporarily_unavailable",
              `Too many ${what} from your address. Wait ${kind === "register" ? "an hour" : "a minute"} and try again.`,
            )
          : undefined;

      /** Rows of no more use: ended grants, their tokens, and clients nobody approved. */
      const forget = () => {
        const now = Date.now();
        db.run(
          `delete from oauth_grants
           where coalesce(ended_at, expires_at) < ? or member not in (select id from "user")`,
          now - endedKeptMs,
        );
        db.run(
          `delete from oauth_tokens
           where expires_at < ? or grant_id not in (select id from oauth_grants)`,
          now - endedKeptMs,
        );
        db.run(
          `delete from oauth_clients
           where made_at < ? and id not in (select client_id from oauth_grants)`,
          now - unapprovedKeptMs,
        );
      };

      const register = (body: unknown, address: string) =>
        Effect.gen(function* () {
          const limited = tooMany("register", address, "registrations");
          if (limited !== undefined) return yield* limited;
          const bad = (description: string) =>
            oauthError(400, "invalid_client_metadata", description);
          if (typeof body !== "object" || body === null || Array.isArray(body))
            return yield* bad("Send the client's metadata as a JSON object.");
          const metadata = body as Record<string, unknown>;
          const uris = metadata["redirect_uris"];
          if (
            !Array.isArray(uris) ||
            uris.length === 0 ||
            uris.length > maxRedirectUris
          ) {
            return yield* oauthError(
              400,
              "invalid_redirect_uri",
              `redirect_uris must list 1 to ${maxRedirectUris} addresses the person is sent back to.`,
            );
          }
          for (const uri of uris) {
            const problem = redirectProblem(uri);
            if (problem !== undefined) {
              return yield* oauthError(
                400,
                "invalid_redirect_uri",
                `The redirect address ${typeof uri === "string" ? uri.slice(0, 200) : String(uri)} ${problem}.`,
              );
            }
          }
          const grants = metadata["grant_types"];
          if (
            grants !== undefined &&
            (!Array.isArray(grants) || !grants.includes("authorization_code"))
          ) {
            return yield* bad(
              "grant_types must include authorization_code: this server gives codes, and refresh tokens with them.",
            );
          }
          const responses = metadata["response_types"];
          if (
            responses !== undefined &&
            (!Array.isArray(responses) || !responses.includes("code"))
          ) {
            return yield* bad("response_types must include code.");
          }
          const name = cleanName(metadata["client_name"]);
          forget();
          // Full: the oldest client nobody approved makes room; if every one was approved, none.
          const count = db.get<{ n: number }>(
            "select count(*) as n from oauth_clients",
          )!.n;
          if (count >= maxClients) {
            db.run(
              `delete from oauth_clients where id in (
                 select id from oauth_clients
                 where id not in (select client_id from oauth_grants)
                 order by made_at limit ?)`,
              count - maxClients + 1,
            );
            if (
              db.get<{ n: number }>("select count(*) as n from oauth_clients")!
                .n >= maxClients
            ) {
              return yield* oauthError(
                503,
                "temporarily_unavailable",
                `This server keeps ${maxClients} clients, and every one is in use. End clients nobody uses in Settings, then try again.`,
              );
            }
          }
          const id = `oc_${randomBytes(16).toString("hex")}`;
          const now = Date.now();
          db.run(
            `insert into oauth_clients (id, name, redirect_uris, made_at) values (?, ?, ?, ?)`,
            id,
            name ?? null,
            JSON.stringify(uris),
            now,
          );
          return {
            client_id: id,
            client_id_issued_at: Math.floor(now / 1000),
            ...(name === undefined ? {} : { client_name: name }),
            redirect_uris: uris,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            // A public client: this server gives no secret, and PKCE stands in for one.
            token_endpoint_auth_method: "none",
          };
        });

      /** A registered client, by its id. */
      const registered = (id: string): Client | undefined => {
        const row = db.get<{ name: string | null; redirect_uris: string }>(
          "select name, redirect_uris from oauth_clients where id = ?",
          id,
        );
        return row === undefined
          ? undefined
          : {
              id,
              name: row.name ?? undefined,
              redirectUris: JSON.parse(row.redirect_uris) as string[],
              documentHost: undefined,
            };
      };

      /** A client known by the document at its id: fetched, checked, and kept a while. */
      const byDocument = (id: string) =>
        Effect.gen(function* () {
          const kept = documents.get(id);
          if (kept !== undefined && kept.until > Date.now()) return kept.client;
          const url = new URL(id);
          const fetched = yield* Effect.tryPromise({
            try: () => fetchClientMetadata(url, settings.clientMetadataStandIn),
            catch: (error) =>
              error instanceof FetchFailed
                ? error.message
                : `The client's document at ${id} could not be fetched.`,
          });
          const document = fetched.document;
          const wrong = (why: string) =>
            Effect.fail(`The client's document at ${id} ${why}.`);
          if (
            typeof document !== "object" ||
            document === null ||
            Array.isArray(document)
          )
            return yield* wrong("is not a JSON object");
          const doc = document as Record<string, unknown>;
          if (doc["client_id"] !== id)
            return yield* wrong("names another client_id than its own address");
          const uris = doc["redirect_uris"];
          if (
            !Array.isArray(uris) ||
            uris.length === 0 ||
            uris.length > 20 ||
            uris.some((uri) => redirectProblem(uri) !== undefined)
          ) {
            return yield* wrong(
              "has no redirect_uris, or one this server cannot send a person back to",
            );
          }
          if (doc["client_secret"] !== undefined)
            return yield* wrong(
              "has a client_secret, which a document never has",
            );
          // A public client: one whose document says it may authenticate with nothing.
          const method = doc["token_endpoint_auth_method"];
          const methods = doc["token_endpoint_auth_methods_supported"];
          const publicClient = Array.isArray(methods)
            ? methods.includes("none")
            : method === undefined || method === "none";
          if (!publicClient) {
            return yield* wrong(
              'does not let the client authenticate with nothing ("none"), and this server gives no keys',
            );
          }
          const client: Client = {
            id,
            name: cleanName(doc["client_name"]),
            redirectUris: uris as string[],
            documentHost: url.host,
          };
          if (fetched.keepMs > 0) {
            documents.set(id, { client, until: Date.now() + fetched.keepMs });
            while (documents.size > 200)
              documents.delete(documents.keys().next().value!);
          }
          return client;
        });

      /** The client by its id, or the sentence that says why there is none. */
      const clientFor = (id: string): Effect.Effect<Client, string> => {
        if (/^oc_[0-9a-f]{32}$/.test(id)) {
          const client = registered(id);
          return client === undefined
            ? Effect.fail(
                "This client is not registered here, or was forgotten (one nobody approves is forgotten after a day). Remove it from the program you use and add it again.",
              )
            : Effect.succeed(client);
        }
        if (id.startsWith("https://")) {
          const problem = clientIdProblem(id);
          return problem === undefined
            ? byDocument(id)
            : Effect.fail(`The client's id ${id.slice(0, 200)} ${problem}.`);
        }
        return Effect.fail(
          "This client_id is not one this server knows: it is neither registered here nor the https address of a client's document.",
        );
      };

      const refusedAsk = (message: string) => {
        const id = secret();
        hold(asks, id, {
          kind: "refused",
          message,
          until: Date.now() + askLifeMs,
        });
        return `${issuer}/approve/${id}`;
      };

      const authorize = (query: URLSearchParams, address: string) =>
        Effect.gen(function* () {
          // Over the limit, nothing is held for the page: a flood must not push out the
          // questions people are still reading.
          const limited = tooMany("authorize", address, "requests to connect");
          if (limited !== undefined) return yield* limited;
          for (const name of [
            "client_id",
            "redirect_uri",
            "response_type",
            "code_challenge",
            "code_challenge_method",
            "state",
            "resource",
          ]) {
            if (query.getAll(name).length > 1)
              return refusedAsk(
                `The client sent ${name} more than once, so its request is not taken. Try connecting again.`,
              );
          }
          const clientId = query.get("client_id");
          if (clientId === null || clientId === "")
            return refusedAsk(
              "The client sent no client_id, so this server cannot tell who is asking.",
            );
          const found = yield* Effect.result(clientFor(clientId));
          if (found._tag === "Failure") return refusedAsk(found.failure);
          const client = found.success;
          const redirectUri = query.get("redirect_uri");
          const called = client.name ?? "The client";
          if (redirectUri === null || redirectUri === "")
            return refusedAsk(
              `${called} sent no redirect_uri, so this server does not know where to send you back.`,
            );
          if (
            redirectProblem(redirectUri) !== undefined ||
            !client.redirectUris.some((uri) =>
              redirectMatches(uri, redirectUri),
            )
          ) {
            return refusedAsk(
              `${called} asked to send you back to ${redirectUri.slice(0, 200)}, which is not an address it ${client.documentHost === undefined ? "registered" : "lists in its document"}. You are not sent there.`,
            );
          }
          // From here, the client's own way back is trusted: a refusal goes to it.
          const state = query.get("state") ?? undefined;
          const back = (error: string, description: string) =>
            withParams(redirectUri, {
              error,
              error_description: description,
              state:
                state !== undefined && state.length <= 2000 ? state : undefined,
              iss: issuer,
            });
          if (query.get("response_type") !== "code")
            return back(
              "unsupported_response_type",
              "This server gives codes only: response_type must be code.",
            );
          const challenge = query.get("code_challenge");
          if (
            query.get("code_challenge_method") !== "S256" ||
            challenge === null
          ) {
            return back(
              "invalid_request",
              "PKCE is required: send code_challenge, with code_challenge_method S256.",
            );
          }
          if (!/^[A-Za-z0-9_-]{43}$/.test(challenge))
            return back(
              "invalid_request",
              "code_challenge must be the base64url SHA-256 of the verifier: 43 characters.",
            );
          if (state !== undefined && state.length > 2000)
            return back(
              "invalid_request",
              "state is longer than 2000 characters.",
            );
          const asked = query.get("resource");
          if (asked !== null && !isOurResource(settings, asked))
            return back(
              "invalid_target",
              `This server gives tokens for ${resource} only, not for ${asked.slice(0, 200)}.`,
            );
          const id = secret();
          hold(asks, id, {
            kind: "ask",
            client,
            redirectUri,
            codeChallenge: challenge,
            state,
            until: Date.now() + askLifeMs,
          });
          return `${issuer}/approve/${id}`;
        });

      const ask = (id: string) => {
        const held = asks.get(id);
        if (held === undefined || held.until < Date.now()) return undefined;
        if (held.kind === "refused") return { refused: held.message };
        return {
          ...view(held.client.name, held.client.documentHost, held.redirectUri),
          expiresAt: held.until,
        };
      };

      const answer = (id: string, member: Member, approve: boolean) =>
        Effect.gen(function* () {
          const held = asks.get(id);
          if (
            held === undefined ||
            held.kind !== "ask" ||
            held.until < Date.now()
          ) {
            return yield* notFound(askEnded);
          }
          asks.delete(id);
          if (!approve) {
            return {
              url: withParams(held.redirectUri, {
                error: "access_denied",
                error_description: `${member.name} did not approve it.`,
                state: held.state,
                iss: issuer,
              }),
            };
          }
          const code = secret();
          hold(codes, sha256(code), {
            member: member.id,
            client: held.client,
            redirectUri: held.redirectUri,
            codeChallenge: held.codeChallenge,
            // A minute (`mcpCodeSeconds`), once.
            until: Date.now() + settings.mcpCodeSeconds * 1000,
            used: false,
          });
          return {
            url: withParams(held.redirectUri, {
              code,
              state: held.state,
              iss: issuer,
            }),
          };
        });

      /** Ends a grant and closes what it holds open. */
      const endGrant = (grantId: string) =>
        Effect.gen(function* () {
          db.run(
            "update oauth_grants set ended_at = ? where id = ? and ended_at is null",
            Date.now(),
            grantId,
          );
          yield* access.endSession(tokenSession(grantId));
        });

      /** A new access token and refresh token for a grant, which then holds 90 days more. */
      const issue = (grantId: string) => {
        const now = Date.now();
        const accessToken = accessPrefix + secret();
        const refreshToken = refreshPrefix + secret();
        db.run(
          `insert into oauth_tokens (hash, grant_id, kind, expires_at) values (?, ?, 'access', ?), (?, ?, 'refresh', ?)`,
          hashOf(accessToken),
          grantId,
          now + settings.mcpAccessSeconds * 1000,
          hashOf(refreshToken),
          grantId,
          now + refreshLifeMs,
        );
        db.run(
          "update oauth_grants set expires_at = ? where id = ?",
          now + refreshLifeMs,
          grantId,
        );
        return {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: settings.mcpAccessSeconds,
          refresh_token: refreshToken,
        };
      };

      const grantHolds = (grantId: string, memberId: string) =>
        !access.revoking(memberId) &&
        access.tokenHolds(grantId, memberId) &&
        members.byId(memberId) !== undefined;

      const invalidGrant = (description: string) =>
        oauthError(400, "invalid_grant", description);

      const exchange = (form: URLSearchParams, clientId: string) =>
        Effect.gen(function* () {
          const code = form.get("code") ?? "";
          const held = codes.get(sha256(code));
          if (held === undefined || held.until < Date.now()) {
            return yield* invalidGrant(
              "This code is not one this server gave, or its minute is up. Connect again.",
            );
          }
          if (held.used) {
            // Turned in twice: whoever has it, the tokens it gave are not safe.
            if (held.grantId !== undefined) yield* endGrant(held.grantId);
            return yield* invalidGrant(
              "This code was turned in already, so what it gave has ended. Connect again.",
            );
          }
          held.used = true;
          if (held.client.id !== clientId)
            return yield* invalidGrant(
              "This code was given to another client.",
            );
          const redirectUri = form.get("redirect_uri");
          if (redirectUri !== null && redirectUri !== held.redirectUri)
            return yield* invalidGrant(
              "redirect_uri is not the one the code was asked for with.",
            );
          const verifier = form.get("code_verifier") ?? "";
          if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
            return yield* oauthError(
              400,
              "invalid_request",
              "Send code_verifier, the PKCE verifier: 43 to 128 letters, digits and -._~.",
            );
          if (sha256(verifier) !== held.codeChallenge)
            return yield* invalidGrant(
              "code_verifier does not match the code_challenge the code was asked for with.",
            );
          const member = members.byId(held.member);
          if (member === undefined || access.revoking(member.id))
            return yield* invalidGrant(
              "The person who approved this is no longer in the workspace.",
            );
          forget();
          const now = Date.now();
          const grantId = `og_${randomBytes(16).toString("hex")}`;
          db.run(
            `insert into oauth_grants (id, member, client_id, client_name, document_host, redirect_uri, made_at, expires_at)
             values (?, ?, ?, ?, ?, ?, ?, ?)`,
            grantId,
            member.id,
            held.client.id,
            held.client.name ?? "",
            held.client.documentHost ?? null,
            held.redirectUri,
            now,
            now + refreshLifeMs,
          );
          held.grantId = grantId;
          return issue(grantId);
        });

      const refresh = (form: URLSearchParams, clientId: string) =>
        Effect.gen(function* () {
          const token = form.get("refresh_token") ?? "";
          const row = token.startsWith(refreshPrefix)
            ? db.get<{
                grant_id: string;
                expires_at: number;
                used_at: number | null;
                member: string;
                client_id: string;
              }>(
                `select t.grant_id, t.expires_at, t.used_at, g.member, g.client_id
                 from oauth_tokens t join oauth_grants g on g.id = t.grant_id
                 where t.hash = ? and t.kind = 'refresh'`,
                hashOf(token),
              )
            : undefined;
          if (row === undefined)
            return yield* invalidGrant(
              "This refresh token is not one this server gave. Connect again.",
            );
          if (row.client_id !== clientId)
            return yield* invalidGrant(
              "This refresh token was given to another client.",
            );
          if (!grantHolds(row.grant_id, row.member))
            return yield* invalidGrant(grantEnded);
          const now = Date.now();
          if (row.expires_at <= now) return yield* invalidGrant(grantEnded);
          if (row.used_at === null) {
            db.run(
              "update oauth_tokens set used_at = ? where hash = ? and used_at is null",
              now,
              hashOf(token),
            );
          } else if (
            now - row.used_at >
            settings.mcpRefreshGraceSeconds * 1000
          ) {
            // Turned in before, and not a moment ago: someone else has a copy, so the grant ends.
            yield* endGrant(row.grant_id);
            return yield* invalidGrant(
              "This refresh token was turned in before, so its approval has ended to be safe. Connect the client again and approve it.",
            );
          }
          // Turned in again within the grace (`mcpRefreshGraceSeconds`): a client whose answer
          // was lost on the way, or two of its processes asking at once. It is given a pair too.
          return issue(row.grant_id);
        });

      const token = (
        form: URLSearchParams,
        address: string,
        authorization: string | undefined,
      ) =>
        Effect.gen(function* () {
          const limited = tooMany("token", address, "token requests");
          if (limited !== undefined) return yield* limited;
          for (const name of new Set(form.keys())) {
            if (form.getAll(name).length > 1)
              return yield* oauthError(
                400,
                "invalid_request",
                `${name} was sent more than once.`,
              );
          }
          if (
            (authorization !== undefined && /^basic /i.test(authorization)) ||
            (form.get("client_secret") ?? "") !== ""
          ) {
            return yield* oauthError(
              401,
              "invalid_client",
              "This server gives clients no secret: send client_id alone (token_endpoint_auth_method none), with PKCE.",
            );
          }
          const clientId = form.get("client_id") ?? "";
          const known = /^oc_[0-9a-f]{32}$/.test(clientId)
            ? registered(clientId) !== undefined
            : clientId.startsWith("https://") &&
              clientIdProblem(clientId) === undefined;
          if (!known) {
            return yield* oauthError(
              401,
              "invalid_client",
              clientId === ""
                ? "Send client_id: the id this server or the client's document gave."
                : "This client is not registered here, or was forgotten. Remove it from the program you use and add it again.",
            );
          }
          const asked = form.get("resource");
          if (asked !== null && !isOurResource(settings, asked)) {
            return yield* oauthError(
              400,
              "invalid_target",
              `This server gives tokens for ${resource} only, not for ${asked.slice(0, 200)}.`,
            );
          }
          const grantType = form.get("grant_type");
          if (grantType === "authorization_code")
            return yield* exchange(form, clientId);
          if (grantType === "refresh_token")
            return yield* refresh(form, clientId);
          return yield* oauthError(
            400,
            "unsupported_grant_type",
            "This server takes grant_type authorization_code or refresh_token.",
          );
        });

      const revoke = (form: URLSearchParams, address: string) =>
        Effect.gen(function* () {
          const limited = tooMany("token", address, "token requests");
          if (limited !== undefined) return yield* limited;
          const token = form.get("token") ?? "";
          if (
            !token.startsWith(accessPrefix) &&
            !token.startsWith(refreshPrefix)
          )
            return;
          const row = db.get<{ grant_id: string; client_id: string }>(
            `select t.grant_id, g.client_id from oauth_tokens t
             join oauth_grants g on g.id = t.grant_id where t.hash = ?`,
            hashOf(token),
          );
          const clientId = form.get("client_id");
          if (
            row === undefined ||
            (clientId !== null && clientId !== row.client_id)
          )
            return;
          yield* endGrant(row.grant_id);
        });

      const grants = (viewer: Member) =>
        db
          .all<{
            id: string;
            member: string;
            member_name: string;
            client_name: string;
            document_host: string | null;
            redirect_uri: string;
            made_at: number;
            last_used_at: number | null;
          }>(
            `select g.id, g.member, u.name as member_name, g.client_name, g.document_host,
               g.redirect_uri, g.made_at, g.last_used_at
             from oauth_grants g join "user" u on u.id = g.member
             where g.ended_at is null and g.expires_at > ? and u.role in ('owner', 'member')
               ${viewer.role === "owner" ? "" : "and g.member = ?"}
             order by g.made_at desc, g.id`,
            Date.now(),
            ...(viewer.role === "owner" ? [] : [viewer.id]),
          )
          .map((row): GrantView => ({
            id: row.id,
            ...view(
              row.client_name === "" ? undefined : row.client_name,
              row.document_host ?? undefined,
              row.redirect_uri,
            ),
            member: { id: row.member, name: row.member_name },
            approvedAt: row.made_at,
            lastUsedAt: row.last_used_at,
          }));

      const end = (viewer: Member, id: string) =>
        Effect.gen(function* () {
          // Another member's is not one this member can see: the same answer as none.
          if (!grants(viewer).some((grant) => grant.id === id))
            return yield* notFound("There is no such client.");
          yield* endGrant(id);
        });

      // Questions and codes past their time are dropped now and then, not only when looked up.
      const sweep = yield* Effect.acquireRelease(
        Effect.sync(() =>
          setInterval(() => {
            const now = Date.now();
            for (const [id, held] of asks)
              if (held.until < now) asks.delete(id);
            for (const [hash, held] of codes)
              if (held.until < now) codes.delete(hash);
            for (const [id, held] of documents)
              if (held.until < now) documents.delete(id);
          }, 60_000),
        ),
        (timer) => Effect.sync(() => clearInterval(timer)),
      );
      sweep.unref();

      return OAuth.of({
        register,
        authorize,
        ask,
        answer,
        token,
        revoke,
        grants,
        end,
      });
    }),
  );
}
