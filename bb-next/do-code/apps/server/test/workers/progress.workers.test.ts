import { env, runInDurableObject, SELF } from "cloudflare:test"
import {
  readSse,
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadSummary,
} from "@do-code/protocol"
import { beforeAll, describe, expect, it } from "vitest"

const bindings = env as unknown as { DB: D1Database; THREAD: DurableObjectNamespace }

const call = (method: string, path: string, body?: unknown) =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      "x-test-user": "sawyer",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

/** How much of a reply a page is shown: the text of the thread's last message, when a model's. */
const replyLength = (state: ThreadState) => {
  const last = state.messages.at(-1)
  if (last?.role !== "assistant") return 0
  return last.parts.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0)
}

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

// A Durable Object is billed for the rows it writes and for the time it has a timer pending. A
// reply saved as it grows was five rows or so for every second of it, and a timer for all of it.
describe("a reply that is being written", () => {
  it("is shown as it grows and stored once, when it is whole", async () => {
    const made = await call("POST", "/api/v1/threads", { text: "hi" })
    expect(made.status).toBeLessThan(300)
    const thread = (await made.json()) as ThreadSummary
    const events = async function* () {
      const response = await call("GET", `/api/v1/threads/${thread.id}/events`)
      let state: ThreadState | undefined
      for await (const event of readSse<ThreadEvent>(response.body!)) {
        state = reduceThread(state, event)
        if (state !== undefined) yield state
      }
    }
    for await (const state of events()) if (settled(state)) break

    // What the object's storage holds of the reply in progress (pi-durable's `pi.live`): the
    // commit its last stored change was made in.
    const stub = bindings.THREAD.get(bindings.THREAD.idFromName(thread.id))
    const stored = () =>
      runInDurableObject(
        stub,
        (_instance, state) =>
          state.storage.sql
            .exec<{ seq: number | null }>(
              // A document's kind is kept as JSON: in quotes.
              `SELECT MAX(r.seq) AS seq FROM document_revisions r
               JOIN documents d ON d.id = r.document_id WHERE d.kind = '"pi.live"'`,
            )
            .one().seq ?? 0,
      )

    // Long enough for the echo model to be several seconds at writing it back (and under the
    // 200,000 characters a message may be).
    const text = "one two three four five six seven eight nine ten ".repeat(1_000)
    const sent = await call("POST", `/api/v1/threads/${thread.id}/messages`, {
      text,
      requestId: crypto.randomUUID(),
    })
    expect(sent.status).toBeLessThan(300)

    const seen: { at: number; length: number; seq: number }[] = []
    let whole = 0
    for await (const state of events()) {
      if (settled(state) && replyLength(state) > 0) {
        whole = replyLength(state)
        break
      }
      const length = replyLength(state)
      const last = seen.at(-1)
      if (!state.busy || length === 0 || length === last?.length) continue
      seen.push({ at: Date.now(), length, seq: await stored() })
    }

    // It grew under the page's eyes for a good while: longer than anything was ever held back.
    // Its last second is left out, where a look into the storage can find the reply ended.
    const end = seen.at(-1)!
    const during = seen.filter((one) => one.at < end.at - 1_000)
    const first = during[0]!
    const last = during.at(-1)!
    expect(during.length).toBeGreaterThan(2)
    expect(last.at - first.at).toBeGreaterThan(2_500)
    expect(last.length).toBeGreaterThan(first.length)
    // And none of that was stored while it did.
    expect(during.map((one) => one.seq)).toEqual(during.map(() => first.seq))
    // The whole reply is, once it is over.
    expect(whole).toBeGreaterThanOrEqual(end.length)
    expect(first.seq).toBeGreaterThan(0)
    expect(await stored()).toBeGreaterThan(first.seq)
  })
})
