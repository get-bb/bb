import { betterAuth, type BetterAuthOptions } from "better-auth"
import { getMigrations } from "better-auth/db/migration"
import { migrateAppDatabase, readMeta, writeMeta } from "./app/schema.ts"
import { isInvited } from "./app/teams.ts"
import { backfillGithubPictures, followGithub } from "./app/pictures.ts"
import type { Platform, SessionUser } from "./platform.ts"
import { NO_SHARED_SCHEMA_CHECK, seedAuthStores } from "./auth-guard.ts"

/**
 * Names the auth tables this build expects. Bump it when the Better Auth version or its plugins
 * change, so the next start runs Better Auth's migrations again.
 */
const AUTH_SCHEMA = "better-auth-1.7:email-password,social"
const AUTH_SCHEMA_KEY = "auth_schema"

/**
 * Where Better Auth's own routes live: `/api/account/sign-in/email`, `/api/account/get-session`
 * and the rest. Not `/api/auth`, its default: an older protocol had routes of its own there, and
 * the account's routes stayed where they were.
 */
export const ACCOUNT_PATH = "/api/account"

function authOptions(platform: Platform) {
  const { config } = platform
  if (config.authSecret === undefined) {
    throw new Error("DOCODE_AUTH_SECRET is not set. Generate one with: openssl rand -base64 32")
  }
  return {
    appName: "Do Code",
    baseURL: config.baseUrl,
    basePath: ACCOUNT_PATH,
    secret: config.authSecret,
    // A D1 binding on Cloudflare, a node:sqlite database on Node; both are SQLite dialects.
    database: platform.authDatabase as never,
    // No call waits on another's: see the constant.
    advanced: NO_SHARED_SCHEMA_CHECK,
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    // A GitHub account is added to someone's sign-in by them, signed in, from Settings > Account
    // (`link-social`): having just signed in to GitHub is the proof, so its address need not be
    // theirs here. Signing in with a GitHub account nobody linked is still not matched to an
    // account by its address alone: addresses here are not verified, so Better Auth refuses.
    account: { accountLinking: { enabled: true, allowDifferentEmails: true } },
    socialProviders: {
      ...(config.googleClientId && config.googleClientSecret
        ? { google: { clientId: config.googleClientId, clientSecret: config.googleClientSecret } }
        : {}),
      ...(config.githubClientId && config.githubClientSecret
        ? { github: { clientId: config.githubClientId, clientSecret: config.githubClientSecret } }
        : {}),
    },
    // A GitHub account's picture is its person's unless they chose another (app/pictures.ts):
    // when one is linked, signed in with (it may have changed at GitHub) or unlinked.
    databaseHooks: {
      account: {
        create: { after: async (row) => githubChanged(platform, row) },
        update: { after: async (row) => githubChanged(platform, row) },
        delete: { after: async (row) => githubChanged(platform, row) },
      },
    },
    user: {
      validateUserInfo: async ({
        user,
        source,
      }: {
        user: Record<string, unknown>
        source: {
          action: string
          oauth?: { providerId: string; profile?: Record<string, unknown> }
        }
      }) => {
        if (source.action !== "create-user" || config.signup === "open") return
        const email = typeof user.email === "string" ? user.email.toLowerCase() : ""
        if (config.allowedEmails.includes(email)) return
        // The first account on a fresh deployment is its owner and needs no invitation.
        const existing = await platform.db.get<{ id: string }>("SELECT id FROM user LIMIT 1")
        if (existing === undefined) return
        // Someone a team has asked to join is invited, by the address or the GitHub account
        // the team named.
        const githubId =
          source.oauth?.providerId === "github" ? source.oauth.profile?.id : undefined
        if (
          await isInvited(platform.db, {
            email,
            githubId: githubId === undefined ? undefined : String(githubId),
          })
        ) {
          return
        }
        return {
          error: "signup_not_allowed",
          errorDescription: "Sign-up is by invitation on this deployment.",
        }
      },
    },
  } satisfies BetterAuthOptions
}

/** After a sign-in account was added, updated or removed: its person's picture, if GitHub's. */
async function githubChanged(
  platform: Platform,
  row: { id?: string; userId?: string; providerId?: string },
): Promise<void> {
  let { userId, providerId } = row
  // An update may carry only what changed.
  if ((userId === undefined || providerId === undefined) && row.id !== undefined) {
    const found = await platform.db.get<{ userId: string; providerId: string }>(
      "SELECT userId, providerId FROM account WHERE id = ?",
      row.id,
    )
    userId ??= found?.userId
    providerId ??= found?.providerId
  }
  if (providerId !== "github" || userId === undefined) return
  // A picture is not worth failing a sign-in for.
  await followGithub(platform.db, userId).catch((error: unknown) => platform.onReport?.(error))
}

/** Marks that people who linked GitHub before it brought its picture were given theirs. */
const PICTURES_BACKFILLED_KEY = "github_pictures_backfilled"

type Auth = ReturnType<typeof betterAuth<ReturnType<typeof authOptions>>>

/** How many times the auth tables are tried when another request is making them too. */
const AUTH_MIGRATION_TRIES = 3

/**
 * Bring Better Auth's tables up to date. Several requests may be doing this at once, each on its
 * own, and one then fails on a table another has just made. What is left to do is worked out
 * again from the tables as they are.
 */
async function migrateAuthTables(platform: Platform, options: ReturnType<typeof authOptions>) {
  for (let tries = 1; ; tries++) {
    if ((await readMeta(platform.db, AUTH_SCHEMA_KEY)) === AUTH_SCHEMA) return
    try {
      const { runMigrations } = await getMigrations(options)
      await runMigrations()
      await writeMeta(platform.db, AUTH_SCHEMA_KEY, AUTH_SCHEMA)
      return
    } catch (error) {
      if (tries >= AUTH_MIGRATION_TRIES) throw error
    }
  }
}

// Before any call of Better Auth: see the function.
seedAuthStores()

const built = new WeakMap<Platform, Auth>()
/** Platforms whose tables were brought up to date here: a finished fact, never a promise. */
const migrated = new WeakSet<Platform>()

/**
 * The auth instance, with the app and auth tables migrated.
 *
 * On Workers what a request starts belongs to that request: when it ends early, as when a
 * browser reloads a page, nothing it was waiting for arrives, and a promise it left behind
 * never settles. Every later request in that isolate that waits on it waits for good. So no
 * promise is kept here, only what is finished: a request that finds no instance builds its own.
 *
 * Where the platform says requests share nothing (`authPerRequest`, Cloudflare), no instance
 * is kept either, and each call gets one of its own. A Better Auth instance keeps promises
 * inside itself for its later calls to wait on, and its database layer does too; on the first
 * real deployment a request that was cancelled in the middle of a query left every later
 * check of who is signed in unanswered, before any query of its own. Building one is cheap
 * next to the query it is built for, and the tables are checked once per isolate.
 */
export async function getAuth(platform: Platform): Promise<Auth> {
  const known = built.get(platform)
  if (known !== undefined) return known
  const options = authOptions(platform)
  if (!migrated.has(platform)) {
    await migrateAppDatabase(platform.db)
    // Migrate before building the instance, which checks for its tables as it starts.
    await migrateAuthTables(platform, options)
    if ((await readMeta(platform.db, PICTURES_BACKFILLED_KEY)) === undefined) {
      await backfillGithubPictures(platform.db)
      await writeMeta(platform.db, PICTURES_BACKFILLED_KEY, "1")
    }
    migrated.add(platform)
  }
  const auth = betterAuth(options)
  // It finishes setting itself up after it is returned, which is the same kind of promise.
  await auth.$context
  if (platform.authPerRequest === true) return auth
  if (!built.has(platform)) built.set(platform, auth)
  return built.get(platform)!
}

/** The signed-in user of a request, or undefined. */
export async function getUser(
  platform: Platform,
  request: Request,
): Promise<SessionUser | undefined> {
  if (platform.authenticate !== undefined) {
    await migrateAppDatabase(platform.db)
    return platform.authenticate(request)
  }
  const auth = await getAuth(platform)
  const session = await auth.api.getSession({ headers: request.headers })
  return session?.user
}

/** Sign-in options this deployment offers, for the login page. */
export function authMethods(platform: Platform) {
  const { config } = platform
  return {
    google: Boolean(config.googleClientId && config.googleClientSecret),
    github: Boolean(config.githubClientId && config.githubClientSecret),
    signup: config.signup,
  }
}
