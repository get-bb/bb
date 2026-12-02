import type { ModelOption } from "@do-code/protocol"
import { DeadlineError, isTransientError } from "@do-code/runtime"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type FauxProviderHandle,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AuthContext,
  type Credential,
  type CredentialStore,
  type Model,
  type StreamOptions,
} from "@earendil-works/pi-ai"
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import {
  createModels,
  getSupportedThinkingLevels,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai/models"
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"
import type { ModelRef } from "@earendil-works/pi-durable"
import type { OffloadedRequests, RequestContext } from "./model-offload.ts"

/** What a feature that asks OpenRouter something on its own needs: the key and which model. */
export type SideModel = { readonly apiKey: string; readonly model: string }

/** OpenRouter models suggested first in the picker. Ones the catalog lacks are dropped. */
const CURATED = [
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-5.5",
  "anthropic/claude-haiku-5.5",
  "openai/gpt-5.1",
  "google/gemini-3.8-flash",
  "moonshotai/kimi-k3",
]

export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-sonnet-5.5"
/**
 * Reads web search results when no search model is configured. Reading a handful of pages and
 * reporting what they say does not need the agent's own model, and one search with it cost
 * about eight cents when measured.
 */
const DEFAULT_SEARCH_MODEL = "anthropic/claude-haiku-4.5"

/**
 * The model that is asked whether an agent meant to stop. It reads one message against what was
 * asked and answers with a word, but a wrong "carry on" would push an agent past a question it
 * had put to its user, so it has to judge well. Tried on 2026-10-06 on twelve endings: this one
 * was right on all of them, four times over, at about a thirteenth of the search model's
 * price; the still cheaper `openai/gpt-4.1-nano` got a third of them wrong.
 */
export const DEFAULT_JUDGE_MODEL = "mistralai/mistral-small-3.2-24b-instruct"

export type DeploymentModels = {
  readonly models: Models
  /** `provider/modelId` used when nobody has chosen one. */
  readonly defaultModel: string
  readonly options: readonly ModelOption[]
  /** How the deployment's own key is read. Absent with the echo model, which needs none. */
  readonly authContext?: AuthContext
  /** Present only for the built-in echo model, so tests can script its answers. */
  readonly faux?: FauxProviderHandle
  /** What web search needs. Absent without a model key: there is nothing to search with. */
  readonly webSearch?: SideModel
  /** What judging whether an agent meant to stop needs. Absent without a model key. */
  readonly judge?: SideModel
}

export type ModelsConfig = {
  /** Without a key the deployment runs on a built-in echo model, which is enough to try the app. */
  readonly openrouterApiKey?: string
  /** OpenRouter model id, for example `anthropic/claude-sonnet-5.5`. */
  readonly defaultModel?: string
  /** The echo model's context window, where it is not pi-ai's default (`DOCODE_ECHO_CONTEXT_WINDOW`). */
  readonly echoContextWindow?: number | undefined
  /** How fast the echo model writes, in tokens a second (`DOCODE_ECHO_TOKENS_PER_SECOND`). Default 60. */
  readonly echoTokensPerSecond?: number | undefined
  /**
   * The echo model under another provider, id and name (`DOCODE_ECHO_MODEL`,
   * `provider/id|Name`), for pictures of the app that show a real model's name and mark.
   */
  readonly echoModel?:
    { readonly provider: string; readonly id: string; readonly name: string } | undefined
  /** Written-out replies of the echo model, by the message they answer (`DOCODE_ECHO_REPLIES`). */
  readonly echoReplies?: Readonly<Record<string, EchoReply>> | undefined
  /** OpenRouter model id that reads web search results. Default: a small, fast model. */
  readonly searchModel?: string
  /** OpenRouter model id that judges whether an agent meant to stop. Default: a small one. */
  readonly judgeModel?: string
}

/** `provider/modelId` to a pi-durable model reference. The provider is the first path segment. */
export function parseModel(model: string): ModelRef {
  const slash = model.indexOf("/")
  if (slash === -1) throw new Error(`Model "${model}" is not of the form provider/model`)
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) }
}

export function formatModel(ref: ModelRef): string {
  return `${ref.provider}/${ref.modelId}`
}

/**
 * A written-out reply of the echo model: markdown, or the tools it calls first (one turn each),
 * then what it thinks and writes.
 */
export type EchoReply =
  | string
  | {
      readonly tools?: readonly { readonly name: string; readonly args: Record<string, unknown> }[]
      readonly thinking?: string
      readonly text: string
    }
  /** A reply that fails with these words, the way a provider's does: its limit, say. */
  | { readonly fail: string }

/** The echo model's next step in a written-out reply, `done` tool calls into it. */
function scripted(reply: EchoReply, done: number) {
  if (typeof reply === "string") return fauxAssistantMessage(reply)
  if ("fail" in reply) {
    return fauxAssistantMessage([], { stopReason: "error", errorMessage: reply.fail })
  }
  const next = reply.tools?.[done]
  if (next !== undefined) {
    return fauxAssistantMessage(
      [fauxToolCall(next.name, next.args as Parameters<typeof fauxToolCall>[1])],
      { stopReason: "toolUse" },
    )
  }
  return fauxAssistantMessage(
    reply.thinking === undefined
      ? reply.text
      : [fauxThinking(reply.thinking), fauxText(reply.text)],
  )
}

type EchoContext = {
  messages: readonly {
    role: string
    content: unknown
    toolName?: string
    sections?: Record<string, string | null>
    toolsAdded?: readonly { name: string }[]
    toolsRemoved?: readonly (string | { name: string })[]
  }[]
}

const blockText = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block: { type: string; text?: string }) =>
      block.type === "text" && !block.text?.startsWith("<meta ") ? (block.text ?? "") : "",
    )
    .join("")
}

/**
 * What the echo model answers. It repeats the last user message, with two affordances for trying
 * the app without a model key: a message of the form `/tool <name> <json arguments>` makes it call
 * that tool and then report the result (a tool it is not offered yet it first loads with
 * `load_tools`, as a model would one it is told of only by name), `/fail <error>` makes the reply fail with that error,
 * the way a model provider's would, `/saw <words>` says whether the note the server added to the
 * message for the model holds those words, `/empty` makes the reply a message with nothing in it, which
 * a model sends now and then (`/empty <n>` answers that way n times in a row: to the message,
 * and to the notes for the model alone that follow it), and `/prompt` names the sections of what a model would
 * have been told before the conversation (`/prompt <key>` shows one): the way to see what a
 * plugin's prompt section adds. `/tools` names the tools it is offered. A message with a reply in `replies` gets that reply
 * (`EchoReply`). `/hang` makes it send
 * nothing at all until it is let go of, as a provider whose stream never comes does (`/hang <n>`
 * does that to the first n tries, and answers the next). A `/tool` message with a last line
 * `/times <n>` calls the tool n times, one turn each, all in one run: a long run, as a model's
 * that works through many steps. A message whose last line is `/reply <words>` is answered with
 * exactly those words.
 */
/** A last line of a `/tool` message that makes the reply after the tool's result fail. */
const THEN_FAIL = /\n\/then-fail\s+([^\n]+)\s*$/
/** A last line of a `/tool` message that has the tool called that many times, a turn each. */
const TIMES = /\n\/times\s+(\d+)\s*$/
/** What such a reply had written when it broke off: long enough to take a second or two. */
const BROKEN_OFF = `Looking at what the tool returned, I ${"am still working out what it means and ".repeat(14)}I`

/** The tool that loads the tools a model is told of only by name (`thread/deferred.ts`). */
const LOAD_TOOLS = "load_tools"
/** A `/tool <name> <json>` message. */
const TOOL_COMMAND = /^\/tool\s+(\w+)\s+(\{[\s\S]*\})\s*$/

/**
 * The names of the tools a request offers, kept as what each system entry took away and added:
 * in that order, as pi-ai replays them, since a tool given again is taken away and added.
 */
function offeredTools(context: EchoContext): Set<string> {
  const names = new Set<string>()
  for (const message of context.messages) {
    for (const tool of message.toolsRemoved ?? []) {
      names.delete(typeof tool === "string" ? tool : tool.name)
    }
    for (const tool of message.toolsAdded ?? []) names.add(tool.name)
  }
  return names
}

function echoAnswer(context: EchoContext, replies?: Readonly<Record<string, EchoReply>>) {
  // Prompt changes are recorded as system entries, which can follow a tool result.
  const last = context.messages.findLast((message) => message.role !== "system")
  // A written-out reply to the last thing a person said, where one is configured: its next step.
  const said = context.messages.findLastIndex(
    (message) => message.role === "user" && blockText(message.content) !== "",
  )
  const reply = replies?.[blockText(context.messages[said]?.content).trim()]
  if (reply !== undefined && (last?.role === "toolResult" || last === context.messages[said])) {
    const done = context.messages
      .slice(said)
      .filter((message) => message.role === "toolResult").length
    return scripted(reply, done)
  }
  if (last?.role === "toolResult" && last.toolName === LOAD_TOOLS) {
    // It loaded the tool a `/tool` message named, as a model would before calling it: now the call.
    const asked = TOOL_COMMAND.exec(
      blockText(
        context.messages.findLast(
          (message) => message.role === "user" && blockText(message.content) !== "",
        )?.content,
      )
        .replace(THEN_FAIL, "")
        .replace(TIMES, ""),
    )
    if (asked && asked[1] !== LOAD_TOOLS) {
      return fauxAssistantMessage([fauxToolCall(asked[1]!, JSON.parse(asked[2]!))], {
        stopReason: "toolUse",
      })
    }
  }
  if (last?.role === "toolResult") {
    // `/tool <name> <json>` with a last line `/then-fail <error>`: the reply after the tool's
    // result fails with that error after some of it was written, the way a provider's does
    // when its stream breaks off mid-answer.
    const asked = blockText(
      context.messages.findLast(
        (message) => message.role === "user" && blockText(message.content) !== "",
      )?.content,
    )
    // `/times <n>`: called again until it has been called n times since the message.
    const times = TIMES.exec(asked)
    const command = TOOL_COMMAND.exec(asked.replace(TIMES, ""))
    if (times && command) {
      const since = context.messages.slice(
        context.messages.findLastIndex(
          (message) => message.role === "user" && blockText(message.content) !== "",
        ),
      )
      const calls = since.filter(
        (message) => message.role === "toolResult" && message.toolName === command[1],
      ).length
      if (calls < Number(times[1])) {
        return fauxAssistantMessage([fauxToolCall(command[1]!, JSON.parse(command[2]!))], {
          stopReason: "toolUse",
        })
      }
    }
    const broken = THEN_FAIL.exec(asked)
    if (broken) {
      return fauxAssistantMessage([fauxThinking(BROKEN_OFF)], {
        stopReason: "error",
        errorMessage: broken[1]!.trim(),
      })
    }
    return fauxAssistantMessage(`The tool returned:\n\n${blockText(last.content)}`)
  }
  // Asked for silence: the turns it has had since are the notes that followed the message, and
  // it says nothing until it has had as many as were asked for.
  const real = context.messages.findLastIndex(
    (message) => message.role === "user" && blockText(message.content) !== "",
  )
  const empty = /^\/empty(?:\s+(\d+))?\s*$/.exec(blockText(context.messages[real]?.content))
  if (empty) {
    const notes = context.messages.slice(real + 1).filter((message) => message.role === "user")
    if (notes.length < Math.max(1, Number(empty[1] ?? 1))) return fauxAssistantMessage([])
  }
  // A note for the model alone, such as word that a command it left running has ended, gives
  // it a turn with nothing a person said. It says so and stops: answering the last thing a
  // person said again would run a `/tool` message twice.
  if (last?.role === "user" && blockText(last.content) === "") {
    return fauxAssistantMessage("Noted.")
  }
  // The newest thing said to it.
  const user = context.messages.findLast(
    (message) => message.role === "user" && blockText(message.content) !== "",
  )
  const text = blockText(user?.content)
  const failure = /^\/fail\s+([\s\S]+)$/.exec(text)
  if (failure) {
    return fauxAssistantMessage([], { stopReason: "error", errorMessage: failure[1]!.trim() })
  }
  // What it is offered, by name: the way to see that a tool is kept from the model.
  if (/^\/tools\s*$/.test(text)) {
    // Like the prompt, they are kept as what each system entry added and took away.
    const names = offeredTools(context)
    return fauxAssistantMessage(`The tools offered: ${[...names].sort().join(", ")}`)
  }
  const prompt = /^\/prompt(?:\s+(\S+))?\s*$/.exec(text)
  if (prompt) {
    // The prompt is kept as patches to its sections, one per system entry: replay them.
    const sections = new Map<string, string>()
    for (const message of context.messages) {
      for (const [key, value] of Object.entries(message.sections ?? {})) {
        if (value === null) sections.delete(key)
        else sections.set(key, value)
      }
    }
    // The whole prompt is long, so it is asked for a section at a time.
    const wanted = prompt[1]
    if (wanted === undefined) {
      return fauxAssistantMessage(`The prompt's sections: ${[...sections.keys()].join(", ")}`)
    }
    const found = [...sections].filter(([key]) => key.includes(wanted))
    return fauxAssistantMessage(
      found.map(([, value]) => value).join("\n\n") || `The prompt has no section "${wanted}".`,
    )
  }
  // Whether the server's note on the last message holds some words: for what is put in front
  // of the model and not in front of the person.
  const saw = /^\/saw\s+([\s\S]+)$/.exec(text)
  if (saw) {
    const note = Array.isArray(user?.content)
      ? user.content
          .map((block) =>
            block.type === "text" && block.text.startsWith("<meta ") ? block.text : "",
          )
          .join("\n")
      : ""
    return fauxAssistantMessage(note.includes(saw[1]!.trim()) ? "Seen." : "Not seen.")
  }
  // A message whose last line is `/reply <words>` is answered with exactly those words, as a
  // model told to say just that would: a scheduled run's `[SILENT]`, after the preamble.
  const exactly = /\n\/reply ([^\n]+)\s*$/.exec(text)
  if (exactly) return fauxAssistantMessage(exactly[1]!.trim())
  const command = TOOL_COMMAND.exec(text.replace(THEN_FAIL, "").replace(TIMES, ""))
  if (command) {
    try {
      const args = JSON.parse(command[2]!)
      // A tool it is told of only by name is loaded first, as a model would, and called after.
      const offered = offeredTools(context)
      if (!offered.has(command[1]!) && offered.has(LOAD_TOOLS)) {
        return fauxAssistantMessage([fauxToolCall(LOAD_TOOLS, { names: [command[1]!] })], {
          stopReason: "toolUse",
        })
      }
      return fauxAssistantMessage([fauxToolCall(command[1]!, args)], { stopReason: "toolUse" })
    } catch {
      return fauxAssistantMessage("Those tool arguments are not valid JSON.")
    }
  }
  return fauxAssistantMessage(
    `You said: ${text}\n\n(No OPENROUTER_API_KEY is configured, so this is the built-in echo model.)`,
  )
}

type Counted = { input: number; output: number; cacheRead: number; cacheWrite: number }

/**
 * What one request to the echo model is counted as. Its prompt is everything the request
 * carries (the system prompt, the tools' definitions, and every message of the thread so far),
 * at four characters a token. The provider it is built on says how much of that it had seen
 * in the thread's last request (`cacheRead`) and how much is new (`cacheWrite`), and counts
 * the new part as `input` as well. The other providers count each token of a prompt in one
 * of the three, and so does everything that adds the three up, so here the new part is
 * taken out of `input`: a request's tokens in are its prompt, once.
 */
export function echoUsage<U extends Counted>(usage: U): U {
  const input = Math.max(0, usage.input - usage.cacheWrite)
  return {
    ...usage,
    input,
    totalTokens: input + usage.output + usage.cacheRead + usage.cacheWrite,
  }
}

/**
 * Whether the echo model is to send nothing (`/hang`): the newest thing said to it asks for that,
 * and it has not yet sent nothing to it as many times as `/hang <n>` allows. A reply that failed
 * is not in what it is sent, so the times are counted here, by the message.
 */
function hangs(context: EchoContext, counted: Map<string, number>): boolean {
  const said = context.messages.findLast(
    (message) => message.role === "user" && blockText(message.content) !== "",
  )
  const asked = /^\/hang(?:\s+(\d+))?\s*$/.exec(blockText(said?.content))
  if (asked === null) return false
  if (asked[1] === undefined) return true
  const key = `${(said as { timestamp?: number }).timestamp}`
  const times = counted.get(key) ?? 0
  if (times >= Number(asked[1])) return false
  counted.set(key, times + 1)
  return true
}

/** A reply that sends nothing until it is let go of, and then ends as a stopped one does. */
function hanging(model: Model<Api>, signal: AbortSignal | undefined): AssistantMessageEventStream {
  const stream = new AssistantMessageEventStream()
  const stopped = () => {
    const message = { ...failedMessage(model, ""), stopReason: "aborted" as const }
    delete message.errorMessage
    stream.push({ type: "error", reason: "aborted", error: message })
    stream.end(message)
  }
  if (signal?.aborted) stopped()
  else signal?.addEventListener("abort", stopped, { once: true })
  return stream
}

/** The echo model's provider, with each answer's usage counted as `echoUsage` says. */
function countingOnce(provider: Provider): Provider {
  const once = <M extends { usage?: Counted }>(message: M): M =>
    message.usage === undefined ? message : { ...message, usage: echoUsage(message.usage) }
  const hung = new Map<string, number>()
  const fixed =
    (name: "stream" | "streamSimple") =>
    (...asked: unknown[]): AssistantMessageEventStream => {
      if (hangs(asked[1] as EchoContext, hung)) {
        return hanging(asked[0] as Model<Api>, (asked[2] as StreamOptions | undefined)?.signal)
      }
      const inner = (
        provider[name] as unknown as (...asked: unknown[]) => AssistantMessageEventStream
      )(...asked)
      const outer = new AssistantMessageEventStream()
      void (async () => {
        for await (const event of inner) {
          // An answer is carried whole in each event, under one of these names.
          const told = { ...event } as Record<string, unknown>
          for (const key of ["partial", "message", "error"]) {
            if (typeof told[key] === "object" && told[key] !== null) {
              told[key] = once(told[key] as { usage?: Counted })
            }
          }
          outer.push(told as never)
        }
        outer.end(once(await inner.result()))
      })()
      return outer
    }
  const streams: Record<string, unknown> = {
    stream: fixed("stream"),
    streamSimple: fixed("streamSimple"),
  }
  return new Proxy(provider, {
    get(target, key) {
      if (typeof key === "string" && key in streams) return streams[key]
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

/**
 * Model access for a deployment: OpenRouter when a key is configured, otherwise an echo model that
 * needs no network.
 */
export function createDeploymentModels(config: ModelsConfig): DeploymentModels {
  if (config.openrouterApiKey === undefined || config.openrouterApiKey === "") {
    // Pictures of the app can name the echo model as a real one (`DOCODE_ECHO_MODEL`).
    const echo = config.echoModel ?? { provider: "echo", id: "echo-1", name: "Echo" }
    const faux = fauxProvider({
      provider: echo.provider,
      models: [
        {
          id: echo.id,
          name: echo.name,
          ...(config.echoContextWindow === undefined
            ? {}
            : { contextWindow: config.echoContextWindow }),
        },
      ],
      tokensPerSecond: config.echoTokensPerSecond ?? 60,
    })
    const models = createModels()
    models.setProvider(countingOnce(faux.provider))
    // An endless script: each request is answered from the conversation it carries.
    const refill = () => {
      if (faux.getPendingResponseCount() < 8) {
        faux.appendResponses(
          Array.from({ length: 64 }, () => (context: EchoContext) => {
            refill()
            return echoAnswer(context, config.echoReplies)
          }),
        )
      }
    }
    refill()
    return {
      models,
      defaultModel: `${echo.provider}/${echo.id}`,
      options: [
        {
          id: `${echo.provider}/${echo.id}`,
          name: echo.name,
          reasoning: false,
          inputCost: 0,
          outputCost: 0,
          recommended: true,
          source: "deployment",
        },
      ],
      faux,
    }
  }

  const key = config.openrouterApiKey
  // The key comes from deployment config, never from the process environment or disk.
  const authContext: AuthContext = {
    env: async (name) => (name === "OPENROUTER_API_KEY" ? key : undefined),
    fileExists: async () => false,
  }
  const models = createModels({ authContext })
  const provider = openrouterProvider()
  models.setProvider(provider)

  const catalog = new Map(provider.getModels().map((model) => [model.id, model]))
  const preferred = config.defaultModel ?? DEFAULT_OPENROUTER_MODEL
  // Every model in the catalog can be chosen: it is the set of OpenRouter models that can call
  // tools, which an agent needs. A few are suggested first, and the rest follow by name.
  const suggested = [...new Set([preferred, ...CURATED])].filter((id) => catalog.has(id))
  const rest = [...catalog.keys()]
    .filter((id) => !suggested.includes(id))
    .sort((a, b) => catalog.get(a)!.name.localeCompare(catalog.get(b)!.name))
  const options = [...suggested, ...rest].map((id): ModelOption => {
    const model = catalog.get(id)!
    return {
      id: `openrouter/${id}`,
      name: model.name,
      reasoning: model.reasoning,
      ...(model.reasoning ? { thinking: getSupportedThinkingLevels(model) } : {}),
      inputCost: model.cost.input,
      outputCost: model.cost.output,
      contextWindow: model.contextWindow,
      images: model.input.includes("image"),
      ...(suggested.includes(id) ? { recommended: true } : {}),
      source: "deployment",
    }
  })
  if (options.length === 0) {
    throw new Error(`None of the configured OpenRouter models exist in the model catalog`)
  }
  const defaultModel = catalog.has(preferred) ? `openrouter/${preferred}` : options[0]!.id
  return {
    models,
    defaultModel,
    options,
    authContext,
    webSearch: {
      apiKey: key,
      model:
        config.searchModel ??
        (catalog.has(DEFAULT_SEARCH_MODEL)
          ? DEFAULT_SEARCH_MODEL
          : defaultModel.slice("openrouter/".length)),
    },
    // Asked for by its OpenRouter id, so it need not be a model an agent could run on.
    judge: { apiKey: key, model: config.judgeModel ?? DEFAULT_JUDGE_MODEL },
  }
}

/** What a thread's plugins say about signing in to a provider. The `threadHost.modelAccess` service. */
export type ThreadModelAccess = {
  providers(): readonly Provider[]
  resolve(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<{ credential?: Credential; missing: string }>
}

const NO_ENV: AuthContext = { env: async () => undefined, fileExists: async () => false }

/**
 * How long a request to a model may go with nothing coming of it before it is given up on and
 * tried again. A model that thinks for a long time streams its thinking, or a summary of it, as it
 * goes, so minutes of silence are a request that is stuck: one was seen to wait for 4 h 52 min.
 */
export const MODEL_IDLE_MS = 180_000

/** How long to wait before looking a request's sign-in up again, after each passing failure. */
const LOOKUP_RETRY_MS = [1_000, 3_000]

export type ModelWaits = {
  /** How long a request may go with nothing coming of it (`MODEL_IDLE_MS`). */
  readonly idleMs?: number
  /** The pauses before each new look at a sign-in that failed for a passing reason. */
  readonly lookupRetryMs?: readonly number[]
  /** Where requests are made instead of here, for the providers it has (`model-offload.ts`). */
  readonly offload?: OffloadedRequests
  /**
   * The least time between two of a reply's partial events passed on from a request made here.
   * For a harness that commits every partial it is given (pi-durable's `partialIntervalMs` of 0,
   * with `offload`, whose consumer sends one a second): a request made here is thinned to the
   * same. 0: every event is passed on.
   */
  readonly partialEveryMs?: number
}

/** What a request that was given up on for its silence says. Its words say it timed out. */
function silentText(looking: boolean, ms: number): string {
  const time =
    ms >= 60_000 && ms % 60_000 === 0
      ? `${ms / 60_000} min`
      : ms >= 1_000
        ? `${Math.round(ms / 1000)} s`
        : `${ms} ms`
  return looking
    ? `The request to the model timed out: its sign-in was not looked up within ${time}.`
    : `The request to the model timed out: nothing came of it for ${time}.`
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        done()
      },
      { once: true },
    )
  })

/**
 * A reply that failed, the way pi ends one whose setup or stream failed: with what had come of it
 * by then, if anything had.
 */
function failedMessage(
  model: Model<Api>,
  error: unknown,
  partial?: AssistantMessage,
): AssistantMessage {
  return {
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
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  }
}

/**
 * A request's stream, given up on when nothing has come of it for `idleMs` (see `threadModels`).
 * `begin` makes the request, and says whether its silence is to be timed here: a request made
 * elsewhere is timed there, and keeps no timer here once it is on its way.
 */
export function silenceGuard(
  model: Model<Api>,
  caller: AbortSignal | undefined,
  idleMs: number,
  begin: (
    signal: AbortSignal,
    heard: () => void,
  ) => Promise<{ stream: AssistantMessageEventStream; timed: boolean }>,
): AssistantMessageEventStream {
  const outer = new AssistantMessageEventStream()
  const stop = new AbortController()
  const forward = () => stop.abort(caller?.reason)
  if (caller?.aborted) forward()
  else caller?.addEventListener("abort", forward, { once: true })
  let ended = false
  let looking = true
  let timed = true
  let partial: AssistantMessage | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = (message: AssistantMessage, event?: AssistantMessageEvent) => {
    if (ended) return
    ended = true
    clearTimeout(timer)
    caller?.removeEventListener("abort", forward)
    if (event !== undefined) outer.push(event)
    outer.end(message)
  }
  const fail = (error: unknown) => {
    const message = failedMessage(model, error, partial)
    end(message, { type: "error", reason: "error", error: message })
  }
  const silent = () => {
    if (ended) return
    // Stopped already: the stop is the reply's end, and the provider is not waited for.
    if (caller?.aborted) {
      const message = { ...failedMessage(model, "", partial), stopReason: "aborted" as const }
      delete message.errorMessage
      return end(message, { type: "error", reason: "aborted", error: message })
    }
    const late = new DeadlineError(silentText(looking, idleMs))
    stop.abort(late)
    fail(late)
  }
  const heard = () => {
    if (ended || !timed) return
    clearTimeout(timer)
    timer = setTimeout(silent, idleMs)
  }
  heard()
  void (async () => {
    let made: { stream: AssistantMessageEventStream; timed: boolean }
    try {
      made = await begin(stop.signal, heard)
    } catch (error) {
      return fail(error)
    }
    if (ended) return
    looking = false
    timed = made.timed
    if (timed) heard()
    else {
      clearTimeout(timer)
      timer = undefined
    }
    for await (const event of made.stream) {
      if (ended) return
      heard()
      if ("partial" in event) partial = event.partial
      outer.push(event)
    }
    if (!ended) end(await made.stream.result())
  })().catch(fail)
  return outer
}

/** Whether a reply so far has anything of it to show: text, thinking or a call to a tool. */
export function saysAnything(partial: AssistantMessage): boolean {
  return partial.content.some((part) =>
    part.type === "text"
      ? part.text !== ""
      : part.type === "thinking"
        ? part.thinking !== ""
        : part.type === "toolCall",
  )
}

/** A stream with at most one partial event passed on every `everyMs`; its end always is. */
function thinned(inner: AssistantMessageEventStream, everyMs: number): AssistantMessageEventStream {
  const outer = new AssistantMessageEventStream()
  void (async () => {
    let last = Number.NEGATIVE_INFINITY
    try {
      for await (const event of inner) {
        if (event.type !== "done" && event.type !== "error") {
          // One that says nothing yet (the opening `start`, an empty block) is not passed on and
          // does not count: the first that says something goes at once.
          if (!saysAnything(event.partial)) continue
          const now = Date.now()
          if (now - last < everyMs) continue
          last = now
        }
        outer.push(event)
      }
      outer.end(await inner.result())
    } catch (error) {
      const message = failedMessage(
        { api: "unknown", provider: "unknown", id: "unknown" } as Model<Api>,
        error,
      )
      outer.push({ type: "error", reason: "error", error: message })
      outer.end(message)
    }
  })()
  return outer
}

/** Headers with `override`'s in place of `base`'s of the same name, whatever their case. */
function mergeHeaders<H extends Record<string, string | null>>(
  base: H | undefined,
  override: H | undefined,
): H | undefined {
  if (base === undefined && override === undefined) return undefined
  const merged: Record<string, string | null> = { ...base }
  for (const [name, value] of Object.entries(override ?? {})) {
    for (const existing of Object.keys(merged)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete merged[existing]
    }
    merged[name] = value
  }
  return merged as H
}

/**
 * The models one thread runs on: the deployment's, and those of every provider someone could be
 * signed in to. Which credential a request is made with is asked of `access` at each request:
 * a sign-in's if there is one, else the deployment's key. A model whose provider has neither
 * fails with words for the thread, and is never answered by another provider.
 *
 * `access` is a function because a thread's plugins are loaded after its session is opened;
 * `sync` takes their providers into the catalog once they are.
 */
export function threadModels(
  deployment: Pick<DeploymentModels, "models" | "authContext">,
  access: () => ThreadModelAccess | null,
  limits: ModelWaits = {},
): { readonly models: Models; sync(): void } {
  const idleMs = limits.idleMs ?? MODEL_IDLE_MS
  const lookupRetryMs = limits.lookupRetryMs ?? LOOKUP_RETRY_MS
  // What the request about to be made was resolved to. pi reads it back through the store.
  const resolved = new Map<string, Credential | undefined>()
  const read = async (providerId: string, signal?: AbortSignal) => {
    if (resolved.has(providerId)) return resolved.get(providerId)
    return (await access()?.resolve(providerId, signal))?.credential
  }
  const credentials: CredentialStore = {
    read: (providerId, options) => read(providerId, options?.signal),
    list: async () => [],
    // pi writes when it finds a token running out. Whoever holds the sign-in has exchanged it
    // already, under its own lock, so what it hands over now is the answer.
    modify: async (providerId, _change, options) => {
      resolved.delete(providerId)
      return read(providerId, options?.signal)
    },
    delete: async () => {
      throw new Error("A thread cannot sign anyone out of a model provider.")
    },
  }
  const inner = createModels({ credentials, authContext: deployment.authContext ?? NO_ENV })
  const own = new Set<string>()
  for (const provider of deployment.models.getProviders()) {
    inner.setProvider(provider)
    own.add(provider.id)
  }
  const sync = () => {
    for (const provider of access()?.providers() ?? []) {
      // The deployment's own provider stays as it is: it may be the echo model's.
      if (inner.getProvider(provider.id) === undefined) inner.setProvider(provider)
    }
  }
  const before = async (model: Model<Api>, signal?: AbortSignal) => {
    sync()
    const found = await access()?.resolve(model.provider, signal)
    resolved.set(model.provider, found?.credential)
    if (found !== undefined && found.credential === undefined && !own.has(model.provider)) {
      throw new Error(found.missing)
    }
  }
  /**
   * The sign-in a request is made with, asked again after a failure that is the deployment's own
   * and passing (a store that failed for a moment, an actor that did not answer in time). Asking
   * twice is safe: it only reads, and says again who pays. Nothing has been sent to the model.
   */
  const lookUp = async (model: Model<Api>, signal: AbortSignal) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await before(model, signal)
      } catch (error) {
        const delay = lookupRetryMs[attempt]
        if (delay === undefined || signal.aborted || !isTransientError(error)) throw error
        await pause(delay, signal)
      }
    }
  }
  /**
   * A request, given up on when nothing has come of it for `idleMs`: no event of pi's and none
   * of the provider's own (a provider's keep-alive that pi does not pass on is not seen). Its
   * connection is let go of, and it ends as a failed reply whose words say it timed out, which the
   * generation's retry policy tries again and, once its tries are spent, ends the run with. The
   * time counts from the start, so a sign-in that is never looked up is given up on too.
   *
   * With `offload` (Cloudflare with a model queue), the request is made by the queue's consumer,
   * which watches the model's silence itself: here no timer is kept once it is on its way, and a
   * consumer that stops telling is given up on when the thread next wakes (`model-offload.ts`).
   * One it says to make here (`makesHere`: the start of a reply) is made here, timed as any, and
   * only started from the actor's alarm.
   */
  const offload = limits.offload
  const partialEveryMs = limits.partialEveryMs ?? 0
  const guarded =
    (name: "stream" | "streamSimple") =>
    (model: Model<Api>, context: never, options?: StreamOptions) =>
      silenceGuard(model, options?.signal, idleMs, async (signal, heard) => {
        await lookUp(model, signal)
        const asked = options as (StreamOptions & Record<string, unknown>) | undefined
        const here = (signal: AbortSignal) => {
          const made = inner_(name)(model, context, {
            ...options,
            signal,
            onProviderStreamEvent: (data: unknown, asked: Model<Api>) => {
              heard()
              return options?.onProviderStreamEvent?.(data, asked)
            },
          })
          return partialEveryMs > 0 ? thinned(made, partialEveryMs) : made
        }
        if (offload?.takes(model, asked) === true) {
          // The start of a reply to a person: made here, from the actor's alarm all the same, so
          // that it does not wait for a Workflow to start (`model-offload.ts`).
          if (offload.makesHere(context as RequestContext)) {
            return { stream: offload.startHere(model, here, signal), timed: true }
          }
          const { requestModel, requestOptions } = await withAuth(model, asked, signal)
          return {
            stream: offload.start(
              name,
              requestModel,
              normalizeContext(context),
              requestOptions,
              signal,
            ),
            timed: false,
          }
        }
        return { stream: here(signal), timed: true }
      })
  /**
   * The model with its sign-in applied, and the options with its key and headers: what `Models`
   * hands a provider (pi-ai's `applyAuth`), for a request a provider elsewhere makes.
   */
  const withAuth = async (
    model: Model<Api>,
    options: (StreamOptions & Record<string, unknown>) | undefined,
    signal: AbortSignal,
  ) => {
    const resolution = await inner.getAuth(model, {
      ...(options?.apiKey === undefined ? {} : { apiKey: options.apiKey }),
      ...(options?.env === undefined ? {} : { env: options.env }),
      signal,
    })
    if (resolution === undefined) {
      throw new Error(`Provider is not configured: ${model.provider}`)
    }
    const auth = resolution.auth
    const apiKey = options?.apiKey ?? auth.apiKey
    const headers = mergeHeaders(auth.headers, options?.headers)
    const env =
      resolution.env !== undefined || options?.env !== undefined
        ? { ...(resolution.env ?? {}), ...(options?.env ?? {}) }
        : undefined
    const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model
    const requestOptions: StreamOptions & Record<string, unknown> = {
      ...options,
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(headers === undefined ? {} : { headers }),
      ...(env === undefined ? {} : { env }),
    }
    return { requestModel, requestOptions }
  }
  const inner_ = (name: "stream" | "streamSimple") =>
    inner[name].bind(inner) as unknown as (
      model: Model<Api>,
      context: never,
      options: StreamOptions,
    ) => AssistantMessageEventStream
  const streams: Record<string, unknown> = {
    stream: guarded("stream"),
    streamSimple: guarded("streamSimple"),
  }
  const models = new Proxy(inner, {
    get(target, key) {
      if (typeof key === "string" && key in streams) return streams[key]
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as Models
  return { models, sync }
}
