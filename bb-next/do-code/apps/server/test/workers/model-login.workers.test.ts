import { SELF, env, runInDurableObject } from "cloudflare:test"
import { expect, it } from "vitest"
import { DurableObjectSqliteDatabase } from "@do-code/runtime/cloudflare"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite"
import type { DocumentId, StorageWrite } from "@earendil-works/pi-durable"
import type { Step } from "@do-code/builtin-plugins/model-access/contract.ts"
it("recovers a large old workspace before Anthropic sign-in and repeated account reads", async () => {
  const db = (env as unknown as { DB: D1Database }).DB
  await db.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await db.exec("CREATE TABLE IF NOT EXISTS account (accountId TEXT, providerId TEXT, userId TEXT)")
  await db.exec(
    "INSERT OR REPLACE INTO user (id,name,email,emailVerified) VALUES ('memory','Memory','memory@example.com',1)",
  )
  const namespace = (env as unknown as { WORKSPACE: DurableObjectNamespace }).WORKSPACE
  const workspace = namespace.get(namespace.idFromName("personal:memory"))
  const outboxId = await runInDurableObject(workspace, async (_instance, state) => {
    const storage = await SqliteStorage.open(new DurableObjectSqliteDatabase(state.storage))
    try {
      const id = await storage.mintId<DocumentId>()
      const payload = "x".repeat(32_768)
      const batches: StorageWrite[][] = [
        [
          {
            type: "document.create",
            record: { id, kind: "installed.outbox", scope: { kind: "session" } },
            content: { kind: "base", version: 1, value: { items: [] } },
          },
        ],
      ]
      for (let n = 0; n < 1200; n++)
        batches.push([
          {
            type: "document.change",
            id,
            content: { kind: "delta", version: 1, ops: [["r", { items: [{ n, payload }] }]] },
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
      return id
    } finally {
      await storage.close(context)
    }
  })
  const headers = { "x-test-user": "memory", "content-type": "application/json" }
  const start = await SELF.fetch("http://docode.test/api/v1/model-access/sign-ins/start", {
    method: "POST",
    headers,
    body: JSON.stringify({ scope: "personal", provider: "anthropic", kind: "subscription" }),
  })
  const body = (await start.json()) as { step: Step }
  expect(start.status, JSON.stringify(body)).toBe(200)
  expect(body.step.prompt?.type).toBe("manual_code")
  const recovered = await runInDurableObject(workspace, (_instance, state) =>
    state.storage.sql
      .exec("SELECT kind, content FROM document_revisions WHERE document_id = ?", outboxId)
      .toArray(),
  )
  expect(recovered).toEqual([{ kind: "base", content: JSON.stringify({ items: [] }) }])
  for (let n = 0; n < 100; n++) {
    const r = await SELF.fetch("http://docode.test/api/v1/model-access/sign-ins?scope=personal", {
      headers,
    })
    expect(r.status, await r.text()).toBe(200)
  }
  await SELF.fetch("http://docode.test/api/v1/model-access/sign-ins/cancel", {
    method: "POST",
    headers,
    body: JSON.stringify({ scope: "personal", provider: "anthropic" }),
  })
}, 60000)
