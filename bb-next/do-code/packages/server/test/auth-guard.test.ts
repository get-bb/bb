import { AsyncLocalStorage } from "node:async_hooks"
import { DatabaseSync } from "node:sqlite"
import { betterAuth } from "better-auth"
import { describe, expect, it } from "vitest"
import {
  AUTH_STORES,
  authStores,
  NO_SHARED_SCHEMA_CHECK,
  seedAuthStores,
} from "../src/auth-guard.ts"

// On Workers a promise one request starts and another waits for is never settled when the first
// request goes away. Better Auth keeps two such promises; these hold that neither is waited for.

describe("Better Auth's stores", () => {
  it("are there before Better Auth asks for them, and are not made twice", () => {
    seedAuthStores()
    const first = { ...authStores() }
    for (const store of AUTH_STORES) expect(first[store]).toBeInstanceOf(AsyncLocalStorage)
    seedAuthStores()
    expect(authStores()).toEqual(first)
  })

  it("are all of the stores this version of Better Auth waits for", async () => {
    seedAuthStores()
    const seeded = { ...authStores() }
    // A call goes through each of them. One the library made for itself would be one it had
    // waited for, which is what must not happen: add its name to the list.
    const auth = betterAuth({
      secret: "a secret that is long enough for this test",
      baseURL: "http://localhost",
    })
    expect(await auth.api.getSession({ headers: new Headers() })).toBeNull()
    const stores = Object.keys(authStores()).filter((name) => name.endsWith("AsyncStorage"))
    expect(stores.sort()).toEqual([...AUTH_STORES].sort())
    for (const store of AUTH_STORES) expect(authStores()[store]).toBe(seeded[store])
  })
})

describe("Better Auth's comparison of the tables", () => {
  const options = {
    secret: "a secret that is long enough for this test",
    baseURL: "http://localhost",
    emailAndPassword: { enabled: true },
  }

  it("is one promise that every call on an instance waits for, left as it comes", async () => {
    const auth = betterAuth({ ...options, database: new DatabaseSync(":memory:") as never })
    const check = (await auth.$context).checkSchema
    // This is the promise that is never finished on Workers. If this fails, Better Auth no
    // longer keeps one, and the constant may no longer be needed.
    expect(check).toBeTypeOf("function")
    const first = check!()
    expect(check!()).toBe(first)
    // Its tables were never made, so the comparison rejects (Better Auth 1.7.28 on): left
    // unhandled, that would fail the run.
    await Promise.resolve(first).catch(() => {})
  })

  it("is not made at all as the server sets Better Auth up", async () => {
    const auth = betterAuth({
      ...options,
      database: new DatabaseSync(":memory:") as never,
      advanced: NO_SHARED_SCHEMA_CHECK,
    })
    expect((await auth.$context).checkSchema).toBeUndefined()
  })
})
