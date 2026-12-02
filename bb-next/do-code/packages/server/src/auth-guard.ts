import { AsyncLocalStorage } from "node:async_hooks"

/** Where Better Auth keeps what every copy of it in a process shares. */
const SHARED = Symbol.for("better-auth:global")

/** The stores Better Auth keeps there. It makes each the first time something asks for it. */
export const AUTH_STORES = [
  "requestStateAsyncStorage",
  "endpointContextAsyncStorage",
  "adapterAsyncStorage",
] as const

type Shared = { version?: string; epoch: number; context: Record<string, unknown> }

/**
 * Make Better Auth's stores before it asks for them.
 *
 * Left to itself it makes each on the first call that needs one, and to make one it waits for
 * `import("node:async_hooks")`: a promise it keeps for as long as the process lives, and waits
 * on in every call until the store is there. On Workers a promise is settled by the request
 * that was running when it was started. If that request goes away first, as when a browser
 * reloads a page, the promise is never settled, the store is never made, and every later check
 * of who is signed in waits in that isolate for good.
 *
 * Made here, from an import that nothing waits for, the stores are found already there and
 * that promise is never asked.
 */
export function seedAuthStores(): void {
  const holder = globalThis as unknown as Record<symbol, Shared | undefined>
  const shared = (holder[SHARED] ??= { epoch: 1, context: {} })
  for (const store of AUTH_STORES) shared.context[store] ??= new AsyncLocalStorage()
}

/**
 * Better Auth is not to compare the tables with what it expects.
 *
 * It otherwise does when an instance is first used, once, and every call on that instance waits
 * for that one comparison: a promise kept on the instance. On Workers it is never finished if
 * the request it was started in goes away first, which a page does to its requests each time
 * it is reloaded, and every later call then waits for good: on the first real deployment a
 * reload of a thread right after its first answer left `/api/auth/session` unanswered and the
 * app on its splash screen. The tables are brought up to date before an instance is made
 * (`migrateAuthTables`), so there is nothing for the comparison to find.
 */
export const NO_SHARED_SCHEMA_CHECK = { database: { validateSchema: false } } as const

/** The stores as they are now, by name: for the test that says none is left to be waited for. */
export function authStores(): Record<string, unknown> {
  const holder = globalThis as unknown as Record<symbol, Shared | undefined>
  return holder[SHARED]?.context ?? {}
}
