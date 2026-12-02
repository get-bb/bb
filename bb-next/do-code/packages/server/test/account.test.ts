import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { getAuth } from "../src/auth.ts"
import { createNodeDeployment, type NodeDeployment } from "../src/platform.node.ts"

const ORIGIN = "http://docode.test"

let deployment: NodeDeployment

beforeAll(() => {
  const dataDir = mkdtempSync(join(tmpdir(), "docode-account-"))
  // No stand-in sign-in here: accounts are Better Auth's own, as on a real deployment.
  deployment = createNodeDeployment({
    dataDir,
    env: { DOCODE_BASE_URL: ORIGIN, DOCODE_DATA_DIR: dataDir, DOCODE_SIGNUP: "open" },
    plugins: [],
    onReport: (error) => console.error("[account test]", error),
  })
})
afterAll(async () => {
  await deployment.close()
})

const post = (path: string, body: unknown, cookie?: string) =>
  deployment.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        ...(cookie === undefined ? {} : { cookie }),
      },
      body: JSON.stringify(body),
    }),
  )

describe("accounts", () => {
  it("are made and signed in under /api/account, and the session opens the API", async () => {
    const account = { name: "Sawyer", email: "sawyer@example.com", password: "a long password" }
    const made = await post("/api/account/sign-up/email", account)
    expect(made.status).toBe(200)

    const signedIn = await post("/api/account/sign-in/email", account)
    expect(signedIn.status).toBe(200)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((one) => one.split(";")[0])
      .join("; ")
    expect(cookie).not.toBe("")

    const session = await deployment.fetch(
      new Request(`${ORIGIN}/api/account/get-session`, { headers: { cookie } }),
    )
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { email: account.email } })

    const list = () => new Request(`${ORIGIN}/api/v1/threads`, { headers: { cookie } })
    expect((await deployment.fetch(list())).status).toBe(200)
    expect((await deployment.fetch(new Request(`${ORIGIN}/api/v1/threads`))).status).toBe(401)
  })

  it("are checked by a Better Auth that keeps no comparison of the tables for calls to wait on", async () => {
    // On Workers that one kept promise left every later check of who is signed in unanswered
    // once the request that started it had gone away: see `auth-guard.ts`.
    const auth = await getAuth(deployment.platform)
    expect((await auth.$context).checkSchema).toBeUndefined()
  })

  it("are checked by an instance of each call's own where requests share nothing, as on Workers", async () => {
    // There a request cancelled in the middle of a query left a kept instance unable to answer
    // any later request. Kept, as on Node, the instance is one and the same.
    expect(await getAuth(deployment.platform)).toBe(await getAuth(deployment.platform))
    const apart = { ...deployment.platform, authPerRequest: true }
    const first = await getAuth(apart)
    expect(await getAuth(apart)).not.toBe(first)
    expect(first).not.toBe(await getAuth(deployment.platform))
    expect(await first.api.getSession({ headers: new Headers() })).toBeNull()
  })

  it("leaves /api/auth to the protocol front: here nothing answers under it", async () => {
    const account = { name: "Maya", email: "maya@example.com", password: "a long password" }
    for (const path of ["/api/auth/sign-up/email", "/api/auth/sign-in/email"]) {
      const response = await post(path, account)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ code: "not_found" })
    }
    for (const path of ["/api/auth/session", "/api/auth/get-session"]) {
      const response = await deployment.fetch(new Request(`${ORIGIN}${path}`))
      expect(response.status).toBe(404)
    }
  })
})
