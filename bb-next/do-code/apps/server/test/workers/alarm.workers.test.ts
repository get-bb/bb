import { env, runInDurableObject, SELF } from "cloudflare:test"
import {
  readSse,
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadSummary,
} from "@do-code/protocol"
import { beforeAll, describe, expect, it } from "vitest"
import { storages } from "./worker.ts"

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

async function follow(threadId: string, done: (state: ThreadState) => boolean): Promise<void> {
  const response = await call("GET", `/api/v1/threads/${threadId}/events`)
  let state: ThreadState | undefined
  for await (const event of readSse<ThreadEvent>(response.body!)) {
    state = reduceThread(state, event)
    if (state !== undefined && done(state)) return
  }
  throw new Error("The stream ended before the thread got there")
}

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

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

describe("a thread's wake-up, in the object's own storage", () => {
  it("is there before a message's send has answered, once the run is stored", async () => {
    const response = await call("POST", "/api/v1/threads", { text: "hi" })
    expect(response.status).toBeLessThan(300)
    const thread = (await response.json()) as ThreadSummary
    await follow(thread.id, settled)
    const stub = bindings.THREAD.get(bindings.THREAD.idFromName(thread.id))
    const alarm = () => runInDurableObject(stub, (_instance, state) => state.storage.getAlarm())
    // At rest the thread has no wake-up near: none, or the far one at which it settles.
    await expect
      .poll(
        async () => {
          const at = await alarm()
          return at === null || at > Date.now() + 60_000
        },
        { timeout: 20_000, interval: 100 },
      )
      .toBe(true)
    // The directory hears that the thread is working after the run is stored and before the
    // send answers. What the object's storage holds at that moment is all that an isolate
    // replaced then would leave behind: the wake-up has to be in it.
    const statement = Object.getPrototypeOf(bindings.DB.prepare("SELECT 1")) as {
      bind(this: D1PreparedStatement, ...values: unknown[]): D1PreparedStatement
    }
    const bind = statement.bind
    const seen: Array<Promise<number | null>> = []
    statement.bind = function (...values) {
      // Read from inside the object, as it is: its own storage, at this moment.
      if (values.includes("working") && values.includes(thread.id)) {
        seen.push(storages.get(thread.id)!.getAlarm())
      }
      return bind.apply(this, values)
    }
    try {
      const sent = await call("POST", `/api/v1/threads/${thread.id}/messages`, {
        text: "again",
        requestId: crypto.randomUUID(),
      })
      expect(sent.status).toBeLessThan(300)
    } finally {
      statement.bind = bind
    }
    expect(seen.length).toBeGreaterThan(0)
    const at = await seen[0]!
    expect(at).not.toBeNull()
    expect(at!).toBeLessThanOrEqual(Date.now() + 20_000)
    await follow(thread.id, settled)
  })
})
