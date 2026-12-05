/**
 * Better Auth, inside one Effect service. It answers sign-up, sign-in and sign-out under
 * `/shell/auth`, keeps sessions in platform.sqlite through a connection of its own, and sets the
 * session cookie (HttpOnly, SameSite=Lax, Secure when the public address is https).
 *
 * The routes in http/auth.ts hand it a request they build themselves from the path they matched;
 * it never sees the URL the browser sent. Who may make an account is decided inside its user
 * creation (gate.ts).
 *
 * With a GitHub OAuth app set (settings.ts), a person may also sign in with GitHub (README.md,
 * "Signing in with GitHub", has the whole trip). Who they are is their GitHub user id, the
 * `accountId` of an `account` row with `providerId` "github"; never their email, which is not
 * verified here: an account is never joined to a GitHub account because the emails match.
 * Another provider would be one more entry in `socialProviders`, its name in the routes of
 * http/auth.ts, and its button.
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import {
  addOAuthServerContext,
  APIError,
  createAuthMiddleware,
  getOAuthState,
} from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Db, open, schema } from "./db.ts";
import { CannotStart } from "./errors.ts";
import { privateFiles } from "./files.ts";
import {
  admit,
  claimOf,
  type Claim,
  forgetSetupToken,
  hasOwner,
  makeSetupToken,
  newId,
  Refusal,
  type Role,
} from "./gate.ts";
import { refusals } from "./refusals.ts";
import { Settings, shellOrigins } from "./settings.ts";

export const authBasePath = "/shell/auth";
/** The header the platform puts the socket's address in, for Better Auth's rate limiter. */
export const clientIpHeader = "x-bb-client-ip";

/** Where GitHub sends a person back to: the callback address its OAuth app must have. */
export const githubCallback = (publicUrl: string) =>
  `${publicUrl}${authBasePath}/callback/github`;

/** The ways a person can sign in to their account. */
export interface WaysIn {
  readonly password: boolean;
  /** Their GitHub account, by its login when it was given, if one is connected. */
  readonly github: { readonly login: string | null } | null;
}

export interface SignedIn {
  readonly userId: string;
  readonly sessionId: string;
  readonly role: Role | undefined;
}

export interface AuthShape {
  /** Better Auth's own request handler. */
  readonly handler: (request: Request) => Promise<Response>;
  /** The session this cookie carries, if valid, and any refreshed cookie to send back. */
  readonly session: (cookie: string | undefined) => Effect.Effect<{
    readonly signedIn: SignedIn | undefined;
    readonly setCookies: string[];
  }>;
  /** Ends every session this user has. */
  readonly endSessions: (userId: string) => Effect.Effect<void>;
  /** Deletes the user, their sessions and their password. */
  readonly deleteUser: (userId: string) => Effect.Effect<void>;
  /** The address that makes the owner's account, while there is no owner. */
  readonly setupLink: string | undefined;
  /** Runs `listener` after each account is made; the function it returns stops it. */
  readonly onCreated: (listener: () => void) => () => void;
  readonly waysIn: (userId: string) => WaysIn;
  /**
   * Disconnects this user's GitHub account, unless it is their only way in: false then, or when
   * none is connected.
   */
  readonly disconnectGitHub: (userId: string) => boolean;
}

export class Auth extends Context.Service<Auth, AuthShape>()("bb-box/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const created = new Set<() => void>();
      const settings = yield* Settings;
      const db = yield* Db;
      const connection = yield* Effect.acquireRelease(
        Effect.sync(() => open(db.file)),
        (c) => Effect.sync(() => c.close()),
      );
      const options = {
        appName: "bb box",
        baseURL: settings.publicUrl,
        basePath: authBasePath,
        trustedOrigins: shellOrigins(settings),
        secret: readOrMakeSecret(join(settings.dataDir, "auth-secret")),
        database: connection,
        emailAndPassword: { enabled: true, autoSignIn: true },
        ...(settings.github === undefined
          ? {}
          : {
              socialProviders: {
                github: {
                  clientId: settings.github.clientId,
                  clientSecret: settings.github.clientSecret,
                  getUserInfo: githubUser,
                  // The login, to show in Settings which GitHub account is connected.
                  getAccountFields: (_tokens, user) => ({
                    login: (user as { login?: unknown }).login,
                  }),
                },
              },
            }),
        account: {
          additionalFields: {
            login: { type: "string", required: false },
          },
          // GitHub's tokens are not used after sign-in; kept by Better Auth, so kept encrypted.
          encryptOAuthTokens: true,
          accountLinking: {
            // Connected only by a signed-in person, in Settings: never because emails match.
            enabled: true,
            disableImplicitLinking: true,
            // The account here is the signed-in person's whatever the emails, and GitHub may be
            // connected whatever email it gives.
            allowDifferentEmails: true,
            trustedProviders: ["github"],
          },
        },
        // A return from GitHub that cannot even be read (a state nobody started) is sent to the
        // shell, which shows a sentence (http/auth.ts rewrites the address to `?github=<code>`).
        onAPIError: { errorURL: `${settings.publicUrl}/` },
        hooks: {
          // The setup token or invitation a sign-in through GitHub starts with rides in its
          // state, which Better Auth keeps in platform.sqlite, by its hash: the browser carries
          // only the state's random name, and cannot change what it names.
          before: createAuthMiddleware(async (ctx) => {
            if (ctx.path !== "/sign-in/social") return;
            await addOAuthServerContext({
              ...claimOf(
                ctx.headers?.get("bb-setup"),
                ctx.headers?.get("bb-invitation"),
              ),
            });
          }),
        },
        user: {
          additionalFields: {
            role: { type: "string", required: false, input: false },
          },
        },
        rateLimit: {
          enabled: true,
          storage: "memory",
          window: 60,
          max: 100,
          customRules: {
            // Sign-in is limited per address and email by the platform (http/auth.ts).
            "/sign-in/email": false,
            "/sign-up/email": { window: 60, max: 10 },
            // Starting a sign-in through GitHub is limited per address by the platform
            // (http/auth.ts), not by Better Auth's three in ten seconds.
            "/sign-in/social": false,
          },
        },
        advanced: {
          cookiePrefix: "bb-box",
          useSecureCookies: settings.publicUrl.startsWith("https:"),
          defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
          ipAddress: { ipAddressHeaders: [clientIpHeader] },
        },
        databaseHooks: {
          user: {
            create: {
              before: async (user, ctx) => {
                const id = newId("mem");
                // Through GitHub: what its sign-in started with, from its state. Otherwise the
                // sign-up's own headers.
                const github = await stateOfGitHub();
                const claim =
                  github === undefined
                    ? claimOf(
                        ctx?.headers?.get("bb-setup"),
                        ctx?.headers?.get("bb-invitation"),
                      )
                    : github;
                try {
                  const role = admit(
                    connection,
                    settings.dataDir,
                    id,
                    claim,
                    () => {
                      if (github !== undefined && !user.emailVerified)
                        throw new Refusal(
                          refusals.no_verified_email,
                          "no_verified_email",
                        );
                    },
                  );
                  return { data: { ...user, id, role } };
                } catch (error) {
                  if (error instanceof Refusal) {
                    throw new APIError("FORBIDDEN", {
                      message: error.message,
                      code: error.code,
                    });
                  }
                  throw error;
                }
              },
              after: async (user) => {
                if ((user as { role?: string }).role === "owner")
                  forgetSetupToken(settings.dataDir);
                for (const listener of created) {
                  try {
                    listener();
                  } catch (error) {
                    console.error("A new account was not passed on:", error);
                  }
                }
              },
            },
          },
        },
        telemetry: { enabled: false },
      } satisfies BetterAuthOptions;

      const migrations = yield* Effect.promise(() => getMigrations(options));
      yield* Effect.promise(() => migrations.runMigrations());
      db.exec(schema);
      db.run(
        "insert into workspace (id, created_at) select ?, ? where not exists (select 1 from workspace)",
        newId("ws"),
        Date.now(),
      );
      privateFiles(db.file, `${db.file}-wal`, `${db.file}-shm`);

      let setupLink: string | undefined;
      if (hasOwner(connection)) forgetSetupToken(settings.dataDir);
      else
        setupLink = `${settings.publicUrl}/setup/${makeSetupToken(settings.dataDir)}`;

      const auth = betterAuth(options);
      const internal = Effect.promise(() => auth.$context).pipe(
        Effect.map((c) => c.internalAdapter),
      );

      return Auth.of({
        handler: auth.handler,
        session: (cookie) =>
          cookie === undefined
            ? Effect.succeed({ signedIn: undefined, setCookies: [] })
            : Effect.promise(() =>
                auth.api.getSession({
                  headers: new Headers({ cookie }),
                  returnHeaders: true,
                }),
              ).pipe(
                Effect.map(({ headers, response }) => ({
                  setCookies: headers.getSetCookie(),
                  signedIn:
                    response === null
                      ? undefined
                      : {
                          userId: response.user.id,
                          sessionId: response.session.id,
                          role: roleOf(response.user),
                        },
                })),
              ),
        endSessions: (userId) =>
          Effect.flatMap(internal, (adapter) =>
            Effect.promise(() => adapter.deleteUserSessions(userId)),
          ),
        deleteUser: (userId) =>
          Effect.flatMap(internal, (adapter) =>
            Effect.promise(() => adapter.deleteUser(userId)),
          ),
        setupLink,
        onCreated: (listener) => {
          created.add(listener);
          return () => void created.delete(listener);
        },
        waysIn: (userId) => {
          const rows = connection
            .prepare(
              `select providerId, login from account where userId = ? and providerId in ('credential', 'github')`,
            )
            .all(userId) as Array<{ providerId: string; login: string | null }>;
          const github = rows.find((row) => row.providerId === "github");
          return {
            password: rows.some((row) => row.providerId === "credential"),
            github: github === undefined ? null : { login: github.login },
          };
        },
        disconnectGitHub: (userId) =>
          Number(
            connection
              .prepare(
                `delete from account where userId = ? and providerId = 'github'
                   and exists (select 1 from account where userId = ? and providerId <> 'github')`,
              )
              .run(userId, userId).changes,
          ) > 0,
      });
    }),
  );
}

/**
 * The claim of the sign-in through GitHub this request finishes, from its state; undefined for
 * any other request. Only what the platform put there (`addOAuthServerContext`) is read, never
 * what a browser could have sent along (`additionalData`).
 */
const stateOfGitHub = async (): Promise<Claim | undefined> => {
  let state: Awaited<ReturnType<typeof getOAuthState>>;
  try {
    state = await getOAuthState();
  } catch {
    return undefined;
  }
  if (state === null || state === undefined) return undefined;
  const server = state.serverContext ?? {};
  const text = (value: unknown) =>
    typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
      ? value
      : undefined;
  return {
    setup: text(server["setup"]),
    invitation: text(server["invitation"]),
  };
};

/**
 * Who a GitHub access token is: GitHub's user id (the account's key), their name, and their
 * email, the primary one if it is verified, else another verified one. With no verified email it
 * is GitHub's no-reply address, marked unverified: such a person can still sign in to an account
 * they have and connect GitHub to one, but no account is made for them (gate.ts, `ready`).
 */
const githubUser = async (tokens: { accessToken?: string | undefined }) => {
  const get = async (path: string) => {
    const response = await fetch(`https://api.github.com${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${tokens.accessToken}`,
        "user-agent": "bb-box",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok ? ((await response.json()) as unknown) : undefined;
  };
  const profile = (await get("/user").catch(() => undefined)) as
    | { id?: unknown; login?: unknown; name?: unknown }
    | undefined;
  if (
    typeof profile !== "object" ||
    profile === null ||
    typeof profile.id !== "number" ||
    typeof profile.login !== "string"
  )
    return null;
  const listed = await get("/user/emails").catch(() => undefined);
  const verified = (Array.isArray(listed) ? listed : []).filter(
    (entry): entry is { email: string; primary?: boolean } =>
      typeof entry === "object" &&
      entry !== null &&
      entry.verified === true &&
      typeof entry.email === "string",
  );
  const email = (verified.find((entry) => entry.primary) ?? verified[0])?.email;
  return {
    user: {
      name:
        typeof profile.name === "string" && profile.name.trim() !== ""
          ? profile.name.trim()
          : profile.login,
      email: email ?? `${profile.id}+${profile.login}@users.noreply.github.com`,
      emailVerified: email !== undefined,
      login: profile.login,
    },
    // GitHub's user id, `data.id`, is the account's key (Better Auth's GitHub `accountSubject`).
    data: profile as never,
  };
};

const roleOf = (user: object): Role | undefined => {
  const role = (user as { role?: unknown }).role;
  return role === "owner" || role === "member" ? role : undefined;
};

/** The secret Better Auth signs cookies with: made on first start, kept in the data directory. */
const readOrMakeSecret = (file: string): string => {
  let secret: string;
  try {
    secret = readFileSync(file, "utf8").trim();
  } catch {
    secret = randomBytes(32).toString("hex");
    writeFileSync(file, secret, { mode: 0o600, flag: "wx" });
  }
  privateFiles(file);
  if (secret.length < 64) {
    throw new CannotStart(
      `${file} holds no usable secret (it is shorter than 64 characters). Delete it to make a new one; everyone will have to sign in again.`,
    );
  }
  return secret;
};
