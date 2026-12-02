// What a thread holds while a model writes, when the request is made off its actor: no timer of
// the thread's, of its plugins' or of pi-durable's. On Cloudflare a pending timer keeps a Durable
// Object from hibernating, and so billed, for as long as it is set.
//
// The request's making is run in an async context of its own, so what it sets is told apart from
// what the thread sets. The runtime's own timers (the Node runtime's alarms and its sweeper) are
// a Durable Object's alarms and nothing on Cloudflare, and are left out, as are timers that were
// unreferenced: pi-durable sets those only where timers can be, and none on Workers.
import { AsyncLocalStorage } from "node:async_hooks"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, describe, expect, it } from "vitest"
import { CLAIM_WAIT_WAKE_MS } from "../src/model-offload.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

const consumer = new AsyncLocalStorage<true>()
const pending = new Map<unknown, { stack: string; consumer: boolean; interval: boolean }>()
const real = {
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
  clearTimeout: globalThis.clearTimeout,
  clearInterval: globalThis.clearInterval,
}

/** Note every timer set, and forget it when it fires or is cleared. */
function watchTimers() {
  const note = (handle: unknown, interval: boolean) =>
    pending.set(handle, {
      stack: new Error().stack ?? "",
      consumer: consumer.getStore() === true,
      interval,
    })
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle: unknown = real.setTimeout(
      (...inner: unknown[]) => {
        pending.delete(handle)
        fn(...inner)
      },
      ms,
      ...args,
    )
    note(handle, false)
    return handle
  }) as typeof setTimeout
  globalThis.setInterval = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle = real.setInterval(fn, ms, ...args)
    note(handle, true)
    return handle
  }) as typeof setInterval
  globalThis.clearTimeout = ((handle: Parameters<typeof clearTimeout>[0]) => {
    pending.delete(handle)
    real.clearTimeout(handle)
  }) as typeof clearTimeout
  globalThis.clearInterval = ((handle: Parameters<typeof clearInterval>[0]) => {
    pending.delete(handle)
    real.clearInterval(handle)
  }) as typeof clearInterval
}

function restoreTimers() {
  Object.assign(globalThis, real)
  pending.clear()
}

const sleep = (ms: number) => new Promise((done) => real.setTimeout(done, ms))

/** The timers the thread's side holds now: not the request's making, the runtime's or this test's. */
function threadTimers(): string[] {
  return (
    [...pending.entries()]
      // One that was unreferenced is set only where timers can be: pi-durable sets none on Workers.
      .filter(([handle]) => (handle as { hasRef?: () => boolean }).hasRef?.() !== false)
      .map(([, timer]) => timer)
      .filter((timer) => !timer.consumer)
      .map((timer) =>
        timer.stack
          .split("\n")
          .slice(3)
          .filter((line) => !line.includes("node:internal"))
          .slice(0, 4)
          .join(" | "),
      )
      .filter(
        (stack) => !stack.includes("packages/runtime/src/node/") && !stack.includes(".test.ts"),
      )
  )
}

let bb: TestDeployment | undefined
afterEach(async () => {
  await bb?.close()
  bb = undefined
  restoreTimers()
})

describe("a thread while a model writes, its request made elsewhere", () => {
  it("holds no timer of its own", async () => {
    watchTimers()
    const sent: string[] = []
    let alarm: number | null = null
    let made: Promise<void> | undefined
    bb = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "docode-offload-timers-")),
      threadHost: (host) => ({
        ...host,
        setAlarm: async (at, options) => {
          alarm = at
          await host.setAlarm(at, options)
        },
      }),
      offloadModels: {
        seen: (job) => void sent.push(job),
        run: (make) => (made = consumer.run(true, make)),
      },
    })
    await bb.person("sawyer")
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "/hang",
    })
    const state = () => bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`)
    const end = Date.now() + 10_000
    while (sent.length === 0 && Date.now() < end) await sleep(20)
    expect(sent).toHaveLength(1)
    // Past the first heartbeat and the facts the run tells as it starts.
    await sleep(4_500)
    expect((await state()).busy).toBe(true)
    const held = threadTimers()
    console.log(`[measure] thread-side timers while the model is waited for: ${held.length}`)
    for (const stack of held) console.log(`[measure]   ${stack}`)
    expect(held).toEqual([])
    // Woken when the consumer would be late, and not every 20 s to keep the actor loaded.
    const ahead = (alarm ?? 0) - Date.now()
    console.log(`[measure] the thread's wake-up is ${Math.round(ahead / 1000)} s away`)
    expect(ahead).toBeGreaterThan(40_000)
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`)
    await made
  }, 30_000)

  it("wakes itself until a consumer that was queued takes the request", async () => {
    const sent: string[] = []
    const alarms: { at: number | null; set: number }[] = []
    let take: (() => void) | undefined
    const taken = new Promise<void>((done) => (take = done))
    let made: Promise<void> | undefined
    bb = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "docode-offload-queued-")),
      threadHost: (host) => ({
        ...host,
        setAlarm: async (at, options) => {
          alarms.push({ at, set: Date.now() })
          await host.setAlarm(at, options)
        },
      }),
      offloadModels: {
        seen: (job) => void sent.push(job),
        // A Workflow instance that sits queued: the request is asked for only when let.
        run: (make) => (made = taken.then(make)),
      },
    })
    await bb.person("sawyer")
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "/hang",
    })
    const end = Date.now() + 10_000
    while (sent.length === 0 && Date.now() < end) await sleep(20)
    expect(sent).toHaveLength(1)
    const sentAt = Date.now()
    // While nobody has asked for the request, nothing calls the actor but its own wake-ups,
    // which come well inside the ten seconds after which an object left alone is unloaded.
    await sleep(CLAIM_WAIT_WAKE_MS * 3)
    const waiting = alarms.filter(
      (alarm) => alarm.set >= sentAt && alarm.at !== null && alarm.at > alarm.set,
    )
    expect(waiting.length).toBeGreaterThanOrEqual(2)
    for (const alarm of waiting) {
      expect(alarm.at! - alarm.set).toBeLessThanOrEqual(CLAIM_WAIT_WAKE_MS + 100)
    }
    take!()
    // Taken: the consumer's own calls keep it loaded, and it wakes when they would be late.
    await sleep(CLAIM_WAIT_WAKE_MS + 1_500)
    const last = alarms.at(-1)!
    expect(last.at! - last.set).toBeGreaterThan(40_000)
    expect(sent).toHaveLength(1)
    expect(
      (await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`)).busy,
    ).toBe(true)
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`)
    // The consumer lets the request go when next it tells the thread, before the thread closes.
    await made
  }, 30_000)

  it.skipIf(process.env.DOCODE_TEST_OFFLOAD === "1")(
    "held the facts timer and the model's silence timer before, as a run made here does",
    async () => {
      watchTimers()
      bb = await createTestDeployment({
        dataDir: mkdtempSync(join(tmpdir(), "docode-offload-timers-")),
      })
      await bb.person("sawyer")
      const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
        text: "/hang",
      })
      await sleep(2_000)
      const held = threadTimers()
      console.log(`[measure] thread-side timers, request made in the thread: ${held.length}`)
      for (const stack of held) console.log(`[measure]   ${stack}`)
      expect(held.some((stack) => stack.includes("models.ts"))).toBe(true)
      expect(held.some((stack) => stack.includes("actor.ts"))).toBe(true)
      await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`)
    },
    30_000,
  )
})
