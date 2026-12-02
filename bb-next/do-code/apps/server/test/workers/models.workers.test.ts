import { env, SELF } from "cloudflare:test"
import { beforeAll, describe, expect, it } from "vitest"

const bindings = env as unknown as { DB: D1Database }
const ADDED = "anthropic/claude-new-1"

const call = (user: string, method: string, path: string, body?: unknown) =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      "x-test-user": user,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

type Option = { id: string; name: string; contextWindow?: number; source?: string }

beforeAll(async () => {
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  for (const id of ["sawyer", "maya"]) {
    await bindings.DB.prepare("INSERT OR IGNORE INTO user (id, name, email) VALUES (?, ?, ?)")
      .bind(id, id, `${id}@example.com`)
      .run()
  }
})

/**
 * The settings of this Worker add a model to Anthropic's list for one person (wrangler.jsonc).
 * The gateway and each person's holder are isolates of their own here, as on Cloudflare.
 */
describe("a model the deployment's settings add, in the Workers runtime", () => {
  it("is offered to the person it is for once they are signed in to its provider, and to nobody else", async () => {
    for (const user of ["sawyer", "maya"]) {
      const set = await call(user, "PUT", "/api/v1/model-access/sign-ins/key", {
        scope: "personal",
        provider: "anthropic",
        key: `sk-ant-api-${user}`,
      })
      expect(set.status).toBe(200)
    }
    const offered = async (user: string) =>
      ((await (await call(user, "GET", "/api/v1/models")).json()) as { models: Option[] }).models

    const mine = await offered("sawyer")
    expect(mine.find((option) => option.id === ADDED)).toMatchObject({
      name: "claude-new-1",
      contextWindow: 1_000_000,
      source: "personal",
    })
    const theirs = await offered("maya")
    expect(theirs.some((option) => option.id === "anthropic/claude-sonnet-5-5")).toBe(true)
    expect(theirs.some((option) => option.id === ADDED)).toBe(false)
    expect(mine.length).toBe(theirs.length + 1)
  })
})
