import { env, SELF } from "cloudflare:test"
import { exportToken } from "@do-code/runtime/cloudflare"
import { beforeAll, describe, expect, it } from "vitest"

const bindings = env as unknown as { DB: D1Database; DOCODE_AUTH_SECRET: string }

const call = (method: string, path: string, body?: unknown) =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      "x-test-user": "sawyer",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const door = async (path: string, token?: string) =>
  SELF.fetch(`http://docode.test/api/export/v1/${path}`, {
    headers: {
      authorization: `Bearer ${token ?? (await exportToken(bindings.DOCODE_AUTH_SECRET))}`,
    },
  })

type Schema = { objects: { type: string; name: string }[]; alarm?: number | null }
type Rows = { columns: string[]; rows: unknown[][]; next: number | null }

beforeAll(async () => {
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS account (accountId TEXT, providerId TEXT, userId TEXT)",
  )
  await bindings.DB.prepare("INSERT OR IGNORE INTO user (id, name, email) VALUES (?, ?, ?)")
    .bind("sawyer", "Sawyer", "sawyer@example.com")
    .run()
})

describe("the export door", () => {
  it("is not there without the deployment's secret, and never writes", async () => {
    expect((await SELF.fetch("http://docode.test/api/export/v1/app/schema")).status).toBe(404)
    expect((await door("app/schema", "not-the-token")).status).toBe(404)
    const post = await SELF.fetch("http://docode.test/api/export/v1/app/schema", {
      method: "POST",
      headers: { authorization: `Bearer ${await exportToken(bindings.DOCODE_AUTH_SECRET)}` },
    })
    expect(post.status).toBe(404)
  })

  it("reads out the app's database, and a thread's own with its rows", async () => {
    const made = await call("POST", "/api/v1/threads", { text: "Something to export" })
    expect(made.status).toBeLessThan(300)
    const thread = (await made.json()) as { id: string; workspaceId: string }

    const app = (await (await door("app/schema")).json()) as Schema
    const tables = app.objects
      .filter((object) => object.type === "table")
      .map((object) => object.name)
    expect(tables).toContain("docode_threads")
    expect(tables).toContain("user")
    const listed = (await (await door("app/rows?table=docode_threads")).json()) as Rows
    const id = listed.columns.indexOf("id") + 1
    expect(listed.rows.map((row) => row[id])).toContain(thread.id)

    const own = (await (await door(`threads/${thread.id}/schema`)).json()) as Schema
    expect(own.objects.length).toBeGreaterThan(0)
    const table = own.objects.find((object) => object.type === "table")!.name
    const rows = (await (await door(`threads/${thread.id}/rows?table=${table}`)).json()) as Rows
    expect(Array.isArray(rows.rows)).toBe(true)

    const workspace = (await (
      await door(`workspaces/${encodeURIComponent(thread.workspaceId)}/schema`)
    ).json()) as Schema
    expect(workspace.objects.length).toBeGreaterThan(0)
    // A thread nobody made has nothing, and asking does not make it.
    const none = (await (await door("threads/thr_never_made/schema")).json()) as Schema
    expect(none).toEqual({ objects: [], counts: {}, alarm: null })
  })
})
