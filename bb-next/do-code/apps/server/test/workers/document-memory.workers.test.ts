import { SELF, env, runInDurableObject } from "cloudflare:test"
import { expect, it } from "vitest"
import { DurableObjectSqliteDatabase } from "@do-code/runtime/cloudflare"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite"
import type { DocumentId, StorageWrite } from "@earendil-works/pi-durable"

const MiB = 1024 * 1024
const namespace = () => (env as unknown as { WORKSPACE: DurableObjectNamespace }).WORKSPACE

async function person(id: string) {
  const db = (env as unknown as { DB: D1Database }).DB
  await db.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await db.exec(
    `INSERT OR REPLACE INTO user (id,name,email,emailVerified) VALUES ('${id}','${id}','${id}@example.com',1)`,
  )
  return { "x-test-user": id, "content-type": "application/json" }
}

/** Let go of the workspace actor in memory, as an isolate being replaced does. */
const unload = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (instance) => (instance as unknown as { unload(): void }).unload())

/** A document's stored changes after its newest base, and all its rows, in characters. */
const stored = (stub: DurableObjectStub, kind: string) =>
  runInDurableObject(stub, (_instance, state) => {
    const [row] = state.storage.sql
      .exec<{ deltas: number; chars: number | null; rows: number }>(
        `SELECT
           SUM(CASE WHEN r.seq > b.seq THEN 1 ELSE 0 END) AS deltas,
           SUM(CASE WHEN r.seq > b.seq THEN length(r.content) ELSE 0 END) AS chars,
           COUNT(*) AS rows
         FROM document_revisions r JOIN documents d ON d.id = r.document_id
         JOIN (SELECT document_id, MAX(seq) AS seq FROM document_revisions
               WHERE kind = 'base' GROUP BY document_id) b ON b.document_id = d.id
         WHERE d.kind = ? AND d.retired_at IS NULL`,
        JSON.stringify(kind),
      )
      .toArray()
    return { deltas: row?.deltas ?? 0, chars: row?.chars ?? 0, rows: row?.rows ?? 0 }
  })

it("checkpoints a workspace whose old outbox has a few large deltas, across cold reloads", async () => {
  const headers = await person("hugedeltas")
  const workspace = namespace().get(namespace().idFromName("personal:hugedeltas"))
  // Fewer changes than a checkpoint interval, but 3 MiB of them, read again on every read.
  await runInDurableObject(workspace, async (_instance, state) => {
    const storage = await SqliteStorage.open(new DurableObjectSqliteDatabase(state.storage))
    try {
      const id = await storage.mintId<DocumentId>()
      const big = "x".repeat(MiB / 2)
      const batches: StorageWrite[][] = [
        [
          {
            type: "document.create",
            record: { id, kind: "installed.outbox", scope: { kind: "session" } },
            content: { kind: "base", version: 1, value: { items: [] } },
          },
        ],
      ]
      for (let n = 0; n < 6; n++)
        batches.push([
          {
            type: "document.change",
            id,
            content: { kind: "delta", version: 1, ops: [["r", { items: [{ n, big }] }]] },
          },
        ])
      batches.push([
        {
          type: "document.change",
          id,
          content: { kind: "delta", version: 1, ops: [["r", { items: [] }]] },
        },
      ])
      expect((await storage.commit(batches, () => {}, context)).stored).toBe(batches.length)
    } finally {
      await storage.close(context)
    }
  })
  for (let round = 0; round < 3; round++) {
    for (let n = 0; n < 20; n++) {
      const r = await SELF.fetch("http://docode.test/api/v1/model-access/sign-ins?scope=personal", {
        headers,
      })
      expect(r.status, await r.text()).toBe(200)
    }
    expect(await stored(workspace, "installed.outbox")).toMatchObject({ deltas: 0, rows: 1 })
    await unload(workspace)
  }
}, 120_000)

it("keeps a workspace document that is rewritten whole bounded by size across many writes and reloads", async () => {
  await person("rewrites")
  const workspace = namespace().get(namespace().idFromName("personal:rewrites"))
  const kind = "test.rewritten"
  const url = `http://actor/docs/${encodeURIComponent(kind)}`
  const init = (extra: RequestInit = {}): RequestInit => ({
    ...extra,
    headers: { "x-docode-actor-name": "personal:rewrites", "content-type": "application/json" },
  })
  const payload = "p".repeat(2048)
  let value: { items: { n: number; payload: string }[] } = { items: [] }
  for (let n = 0; n < 240; n++) {
    const read = (await (await workspace.fetch(url, init())).json()) as { rev: number }
    value = { items: [...value.items, { n, payload }].slice(-100) }
    const written = await workspace.fetch(
      url,
      init({ method: "PUT", body: JSON.stringify({ expected: read.rev, value }) }),
    )
    expect(written.status, await written.text()).toBe(200)
    if (n % 80 === 79) await unload(workspace)
  }
  const size = await stored(workspace, kind)
  // Each write replaces the whole document: replay reads a few copies of it, never 63.
  expect(size.chars).toBeLessThanOrEqual(4 * JSON.stringify(value).length + 64 * 1024)
  expect(size.rows).toBeLessThan(64)
  // The revision tracker stays bounded too.
  expect((await stored(workspace, "docode.revisions")).deltas).toBeLessThan(64)
  await unload(workspace)
  const after = (await (await workspace.fetch(url, init())).json()) as {
    value: typeof value
    rev: number
  }
  expect(after.rev).toBe(240)
  expect(after.value).toEqual(value)
}, 120_000)
