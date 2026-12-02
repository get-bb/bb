/**
 * Better Auth, inside one Effect service. It answers sign-up, sign-in and sign-out under
 * `/shell/auth`, keeps sessions in platform.sqlite, and sets the session cookie (HttpOnly,
 * SameSite=Lax). Its tables are made at start by its own migration planner.
 *
 * Better Auth knows nothing of workspaces or roles: routes.ts gates sign-up before it reaches
 * Better Auth and records the membership after (members.ts).
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Db } from "./db.ts";
import { Settings } from "./settings.ts";

export const authBasePath = "/shell/auth";

export interface SignedIn {
  readonly userId: string;
  readonly sessionId: string;
}

export interface AuthShape {
  /** Better Auth's own request handler. */
  readonly handler: (request: Request) => Promise<Response>;
  /** The session these request headers carry (the cookie), if it is still valid. */
  readonly session: (headers: Headers) => Effect.Effect<SignedIn | undefined>;
  /** Ends every session this user has. */
  readonly endSessions: (userId: string) => Effect.Effect<void>;
  /** Deletes the user, their sessions and their password. */
  readonly deleteUser: (userId: string) => Effect.Effect<void>;
}

export class Auth extends Context.Service<Auth, AuthShape>()("bb-next/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const db = yield* Db;
      const options = {
        appName: "bb next",
        basePath: authBasePath,
        // The platform answers on whatever address it is reached by (localhost, a tailnet name, a
        // tunnel). Which origins may act is decided by the platform's own origin check
        // (routes.ts), which runs before every request that reaches Better Auth.
        baseURL: { allowedHosts: ["*"], protocol: "auto" },
        secret: readOrMakeSecret(join(settings.dataDir, "auth-secret")),
        database: db.connection,
        emailAndPassword: { enabled: true, autoSignIn: true },
        advanced: {
          cookiePrefix: "bb-next",
          defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
        },
        telemetry: { enabled: false },
      } satisfies BetterAuthOptions;

      const migrations = yield* Effect.promise(() => getMigrations(options));
      yield* Effect.promise(() => migrations.runMigrations());
      Db.migrate(db);

      const auth = betterAuth(options);
      const internal = () =>
        Effect.promise(() => auth.$context).pipe(Effect.map((c) => c.internalAdapter));

      return Auth.of({
        handler: auth.handler,
        session: (headers) =>
          Effect.promise(() => auth.api.getSession({ headers })).pipe(
            Effect.map((result) =>
              result === null
                ? undefined
                : { userId: result.user.id, sessionId: result.session.id },
            ),
          ),
        endSessions: (userId) =>
          Effect.flatMap(internal(), (adapter) =>
            Effect.promise(() => adapter.deleteUserSessions(userId)),
          ),
        deleteUser: (userId) =>
          Effect.flatMap(internal(), (adapter) => Effect.promise(() => adapter.deleteUser(userId))),
      });
    }),
  );
}

/** The secret Better Auth signs cookies with: made on first start, kept in the data directory. */
const readOrMakeSecret = (file: string): string => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    const secret = randomBytes(32).toString("hex");
    writeFileSync(file, secret, { mode: 0o600, flag: "wx" });
    return secret;
  }
};
