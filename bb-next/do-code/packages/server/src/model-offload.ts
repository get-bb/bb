// Requests to a model made somewhere else than in the thread that wants them.
//
// On Cloudflare a thread is a Durable Object, billed for every second it is in memory and cannot
// hibernate. A request to a model that the object made itself would be an outbound connection
// held open for as long as the model writes, minutes at a time, and the object billed for all of
// it. So the thread hands the request to a queue instead: a consumer (a plain Worker, billed for
// its CPU and not for its waiting) makes it, and tells the thread what has come of it about once a
// second, each a short request that wakes the object, and the reply at the end. Between those the
// thread has no connection open and no timer set, and may hibernate.
//
// The thread keeps the request's stream in memory, fed from what the consumer tells it, so that
// pi-durable sees a stream like any other. An actor that is unloaded meanwhile loses that stream,
// as it loses one it made itself: pi-durable takes the run up from its last checkpoint and asks
// again, and the consumer of the old request, told the thread no longer knows it, lets it go. The
// consumer's messages come often enough (`HEARTBEAT_MS`) that the runtime does not hibernate an
// object that is only waiting for them.
//
// A request is sent from the thread's alarm, never from the call that started it (`sendAt`):
// the run goes on in the call that told it the last reply, and a Workflow started from there
// would be one call further down Cloudflare's chain each turn, which fails past sixteen.
//
// Not every request goes: a Workflow takes about a second and a half to start making one (its
// queue, its boot, its call back for the request), and a person who has just written waits for
// all of it before the first word. So the request that starts a reply to a person (the last
// message of its context is theirs: the first of a run, a retry of it, a message steered into
// one) is made by the thread itself (`ModelOffload.makesHere`), streamed like any request made in
// the thread, and the requests of the turns after it, which follow a tool's result, are sent. A
// stream cannot be handed over once it is under way (the connection is the object's), so a long
// first reply is paid for in the object's memory, as every reply was before requests were sent.
// One made here is started from the alarm all the same, as a sent one is: whatever the run goes
// on to do after it (its tools, the store, the next turn's Workflow) is then at the alarm's depth
// of Cloudflare's chain, and not one call further down the chain of whatever call started it.
//
// Nothing secret goes into the queue: a message names the thread and the request, and the
// consumer asks the thread for the request itself, with the sign-in it is made with, over a
// Durable Object call.
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Model,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai"
import type { Provider } from "@earendil-works/pi-ai/models"
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import type { ActorNamespace } from "@do-code/runtime"
import { type DeploymentModels, MODEL_IDLE_MS, saysAnything, silenceGuard } from "./models.ts"

/** Which of a provider's two stream functions a request is made with. */
export type StreamName = "stream" | "streamSimple"

/** A request as the consumer makes it: what `Models` would have handed the provider. */
export type OffloadedRequest = {
  name: StreamName
  /** The model with the base URL its sign-in gives it, as `Models.applyAuth` makes it. */
  model: Model<Api>
  context: TranscriptContext
  /** The request's options with its key and headers, less its signal and callbacks. */
  options: Record<string, unknown>
}

/** What the consumer tells the thread: what the reply is so far, or the reply. Neither: alive. */
export type OffloadedProgress = { partial?: AssistantMessage; final?: AssistantMessage }

/** What the thread answers it: whether to stop. A request the thread does not know is a 410. */
export type OffloadedAnswer = { stop: boolean }

/** Where a deployment sends its threads' requests to a model to be made. */
export type ModelOffload = {
  /** The providers the consumer has, and so can make requests of. Others are made in the thread. */
  readonly providers: ReadonlySet<string>
  /** Put the request on its way: the consumer asks `threadId` for request `jobId`. */
  send(threadId: string, jobId: string): Promise<void>
  /**
   * Which requests the thread makes itself instead, from its alarm all the same (`startsReply`
   * on Cloudflare). Without it, every request a consumer can make is sent.
   */
  readonly makesHere?: (context: RequestContext) => boolean
}

/** What `ModelOffload.makesHere` is shown of a request: its messages, by their role. */
export type RequestContext = { readonly messages: readonly { readonly role: string }[] }

/**
 * Whether a request starts a reply to a person: the last message it is made with is theirs, and
 * not a tool's result. The first request of a run is, and so is a retry of it, and one made after
 * a message was steered into the run. A person is waiting for its first word.
 */
export function startsReply(context: RequestContext): boolean {
  return context.messages.at(-1)?.role === "user"
}

/** How often the consumer tells the thread what the reply has come to, when it has changed. */
export const PROGRESS_MS = 1_000
/**
 * How often the consumer tells the thread it is still at work when nothing has changed. Well
 * inside the ten seconds after which the runtime hibernates an object that nothing asks anything
 * of: one that hibernated would lose the stream it keeps in memory.
 */
export const HEARTBEAT_MS = 3_000
/**
 * How long the thread waits to hear from a request's consumer, first or again, before it gives the
 * request up as a request that timed out (which the retry policy tries again). A consumer that
 * stopped (a crash, its invocation's limit) says nothing more, and only this ends its request.
 * The model's own silence is the consumer's to judge (`MODEL_IDLE_MS`).
 */
export const OFFLOAD_SILENT_MS = 60_000
/**
 * How often the thread wakes itself while a request waits for its consumer to take it. Until the
 * consumer asks for it, nothing else asks anything of the object, and a Workflow instance can sit
 * queued for a minute and more (seen: 10 to 95 s): an object left alone that long is unloaded,
 * the request it keeps in memory with it, and the run, taken up again, makes the request anew,
 * which waits in the same queue. Three of those ended runs as "cut off" (`thread/limits.ts`).
 */
export const CLAIM_WAIT_WAKE_MS = HEARTBEAT_MS

/**
 * Options a request can carry to the consumer: data only, its signal and callbacks left behind.
 * pi-durable passes every request an `onPayload` that runs its `beforeProviderRequest` hooks on
 * the provider's payload. Nothing in Do Code registers one, so it changes nothing, and a request
 * made elsewhere goes without it.
 */
const LEFT_BEHIND = new Set(["signal", "onProviderStreamEvent", "onPayload"])

/** The options as they travel, or undefined when one of them cannot: a callback of the caller's. */
export function portableOptions(
  options: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options ?? {})) {
    if (LEFT_BEHIND.has(key) || value === undefined) continue
    if (typeof value === "function") return undefined
    out[key] = value
  }
  return out
}

/** A reply that failed with `text`, with what had been written of it by then. */
export function failedReply(
  model: Pick<Model<Api>, "api" | "provider" | "id">,
  text: string,
  partial?: AssistantMessage,
  stopReason: "error" | "aborted" = "error",
): AssistantMessage {
  const message: AssistantMessage = {
    ...(partial === undefined
      ? {
          role: "assistant" as const,
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        }
      : structuredClone(partial)),
    stopReason,
    timestamp: Date.now(),
  }
  if (stopReason === "error") message.errorMessage = text
  else delete message.errorMessage
  return message
}

/** The event that ends a stream with `message`. */
function endEvent(message: AssistantMessage): AssistantMessageEvent {
  return message.stopReason === "error" || message.stopReason === "aborted"
    ? { type: "error", reason: message.stopReason, error: message }
    : {
        type: "done",
        reason: message.stopReason as "stop" | "length" | "toolUse",
        message,
      }
}

/**
 * The event a reply so far is pushed as. The consumer sends what the reply has come to, not each
 * piece of it, so the event is an update of its last part with no delta of its own: whoever reads
 * a stream for its `partial`, as pi-durable does, reads it as it would the last of those pieces.
 */
function progressEvent(partial: AssistantMessage): AssistantMessageEvent | undefined {
  const index = partial.content.length - 1
  const last = partial.content[index]
  if (last === undefined) return { type: "start", partial }
  if (last.type === "text") return { type: "text_delta", contentIndex: index, delta: "", partial }
  if (last.type === "thinking") {
    return { type: "thinking_delta", contentIndex: index, delta: "", partial }
  }
  return { type: "toolcall_delta", contentIndex: index, delta: "", partial }
}

type Job = {
  readonly id: string
  readonly model: Model<Api>
  readonly stream: AssistantMessageEventStream
  /** Until the consumer has taken it: then it is held by nobody here but the stream. */
  request: OffloadedRequest | undefined
  heardAt: number
  partial: AssistantMessage | undefined
  /** When the stream was ended here, by a stop or for silence: the consumer is told to stop. */
  endedAt: number | undefined
  /** Started and not yet sent to be made: it is, when the actor next wakes (`sendAt`). */
  unsent: boolean
  /**
   * For a request made here (`startHere`): what makes it, with the signal that lets it go.
   * Nothing elsewhere tells of such a one, so nothing here gives it up for its silence.
   */
  readonly here?: (signal: AbortSignal) => AssistantMessageEventStream
  readonly letGo?: AbortController
}

export type OffloadedRequestsOptions = {
  readonly offload: ModelOffload
  /** The thread the requests are of, as the consumer is to address it. */
  readonly threadId: () => string
  readonly now: () => number
  readonly silentMs?: number
  /**
   * Told when a request starts or ends, so the thread can decide when next to wake: at once, when
   * one is to be sent (`sendAt`).
   */
  readonly changed?: () => void
  readonly onReport?: (error: unknown) => void
}

/**
 * A thread's requests that are being made elsewhere: each a stream in memory, fed from what the
 * consumer tells it (`deliver`). No timer is set here: a request the consumer stopped telling
 * about is ended by `expire`, which the thread calls when it wakes, at `checkAt` at the latest.
 */
export class OffloadedRequests {
  readonly #options: OffloadedRequestsOptions
  readonly #jobs = new Map<string, Job>()

  constructor(options: OffloadedRequestsOptions) {
    this.#options = options
  }

  get #silentMs(): number {
    return this.#options.silentMs ?? OFFLOAD_SILENT_MS
  }

  /** Whether a request to `model` with `options` can be made elsewhere. */
  takes(
    model: Pick<Model<Api>, "provider">,
    options: Record<string, unknown> | undefined,
  ): boolean {
    return (
      this.#options.offload.providers.has(model.provider) && portableOptions(options) !== undefined
    )
  }

  /** Whether a request the consumer could make is made here instead (`ModelOffload.makesHere`). */
  makesHere(context: RequestContext): boolean {
    return this.#options.offload.makesHere?.(context) === true
  }

  /** How many requests are being made elsewhere now. */
  get waiting(): number {
    let count = 0
    for (const job of this.#jobs.values()) {
      if (job.endedAt === undefined && job.here === undefined) count++
    }
    return count
  }

  /** How many requests are waiting for their consumer to take them: nobody else keeps the actor. */
  get unclaimed(): number {
    let count = 0
    for (const job of this.#jobs.values()) {
      if (job.endedAt === undefined && job.request !== undefined) count++
    }
    return count
  }

  /** Put a request on its way and return its stream. */
  start(
    name: StreamName,
    model: Model<Api>,
    context: TranscriptContext,
    options: StreamOptions & Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): AssistantMessageEventStream {
    const id = crypto.randomUUID()
    const stream = new AssistantMessageEventStream()
    const job: Job = {
      id,
      model,
      stream,
      request: { name, model, context, options: portableOptions(options) ?? {} },
      heardAt: this.#options.now(),
      partial: undefined,
      endedAt: undefined,
      // Sent when the actor next wakes (`sendWaiting`), and not from here: see `sendAt`.
      unsent: true,
    }
    return this.#add(job, signal)
  }

  /**
   * Make a request here, and return its stream: `make` is called when the actor next wakes, from
   * its alarm, as a request to be sent is sent (`sendAt`), with a signal that lets it go when the
   * request is stopped or the actor goes. Its events are passed on as they come.
   */
  startHere(
    model: Model<Api>,
    make: (signal: AbortSignal) => AssistantMessageEventStream,
    signal: AbortSignal | undefined,
  ): AssistantMessageEventStream {
    const job: Job = {
      id: crypto.randomUUID(),
      model,
      stream: new AssistantMessageEventStream(),
      request: undefined,
      heardAt: this.#options.now(),
      partial: undefined,
      endedAt: undefined,
      unsent: true,
      here: make,
      letGo: new AbortController(),
    }
    return this.#add(job, signal)
  }

  #add(job: Job, signal: AbortSignal | undefined): AssistantMessageEventStream {
    this.#jobs.set(job.id, job)
    const stopped = () => this.#end(job, failedReply(job.model, "", job.partial, "aborted"))
    if (signal?.aborted) {
      stopped()
      return job.stream
    }
    signal?.addEventListener("abort", stopped, { once: true })
    void job.stream.result().finally(() => signal?.removeEventListener("abort", stopped))
    this.#options.changed?.()
    return job.stream
  }

  /** Make a request here (`startHere`), and pass on what comes of it. Not waited for. */
  async #makeHere(job: Job, make: (signal: AbortSignal) => AssistantMessageEventStream) {
    try {
      const made = make(job.letGo!.signal)
      for await (const event of made) {
        if (job.endedAt !== undefined) return
        if ("partial" in event) job.partial = event.partial
        if (event.type !== "done" && event.type !== "error") job.stream.push(event)
      }
      this.#end(job, await made.result())
    } catch (error) {
      this.#end(
        job,
        failedReply(job.model, error instanceof Error ? error.message : String(error), job.partial),
      )
    }
  }

  /**
   * When the requests started since the actor last woke are to be sent: now, when there are any.
   * A request is started where the run goes on, and the run goes on in whatever call told the
   * thread the reply before: the last request's consumer's. Cloudflare counts a chain of calls
   * from one Worker to another (the thread to the Workflow it starts, the Workflow to the thread)
   * and fails every call past the sixteenth, a D1 query or the start of a Workflow alike, so a run
   * of many turns that started each request from the call before would fail after a few. The
   * actor's alarm is a call nobody made: what it starts begins a chain of its own.
   */
  sendAt(): number | null {
    let at: number | null = null
    for (const job of this.#jobs.values()) {
      if (job.unsent === true && job.endedAt === undefined && (at === null || job.heardAt < at)) {
        at = job.heardAt
      }
    }
    return at
  }

  /** Send the requests started since the actor last woke: from its alarm (`sendAt`). */
  async sendWaiting(): Promise<void> {
    const sending: Promise<void>[] = []
    for (const job of this.#jobs.values()) {
      if (job.unsent !== true) continue
      job.unsent = false
      if (job.endedAt !== undefined) continue
      if (job.here !== undefined) {
        // Started here, in the alarm's own chain of calls, and not waited for: the reply is.
        void this.#makeHere(job, job.here)
        continue
      }
      sending.push(
        this.#options.offload.send(this.#options.threadId(), job.id).catch((error: unknown) => {
          this.#options.onReport?.(error)
          // Never sent: nobody will ask for it, and the next try may get through.
          this.#end(
            job,
            failedReply(
              job.model,
              `The request to the model could not be sent (connection error): ${error instanceof Error ? error.message : String(error)}`,
            ),
          )
          this.#jobs.delete(job.id)
        }),
      )
    }
    await Promise.all(sending)
  }

  /** The request, for its consumer: once. Undefined when it is not known here or was taken. */
  claim(id: string): OffloadedRequest | undefined {
    const job = this.#jobs.get(id)
    if (job === undefined || job.endedAt !== undefined || job.request === undefined) {
      return undefined
    }
    const request = job.request
    job.request = undefined
    job.heardAt = this.#options.now()
    return request
  }

  /** What the consumer says of a request. Undefined when the request is not known here. */
  deliver(id: string, progress: OffloadedProgress): OffloadedAnswer | undefined {
    const job = this.#jobs.get(id)
    // One made here is told of by nobody elsewhere.
    if (job === undefined || job.here !== undefined) return undefined
    if (job.endedAt !== undefined) {
      // Stopped, or given up on, here: the consumer is told, and the request is forgotten.
      this.#jobs.delete(id)
      return { stop: true }
    }
    job.heardAt = this.#options.now()
    if (progress.final !== undefined) {
      this.#end(job, progress.final)
      this.#jobs.delete(id)
      return { stop: false }
    }
    if (progress.partial !== undefined) {
      job.partial = progress.partial
      const event = progressEvent(progress.partial)
      if (event !== undefined) job.stream.push(event)
    }
    return { stop: false }
  }

  /** When `expire` next has something to do, if ever. */
  checkAt(): number | null {
    let at: number | null = null
    for (const job of this.#jobs.values()) {
      if (job.here !== undefined) continue
      const due = (job.endedAt ?? job.heardAt) + this.#silentMs
      if (at === null || due < at) at = due
    }
    return at
  }

  /**
   * End the requests whose consumer has said nothing for `silentMs`, as requests that timed out,
   * and forget the ended ones whose consumer never came back to be told.
   */
  expire(): void {
    const now = this.#options.now()
    for (const job of [...this.#jobs.values()]) {
      if (job.here !== undefined) continue
      if (job.endedAt !== undefined) {
        if (now - job.endedAt >= this.#silentMs) this.#jobs.delete(job.id)
        continue
      }
      if (now - job.heardAt < this.#silentMs) continue
      const seconds = Math.round(this.#silentMs / 1000)
      const text =
        job.request !== undefined
          ? `The request to the model timed out: it was not taken up within ${seconds} s.`
          : `The request to the model timed out: nothing was heard of it for ${seconds} s.`
      this.#end(job, failedReply(job.model, text, job.partial))
    }
  }

  /** Let go of every request: the actor is going. Their consumers are told so when they ask. */
  dispose(): void {
    for (const job of this.#jobs.values()) {
      if (job.endedAt === undefined) {
        this.#end(job, failedReply(job.model, "", job.partial, "aborted"))
      }
    }
    this.#jobs.clear()
  }

  #end(job: Job, message: AssistantMessage): void {
    if (job.endedAt !== undefined) return
    job.endedAt = this.#options.now()
    job.request = undefined
    if (job.here !== undefined) {
      // Nobody elsewhere is to be told: the request is let go of, and forgotten.
      job.letGo?.abort()
      this.#jobs.delete(job.id)
    }
    job.stream.push(endEvent(message))
    job.stream.end(message)
    this.#options.changed?.()
  }
}

/** How a consumer reaches the thread a request is of. */
export type OffloadedThread = {
  claim(): Promise<OffloadedRequest | undefined>
  /** Undefined: the thread no longer knows the request. */
  deliver(progress: OffloadedProgress): Promise<OffloadedAnswer | undefined>
}

export type RunOffloadedOptions = {
  readonly thread: OffloadedThread
  /** The provider of the deployment's that makes a request to `model`, where it has one. */
  readonly provider: (model: Model<Api>) => Provider | undefined
  /**
   * Wrap the provider's stream in the deployment's limits: given up on after `MODEL_IDLE_MS` with
   * nothing coming of it, as the thread does with the requests it makes itself.
   */
  readonly guard?: (
    model: Model<Api>,
    signal: AbortSignal,
    start: (signal: AbortSignal, heard: () => void) => AssistantMessageEventStream,
  ) => AssistantMessageEventStream
  readonly progressMs?: number
  readonly heartbeatMs?: number
  /** Pauses before each new try at telling the thread the reply. */
  readonly finalRetryMs?: readonly number[]
  readonly onReport?: (error: unknown) => void
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * Make one request a thread put on the queue: ask the thread for it, stream it from the provider,
 * tell the thread what the reply has come to about once a second (the first of it at once) and
 * the reply at the end. The request is let go of as soon as the thread says to stop or no longer
 * knows it.
 */
/** What came of one request a consumer made: for its log line. */
export type OffloadedOutcome = {
  /** `gone`: the thread no longer knew it. `stopped`: told to stop. Otherwise the reply's end. */
  ended: "gone" | "stopped" | AssistantMessage["stopReason"]
  /** How many times the thread was told how it went, the reply included. */
  told: number
  ms: number
}

export async function runOffloaded(options: RunOffloadedOptions): Promise<OffloadedOutcome> {
  const began = Date.now()
  const request = await options.thread.claim()
  // Taken already, stopped, or of an actor that is gone: there is nothing to make.
  if (request === undefined) return { ended: "gone", told: 0, ms: Date.now() - began }
  const { model, context, name } = request
  const stop = new AbortController()
  const provider = options.provider(model)
  if (provider === undefined) {
    await tellFinal(
      options,
      failedReply(model, `The model worker has no provider ${model.provider}.`),
    )
    return { ended: "error", told: 1, ms: Date.now() - began }
  }
  const start = (signal: AbortSignal, heard: () => void) =>
    (
      provider[name] as (
        model: Model<Api>,
        context: TranscriptContext,
        options: Record<string, unknown>,
      ) => AssistantMessageEventStream
    )(model, context, {
      ...request.options,
      signal,
      onProviderStreamEvent: () => heard(),
    })
  let stream: AssistantMessageEventStream
  try {
    stream =
      options.guard === undefined
        ? start(stop.signal, () => {})
        : options.guard(model, stop.signal, start)
  } catch (error) {
    await tellFinal(
      options,
      failedReply(model, error instanceof Error ? error.message : String(error)),
    )
    return { ended: "error", told: 1, ms: Date.now() - began }
  }
  const progressMs = options.progressMs ?? PROGRESS_MS
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
  let partial: AssistantMessage | undefined
  let version = 0
  let told = 0
  let toldAt = Date.now()
  let telling: Promise<void> | undefined
  let tellings = 0
  let gone = false
  let streaming = true
  // The first of the reply that says anything is told at once, not on the next tick: it is the
  // wait a person sees. Undefined until there is one, true while it waits to be told.
  let first: boolean | undefined
  const tell = () => {
    if (telling !== undefined || stop.signal.aborted || !streaming) return
    const now = Date.now()
    if (version === told && now - toldAt < heartbeatMs) return
    const sending = version
    // Copied now: the provider goes on changing its partial.
    const progress: OffloadedProgress =
      version === told || partial === undefined ? {} : { partial: structuredClone(partial) }
    const carriesFirst = first === true && progress.partial !== undefined
    let again = false
    telling = options.thread
      .deliver(progress)
      .then((answer) => {
        told = sending
        toldAt = Date.now()
        tellings++
        if (carriesFirst) first = false
        // What was on its way when the first came was older: the first follows it at once.
        else again = first === true
        if (answer === undefined) gone = true
        if (answer === undefined || answer.stop)
          stop.abort(new Error("The thread let the request go"))
      })
      .catch((error: unknown) => {
        // Told next time; a thread that stays out of reach gives the request up itself.
        options.onReport?.(error)
      })
      .finally(() => {
        telling = undefined
        if (again) tell()
      })
  }
  const ticking = setInterval(tell, progressMs)
  let final: AssistantMessage
  try {
    for await (const event of stream) {
      if ("partial" in event) {
        partial = event.partial
        version++
        if (first === undefined && saysAnything(partial)) {
          first = true
          tell()
        }
      }
    }
    final = await stream.result()
  } catch (error) {
    final = failedReply(model, error instanceof Error ? error.message : String(error), partial)
  } finally {
    streaming = false
    clearInterval(ticking)
  }
  await telling
  // Let go of by the thread: it has its own ending already.
  if (stop.signal.aborted) {
    return { ended: gone ? "gone" : "stopped", told: tellings, ms: Date.now() - began }
  }
  const answer = await tellFinal(options, final)
  // Stopped by the thread, or of an actor that went, while the reply was being told.
  const ended = answer === null ? "gone" : answer?.stop === true ? "stopped" : final.stopReason
  return { ended, told: tellings + 1, ms: Date.now() - began }
}

/** Tell the thread the reply: its answer, null when it no longer knew the request, else undefined. */
async function tellFinal(
  options: RunOffloadedOptions,
  final: AssistantMessage,
): Promise<OffloadedAnswer | null | undefined> {
  const waits = options.finalRetryMs ?? [1_000, 3_000, 10_000]
  for (let attempt = 0; ; attempt++) {
    try {
      return (await options.thread.deliver({ final })) ?? null
    } catch (error) {
      const wait = waits[attempt]
      if (wait === undefined) {
        // The thread gives the request up as one it heard nothing of, and tries again.
        options.onReport?.(error)
        return undefined
      }
      await pause(wait)
    }
  }
}

/**
 * The providers a request made outside its thread can be made with, by id: the deployment's own
 * first, as a thread has them, then those people sign in to (`extra`).
 */
export function offloadProviders(
  models: DeploymentModels,
  extra: readonly Provider[] = [],
): Map<string, Provider> {
  const found = new Map<string, Provider>()
  for (const provider of models.models.getProviders()) found.set(provider.id, provider)
  for (const provider of extra) if (!found.has(provider.id)) found.set(provider.id, provider)
  return found
}

/** A thread's end of request `job`, reached through the deployment's threads. */
export function offloadedThread(
  threads: ActorNamespace,
  threadId: string,
  job: string,
): OffloadedThread {
  const thread = threads.get(threadId)
  const call = (step: string, body: unknown) =>
    thread.fetch(
      new Request(`http://thread/model/${step}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
  return {
    claim: async () => {
      // Asked again a couple of times: an object being moved, or one that is loading, may fail
      // to answer once. Nothing is made until it hands the request over, so asking is safe.
      for (let attempt = 0; ; attempt++) {
        let response: Response | undefined
        try {
          response = await call("claim", { job })
        } catch (error) {
          if (attempt >= 2) throw error
        }
        if (response?.status === 410) return undefined
        if (response?.ok) return ((await response.json()) as { request: OffloadedRequest }).request
        if (attempt >= 2) {
          throw new Error(`The thread did not hand the request over (${response?.status})`)
        }
        await pause(500 * (attempt + 1))
      }
    },
    deliver: async (progress) => {
      const response = await call("progress", { job, ...progress })
      if (response.status === 410) return undefined
      if (!response.ok) {
        throw new Error(`The thread did not take the request's progress (${response.status})`)
      }
      return (await response.json()) as OffloadedAnswer
    },
  }
}

/** Make request `job` of thread `threadId`, with the deployment's providers and limits. */
export function makeOffloaded(input: {
  readonly threads: ActorNamespace
  readonly threadId: string
  readonly job: string
  readonly providers: ReadonlyMap<string, Provider>
  /** How long the model may say nothing before the request is given up on (`MODEL_IDLE_MS`). */
  readonly idleMs?: number
  readonly onReport?: (error: unknown) => void
}): Promise<OffloadedOutcome> {
  const idleMs = input.idleMs ?? MODEL_IDLE_MS
  return runOffloaded({
    thread: offloadedThread(input.threads, input.threadId, input.job),
    provider: (model) => input.providers.get(model.provider),
    guard: (model, signal, start) =>
      silenceGuard(model, signal, idleMs, async (inner, heard) => ({
        stream: start(inner, heard),
        timed: true,
      })),
    ...(input.onReport === undefined ? {} : { onReport: input.onReport }),
  })
}

/**
 * Requests made in the same process, off the thread's actor, through the same doors as a
 * Workflow's: for a Node deployment under test (`DOCODE_MODEL_OFFLOAD=inline`), so that what the
 * thread does with a request made elsewhere is tried without Cloudflare.
 */
export function inlineOffload(input: {
  readonly threads: () => ActorNamespace
  readonly providers: ReadonlyMap<string, Provider>
  readonly idleMs?: number
  readonly onReport?: (error: unknown) => void
  /** Told of each request as it is sent. */
  readonly seen?: (job: string) => void
  /** Runs the making of each, for a test that tells what it does from what the thread does. */
  readonly run?: (make: () => Promise<void>) => Promise<void>
  /** Which requests the thread makes itself (`ModelOffload.makesHere`). Default: none. */
  readonly makesHere?: (context: RequestContext) => boolean
}): ModelOffload {
  return {
    providers: new Set(input.providers.keys()),
    ...(input.makesHere === undefined ? {} : { makesHere: input.makesHere }),
    send: async (threadId, job) => {
      input.seen?.(job)
      // Not waited for: the thread's request returns, as a Workflow's creation does.
      const make = () =>
        makeOffloaded({ ...input, threads: input.threads(), threadId, job }).then(() => undefined)
      setTimeout(() => {
        ;(input.run === undefined ? make() : input.run(make)).catch((error: unknown) =>
          input.onReport?.(error),
        )
      }, 0)
    },
  }
}
