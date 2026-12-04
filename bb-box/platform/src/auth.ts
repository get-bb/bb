/**
 * Better Auth, inside one Effect service. It answers sign-up, sign-in and sign-out under
 * `/shell/auth`, keeps sessions in platform.sqlite through a connection of its own, and sets the
 * session cookie (HttpOnly, SameSite=Lax, Secure when the public address is https).
 *
 * The routes in http/auth.ts hand it a request they build themselves from the path they matched;
 * it never sees the URL the browser sent. Who may make an account is decided inside its user
 * creation (gate.ts).
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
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
  forgetSetupToken,
  hasOwner,
  makeSetupToken,
  newId,
  Refusal,
  type Role,
} from "./gate.ts";
import { Settings, shellOrigins } from "./settings.ts";

export const authBasePath = "/shell/auth";
/** The header the platform puts the socket's address in, for Better Auth's rate limiter. */
export const clientIpHeader = "x-bb-client-ip";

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
                try {
                  const role = admit(
                    connection,
                    settings.dataDir,
                    id,
                    ctx?.headers?.get("bb-setup"),
                    ctx?.headers?.get("bb-invitation"),
                  );
                  return { data: { ...user, id, role } };
                } catch (error) {
                  if (error instanceof Refusal) {
                    throw new APIError("FORBIDDEN", { message: error.message });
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
      });
    }),
  );
}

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
