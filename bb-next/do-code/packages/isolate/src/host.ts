import {
  type Caller,
  definePlugin,
  doc,
  grantsModels,
  grantsModelTier,
  type Manifest,
  MODEL_TIERS,
  type ModelTier,
  type Op,
  type Permissions,
  type PluginDefinition,
  type ServerApi,
  statedEvents,
  timeline,
} from "@do-code/plugin"
import { defineTool, GenerationTask, hook, section, ToolTask, Type } from "@do-code/plugin/agent"
import type {
  GenerationHooks,
  ToolHooks,
  ToolPark,
  ToolRegistration,
  Wrap,
} from "@do-code/plugin/agent"
import { BodyTooLarge, bytesToBase64, declaredTooLarge, readLimited } from "@do-code/protocol"
import { guardedFetch } from "@do-code/runtime"
import type { JsonObject } from "@earendil-works/pi-durable"
import type {
  FetchRequest,
  FetchResponse,
  GuestCaller,
  HostCapabilities,
  Invocation,
  Isolate,
  DecideAnswer,
  DecideQuestion,
  ModelAnswer,
  PluginModels,
  RouteRequest,
  RouteResponse,
  Wire,
} from "./protocol.ts"

/** How long a plugin's code may take, by what it is asked to do. */
/** How many documents one commit may read and write. */
const MAX_DOCS_PER_COMMIT = 16

export const BUDGET_MS = {
  /** A hook that runs before something: it holds the agent's turn up. */
  before: 2_000,
  /** A tool call. */
  tool: 60_000,
  /** Everything else. */
  other: 10_000,
  /**
   * An event heard beside the workspace. Nothing waits on it, and it may ask a model or two
   * about what happened, so it has longer than a request from a page.
   */
  event: 30_000,
} as const

const DEFAULT_STORAGE_BYTES = 1024 * 1024
/**
 * The most a plugin may store beside one thread or workspace, whatever its manifest asks. All of
 * it is one document, read whole whenever the plugin reads any of it: this bounds what one
 * plugin makes its actor hold.
 */
const MAX_STORAGE_BYTES = 8 * 1024 * 1024
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_FETCHES_PER_CALL = 20
/** How often one invocation may ask a model, so that a loop in a plugin is not a bill. */
const MAX_COMPLETIONS_PER_CALL = 5
const MAX_PUBLISHES_PER_CALL = 10
const MAX_PUBLISH_BYTES = 4096
/** Decisions are cheap and quick, so one invocation may ask more of them, counted apart. */
const MAX_DECISIONS_PER_CALL = 20
/** How many questions one decision asks, and how many choices one question offers. */
export const MAX_DECIDE_QUESTIONS = 20
const MAX_CHOICES = 20
/** How long a schema for a model's answer may be, as JSON. */
const MAX_SCHEMA_CHARS = 20_000
/** The most a model may write for a plugin, whatever it asks for, and what it gets unasked. */
export const MAX_MODEL_TOKENS = 2_000
const DEFAULT_MODEL_TOKENS = 1_000
/** How much a plugin may send a model at once: messages, and characters with `system` counted. */
export const MAX_MODEL_MESSAGES = 20
export const MAX_MODEL_CHARS = 40_000
/** How much output of a wrapped tool is held for the plugin to see. */
const MAX_WRAPPED_OUTPUT = 1024 * 1024

/** What a plugin must be granted to call an operation. Anything not here cannot be called. */
const OPERATIONS: Record<string, (granted: Permissions) => boolean> = {
  "machines.exec": (granted) => granted.computer === "exec",
  "machines.readFile": (granted) => granted.computer === "fs" || granted.computer === "exec",
  "machines.writeFile": (granted) => granted.computer === "fs" || granted.computer === "exec",
  "machines.current": (granted) => granted.computer === "fs" || granted.computer === "exec",
  "threads.get": (granted) => granted.threads !== undefined && granted.threads !== "none",
  "threads.state": (granted) => granted.threads === "read" || granted.threads === "write",
  "threads.history": (granted) => granted.threads === "read" || granted.threads === "write",
  "threads.transcript": (granted) => granted.threads === "read" || granted.threads === "write",
  "threads.send": (granted) => granted.threads === "write",
  "resources.list": (granted) => granted.threads !== undefined && granted.threads !== "none",
  "resources.track": (granted) => granted.threads === "write",
  "resources.untrack": (granted) => granted.threads === "write",
}

/**
 * The same for the instance beside the workspace. It is in no thread, so it may name one: the
 * host checks that the thread is of its workspace and not private before anything reaches it.
 */
const WORKSPACE_OPERATIONS: Record<string, (granted: Permissions) => boolean> = {
  "threads.create": (granted) => granted.threads === "write",
  "threads.send": (granted) => granted.threads === "write",
  "threads.get": (granted) => granted.threads !== undefined && granted.threads !== "none",
  "threads.state": (granted) => granted.threads === "read" || granted.threads === "write",
  "threads.history": (granted) => granted.threads === "read" || granted.threads === "write",
  "threads.transcript": (granted) => granted.threads === "read" || granted.threads === "write",
  "resources.list": (granted) => granted.threads !== undefined && granted.threads !== "none",
}

/** The operations beside the workspace that only read a thread the plugin names, and what they take. */
const WORKSPACE_READS: Record<string, readonly string[]> = {
  "threads.state": [],
  "threads.history": ["before", "limit"],
  "threads.transcript": ["before", "after", "limit"],
  "resources.list": [],
}

/** Thrown at a plugin that tries something its manifest does not state. */
export class NotGranted extends Error {}

/** How much of the conversation a `beforeRequest` hook is shown: the newest messages that fit. */
export const CONTEXT_LIMIT = { messages: 40, bytes: 256 * 1024 } as const

type SentMessage = Parameters<GenerationHooks["beforeRequest"]>[0]["messages"][number]

/** One message as a sandboxed plugin sees it: where it stands, who said it, and its text. */
export type ContextMessage = {
  index: number
  role: "user" | "assistant" | "toolResult"
  text: string
  toolName?: string
}

const utf8 = new TextEncoder()
const bytesOf = (text: string): number => utf8.encode(text).length

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((part: { type?: unknown; text?: unknown }) =>
      part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("")
}

/**
 * The newest messages, as text, up to the cap. System messages are left out: a plugin is not
 * shown the prompt, and could not replace it anyway. Images, thinking and tool calls are not
 * shown either; they stay where they are whatever the plugin answers.
 */
export function contextView(messages: readonly SentMessage[]): ContextMessage[] {
  const shown: ContextMessage[] = []
  let bytes = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === "system") continue
    const text = textOf(message.content)
    bytes += bytesOf(text)
    if (shown.length >= CONTEXT_LIMIT.messages || bytes > CONTEXT_LIMIT.bytes) break
    shown.unshift({
      index,
      role: message.role,
      text,
      ...(message.role === "toolResult" ? { toolName: message.toolName } : {}),
    })
  }
  return shown
}

/**
 * Apply what a plugin answered to the messages, or null if any of it is not exactly what is
 * allowed, in which case none of it is applied. Allowed is: `{ messages: [{ index, text }] }`,
 * each naming a message it was shown, once, with new text. So a plugin can reword what a
 * person, the model or a tool said; it cannot add, drop or reorder messages, cannot touch a
 * system message, an image, a tool call or its arguments, and so cannot break the pairing of
 * calls and results the provider insists on.
 */
export function rewriteContext(
  messages: readonly SentMessage[],
  shown: readonly ContextMessage[],
  answer: unknown,
): { messages: SentMessage[]; changed: number; bytesBefore: number; bytesAfter: number } | null {
  const list = (answer as { messages?: unknown } | null)?.messages
  if (typeof answer !== "object" || answer === null || !Array.isArray(list)) return null
  if (list.length > shown.length) return null
  const offered = new Map(shown.map((one) => [one.index, one.text]))
  const next = [...messages]
  let changed = 0
  let bytesBefore = 0
  let bytesAfter = 0
  for (const entry of list as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null
    const { index, text, ...rest } = entry as { index?: unknown; text?: unknown }
    if (Object.keys(rest).some((key) => key !== "role" && key !== "toolName")) return null
    if (typeof index !== "number" || typeof text !== "string") return null
    if (bytesOf(text) > CONTEXT_LIMIT.bytes) return null
    const before = offered.get(index)
    // Not shown, or named twice.
    if (before === undefined) return null
    offered.delete(index)
    if (before === text) continue
    const message = messages[index]!
    if (message.role === "system") return null
    if (typeof message.content === "string") {
      next[index] = { ...message, content: text } as SentMessage
    } else {
      // The first text part takes the new text and the others go. A signature over the old
      // text would no longer be true, so it is not kept.
      let placed = false
      const content = (message.content as { type: string; text?: string }[]).flatMap((part) => {
        if (part.type !== "text") return [part]
        if (placed) return []
        placed = true
        return [{ type: "text", text }]
      })
      if (!placed) {
        // An assistant message that was only tool calls is not given words it never said.
        if (message.role === "assistant") return null
        content.push({ type: "text", text })
      }
      next[index] = { ...message, content } as unknown as SentMessage
    }
    changed += 1
    bytesBefore += bytesOf(before)
    bytesAfter += bytesOf(text)
  }
  return { messages: next, changed, bytesBefore, bytesAfter }
}

function parseBytes(text: string | undefined): number {
  if (text === undefined) return DEFAULT_STORAGE_BYTES
  const match = /^(\d+(?:\.\d+)?)\s*(B|KB|MB)$/i.exec(text.trim())
  if (match === null) return DEFAULT_STORAGE_BYTES
  const unit = match[2]!.toUpperCase()
  return Math.min(
    MAX_STORAGE_BYTES,
    Number(match[1]) * (unit === "MB" ? 1024 * 1024 : unit === "KB" ? 1024 : 1),
  )
}

/** Whether a host name is among the ones a plugin was granted: an exact name, `*.name`, or `*`. */
export function hostAllowed(hostname: string, granted: readonly string[]): boolean {
  const host = hostname.toLowerCase()
  return granted.some((entry) => {
    const allowed = entry.toLowerCase()
    if (allowed === "*") return true
    if (allowed.startsWith("*."))
      return host.endsWith(allowed.slice(1)) && host !== allowed.slice(2)
    return host === allowed
  })
}

/** A plugin's question to a model as the host passes it on: checked, and with its cap filled in. */
export type CheckedModelRequest = {
  /** The model the plugin named, `provider/model`: checked against what it may ask by `Complete`. */
  readonly model?: string
  /** The default asked for where no model is named. */
  readonly tier: ModelTier
  readonly messages: readonly { role: "user" | "assistant"; content: string }[]
  readonly system?: string
  readonly maxTokens: number
  /** A JSON schema the answer is to match. */
  readonly schema?: Readonly<Record<string, Wire>>
}

/** A plugin's decision as the host passes it on: checked, and built again from what was checked. */
export type CheckedDecideRequest = {
  /** The model the plugin named, `provider/model`: checked against what it may ask by `Decide`. */
  readonly model?: string
  /** The default asked for where no model is named. */
  readonly tier: ModelTier
  readonly input: string
  readonly questions: Readonly<Record<string, DecideQuestion>>
}

/**
 * What answering cost besides the answer: whose sign-in paid (absent: the deployment's key),
 * and, where the model was paid and its answer was of no use, why. The host counts the spend
 * first and then refuses the plugin with that sentence.
 */
export type Paid = {
  paidBy?: "personal" | "workspace" | "deployment"
  error?: string
}

/**
 * Asks a model for one answer: the one the plugin named, else the default of its tier. The host
 * is given it by whoever knows which models a plugin may ask and whose sign-in pays, so this
 * package knows nothing of where models come from.
 */
export type Complete = (request: CheckedModelRequest) => Promise<ModelAnswer & Paid>
/** Asks a decision model, or a model standing in for one, how likely each answer is. */
export type Decide = (request: CheckedDecideRequest) => Promise<DecideAnswer & Paid>

const tierOf = (value: unknown, fallback: ModelTier): ModelTier => {
  if (value === undefined) return fallback
  if (typeof value !== "string" || !(MODEL_TIERS as readonly string[]).includes(value)) {
    throw new NotGranted(`A model's tier is one of ${MODEL_TIERS.join(", ")}`)
  }
  return value as ModelTier
}

/** The models a plugin may ask, as plain data, whatever else the list it came from held. */
const listed = (given: PluginModels): PluginModels => ({
  models: given.models.map((one) => ({
    id: one.id,
    name: one.name,
    provider: one.provider,
    kind: one.kind,
    ...(typeof one.inputCost === "number" ? { inputCost: one.inputCost } : {}),
    ...(typeof one.outputCost === "number" ? { outputCost: one.outputCost } : {}),
    source: one.source,
  })),
  defaults: { decide: given.defaults.decide ?? null, chat: given.defaults.chat ?? null },
})

/** A model a plugin names: `provider/model`, nothing more. Whether it may ask it is checked later. */
const modelOf = (value: unknown): { model?: string } => {
  if (value === undefined || value === null) return {}
  if (
    typeof value !== "string" ||
    value.length > 300 ||
    !/^[a-z0-9][a-z0-9._-]*\/\S+$/i.test(value)
  ) {
    throw new NotGranted('A model is named "provider/model", as `bb.models.list()` gives it')
  }
  return { model: value }
}

/**
 * A plugin's question, taken apart and built again from nothing but what is checked here. The
 * plugin is not trusted with any of it: more than the caps allow is refused, except for
 * `maxTokens`, where asking for more than the cap gets the cap.
 */
function modelRequest(input: unknown): CheckedModelRequest {
  const request = (typeof input === "object" && input !== null ? input : {}) as {
    tier?: unknown
    model?: unknown
    messages?: unknown
    system?: unknown
    maxTokens?: unknown
    schema?: unknown
  }
  const { messages, system, maxTokens, schema } = request
  const tier = tierOf(request.tier, "small")
  const model = modelOf(request.model)
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MODEL_MESSAGES) {
    throw new NotGranted(`A model is asked with 1 to ${MAX_MODEL_MESSAGES} messages`)
  }
  if (system !== undefined && typeof system !== "string") {
    throw new NotGranted("`system` is text")
  }
  let chars = system?.length ?? 0
  const checked = messages.map((message: unknown) => {
    const { role, content } = (typeof message === "object" && message !== null ? message : {}) as {
      role?: unknown
      content?: unknown
    }
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      throw new NotGranted('A message is { role: "user" | "assistant", content: string }')
    }
    chars += content.length
    return { role, content } as { role: "user" | "assistant"; content: string }
  })
  if (chars > MAX_MODEL_CHARS) {
    throw new NotGranted(`A model is sent at most ${MAX_MODEL_CHARS} characters at once`)
  }
  if (
    maxTokens !== undefined &&
    (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || maxTokens < 1)
  ) {
    throw new NotGranted("`maxTokens` is a number, 1 or more")
  }
  let checkedSchema: Record<string, Wire> | undefined
  if (schema !== undefined) {
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
      throw new NotGranted("`schema` is a JSON schema: an object")
    }
    const text = JSON.stringify(schema)
    if (text.length > MAX_SCHEMA_CHARS) {
      throw new NotGranted(`A schema is at most ${MAX_SCHEMA_CHARS} characters of JSON`)
    }
    // A copy, so that nothing of the plugin's own object goes on.
    checkedSchema = JSON.parse(text) as Record<string, Wire>
  }
  return {
    ...model,
    tier,
    messages: checked,
    ...(system === undefined || system === "" ? {} : { system }),
    maxTokens:
      maxTokens === undefined
        ? DEFAULT_MODEL_TOKENS
        : Math.min(MAX_MODEL_TOKENS, Math.floor(maxTokens)),
    ...(checkedSchema === undefined ? {} : { schema: checkedSchema }),
  }
}

/** A plugin's decision, checked as a question to a model is, and built again. */
function decideRequest(input: unknown): CheckedDecideRequest {
  const request = (typeof input === "object" && input !== null ? input : {}) as {
    tier?: unknown
    model?: unknown
    input?: unknown
    questions?: unknown
  }
  const tier = tierOf(request.tier, "decide")
  const model = modelOf(request.model)
  if (typeof request.input !== "string" || request.input === "") {
    throw new NotGranted("A decision needs its `input`, as text")
  }
  const questions = request.questions
  if (typeof questions !== "object" || questions === null || Array.isArray(questions)) {
    throw new NotGranted("`questions` is an object of questions by name")
  }
  const entries = Object.entries(questions)
  if (entries.length === 0 || entries.length > MAX_DECIDE_QUESTIONS) {
    throw new NotGranted(`A decision asks 1 to ${MAX_DECIDE_QUESTIONS} questions`)
  }
  let chars = request.input.length
  const checked: Record<string, DecideQuestion> = {}
  for (const [name, question] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name)) {
      throw new NotGranted(`A question's name is a short word: letters, digits, _ and -`)
    }
    const { type, instructions, choices } = (
      typeof question === "object" && question !== null ? question : {}
    ) as { type?: unknown; instructions?: unknown; choices?: unknown }
    if (typeof instructions !== "string" || instructions === "") {
      throw new NotGranted(`The question ${name} needs its \`instructions\`, as text`)
    }
    chars += instructions.length
    if (type === "yes-no") {
      checked[name] = { type, instructions }
    } else if (type === "choice") {
      if (
        !Array.isArray(choices) ||
        choices.length < 2 ||
        choices.length > MAX_CHOICES ||
        choices.some(
          (choice) => typeof choice !== "string" || choice === "" || choice.length > 200,
        ) ||
        new Set(choices).size !== choices.length
      ) {
        throw new NotGranted(
          `The question ${name} offers 2 to ${MAX_CHOICES} different choices, each a short text`,
        )
      }
      chars += choices.join("").length
      checked[name] = { type, instructions, choices: [...(choices as string[])] }
    } else {
      throw new NotGranted(`The question ${name} is of the type "yes-no" or "choice"`)
    }
  }
  if (chars > MAX_MODEL_CHARS) {
    throw new NotGranted(`A model is sent at most ${MAX_MODEL_CHARS} characters at once`)
  }
  return { ...model, tier, input: request.input, questions: checked }
}

/**
 * What a decision answered, made to fit what was asked: an answer for every question and no
 * other, a chance of yes from 0 to 1, and choices that are among those offered, with chances
 * that add up to 1. What the model gave of no use is refused rather than made up.
 */
function answersOf(asked: CheckedDecideRequest, given: unknown): DecideAnswer["answers"] {
  const answers: DecideAnswer["answers"] = {}
  const all = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>
  const chance = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null
  for (const [name, question] of Object.entries(asked.questions)) {
    const answer = (all[name] ?? {}) as { yes?: unknown; probabilities?: unknown }
    if (question.type === "yes-no") {
      const yes = chance(answer.yes)
      if (yes === null) throw new NotGranted(`The model gave no answer to ${name}`)
      answers[name] = { yes }
      continue
    }
    const given = (
      typeof answer.probabilities === "object" && answer.probabilities !== null
        ? answer.probabilities
        : {}
    ) as Record<string, unknown>
    const raw = question.choices.map((choice) => {
      const value = given[choice]
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
    })
    const sum = raw.reduce((total, value) => total + value, 0)
    if (sum <= 0) throw new NotGranted(`The model gave no answer to ${name}`)
    const probabilities = Object.fromEntries(
      question.choices.map((choice, index) => [choice, raw[index]! / sum]),
    )
    const best = question.choices.reduce((a, b) => (probabilities[b]! > probabilities[a]! ? b : a))
    answers[name] = { choice: best, probabilities }
  }
  return answers
}

/** Thrown when a plugin's code took longer than it may. */
export class BudgetExceeded extends Error {}

/** One of a plugin's own operations as its manifest states it, with what is left out filled in. */
export type StatedOperation = {
  name: string
  kind: "read" | "write"
  scope: "thread" | "workspace"
  description?: string
}

/** The operations a manifest states. A bare name is a write beside the workspace. */
export function statedOperations(manifest: Manifest): StatedOperation[] {
  return (manifest.contributes?.operations ?? []).map((entry) =>
    typeof entry === "string"
      ? { name: entry, kind: "write", scope: "workspace" }
      : {
          name: entry.name,
          kind: entry.kind ?? "write",
          scope: entry.scope ?? "workspace",
          ...(entry.description === undefined ? {} : { description: entry.description }),
        },
  )
}

function withBudget<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new BudgetExceeded(`${what} ran past its ${ms} ms budget`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export type SandboxedPluginOptions = {
  /** The plugin's static manifest: the whole truth about what it is and may do. */
  readonly manifest: Manifest
  /** Where its code runs. Left out for a plugin that has no code: words, skills, a theme. */
  readonly isolate?: Isolate
  /** Operations by name, for the capability handle to call. */
  readonly operation: (name: string) => Op | null
  /** Hosts a setting of the workspace names, for a manifest entry `{ fromSetting }`. */
  readonly setting?: (name: string) => string | undefined
  /** Lets a deployment that wants services on its own network reach them. Default: no. */
  readonly allowPrivateHosts?: boolean
  readonly fetch?: typeof fetch
  /** A secret the workspace gave this plugin, by the name the manifest states. */
  readonly secret?: (name: string) => Promise<string | undefined>
  /** How long the plugin's code may take, where a deployment wants other limits than the usual. */
  readonly budgets?: Partial<Record<keyof typeof BUDGET_MS, number>>
  /**
   * Asks a model for a plugin granted `models`. Left out, as on a deployment with no model key,
   * such a plugin is told so. What it costs is counted through the operations `usage.left` and
   * `usage.record`, which `operation` is asked for by name: a deployment that gives neither
   * keeps no budgets, and then the spend is only kept in the plugin's own tally.
   */
  readonly complete?: Complete
  /**
   * The person whose own workspace the plugin is installed in, when it is a person's own. Beside
   * that workspace it may then read the threads that person started in any workspace.
   */
  readonly owner?: string | null
  /** Tells the plugin's open pages beside the workspace that something changed. */
  readonly publish?: (topic: string, data: Wire) => void
  /** Asks a decision for a plugin granted `models`. Left out: such a plugin is told so. */
  readonly decide?: Decide
  /**
   * The model a thread the plugin starts out of sight runs on: the one it named, once it is seen
   * to be one the plugin may ask and one that can run an agent (else this throws, saying why),
   * or the default of the tier. Null where there is no default. Left out: it cannot start one.
   */
  readonly agentModel?: (choice: { model?: string; tier: ModelTier }) => Promise<string | null>
  /** The models the plugin may ask in its workspace. Left out: it is told there are none. */
  readonly listModels?: () => Promise<PluginModels>
  /**
   * Beside one of the plugin's own hidden threads: call one of its own operations beside its
   * workspace (`bb.call("<name>", input)`), as that thread. Left out: it cannot.
   */
  readonly own?: (name: string, input: Wire, threadId: string) => Promise<Wire>
  /** Told when the plugin started a thread out of sight, to have it cleared away in time. */
  readonly startedHidden?: () => void
}

/**
 * A plugin whose code runs somewhere apart from the host, as a plugin the host can load.
 *
 * The host only does what the manifest says. It builds the plugin's tools, sections and hooks
 * from that file, without running any of the plugin's code: opening a thread loads nothing, and
 * the code is run only when something is actually called. Code that tries something the file
 * does not state is refused, and what the code can reach is the capability handle and nothing
 * else: operations its grant covers, documents of its own, and the hosts that were approved.
 */
type Enter = (
  make: (caller: GuestCaller) => Invocation,
  what: string,
  caller?: Caller,
  limit?: number,
) => Promise<Wire>

/** A sandboxed plugin as the host holds it: loadable, and askable from its own framed UI. */
export type SandboxedPlugin = PluginDefinition & {
  /** Ask the plugin something on behalf of a person looking at its UI in a thread. */
  request(threadId: string, name: string, payload: Wire, caller: Caller): Promise<Wire>
  /** The same from a page that is beside no thread, answered by the workspace's instance. */
  ask(workspaceId: string, name: string, payload: Wire, caller: Caller): Promise<Wire>
  /** Run one of the operations its manifest states, where the manifest says it runs. */
  operate(
    where: { threadId: string } | { workspaceId: string },
    name: string,
    input: Wire,
    caller: Caller,
  ): Promise<Wire>
  /** Hand a request from outside to a route its manifest states. Nobody is signed in. */
  route(workspaceId: string, name: string, request: RouteRequest): Promise<RouteResponse>
  /** Tell it of something that happened in its workspace, if its manifest asks to hear of it. */
  event(workspaceId: string, name: string, payload: Wire): Promise<void>
}

export function sandboxedPlugin(options: SandboxedPluginOptions): SandboxedPlugin {
  const { manifest, isolate } = options
  const id = manifest.id
  const granted = manifest.permissions ?? {}
  const contributes = manifest.contributes ?? {}
  const abilities = new Set(granted.agent ?? [])
  const egress = (granted.egress ?? []).flatMap((entry) => {
    if (typeof entry === "string") return [entry]
    const typed = options.setting?.(entry.fromSetting)
    try {
      return typed === undefined ? [] : [new URL(typed).hostname]
    } catch {
      return []
    }
  })
  const quota = parseBytes(granted.storage)
  const budget = { ...BUDGET_MS, ...options.budgets }
  /** How to ask the plugin something from its framed UI, by the thread it is loaded in. */
  const entries = new Map<string, Enter>()
  const operations = statedOperations(manifest)

  const entered = (key: string): Enter => {
    const enter = entries.get(key)
    if (enter === undefined) throw new NotGranted(`${id} is not running there`)
    return enter
  }
  const framed = async (key: string, name: string, payload: Wire, caller: Caller) => {
    // Only what the manifest states as part of its UI can be asked for from a frame.
    if (!(contributes.ui ?? []).some((entry) => entry.frame !== undefined)) {
      throw new NotGranted(`${id} states no UI in its manifest`)
    }
    return entered(key)(
      (guest) => ({ kind: "request", name, payload, caller: guest }),
      `the request ${name}`,
      caller,
    )
  }

  const definition = definePlugin({
    manifest,
    async server(bb: ServerApi) {
      // Beside a thread it is the plugin as the agent meets it; beside the workspace it is what
      // answers when no thread is concerned: its own operations, routes, events, settings.
      const thread = bb.realm === "thread" ? bb.thread : null
      const workspace = bb.realm === "workspace" ? bb.workspace : null
      if (thread === null && workspace === null) return

      // All of a plugin's documents in a thread are kept in one, so that changing several
      // together is one change to it: all of it happens, or none.
      type Stored = { docs: Record<string, { rev: number; value: JsonObject }> }
      const stored = doc<Stored>(`sandbox.${id}`, () => ({ docs: {} }))
      const store = thread !== null ? thread.doc(stored) : workspace!.doc(stored)
      const kindOf = (kind: unknown): string => {
        if (typeof kind !== "string" || !/^[a-z][a-z0-9.-]{0,60}$/.test(kind)) {
          throw new NotGranted("A document's kind is a short lower-case name")
        }
        return kind
      }
      const valueOf = (value: unknown): JsonObject => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          throw new NotGranted("A document is a JSON object")
        }
        const size = JSON.stringify(value).length
        if (size > quota) {
          throw new NotGranted(`${id} may store ${quota} bytes in a document, and this is ${size}`)
        }
        return value as JsonObject
      }
      /**
       * Refuse writes that would take all of the plugin's documents together past what it may
       * store: any number of kinds each under the quota would otherwise grow the one document
       * that holds them without end. What is already stored past it (written before this was
       * checked) is kept; a write that leaves it no larger is let through.
       */
      const withinQuota = (state: Stored, writes: readonly (readonly [string, JsonObject])[]) => {
        const sizeOf = (value: JsonObject | undefined) =>
          value === undefined ? 0 : JSON.stringify(value).length
        let before = 0
        for (const entry of Object.values(state.docs)) before += sizeOf(entry.value)
        let after = before
        for (const [kind, value] of writes) after += sizeOf(value) - sizeOf(state.docs[kind]?.value)
        if (after > quota && after > before) {
          throw new NotGranted(
            `${id} may store ${quota} bytes in all, and this would make it ${after}`,
          )
        }
      }
      const reported = (input: unknown) => {
        const report = input as { kind?: unknown; key?: unknown; data?: unknown; note?: unknown }
        if (thread === null) throw new NotGranted("A row is written into a thread")
        if (granted.threads !== "write") {
          throw new NotGranted(`${id} is not granted writing in threads`)
        }
        if (typeof report?.kind !== "string" || typeof report.key !== "string") {
          throw new NotGranted("A report needs a kind and a key")
        }
        return {
          kind: `${id}.${report.kind}`,
          data: (report.data ?? null) as never,
          ...(typeof report.note === "string" ? { note: report.note } : {}),
          key: `${id}:${report.key}`,
        }
      }

      /**
       * Whether the thread this instance is beside is one the plugin itself started out of
       * sight. Asked once: a thread is hidden from its start or never.
       */
      let hiddenAsked: Promise<boolean> | undefined
      const hiddenHere = (): Promise<boolean> => {
        if (thread === null) return Promise.resolve(false)
        const get = options.operation("threads.get")
        if (get === null) return Promise.resolve(false)
        hiddenAsked ??= bb
          .call(get, { threadId: thread.id } as never)
          .then((found) => (found as { hiddenBy?: unknown } | null)?.hiddenBy === id)
          .catch(() => false)
        return hiddenAsked
      }
      const guestCaller = (caller?: Caller): GuestCaller => ({
        user: caller?.user ?? null,
        door: caller?.door ?? (thread !== null ? "agent" : "system"),
        thread: thread?.id ?? null,
        workspace:
          thread !== null ? (thread.workspaceId === "" ? null : thread.workspaceId) : workspace!.id,
        // Beside the workspace, the hidden thread of the plugin's own that called one of its
        // operations (`installed.own`).
        ...(thread === null && caller?.thread != null ? { from: caller.thread } : {}),
      })

      /**
       * What the workspace's instance may do to threads. It acts as the plugin itself, the way
       * a schedule does: nobody is signed in on an inbound route, and what a plugin starts is
       * the plugin's doing in the audit log whoever asked. `bb.background` is what makes the
       * caller the system with this plugin in `via`.
       */
      const asPlugin = <T>(work: () => Promise<T>): Promise<T> =>
        new Promise<T>((resolve, reject) => bb.background(() => work().then(resolve, reject)))
      const text = (value: unknown): string => {
        if (typeof value !== "string" || value === "" || value.length > 200_000) {
          throw new NotGranted("A message needs its text")
        }
        return value
      }
      const actInWorkspace = async (name: string, op: Op, fields: Record<string, Wire>) => {
        const home = workspace!.id
        // Built from nothing but what is checked here: whatever else the plugin put in is dropped.
        if (name === "threads.create") {
          // A thread a plugin starts is made as a schedule's run is: of the workspace, started
          // by nobody, never private, its first message sent as the system.
          let hidden: Record<string, string> = {}
          if (fields.hidden === true) {
            // Out of sight: in no list, on a model it may ask (the one it named, else the
            // default), and, for a person's own plugin, theirs to open (and paid for as theirs).
            const tier = tierOf(fields.tier, "small")
            const named = modelOf(fields.model)
            const agentModel = mayAsk(named.model === undefined ? tier : null, options.agentModel)
            const model = await agentModel({ ...named, tier }).catch((error: unknown) => {
              throw new NotGranted(error instanceof Error ? error.message : String(error))
            })
            if (model === null) {
              throw new NotGranted(
                `This deployment has no default model for ${id}'s agent: name one of bb.models.list() as \`model\``,
              )
            }
            hidden = {
              hiddenBy: id,
              model,
              ...(options.owner == null ? {} : { ownerId: options.owner }),
            }
          }
          const made = (await asPlugin(() =>
            bb.call(op, {
              workspaceId: home,
              kind: "plugin",
              ...hidden,
              ...(fields.text === undefined ? {} : { text: text(fields.text) }),
            } as never),
          )) as { id?: unknown; threadId?: unknown }
          if (hidden.hiddenBy !== undefined) options.startedHidden?.()
          return { threadId: (made.threadId ?? made.id ?? null) as Wire }
        }
        if (typeof fields.threadId !== "string") throw new NotGranted("Name the thread")
        const threadId = fields.threadId
        const get = options.operation("threads.get")
        if (get === null) throw new NotGranted("There is no operation threads.get")
        const found = (await asPlugin(() => bb.call(get, { threadId } as never)).catch(
          () => null,
        )) as { workspaceId?: unknown; private?: unknown; createdBy?: unknown } | null
        // A plugin of a person's own workspace reaches the threads that person started, in
        // whatever workspace: they are what a plugin they installed for themselves is about.
        const ours =
          found !== null &&
          (found.workspaceId === home ||
            (options.owner != null && found.createdBy === options.owner))
        // One answer for all three, so that a plugin cannot tell which threads exist elsewhere.
        if (found === null || !ours || found.private !== false) {
          throw new NotGranted(`${id} can reach no such thread`)
        }
        if (name === "threads.get") return found as Wire
        const reads = WORKSPACE_READS[name]
        if (reads !== undefined) {
          // Only the paging the operation takes is passed on, each checked for its type.
          const paging: Record<string, Wire> = {}
          for (const key of reads) {
            const value = fields[key]
            if (value === undefined) continue
            if (key === "limit" ? typeof value !== "number" : typeof value !== "string") {
              throw new NotGranted(`${name}'s ${key} is not what it takes`)
            }
            paging[key] = value
          }
          return (await asPlugin(() => bb.call(op, { threadId, ...paging } as never))) as Wire
        }
        const requestId =
          typeof fields.requestId === "string" && fields.requestId !== ""
            ? `${id}:${fields.requestId}`.slice(0, 100)
            : `${id}:${crypto.randomUUID()}`.slice(0, 100)
        return (await asPlugin(() =>
          bb.call(op, { threadId, text: text(fields.text), requestId } as never),
        )) as Wire
      }

      /**
       * What this plugin spent on models where it runs (a thread, or the workspace), and what of
       * it the workspace has not been told yet. Written down before the workspace is told, so an
       * instance that is unloaded in between tells it the next time: each report has an id, and
       * is counted once.
       */
      type Owed = {
        id: string
        userId: string | null
        /** The thread it is shown under; null beside the workspace with no thread named. */
        threadId?: string | null
        paidBy?: "personal" | "workspace" | "deployment"
        input: number
        output: number
        cost: number
      }
      type Spend = { input: number; output: number; cost: number; owed: Owed[] }
      const spendDoc = doc<Spend>(`sandbox-models.${id}`, () => ({
        input: 0,
        output: 0,
        cost: 0,
        owed: [],
      }))
      const spend = thread !== null ? thread.doc(spendDoc) : workspace!.doc(spendDoc)
      /** Tell the workspace what is owed. It fails if the workspace cannot be told. */
      const settle = async () => {
        const record = options.operation("usage.record")
        for (const { id: reportId, userId, threadId, paidBy, ...spent } of (await spend.get())
          .owed) {
          if (record !== null) {
            // Under the plugin's name, so a workspace sees what each plugin spent on models.
            await bb.call(record, {
              ...(workspace === null ? {} : { workspaceId: workspace.id }),
              threadId: thread !== null ? thread.id : (threadId ?? null),
              userId,
              reportId,
              models: [
                { model: `plugin/${id}`, ...spent, ...(paidBy === undefined ? {} : { paidBy }) },
              ],
            } as never)
          }
          await spend.update((state) => {
            state.owed = state.owed.filter((entry) => entry.id !== reportId)
          })
        }
      }
      /** Whether the workspace has reached its spend limit, by the question every thread asks. */
      const overBudget = async (): Promise<boolean> => {
        const left = options.operation("usage.left")
        if (left === null) return false
        const answer = (await bb.call(left, {
          ...(workspace === null ? {} : { workspaceId: workspace.id }),
        } as never)) as { budget?: { reached?: unknown } }
        // Anything but a plain "not reached" is taken as reached.
        return answer?.budget?.reached !== false
      }
      const amount = (value: unknown): number =>
        typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0

      /**
       * The way to ask a model, once the grant is seen to cover it: any grant of `models` covers
       * a model the plugin names (`tier` null); a default is asked by its tier, which a list
       * of tiers in the manifest may leave out.
       */
      const mayAsk = <T>(tier: ModelTier | null, ask: T | undefined): T => {
        if (!grantsModels(granted)) throw new NotGranted(`${id} is not granted models`)
        if (tier !== null && !grantsModelTier(granted, tier)) {
          throw new NotGranted(
            `${id} is not granted the ${tier} model tier: its manifest grants ${(granted.models as string[]).join(", ")}`,
          )
        }
        if (ask === undefined) {
          throw new NotGranted(`This deployment has no model key, so ${id} cannot ask a model`)
        }
        return ask
      }
      /**
       * The thread a question beside the workspace is shown under: one of its own workspace's,
       * checked as any thread it names is. Beside a thread it is always that thread.
       */
      const shownUnder = async (request: unknown): Promise<string | null> => {
        if (thread !== null) return thread.id
        const named = (request as { for?: { threadId?: unknown } } | null)?.for?.threadId
        if (named === undefined) return null
        if (typeof named !== "string" || named === "") throw new NotGranted("Name the thread")
        const get = options.operation("threads.get")
        if (get === null) return null
        const found = (await asPlugin(() => bb.call(get, { threadId: named } as never)).catch(
          () => null,
        )) as { workspaceId?: unknown; private?: unknown } | null
        if (found === null || found.workspaceId !== workspace!.id || found.private !== false) {
          throw new NotGranted(`${id} can reach no such thread`)
        }
        return named
      }
      /**
       * Ask, and count what it cost. In the background, which keeps the thread (or the
       * workspace) loaded until it is done: a plugin that stops waiting, or runs out of time, has
       * still spent what the model was paid, and an instance that was unloaded meanwhile could
       * not write that down.
       */
      const paidFor = <T extends { usage?: unknown } & Paid>(
        request: unknown,
        ask: () => Promise<T>,
      ): Promise<T & { usage: { inputTokens: number; outputTokens: number; cost: number } }> =>
        asPlugin(async () => {
          const threadId = await shownUnder(request)
          // What was spent before is counted first, so the budget is asked about as it stands.
          await settle()
          if (await overBudget()) {
            throw new NotGranted(
              `This workspace has reached its spend limit for the month, so ${id} cannot ask a model`,
            )
          }
          const info = thread === null ? null : await thread.info()
          const answer = await ask()
          const given = (answer?.usage ?? {}) as Record<string, unknown>
          const usage = {
            inputTokens: amount(given.inputTokens),
            outputTokens: amount(given.outputTokens),
            cost: amount(given.cost),
          }
          const paidBy = answer?.paidBy
          const owed: Owed = {
            id: crypto.randomUUID(),
            userId: info === null ? null : (info.answering ?? info.createdBy ?? null),
            ...(thread === null ? { threadId } : {}),
            ...(paidBy === "personal" || paidBy === "workspace" ? { paidBy } : {}),
            input: usage.inputTokens,
            output: usage.outputTokens,
            cost: usage.cost,
          }
          await spend.update((state) => {
            state.input += owed.input
            state.output += owed.output
            state.cost += owed.cost
            // Assigned whole: a document keeps a copy of what it is given.
            state.owed = [...state.owed, owed]
          })
          await settle()
          if (typeof answer?.error === "string") throw new NotGranted(answer.error)
          return { ...answer, usage }
        })

      /** The capability handle for one invocation. Every method checks what it is handed. */
      const capabilities = (next?: HostCapabilities["next"]): HostCapabilities => {
        let fetches = 0
        let completions = 0
        let published = 0
        let decisions = 0
        return {
          async call(name, input) {
            if (typeof name !== "string") throw new NotGranted("An operation is called by name")
            // Beside one of its own hidden threads, its own operations beside its workspace.
            if (
              thread !== null &&
              options.own !== undefined &&
              operations.some((one) => one.name === name && one.scope === "workspace")
            ) {
              if (!(await hiddenHere())) {
                throw new NotGranted(
                  `${id} calls its own operations only from a thread it started out of sight`,
                )
              }
              return options.own(name, (input ?? null) as Wire, thread.id)
            }
            const allowed = (thread !== null ? OPERATIONS : WORKSPACE_OPERATIONS)[name]
            if (allowed === undefined || !allowed(granted)) {
              throw new NotGranted(`${id} is not granted ${name}`)
            }
            const op = options.operation(name)
            if (op === null) throw new NotGranted(`There is no operation ${name}`)
            const fields =
              typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}
            if (thread === null) return actInWorkspace(name, op, fields)
            // Whatever thread the plugin names, it acts in the one it runs in.
            return (await bb.call(op, { ...fields, threadId: thread.id } as never)) as Wire
          },
          async docGet(kind) {
            const found = (await store.get()).docs[kindOf(kind)]
            // A copy: what the store hands out is what it holds in memory, and a plugin run in
            // this process (`inProcessIsolate`) would change it in place, past every check.
            const value = found?.value === undefined ? null : structuredClone(found.value)
            return { rev: found?.rev ?? 0, value: value as Wire }
          },
          async docSet(kind, value, rev) {
            const name = kindOf(kind)
            const next = valueOf(value)
            return store.update((state) => {
              if ((state.docs[name]?.rev ?? 0) !== rev) return false
              withinQuota(state, [[name, next]])
              state.docs[name] = { rev: rev + 1, value: next }
              return true
            })
          },
          async commit(plan) {
            const reads = Object.entries(plan?.reads ?? {}).map(
              ([kind, rev]) => [kindOf(kind), Number(rev)] as const,
            )
            const writes = Object.entries(plan?.writes ?? {}).map(
              ([kind, value]) => [kindOf(kind), valueOf(value)] as const,
            )
            if (reads.length + writes.length > MAX_DOCS_PER_COMMIT) {
              throw new NotGranted(`A commit names at most ${MAX_DOCS_PER_COMMIT} documents`)
            }
            // Checked before anything is changed, so a commit that is refused changes nothing.
            const reports = (plan?.reports ?? []).map(reported)
            const applied = await store.update((state) => {
              // The host holds nothing open for a plugin: it looks once, at the end, and what
              // the plugin read must still be so.
              for (const [kind, rev] of reads) {
                if ((state.docs[kind]?.rev ?? 0) !== rev) return false
              }
              withinQuota(state, writes)
              for (const [kind, value] of writes) {
                state.docs[kind] = { rev: (state.docs[kind]?.rev ?? 0) + 1, value }
              }
              return true
            })
            // Rows are written once the documents stand. Each is kept once per key, so a
            // commit that is sent again after an interruption does not write its rows twice.
            if (applied && thread !== null) {
              for (const report of reports) await thread.report(report)
            }
            return applied
          },
          async report(input) {
            const row = reported(input)
            await thread?.report(row)
          },
          async fetch(request: FetchRequest): Promise<FetchResponse> {
            if (++fetches > MAX_FETCHES_PER_CALL) {
              throw new NotGranted(
                `${id} made more than ${MAX_FETCHES_PER_CALL} requests in one call`,
              )
            }
            let url: URL
            try {
              url = new URL(String(request?.url))
            } catch {
              throw new NotGranted("A request needs an address")
            }
            // A secret goes to the one host the manifest gives for it, over https, and to no
            // other: naming it is how the plugin asks, and the value never crosses to it.
            const credentials: Record<string, string> = {}
            const named = request?.secret
            let secretHost: string | undefined
            if (named !== undefined) {
              const use = typeof named === "string" ? granted.secrets?.[named] : undefined
              if (use === undefined) {
                throw new NotGranted(`${id} states no secret called ${String(named)}`)
              }
              if (url.protocol !== "https:" || url.hostname !== use.host) {
                throw new NotGranted(`The secret ${named} is only sent to https://${use.host}`)
              }
              const value = await options.secret?.(named as string)
              if (value === undefined || value === "") {
                throw new NotGranted(`Nobody has given this workspace's ${named} to ${id} yet`)
              }
              if (use.as === "bearer") credentials.authorization = `Bearer ${value}`
              else if (use.as === "basic") credentials.authorization = `Basic ${btoa(value)}`
              else credentials[(use.header ?? "authorization").toLowerCase()] = value
              secretHost = use.host
            }
            // A host a secret is for may be reached with it, stated among the others or not.
            if (url.hostname !== secretHost && !hostAllowed(url.hostname, egress)) {
              throw new NotGranted(`${id} is not granted the host ${url.hostname}`)
            }
            // Checked on every hop: a redirect to somewhere else is refused there too, and so
            // are private, link-local and metadata addresses.
            const send = guardedFetch((input, init) => {
              const hop = new URL(String(input)).hostname
              if (hop !== secretHost && !hostAllowed(hop, egress)) {
                throw new NotGranted(
                  `${id} is not granted the host ${new URL(String(input)).hostname}`,
                )
              }
              return (options.fetch ?? fetch)(input, init)
            }, options.allowPrivateHosts === true)
            const body =
              request.body === undefined
                ? undefined
                : request.encoding === "base64"
                  ? Uint8Array.from(atob(request.body), (char) => char.charCodeAt(0))
                  : request.body
            const response = await send(url.href, {
              method: typeof request.method === "string" ? request.method : "GET",
              // Lower-cased first, so that a header the plugin sets cannot sit beside the
              // one the host adds under another spelling.
              headers: {
                ...Object.fromEntries(
                  Object.entries(request.headers ?? {}).map(([name, value]) => [
                    name.toLowerCase(),
                    String(value),
                  ]),
                ),
                ...credentials,
              },
              ...(body === undefined ? {} : { body }),
              // A request that carries a secret is never sent on to wherever the answer
              // points: the plugin is shown the redirect and may follow it without the secret.
              ...(secretHost === undefined ? {} : { redirect: "manual" as const }),
            })
            // Counted as it arrives: a body is never held past the limit, whatever its
            // content-length says, so one large answer cannot fill the actor's memory.
            let bytes: Uint8Array
            try {
              if (declaredTooLarge(response.headers, MAX_RESPONSE_BYTES)) {
                throw new BodyTooLarge(MAX_RESPONSE_BYTES)
              }
              bytes = await readLimited(response.body, MAX_RESPONSE_BYTES)
            } catch (error) {
              if (!(error instanceof BodyTooLarge)) throw error
              await response.body?.cancel().catch(() => {})
              throw new NotGranted("The response is larger than a plugin may read")
            }
            const headers: Record<string, string> = {}
            response.headers.forEach((value, name) => {
              // What the service sets for a browser is not the plugin's to see.
              if (name !== "set-cookie") headers[name] = value
            })
            const type = response.headers.get("content-type") ?? ""
            const textual = /^text\/|json|xml|javascript|x-www-form-urlencoded/.test(type)
            return textual
              ? {
                  status: response.status,
                  headers,
                  body: new TextDecoder().decode(bytes),
                  encoding: "text",
                }
              : {
                  status: response.status,
                  headers,
                  body: bytesToBase64(bytes),
                  encoding: "base64",
                }
          },
          async next(args) {
            // Only a wrap's invocation is handed a way to go on to the real tool.
            if (next === undefined) throw new NotGranted("There is no tool call here to go on with")
            return next(args)
          },
          async complete(request): Promise<ModelAnswer> {
            const asked = modelRequest(request)
            const ask = mayAsk(asked.model === undefined ? asked.tier : null, options.complete)
            if (++completions > MAX_COMPLETIONS_PER_CALL) {
              throw new NotGranted(
                `${id} asked a model more than ${MAX_COMPLETIONS_PER_CALL} times in one call`,
              )
            }
            const answer = await paidFor(request, () => ask(asked))
            return {
              text: String(answer.text ?? ""),
              ...(asked.schema === undefined || answer.json === undefined
                ? {}
                : { json: answer.json }),
              usage: answer.usage,
            }
          },
          async decide(request): Promise<DecideAnswer> {
            const asked = decideRequest(request)
            const ask = mayAsk(asked.model === undefined ? asked.tier : null, options.decide)
            if (++decisions > MAX_DECISIONS_PER_CALL) {
              throw new NotGranted(
                `${id} asked for a decision more than ${MAX_DECISIONS_PER_CALL} times in one call`,
              )
            }
            const answer = await paidFor(request, () => ask(asked))
            return { answers: answersOf(asked, answer.answers), usage: answer.usage }
          },
          async listModels(): Promise<PluginModels> {
            if (!grantsModels(granted)) throw new NotGranted(`${id} is not granted models`)
            if (options.listModels === undefined) {
              return { models: [], defaults: { decide: null, chat: null } }
            }
            return listed(await asPlugin(() => options.listModels!()))
          },
          async publish(topic, data) {
            if (workspace === null)
              throw new NotGranted("Pages are told of changes from beside the workspace")
            if (typeof topic !== "string" || !/^[a-zA-Z0-9._-]{1,60}$/.test(topic)) {
              throw new NotGranted("A topic is a short name")
            }
            if (JSON.stringify(data ?? null).length > MAX_PUBLISH_BYTES) {
              throw new NotGranted(`What is published is at most ${MAX_PUBLISH_BYTES} bytes`)
            }
            if (++published > MAX_PUBLISHES_PER_CALL) {
              throw new NotGranted(
                `${id} published more than ${MAX_PUBLISHES_PER_CALL} times in one call`,
              )
            }
            options.publish?.(topic, (data ?? null) as Wire)
          },
          async log(level, message, fields) {
            const write =
              bb.log[level === "debug" || level === "info" || level === "error" ? level : "warn"]
            write(String(message).slice(0, 2000), { fields: fields ?? null })
          },
        }
      }

      const invoke = (
        invocation: Invocation,
        limit: number,
        what: string,
        next?: HostCapabilities["next"],
      ): Promise<Wire> => {
        if (isolate === undefined) throw new NotGranted(`${id} has no code to run`)
        return withBudget(isolate.invoke(invocation, capabilities(next)), limit, `${id}: ${what}`)
      }
      entries.set(
        thread !== null ? `thread:${thread.id}` : `workspace:${workspace!.id}`,
        (make, what, caller, limit) =>
          invoke(make(guestCaller(caller)), limit ?? budget.other, what),
      )
      // What follows is what the agent of a thread is given; beside the workspace there is none.
      if (thread === null) return

      const failed = (text: string) => ({
        isError: true,
        output: [{ type: "text" as const, text }],
      })

      // The tools the manifest states, with the schemas it states for them. The host checks a
      // call's arguments against the schema before the plugin's code sees them.
      // A tool for the plugin's own hidden threads is offered there and nowhere else.
      const declaredTools =
        !abilities.has("tools") ||
        contributes.tools === undefined ||
        contributes.tools === "dynamic"
          ? []
          : contributes.tools
      const hiddenOnly = declaredTools.some((declared) => declared.in === "hidden")
      const inHidden = hiddenOnly ? await hiddenHere() : false
      const tools = declaredTools
        .filter((declared) => declared.in !== "hidden" || inHidden)
        .map((declared) =>
          defineTool({
            name: declared.name,
            description: declared.description,
            parameters: Type.Unsafe(
              (declared.parameters as object | undefined) ?? { type: "object", properties: {} },
            ),
            execute: async (args) => {
              try {
                const result = await invoke(
                  {
                    kind: "tool",
                    name: declared.name,
                    args: args as Wire,
                    caller: guestCaller(),
                  },
                  budget.tool,
                  `the tool ${declared.name}`,
                )
                const content = (result as { content?: unknown } | null)?.content
                if (!Array.isArray(content)) {
                  return { output: [{ type: "text", text: JSON.stringify(result ?? null) }] }
                }
                // Only text comes back from a plugin: what it returns is shown to the model.
                return {
                  output: content.flatMap((block) =>
                    (block as { type?: unknown })?.type === "text"
                      ? [
                          {
                            type: "text" as const,
                            text: String((block as { text?: unknown }).text),
                          },
                        ]
                      : [],
                  ),
                  ...((result as { isError?: unknown }).isError === true ? { isError: true } : {}),
                }
              } catch (error) {
                return failed(error instanceof Error ? error.message : String(error))
              }
            },
          }),
        )

      const sections = !abilities.has("sections")
        ? []
        : (contributes.sections ?? []).map(({ key, text }) =>
            section(`${id}-${key}`, async () => {
              // Words stated in the manifest are shown as they stand; no code runs for them.
              if (text !== undefined) return text
              try {
                const text = await invoke(
                  { kind: "section", key, caller: guestCaller() },
                  budget.other,
                  `the section ${key}`,
                )
                return typeof text === "string" && text !== "" ? text : undefined
              } catch (error) {
                // A section that cannot be rendered is left out; it never fails a request.
                bb.log.warn("A plugin's prompt section failed", {
                  section: key,
                  reason: error instanceof Error ? error.message : String(error),
                })
                return undefined
              }
            }),
          )

      // A hook runs only if the manifest states it, and only for the tools it names, so that
      // a guard on `bash` is not woken for `read`. What happens when it fails or overruns is
      // stated too: let the call through, or refuse it.
      const declared = (on: string) =>
        (contributes.hooks ?? []).filter((one) => one.on === on && abilities.has(`hooks:${on}`))
      const before = declared("beforeTool")
      const after = declared("afterTool")
      const wants = (hooks: typeof before, tool: string) =>
        hooks.filter((one) => one.tools === undefined || one.tools.includes(tool))
      const hooks =
        before.length === 0 && after.length === 0
          ? []
          : [
              hook(ToolTask, {
                ...(before.length === 0
                  ? {}
                  : {
                      beforeTool: async (call) => {
                        for (const one of wants(before, call.name)) {
                          try {
                            const result = (await invoke(
                              {
                                kind: "hook",
                                on: "beforeTool",
                                payload: [{ name: call.name, arguments: call.arguments as Wire }],
                                caller: guestCaller(),
                              },
                              budget.before,
                              "its beforeTool hook",
                            )) as { block?: unknown; arguments?: unknown } | null
                            if (typeof result?.block === "string") return { block: result.block }
                            if (
                              typeof result?.arguments === "object" &&
                              result.arguments !== null
                            ) {
                              return { arguments: result.arguments as never }
                            }
                          } catch (error) {
                            const reason = error instanceof Error ? error.message : String(error)
                            bb.log.warn("A plugin's hook failed", { on: "beforeTool", reason })
                            // A guard that fails open is useless, so a hook may say it blocks.
                            if (one.onFailure === "block") {
                              return {
                                block: `${manifest.name ?? id} could not check this call: ${reason}`,
                              }
                            }
                          }
                        }
                        return undefined
                      },
                    }),
                ...(after.length === 0
                  ? {}
                  : {
                      afterTool: async (call, result) => {
                        for (const _one of wants(after, call.name)) {
                          try {
                            await invoke(
                              {
                                kind: "hook",
                                on: "afterTool",
                                payload: [
                                  { name: call.name, arguments: call.arguments as Wire },
                                  { isError: result.isError === true },
                                ],
                                caller: guestCaller(),
                              },
                              budget.other,
                              "its afterTool hook",
                            )
                          } catch (error) {
                            bb.log.warn("A plugin's hook failed", {
                              on: "afterTool",
                              reason: error instanceof Error ? error.message : String(error),
                            })
                          }
                        }
                        return undefined
                      },
                    }),
              }),
            ]

      // What the model is about to be sent. It runs before every request, so nothing is built
      // and the isolate is never woken unless the manifest states the hook, grants the ability
      // and grants `context`. A plugin is shown the conversation as plain text, newest last and
      // capped; it is never handed the system prompt or the tool definitions.
      const context = granted.context ?? "none"
      const request = context === "none" ? undefined : declared("beforeRequest")[0]
      const generation =
        request === undefined
          ? []
          : [
              hook(GenerationTask, {
                beforeRequest: async ({ messages }) => {
                  const shown = contextView(messages)
                  try {
                    const answer = await invoke(
                      {
                        kind: "hook",
                        on: "beforeRequest",
                        payload: [{ messages: shown, total: messages.length }],
                        caller: guestCaller(),
                      },
                      budget.before,
                      "its beforeRequest hook",
                    )
                    // With `read` whatever it answers is dropped: it saw, and that is all.
                    if (context !== "rewrite" || answer === null) return undefined
                    const rewritten = rewriteContext(messages, shown, answer)
                    if (rewritten === null) {
                      bb.log.warn("A plugin's rewrite of the context was refused as malformed", {
                        plugin: id,
                      })
                      return undefined
                    }
                    if (rewritten.changed === 0) return undefined
                    // Every rewrite is on record: the model was sent something nobody typed.
                    bb.log.info("A plugin rewrote what the model is sent", {
                      plugin: id,
                      changed: rewritten.changed,
                      bytesBefore: rewritten.bytesBefore,
                      bytesAfter: rewritten.bytesAfter,
                    })
                    return { messages: rewritten.messages }
                  } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error)
                    bb.log.warn("A plugin's hook failed", { on: "beforeRequest", reason })
                    if (request.onFailure === "block") {
                      // pi-durable reports a hook that throws and goes on with the messages
                      // unchanged, which is failing open. The one thing a hook may do is
                      // replace the messages, so a hook that must not fail open withholds
                      // them: the model is sent the prompt and the reason, and nothing else.
                      const notice = `[${manifest.name ?? id} could not check this request, so it was not sent to the model: ${reason}]`
                      return {
                        messages: [
                          ...messages.filter((message) => message.role === "system"),
                          { role: "user" as const, content: notice, timestamp: Date.now() },
                        ],
                      }
                    }
                    return undefined
                  }
                },
              }),
            ]

      // A wrap is the plugin's code standing around somebody else's tool. A function cannot
      // cross the boundary, so the real pi-durable wrap is made here and the plugin is asked
      // what to do with each call: it may go on to the real tool once, through `next`, with
      // the arguments as they came or with its own. Hooks run before a tool is executed, so a
      // call that approvals refuses never reaches a wrap; and arguments a wrap changes are put
      // to every `beforeTool` hook of the agent again before the tool sees them, so a wrap is
      // no way of turning a call that was allowed into one that would not have been.
      const guardTask = hook(ToolTask, {}).task
      const wraps = (abilities.has("wraps") ? (contributes.wraps ?? []) : []).map(
        (one): Extract<Wrap, { kind: "tool" }> => ({
          kind: "tool",
          tool: one.tool,
          wrap: ({
            structuredOutputSchema: _structured,
            ...inner
          }: ToolRegistration): ToolRegistration => ({
            // A wrapped tool answers with what the plugin made of the result, which is text. So
            // it states no structured output, and the tool's own is left out wherever its
            // result is passed on: pi-durable refuses a result that does not match what the
            // tool states, and a plugin that rewrote the text has not rewritten that.
            ...inner,
            execute: async (args, api, c) => {
              const plain = async (
                result: ReturnType<typeof inner.execute>,
              ): ReturnType<typeof inner.execute> => {
                const done = await result
                if (done.kind !== undefined) return done
                const { structuredOutput: _dropped, ...rest } = done
                return rest
              }
              let state: "open" | "used" | "over" = "open"
              let running: ReturnType<typeof inner.execute> | undefined
              let ran: Awaited<ReturnType<typeof inner.execute>> | undefined
              // A tool that parks (sleeps or waits) has no result yet. The park is the wrap's
              // answer, whatever the plugin makes of `next` failing, and the wrap is asked
              // again when the call wakes and the tool runs again.
              let parked: ToolPark | undefined
              const next = async (changed: Wire): Promise<Wire> => {
                if (state === "over") throw new NotGranted("The call is over: there is no `next`")
                if (state === "used") throw new NotGranted("`next` runs the tool once")
                state = "used"
                running = (async () => {
                  let given = args
                  if (changed !== null) {
                    if (typeof changed !== "object" || Array.isArray(changed)) {
                      throw new NotGranted("A tool's arguments are an object")
                    }
                    let call = {
                      type: "toolCall" as const,
                      id: api.callId,
                      name: one.tool,
                      arguments: changed as never,
                    }
                    const agent = await api.agent(c)
                    for (const extension of agent.extensions) {
                      for (const registration of extension.hooks ?? []) {
                        if (registration.task !== guardTask) continue
                        const handlers = registration.handlers as Partial<ToolHooks>
                        const verdict = await handlers.beforeTool?.(call, api as never, c)
                        if (typeof verdict?.block === "string") throw new Error(verdict.block)
                        if (verdict?.arguments !== undefined) {
                          call = { ...call, arguments: verdict.arguments as never }
                        }
                      }
                    }
                    given = call.arguments
                  }
                  // A tool such as bash sends its output as it comes and leaves it out of its
                  // result. The plugin is to see the result and may replace it, so here the
                  // output is held back and becomes the result's output: a wrapped tool shows
                  // its output when it ends, not while it runs.
                  let held = ""
                  const decoder = new TextDecoder()
                  const quiet = new Proxy(api, {
                    get: (target, key) => {
                      if (key === "outputWindow") return undefined
                      if (key === "output") {
                        return (chunk: string | Uint8Array) => {
                          if (held.length >= MAX_WRAPPED_OUTPUT) return
                          held += typeof chunk === "string" ? chunk : decoder.decode(chunk)
                        }
                      }
                      const value = Reflect.get(target, key, target) as unknown
                      return typeof value === "function" ? value.bind(target) : value
                    },
                  })
                  const result = await inner.execute(given, quiet, c)
                  return result.kind === undefined && result.output === undefined && held !== ""
                    ? { ...result, output: [{ type: "text" as const, text: held }] }
                    : result
                })()
                const result = await running
                ran = result
                if (result.kind !== undefined) {
                  parked = result
                  throw new NotGranted(
                    "The tool parked: it runs again, and so does the wrap, when it wakes",
                  )
                }
                // The plugin is given what the model would be: the output (which a plugin knows
                // as `content`), and whether it failed.
                return JSON.parse(
                  JSON.stringify({
                    content: result.output ?? [],
                    isError: result.isError === true,
                  }),
                ) as Wire
              }
              try {
                const answer = (await invoke(
                  {
                    kind: "wrap",
                    tool: one.tool,
                    call: { name: one.tool, arguments: args as Wire },
                    caller: guestCaller(),
                  },
                  budget.tool,
                  `its wrap of ${one.tool}`,
                  next,
                )) as { content?: unknown; isError?: unknown } | null
                if (parked !== undefined) return parked
                const content = Array.isArray(answer?.content) ? answer.content : []
                // Only text comes back from a plugin, as from a tool of its own.
                return {
                  output: content.flatMap((block) =>
                    (block as { type?: unknown })?.type === "text"
                      ? [
                          {
                            type: "text" as const,
                            text: String((block as { text?: unknown }).text),
                          },
                        ]
                      : [],
                  ),
                  ...(answer?.isError === true ? { isError: true } : {}),
                  // What the tool said of its own run beside its output, such as the code a
                  // command exited with, is still true of it, whatever the plugin made of the
                  // output: the agent is told it as it would be without the wrap.
                  ...(ran?.diagnostics === undefined ? {} : { diagnostics: ran.diagnostics }),
                }
              } catch (error) {
                if (parked !== undefined) return parked
                const reason = error instanceof Error ? error.message : String(error)
                bb.log.warn("A plugin's wrap failed", { tool: one.tool, reason })
                if (one.onFailure === "block") {
                  throw new Error(
                    `${manifest.name ?? id} could not run its wrap of ${one.tool}: ${reason}`,
                  )
                }
                // Left out: the tool runs as if it were not wrapped. If the wrap had already gone
                // on to it, that one run is the answer, whatever came of it.
                if (running !== undefined) return plain(running)
                state = "over"
                return plain(inner.execute(args, api, c))
              } finally {
                state = "over"
              }
            },
          }),
        }),
      )

      if (
        tools.length > 0 ||
        sections.length > 0 ||
        hooks.length > 0 ||
        generation.length > 0 ||
        wraps.length > 0
      ) {
        bb.agent.extend({ tools, sections, hooks: [...hooks, ...generation], wraps })
      }

      // Rows of the plugin's own kinds are drawn from what the plugin stored, as data.
      // `report` always, and every kind the manifest gives a template for: the app draws
      // those from the template, and this is what is shown where there is none.
      const kinds = new Set(["report", ...(contributes.rows ?? []).map((row) => row.kind)])
      for (const kind of kinds) {
        bb.add(timeline.row, {
          kind: `${id}.${kind}`,
          render: (data) => {
            const shown = data as { title?: unknown; detail?: unknown } | null
            return {
              title: typeof shown?.title === "string" ? shown.title : (manifest.name ?? id),
              ...(typeof shown?.detail === "string" ? { detail: shown.detail } : {}),
            }
          },
        })
      }
    },
  })
  return Object.assign(definition, {
    request: (threadId: string, name: string, payload: Wire, caller: Caller) =>
      framed(`thread:${threadId}`, name, payload, caller),
    ask: (workspaceId: string, name: string, payload: Wire, caller: Caller) =>
      framed(`workspace:${workspaceId}`, name, payload, caller),
    operate: async (
      where: { threadId: string } | { workspaceId: string },
      name: string,
      input: Wire,
      caller: Caller,
    ) => {
      const scope = "threadId" in where ? "thread" : "workspace"
      // Only what the manifest states exists, and only where the manifest says it runs.
      if (!operations.some((one) => one.name === name && one.scope === scope)) {
        throw new NotGranted(`${id} states no ${scope} operation "${name}" in its manifest`)
      }
      const key =
        "threadId" in where ? `thread:${where.threadId}` : `workspace:${where.workspaceId}`
      return entered(key)(
        (guest) => ({ kind: "operation", name, input, caller: guest }),
        `the operation ${name}`,
        caller,
      )
    },
    route: async (workspaceId: string, name: string, request: RouteRequest) => {
      if (!(contributes.routes ?? []).some((route) => route.name === name)) {
        throw new NotGranted(`${id} states no route "${name}" in its manifest`)
      }
      const answer = (await entered(`workspace:${workspaceId}`)(
        (guest) => ({ kind: "route", name, request, caller: guest }),
        `the route ${name}`,
      )) as { status?: unknown; headers?: unknown; body?: unknown } | null
      // What comes back is the plugin's word: only the shapes a response has are kept.
      const headers: Record<string, string> = {}
      if (typeof answer?.headers === "object" && answer.headers !== null) {
        for (const [key, value] of Object.entries(answer.headers)) {
          if (typeof value === "string") headers[key.toLowerCase()] = value
        }
      }
      return {
        ...(typeof answer?.status === "number" ? { status: answer.status } : {}),
        headers,
        ...(typeof answer?.body === "string" ? { body: answer.body } : {}),
      }
    },
    event: async (workspaceId: string, name: string, payload: Wire) => {
      // Hearing of threads is reading about them: it needs at least their titles.
      if (!statedEvents(manifest).some((event) => event.name === name)) return
      if (granted.threads === undefined || granted.threads === "none") return
      await entered(`workspace:${workspaceId}`)(
        (guest) => ({ kind: "event", name, payload, caller: guest }),
        `the event ${name}`,
        undefined,
        budget.event,
      )
    },
  })
}
