import type { Api, AssistantMessage, Model, StreamOptions } from "@earendil-works/pi-ai"
import { createModels, type Provider } from "@earendil-works/pi-ai/models"
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux"
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry"
import { describe, expect, it } from "vitest"
import { threadModels, type ThreadModelAccess } from "../src/models.ts"

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

type Behaviour = (
  model: Model<Api>,
  options: StreamOptions | undefined,
  stream: AssistantMessageEventStream,
) => void

/**
 * A provider whose reply does what a test says, and which notes the signal of each request: a
 * request that was given up on must have been let go of, not left open.
 */
function scripted(behave: Behaviour) {
  const faux = fauxProvider({ provider: "stub", models: [{ id: "one", name: "One" }] })
  const signals: AbortSignal[] = []
  const reply = () => (model: Model<Api>, _context: unknown, options?: StreamOptions) => {
    if (options?.signal) signals.push(options.signal)
    const stream = new AssistantMessageEventStream()
    behave(model, options, stream)
    return stream
  }
  const provider = {
    ...faux.provider,
    getModels: () => faux.provider.getModels(),
    stream: reply(),
    streamSimple: reply(),
  } as Provider
  const models = createModels()
  models.setProvider(provider)
  return { models, signals, model: models.getModel("stub", "one")! }
}

const answer = (model: Model<Api>, text: string): AssistantMessage => ({
  ...fauxAssistantMessage(text),
  api: model.api,
  provider: model.provider,
  model: model.id,
})

/** Never sends anything, and ends as stopped only when its signal is aborted. */
const silent: Behaviour = (model, options, stream) => {
  options?.signal?.addEventListener("abort", () => {
    const message = { ...answer(model, ""), stopReason: "aborted" as const }
    stream.push({ type: "error", reason: "aborted", error: message })
    stream.end(message)
  })
}

const noAccess = () => null

async function ask(
  models: ReturnType<typeof threadModels>["models"],
  model: Model<Api>,
  signal?: AbortSignal,
) {
  const stream = models.streamSimple(model, { messages: [] }, signal ? { signal } : {})
  const seen: string[] = []
  for await (const event of stream) seen.push(event.type)
  return { message: await stream.result(), seen }
}

describe("a request to a model that nothing comes of", () => {
  it("is given up on, let go of, and ends in words the retry policy tries again", async () => {
    const { models, signals, model } = scripted(silent)
    const thread = threadModels({ models }, noAccess, { idleMs: 60 })
    const began = Date.now()
    const { message, seen } = await ask(thread.models, model)
    expect(Date.now() - began).toBeLessThan(2_000)
    expect(message.stopReason).toBe("error")
    expect(message.errorMessage).toBe(
      "The request to the model timed out: nothing came of it for 60 ms.",
    )
    expect(seen).toEqual(["error"])
    expect(isRetryableAssistantError(message)).toBe(true)
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(true)
  })

  it("keeps what had come of it when it went silent part way", async () => {
    const { models, model } = scripted((m, options, stream) => {
      const partial = answer(m, "Half an ans")
      stream.push({ type: "start", partial })
      stream.push({ type: "text_start", contentIndex: 0, partial })
      silent(m, options, stream)
    })
    const thread = threadModels({ models }, noAccess, { idleMs: 60 })
    const { message } = await ask(thread.models, model)
    expect(message.stopReason).toBe("error")
    expect(message.content).toEqual([{ type: "text", text: "Half an ans" }])
    expect(isRetryableAssistantError(message)).toBe(true)
  })

  it("is not given up on while something keeps coming, however long it takes in all", async () => {
    const { models, model } = scripted((m, _options, stream) => {
      const partial = answer(m, "")
      void (async () => {
        stream.push({ type: "start", partial })
        // Ten times the limit in all, never more than half of it apart.
        for (let i = 0; i < 20; i++) {
          await sleep(30)
          stream.push({ type: "text_delta", contentIndex: 0, delta: ".", partial })
        }
        const done = answer(m, "slow but there")
        stream.push({ type: "done", reason: "stop", message: done })
        stream.end(done)
      })()
    })
    const thread = threadModels({ models }, noAccess, { idleMs: 60 })
    const { message } = await ask(thread.models, model)
    expect(message.stopReason).toBe("stop")
    expect(message.content).toEqual([{ type: "text", text: "slow but there" }])
  })

  it("counts the provider's own events as something coming, not only pi's", async () => {
    const { models, model } = scripted((m, options, stream) => {
      void (async () => {
        // A provider that thinks out of sight and says only that it is still at it.
        for (let i = 0; i < 8; i++) {
          await sleep(30)
          await options?.onProviderStreamEvent?.({ type: "response.in_progress" }, m)
        }
        const done = answer(m, "thought it over")
        stream.push({ type: "done", reason: "stop", message: done })
        stream.end(done)
      })()
    })
    const thread = threadModels({ models }, noAccess, { idleMs: 60 })
    const { message } = await ask(thread.models, model)
    expect(message.stopReason).toBe("stop")
  })

  it("is stopped by its caller as before, and not called timed out", async () => {
    const { models, model } = scripted(silent)
    const thread = threadModels({ models }, noAccess, { idleMs: 10_000 })
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 30)
    const { message } = await ask(thread.models, model, stop.signal)
    expect(message.stopReason).toBe("aborted")
  })
})

describe("the sign-in a request is made with", () => {
  const signedIn = (resolve: ThreadModelAccess["resolve"]) => () => ({
    providers: () => [],
    resolve,
  })

  it("is given up on when it is never looked up, in words that say so", async () => {
    const { models, signals, model } = scripted(silent)
    const thread = threadModels(
      { models },
      signedIn(() => new Promise(() => {})),
      { idleMs: 60 },
    )
    const { message } = await ask(thread.models, model)
    expect(message.errorMessage).toBe(
      "The request to the model timed out: its sign-in was not looked up within 60 ms.",
    )
    expect(isRetryableAssistantError(message)).toBe(true)
    // The model was never asked.
    expect(signals).toHaveLength(0)
  })

  it("is looked up again after a failure of the store that passes", async () => {
    const { models, model } = scripted((m, _options, stream) => {
      const done = answer(m, "answered")
      stream.push({ type: "done", reason: "stop", message: done })
      stream.end(done)
    })
    const failures = [
      "D1_ERROR: internal error; reference = 0123456789abcdef",
      "The database did not answer within 30 s.",
    ]
    let asked = 0
    const thread = threadModels(
      { models },
      signedIn(async () => {
        asked++
        const failure = failures.shift()
        if (failure !== undefined) throw new Error(failure)
        return { missing: "" }
      }),
      { idleMs: 5_000, lookupRetryMs: [10, 10] },
    )
    const { message } = await ask(thread.models, model)
    expect(asked).toBe(3)
    expect(message.stopReason).toBe("stop")
  })

  it("is not looked up again when what failed was the answer, not the store", async () => {
    const { models, signals, model } = scripted(silent)
    let asked = 0
    const thread = threadModels(
      { models },
      signedIn(async () => {
        asked++
        throw new Error("There is no such thread.")
      }),
      { idleMs: 5_000, lookupRetryMs: [10, 10] },
    )
    const { message } = await ask(thread.models, model)
    expect(asked).toBe(1)
    expect(message.errorMessage).toBe("There is no such thread.")
    expect(signals).toHaveLength(0)
  })

  it("stops being looked up after its tries, and says why", async () => {
    const { models, model } = scripted(silent)
    let asked = 0
    const thread = threadModels(
      { models },
      signedIn(async () => {
        asked++
        throw new Error("The database did not answer within 30 s.")
      }),
      { idleMs: 5_000, lookupRetryMs: [10, 10] },
    )
    const { message } = await ask(thread.models, model)
    expect(asked).toBe(3)
    expect(message.errorMessage).toBe("The database did not answer within 30 s.")
  })
})

describe("a reply thinned to one partial a second", () => {
  it("passes on the first of it that says something at once", async () => {
    const { models, model } = scripted((m, _options, stream) => {
      stream.push({ type: "start", partial: answer(m, "") })
      stream.push({ type: "text_start", contentIndex: 0, partial: answer(m, "") })
      setTimeout(() => {
        stream.push({ type: "text_delta", contentIndex: 0, delta: "a", partial: answer(m, "a") })
        stream.push({ type: "text_delta", contentIndex: 0, delta: "b", partial: answer(m, "ab") })
        const done = answer(m, "ab")
        stream.push({ type: "done", reason: "stop", message: done })
        stream.end(done)
      }, 20)
    })
    const thread = threadModels({ models }, noAccess, { partialEveryMs: 1_000 })
    const stream = thread.models.streamSimple(model, { messages: [] }, {})
    const texts: string[] = []
    for await (const event of stream) {
      if ("partial" in event) texts.push(JSON.stringify(event.partial.content))
      else texts.push(event.type)
    }
    // The opening and the empty block are not counted against the first text, which goes on;
    // the next, inside the second, is thinned as before.
    expect(texts).toEqual([JSON.stringify([{ type: "text", text: "a" }]), "done"])
  })
})
