import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test"
import type { ThreadFlight } from "@do-code/plugin"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const bindings = env as unknown as { DB: D1Database; THREAD: DurableObjectNamespace }
const STALLED = "This run stopped making progress. Send a message to continue."

const call = (method: string, path: string, body?: unknown) =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      "x-test-user": "sawyer",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const state = async (threadId: string) =>
  (await (await call("GET", `/api/v1/threads/${threadId}/state`)).json()) as ThreadState
const send = (threadId: string, text: string) =>
  call("POST", `/api/v1/threads/${threadId}/messages`, { text, requestId: crypto.randomUUID() })
const reached = (threadId: string, there: (state: ThreadState) => boolean) =>
  expect.poll(async () => there(await state(threadId)), { timeout: 20_000, interval: 50 }).toBe(true)

/** A thread whose run is on a tool call that never ends. */
async function hung(): Promise<string> {
  const response = await call("POST", "/api/v1/threads", { text: "/tool hang {}" })
  expect(response.status).toBeLessThan(300)
  const thread = (await response.json()) as ThreadSummary
  await reached(thread.id, (found) =>
    JSON.stringify(found.messages.at(-1)?.parts ?? []).includes('"status":"running"'),
  )
  return thread.id
}

async function answers(threadId: string, text: string): Promise<void> {
  expect((await send(threadId, text)).status).toBeLessThan(300)
  await reached(threadId, (found) => {
    const last = found.messages.at(-1)
    return !found.busy && last?.role === "assistant" && last.status === "done"
  })
  expect(JSON.stringify((await state(threadId)).messages.at(-1)?.parts)).toContain(text)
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

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a run that hangs, in a thread's object", () => {
  it("is ended by Stop although its tool call never answers, and the next message runs", async () => {
    const threadId = await hung()
    // The stop waits its ten seconds for the call, then the object lets go of its actor.
    const stopped = await call("POST", `/api/v1/threads/${threadId}/stop`, {})
    expect(stopped.status).toBeLessThan(300)
    await reached(threadId, (found) => !found.busy && found.status !== "working")
    const found = await state(threadId)
    expect(found.messages.findLast((message) => message.role === "assistant")?.status).toBe(
      "aborted",
    )
    await answers(threadId, "hello again")
  }, 60_000)

  it("is taken up once when nothing of it is running, then ended in words, and the next message runs", async () => {
    const threadId = await hung()
    const stub = bindings.THREAD.get(bindings.THREAD.idFromName(threadId))
    // The run's tool call becomes a task nothing can run, and the actor is let go of as an
    // isolate that is replaced lets go of it: the run is live and has nothing running.
    await runInDurableObject(stub, (instance, objectState) => {
      objectState.storage.sql.exec(
        `UPDATE tasks SET kind = 'gone', record = json_set(record, '$.kind', 'gone')
         WHERE id = (SELECT MAX(id) FROM tasks WHERE status != 'terminal')`,
      )
      ;(instance as unknown as { unload(): void }).unload()
    })
    const lines: string[] = []
    const log = console.log
    vi.spyOn(console, "log").mockImplementation((...said: unknown[]) => {
      if (String(said[0]).startsWith("[thread] stalled")) lines.push(String(said[0]))
      else log(...said)
    })
    // The clock moves twenty seconds at a time, and the object's alarm goes off at each.
    const real = Date.now.bind(Date)
    let offset = 0
    vi.spyOn(Date, "now").mockImplementation(() => real() + offset)
    const pass = async (ms: number) => {
      for (let gone = 0; gone < ms; gone += 20_000) {
        offset += 20_000
        await runDurableObjectAlarm(stub)
      }
    }
    await runDurableObjectAlarm(stub)
    await pass(80_000)
    expect(lines).toEqual([])
    expect((await state(threadId)).busy).toBe(true)
    await pass(40_000)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("taken up again")
    expect(lines[0]).toContain("gone blocked(missing_task)")
    await pass(60_000)
    expect(lines).toHaveLength(1)
    await pass(60_000)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain("ended")
    await reached(threadId, (found) => !found.busy && found.status !== "working")
    expect((await state(threadId)).messages.at(-1)).toMatchObject({
      role: "assistant",
      status: "error",
      error: STALLED,
    })
    await answers(threadId, "hello again")
  }, 60_000)
})

describe("a model reply that fails, in a thread's object", () => {
  const FALLBACK = "Anthropic performed an unsupported mid-output model fallback"
  const flight = async (threadId: string) =>
    (await (await call("GET", `/api/v1/threads/${threadId}/flight`)).json()) as ThreadFlight

  for (const [name, text] of [
    ["at once", `/fail ${FALLBACK}`],
    ["after a round of tool calls, with some of it written", `/tool quick {}\n/then-fail ${FALLBACK}`],
  ] as const) {
    it(`leaves the thread at rest with the error, and nothing unfinished: ${name}`, async () => {
      const response = await call("POST", "/api/v1/threads", { text })
      expect(response.status).toBeLessThan(300)
      const thread = (await response.json()) as ThreadSummary
      await reached(thread.id, (found) => found.messages.at(-1)?.error === FALLBACK)
      await reached(thread.id, (found) => !found.busy)
      const found = await state(thread.id)
      expect(found.status).toBe("error")
      const rest = await flight(thread.id)
      console.log(`flight after a failed reply (${name}): ${JSON.stringify({ ...rest, recent: rest.recent.slice(0, 6) })}`)
      expect(rest).toMatchObject({ live: false, running: false, tasks: [], submissions: [], stall: null })
      // And it stays so when the object's alarm goes off, with nobody looking.
      const stub = bindings.THREAD.get(bindings.THREAD.idFromName(thread.id))
      await runDurableObjectAlarm(stub)
      expect(await flight(thread.id)).toMatchObject({ live: false, tasks: [], submissions: [] })
      await answers(thread.id, "hello again")
    }, 60_000)
  }
})
