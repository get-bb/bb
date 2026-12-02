import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai"
import type { Provider } from "@earendil-works/pi-ai/models"
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux"
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, describe, expect, it } from "vitest"
import {
  type ModelOffload,
  OffloadedRequests,
  type OffloadedProgress,
  type RequestContext,
  runOffloaded,
  startsReply,
} from "../src/model-offload.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
async function until(what: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long")
    await sleep(20)
  }
}

const faux = fauxProvider({ provider: "stub", models: [{ id: "one", name: "One" }] })
const model = faux.provider.getModels()[0]! as Model<Api>
const empty = normalizeContext({ messages: [] })
const answer = (text: string): AssistantMessage => ({
  ...fauxAssistantMessage(text),
  api: model.api,
  provider: model.provider,
  model: model.id,
})

/** A queue that only notes what was sent to it. */
function noted(): ModelOffload & { sent: string[] } {
  const sent: string[] = []
  return { providers: new Set(["stub"]), sent, send: async (_thread, job) => void sent.push(job) }
}

describe("a request made elsewhere, as the thread sees it", () => {
  it("is handed over once, grows with each progress, and ends with the reply", async () => {
    const offload = noted()
    const requests = new OffloadedRequests({ offload, threadId: () => "t", now: Date.now })
    const stream = requests.start("streamSimple", model, empty, { apiKey: "k" }, undefined)
    // Sent when the actor wakes, from its alarm, and not where it was started.
    expect(offload.sent).toHaveLength(0)
    expect(requests.sendAt()).not.toBeNull()
    await requests.sendWaiting()
    expect(requests.sendAt()).toBeNull()
    await requests.sendWaiting()
    expect(offload.sent).toHaveLength(1)
    expect(requests.waiting).toBe(1)
    const job = offload.sent[0]!
    const claimed = requests.claim(job)
    expect(claimed?.options).toEqual({ apiKey: "k" })
    expect(requests.claim(job)).toBeUndefined()
    const partials: string[] = []
    const reading = (async () => {
      for await (const event of stream) {
        if ("partial" in event) partials.push(JSON.stringify(event.partial.content))
      }
      return stream.result()
    })()
    expect(requests.deliver(job, { partial: answer("Hel") })).toEqual({ stop: false })
    expect(requests.deliver(job, {})).toEqual({ stop: false })
    expect(requests.deliver(job, { final: answer("Hello") })).toEqual({ stop: false })
    const message = await reading
    expect(message.content).toEqual([{ type: "text", text: "Hello" }])
    expect(partials[0]).toContain("Hel")
    expect(requests.waiting).toBe(0)
    // Forgotten: its consumer, asking again, is told the thread no longer knows it.
    expect(requests.deliver(job, {})).toBeUndefined()
  })

  it("ends as stopped at once when stopped, and tells the consumer to stop", async () => {
    const offload = noted()
    const requests = new OffloadedRequests({ offload, threadId: () => "t", now: Date.now })
    const stop = new AbortController()
    const stream = requests.start("streamSimple", model, empty, {}, stop.signal)
    await requests.sendWaiting()
    const job = offload.sent[0]!
    requests.claim(job)
    requests.deliver(job, { partial: answer("half a") })
    stop.abort()
    const message = await stream.result()
    expect(message.stopReason).toBe("aborted")
    // What had been written is kept with the stopped reply.
    expect(message.content).toEqual([{ type: "text", text: "half a" }])
    expect(requests.deliver(job, {})).toEqual({ stop: true })
  })

  it("is sent from the actor's wake-up, which is at once while one waits, and never once stopped", async () => {
    const offload = noted()
    let now = 1_000
    const requests = new OffloadedRequests({ offload, threadId: () => "t", now: () => now })
    const stop = new AbortController()
    requests.start("streamSimple", model, empty, {}, stop.signal)
    now = 1_200
    requests.start("streamSimple", model, empty, {}, undefined)
    expect(requests.sendAt()).toBe(1_000)
    stop.abort()
    expect(requests.sendAt()).toBe(1_200)
    await requests.sendWaiting()
    expect(offload.sent).toHaveLength(1)
    expect(requests.sendAt()).toBeNull()
  })

  it("is given up on, in words the retry policy tries again, when its consumer goes quiet", async () => {
    const offload = noted()
    let now = 1_000
    const requests = new OffloadedRequests({
      offload,
      threadId: () => "t",
      now: () => now,
      silentMs: 500,
    })
    const stream = requests.start("streamSimple", model, empty, {}, undefined)
    expect(requests.checkAt()).toBe(1_500)
    now = 1_400
    requests.expire()
    expect(requests.waiting).toBe(1)
    now = 1_500
    requests.expire()
    const message = await stream.result()
    expect(message.stopReason).toBe("error")
    expect(message.errorMessage).toBe(
      "The request to the model timed out: it was not taken up within 1 s.",
    )
  })

  it("is not made elsewhere with a callback that cannot travel", () => {
    const requests = new OffloadedRequests({ offload: noted(), threadId: () => "t", now: Date.now })
    expect(requests.takes(model, { apiKey: "k" })).toBe(true)
    expect(requests.takes(model, { onResponse: () => undefined })).toBe(false)
    // pi-durable's own, for hooks Do Code does not register: left behind.
    expect(requests.takes(model, { onPayload: (payload: unknown) => payload })).toBe(true)
    expect(requests.takes({ provider: "other" }, {})).toBe(false)
  })
})

describe("a request the thread makes itself, its consumer able to make it", () => {
  /** A queue that only notes what was sent to it, and has the start of a reply made here. */
  const firstHere = () => ({ ...noted(), makesHere: startsReply })

  it("is the start of a reply to a person, and not a turn after a tool's result", () => {
    const requests = new OffloadedRequests({
      offload: firstHere(),
      threadId: () => "t",
      now: Date.now,
    })
    expect(requests.makesHere({ messages: [{ role: "user" }] })).toBe(true)
    expect(
      requests.makesHere({ messages: [{ role: "user" }, { role: "assistant" }, { role: "user" }] }),
    ).toBe(true)
    expect(
      requests.makesHere({
        messages: [{ role: "user" }, { role: "assistant" }, { role: "toolResult" }],
      }),
    ).toBe(false)
    // Without the deployment saying so, every request is sent.
    const all = new OffloadedRequests({ offload: noted(), threadId: () => "t", now: Date.now })
    expect(all.makesHere({ messages: [{ role: "user" }] })).toBe(false)
  })

  it("is made from the actor's wake-up, passed on as it comes, and never sent", async () => {
    const offload = firstHere()
    const requests = new OffloadedRequests({ offload, threadId: () => "t", now: Date.now })
    const writing = new AssistantMessageEventStream()
    const made: AbortSignal[] = []
    const stream = requests.startHere(
      model,
      (signal) => {
        made.push(signal)
        return writing
      },
      undefined,
    )
    // Not made where it was started: from the alarm, as a request to be sent is sent.
    expect(made).toHaveLength(0)
    expect(requests.sendAt()).not.toBeNull()
    await requests.sendWaiting()
    expect(made).toHaveLength(1)
    expect(requests.sendAt()).toBeNull()
    await requests.sendWaiting()
    expect(made).toHaveLength(1)
    expect(offload.sent).toHaveLength(0)
    // Nobody elsewhere tells of it: it is not waited for as one made elsewhere, nor given up on.
    expect(requests.waiting).toBe(0)
    expect(requests.unclaimed).toBe(0)
    expect(requests.checkAt()).toBeNull()
    const partials: string[] = []
    const reading = (async () => {
      for await (const event of stream) {
        if ("partial" in event) partials.push(JSON.stringify(event.partial.content))
      }
      return stream.result()
    })()
    const half = answer("Hel")
    writing.push({ type: "start", partial: half })
    writing.push({ type: "text_delta", contentIndex: 0, delta: "Hel", partial: half })
    const whole = answer("Hello")
    writing.push({ type: "done", reason: "stop", message: whole })
    writing.end(whole)
    const message = await reading
    expect(message.content).toEqual([{ type: "text", text: "Hello" }])
    expect(partials.some((partial) => partial.includes("Hel"))).toBe(true)
    expect(made[0]!.aborted).toBe(true)
  })

  it("is let go of when stopped, and when the actor goes", async () => {
    const requests = new OffloadedRequests({
      offload: firstHere(),
      threadId: () => "t",
      now: Date.now,
    })
    const stop = new AbortController()
    const made: AbortSignal[] = []
    const make = (signal: AbortSignal) => {
      made.push(signal)
      return new AssistantMessageEventStream()
    }
    const stopped = requests.startHere(model, make, stop.signal)
    const going = requests.startHere(model, make, undefined)
    await requests.sendWaiting()
    expect(made).toHaveLength(2)
    stop.abort()
    expect((await stopped.result()).stopReason).toBe("aborted")
    expect(made[0]!.aborted).toBe(true)
    expect(made[1]!.aborted).toBe(false)
    requests.dispose()
    expect((await going.result()).stopReason).toBe("aborted")
    expect(made[1]!.aborted).toBe(true)
    // One stopped before the actor woke is never made.
    const never = new AbortController()
    requests.startHere(model, make, never.signal)
    never.abort()
    expect(requests.sendAt()).toBeNull()
    await requests.sendWaiting()
    expect(made).toHaveLength(2)
  })

  it("ends as a failed reply when it cannot be made", async () => {
    const requests = new OffloadedRequests({
      offload: firstHere(),
      threadId: () => "t",
      now: Date.now,
    })
    const stream = requests.startHere(
      model,
      () => {
        throw new Error("no connection")
      },
      undefined,
    )
    await requests.sendWaiting()
    const message = await stream.result()
    expect(message.stopReason).toBe("error")
    expect(message.errorMessage).toBe("no connection")
  })
})

describe("a request made elsewhere, as its consumer makes it", () => {
  it("tells the thread about once a second, and lets the request go when told to stop", async () => {
    const said: OffloadedProgress[] = []
    let signal: AbortSignal | undefined
    const provider = {
      ...faux.provider,
      streamSimple: (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
        signal = options?.signal
        const stream = new AssistantMessageEventStream()
        stream.push({ type: "start", partial: answer("") })
        stream.push({ type: "text_delta", contentIndex: 0, delta: "a", partial: answer("a") })
        options?.signal?.addEventListener("abort", () => {
          const stopped = { ...answer("a"), stopReason: "aborted" as const }
          stream.push({ type: "error", reason: "aborted", error: stopped })
          stream.end(stopped)
        })
        return stream
      },
    } as Provider
    await runOffloaded({
      thread: {
        claim: async () => ({ name: "streamSimple", model, context: empty, options: {} }),
        deliver: async (progress) => {
          said.push(progress)
          // The thread was stopped meanwhile.
          return { stop: said.length >= 2 }
        },
      },
      provider: () => provider,
      progressMs: 20,
      heartbeatMs: 40,
    })
    expect(signal?.aborted).toBe(true)
    expect(said[0]?.partial?.content).toEqual([{ type: "text", text: "a" }])
    // A heartbeat: nothing new to tell.
    expect(said[1]).toEqual({})
    // Stopped by the thread: no reply is sent, the thread has its own.
    expect(said.some((progress) => progress.final !== undefined)).toBe(false)
  })

  it("tells the thread the first of the reply at once, then about once a second", async () => {
    const said: { at: number; progress: OffloadedProgress }[] = []
    let write: ((text: string) => void) | undefined
    const provider = {
      ...faux.provider,
      streamSimple: (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
        const stream = new AssistantMessageEventStream()
        // The opening event and an empty block say nothing: they wait for the tick.
        stream.push({ type: "start", partial: answer("") })
        stream.push({ type: "text_start", contentIndex: 0, partial: answer("") })
        write = (text) =>
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: answer(text) })
        options?.signal?.addEventListener("abort", () => {
          const stopped = { ...answer("ab"), stopReason: "aborted" as const }
          stream.push({ type: "error", reason: "aborted", error: stopped })
          stream.end(stopped)
        })
        return stream
      },
    } as Provider
    let wrote = 0
    const made = runOffloaded({
      thread: {
        claim: async () => ({ name: "streamSimple", model, context: empty, options: {} }),
        deliver: async (progress) => {
          said.push({ at: Date.now(), progress })
          return { stop: said.length >= 2 }
        },
      },
      provider: () => provider,
      progressMs: 400,
      heartbeatMs: 10_000,
    })
    await until(() => write !== undefined)
    await sleep(50)
    expect(said).toEqual([])
    wrote = Date.now()
    write!("a")
    await until(() => said.length >= 1, 1_000)
    // Told without waiting for the interval.
    expect(said[0]!.at - wrote).toBeLessThan(100)
    expect(said[0]!.progress.partial?.content).toEqual([{ type: "text", text: "a" }])
    // What comes after waits for the next tick, as before.
    write!("ab")
    await sleep(100)
    expect(said).toHaveLength(1)
    await made
    expect(said[1]!.progress.partial?.content).toEqual([{ type: "text", text: "ab" }])
    expect(said[1]!.at - said[0]!.at).toBeGreaterThan(150)
  })

  it("tells the first of the reply as soon as what was on its way is answered", async () => {
    const said: { at: number; progress: OffloadedProgress }[] = []
    let write: ((text: string) => void) | undefined
    const provider = {
      ...faux.provider,
      streamSimple: (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
        const stream = new AssistantMessageEventStream()
        stream.push({ type: "start", partial: answer("") })
        write = (text) =>
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: answer(text) })
        options?.signal?.addEventListener("abort", () => {
          const stopped = { ...answer("a"), stopReason: "aborted" as const }
          stream.push({ type: "error", reason: "aborted", error: stopped })
          stream.end(stopped)
        })
        return stream
      },
    } as Provider
    let answered: number | undefined
    const made = runOffloaded({
      thread: {
        claim: async () => ({ name: "streamSimple", model, context: empty, options: {} }),
        deliver: async (progress) => {
          said.push({ at: Date.now(), progress })
          // The thread is slow to answer the first.
          if (said.length === 1) {
            write!("a")
            await sleep(100)
            answered = Date.now()
          }
          return { stop: said.length >= 2 }
        },
      },
      provider: () => provider,
      // The answer comes half a tick before the next: the first is not left for it.
      progressMs: 200,
      heartbeatMs: 200,
    })
    await made
    // The first tick told what there was then, and the first text came while it was on its way.
    expect(said[0]!.progress.partial?.content ?? []).not.toContainEqual({ type: "text", text: "a" })
    expect(said[1]!.progress.partial?.content).toEqual([{ type: "text", text: "a" }])
    expect(said[1]!.at - answered!).toBeLessThan(30)
  })

  it("lets the request go when the thread no longer knows it, as after its actor was unloaded", async () => {
    let signal: AbortSignal | undefined
    const provider = {
      ...faux.provider,
      streamSimple: (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
        signal = options?.signal
        const stream = new AssistantMessageEventStream()
        stream.push({ type: "start", partial: answer("") })
        options?.signal?.addEventListener("abort", () => {
          const stopped = { ...answer(""), stopReason: "aborted" as const }
          stream.push({ type: "error", reason: "aborted", error: stopped })
          stream.end(stopped)
        })
        return stream
      },
    } as Provider
    const outcome = await runOffloaded({
      thread: {
        claim: async () => ({ name: "streamSimple", model, context: empty, options: {} }),
        deliver: async () => undefined,
      },
      provider: () => provider,
      progressMs: 20,
      heartbeatMs: 20,
    })
    expect(signal?.aborted).toBe(true)
    expect(outcome.ended).toBe("gone")
  })

  it("tells the thread of a provider it does not have, as a failed reply", async () => {
    const said: OffloadedProgress[] = []
    await runOffloaded({
      thread: {
        claim: async () => ({ name: "streamSimple", model, context: empty, options: {} }),
        deliver: async (progress) => (said.push(progress), { stop: false }),
      },
      provider: () => undefined,
    })
    expect(said[0]?.final?.errorMessage).toBe("The model worker has no provider stub.")
  })
})

let bb: TestDeployment | undefined
afterEach(async () => {
  await bb?.close()
  bb = undefined
})

describe("a thread whose requests to a model are made off its actor", () => {
  const sent: string[] = []
  /** Where each request was sent from: the code that sent it, as far as it was not waited for. */
  const sentFrom: string[] = []
  /** With the start of a reply made here: the requests that were, and those that were not. */
  const madeHere: number[] = []
  const madeAfter: number[] = []
  async function deployment(env: Record<string, string> = {}, firstHere = false) {
    sent.length = 0
    sentFrom.length = 0
    madeHere.length = 0
    madeAfter.length = 0
    bb = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "docode-offload-")),
      env,
      offloadModels: {
        ...(firstHere
          ? {
              makesHere: (context: RequestContext) => {
                const yes = startsReply(context)
                ;(yes ? madeHere : madeAfter).push(context.messages.length)
                return yes
              },
            }
          : {}),
        seen: (job) => {
          sent.push(job)
          sentFrom.push(new Error().stack ?? "")
        },
      },
    })
    await bb.person("sawyer")
    return bb
  }
  const state = (threadId: string) =>
    bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`)
  const start = (text: string) =>
    bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text })
  const settled = async (threadId: string, ms = 15_000) => {
    await until(async () => {
      const found = await state(threadId)
      const last = found.messages.at(-1)
      return !found.busy && last?.role === "assistant" && last.status !== "streaming"
    }, ms)
    return state(threadId)
  }

  it("answers through the request made elsewhere", async () => {
    await deployment()
    const thread = await start("hello there")
    const after = await settled(thread.id)
    const reply = after.messages.at(-1)!
    expect(reply.status).toBe("done")
    expect(JSON.stringify(reply.parts)).toContain("You said: hello there")
    expect(sent.length).toBeGreaterThanOrEqual(1)
  }, 30_000)

  it("calls a tool and answers after it, each request made elsewhere", async () => {
    await deployment()
    const thread = await start('/tool update_plan {"steps":[{"text":"one","status":"running"}]}')
    const after = await settled(thread.id)
    expect(after.messages.at(-1)!.status).toBe("done")
    // The call, and the answer after its result.
    expect(sent.length).toBeGreaterThanOrEqual(2)
  }, 30_000)

  // On Cloudflare a request sent from the call that told the thread the last reply would start
  // a Workflow one call further down the chain each turn, and every call past the sixteenth fails.
  it("goes on for many turns in one run, each request sent from the actor's wake-up", async () => {
    await deployment()
    const turns = 30
    const thread = await start(
      `/tool todo {"steps":[{"text":"one","status":"running"}]}\n/times ${turns}`,
    )
    const after = await settled(thread.id, 60_000)
    const replies = after.messages.filter((message) => message.role === "assistant")
    expect(replies.filter((reply) => reply.error !== undefined)).toEqual([])
    const calls = replies.flatMap((reply) =>
      reply.parts.filter((part) => part.type === "tool" && part.name === "todo"),
    )
    expect(calls).toHaveLength(turns)
    expect(sent.length).toBeGreaterThanOrEqual(turns + 1)
    for (const from of sentFrom) {
      expect(from).toContain("alarm")
      expect(from).not.toContain("offloadedRoute")
    }
  }, 90_000)

  it("gives up on a model that says nothing, tries again, and answers", async () => {
    await deployment({ DOCODE_MODEL_IDLE_MS: "300" })
    const thread = await start("/hang 1")
    const after = await settled(thread.id)
    const replies = after.messages.filter((message) => message.role === "assistant")
    expect(replies.map((reply) => reply.status)).toEqual(["error", "done"])
    expect(replies[0]!.error).toBe(
      "The request to the model timed out: nothing came of it for 300 ms.",
    )
    expect(sent).toHaveLength(2)
  }, 30_000)

  it("makes the start of a reply itself, as on Cloudflare, and sends nothing for it", async () => {
    await deployment({}, true)
    const thread = await start("hello there")
    const after = await settled(thread.id)
    const reply = after.messages.at(-1)!
    expect(reply.status).toBe("done")
    expect(JSON.stringify(reply.parts)).toContain("You said: hello there")
    expect(madeHere).toHaveLength(1)
    expect(sent).toHaveLength(0)
  }, 30_000)

  // The first request of the run is made in the thread, from its alarm; each turn after a tool's
  // result is sent, from the alarm too, however the turn before it was made.
  it("sends each turn after the first of a run of many, each from the actor's wake-up", async () => {
    await deployment({}, true)
    const turns = 30
    const thread = await start(
      `/tool todo {"steps":[{"text":"one","status":"running"}]}\n/times ${turns}`,
    )
    const after = await settled(thread.id, 60_000)
    const replies = after.messages.filter((message) => message.role === "assistant")
    expect(replies.filter((reply) => reply.error !== undefined)).toEqual([])
    const calls = replies.flatMap((reply) =>
      reply.parts.filter((part) => part.type === "tool" && part.name === "todo"),
    )
    expect(calls).toHaveLength(turns)
    // The first made here; every one after a tool's result sent.
    expect(madeHere).toHaveLength(1)
    expect(madeAfter.length).toBeGreaterThanOrEqual(turns)
    expect(sent).toHaveLength(madeAfter.length)
    for (const from of sentFrom) {
      expect(from).toContain("alarm")
      expect(from).not.toContain("offloadedRoute")
    }
    // A message after the run is the start of a reply again: made here.
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "again",
      requestId: crypto.randomUUID(),
    })
    const again = await settled(thread.id)
    expect(JSON.stringify(again.messages.at(-1)!.parts)).toContain("You said: again")
    expect(madeHere).toHaveLength(2)
    expect(sent).toHaveLength(madeAfter.length)
  }, 90_000)

  it("stops the start of a reply it makes itself at once", async () => {
    await deployment({}, true)
    const thread = await start("/hang")
    await until(async () => (await state(thread.id)).busy)
    await sleep(200)
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`, {})
    await until(async () => !(await state(thread.id)).busy, 5_000)
    expect(sent).toHaveLength(0)
  }, 30_000)

  it("stops a request made elsewhere at once", async () => {
    await deployment()
    const thread = await start("/hang")
    await until(async () => sent.length === 1 && (await state(thread.id)).busy)
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`, {})
    await until(async () => !(await state(thread.id)).busy, 5_000)
    // A new message runs.
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "again",
      requestId: crypto.randomUUID(),
    })
    const after = await settled(thread.id)
    expect(JSON.stringify(after.messages.at(-1)!.parts)).toContain("You said: again")
  }, 30_000)
})
