/**
 * What a portable plugin imports. These are the shapes the trusted API uses, without anything
 * behind them: a portable plugin's bundle carries only its own code, and the same server part
 * runs in the host's process on a deployment that trusts it and in an isolate where it is
 * sandboxed. It does not know which.
 */

import type { GuestCaller, RouteRequest, RouteResponse } from "./protocol.ts"

export type { GuestCaller, RouteRequest, RouteResponse }

type MaybePromise<T> = T | Promise<T>

/** JSON, which is all that crosses the boundary. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export type ToolResult = {
  content: { type: "text"; text: string }[]
  isError?: boolean
}

export type Tool<Args = Record<string, Json>> = {
  /** Must be one of the tools the manifest states. */
  name: string
  execute(args: Args): MaybePromise<ToolResult>
}

export type Section = { key: string; render(): MaybePromise<string | undefined> }

export type ToolCall = { name: string; arguments: Record<string, Json> }

/** Hooks on the agent's tool calls. Each must be stated in the manifest to be called. */
export type ToolHooks = {
  /** Before a call runs: refuse it with a reason, replace its arguments, or let it be. */
  beforeTool?(
    call: ToolCall,
  ): MaybePromise<{ block: string } | { arguments: Record<string, Json> } | undefined>
  /** After a call ran. */
  afterTool?(call: ToolCall, result: { isError: boolean }): MaybePromise<void>
}

/** One message the model is about to be sent, as text. `index` is its place among all of them. */
export type ContextMessage = {
  index: number
  role: "user" | "assistant" | "toolResult"
  text: string
  toolName?: string
}

/** The hook on what the model is sent. It needs the `context` permission as well as the ability. */
export type RequestHooks = {
  /**
   * Before each request to the model, with the newest messages. With `context: "rewrite"` it
   * may answer new text for messages it was shown; with `"read"` what it answers is dropped.
   */
  beforeRequest?(request: {
    messages: ContextMessage[]
    total: number
  }): MaybePromise<{ messages: { index: number; text: string }[] } | undefined>
}

/** What a tool answers, as a wrap sees it and gives it back. Only text is kept. */
export type WrapResult = { content: { type: "text"; text: string }[]; isError?: boolean }

/** The plugin's code around somebody else's tool. `next` runs the real tool, once. */
export type ToolWrap = {
  tool: string
  around(
    call: ToolCall,
    next: (args?: Record<string, Json>) => Promise<WrapResult>,
  ): MaybePromise<WrapResult>
}

export type DocDef<T> = { kind: string; initial(): T }

export type FetchRequest = {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  encoding?: "text" | "base64"
}

export type FetchResponse = {
  status: number
  headers: Record<string, string>
  body: string
  encoding: "text" | "base64"
}

/**
 * A deployment default, for a request that names no `model`: `decide`, `small` or `large`. Kept
 * so older plugins work; a plugin that wants a model of its own names it with `model`.
 */
export type ModelTier = "decide" | "small" | "large"

/** A model the plugin may ask, from `bb.models.list()`. */
export type PluginModel = {
  /** `provider/model`: what `model` names in a request. */
  id: string
  name: string
  /** The provider's name, for people. */
  provider: string
  /** `decision`: answers `decide` only. `chat`: answers both, and can run an agent. */
  kind: "decision" | "chat"
  /** US dollars per million tokens, where the provider says. */
  inputCost?: number
  outputCost?: number
  /** Whose sign-in pays: the person's own, the workspace's, or the deployment's key. */
  source: "personal" | "workspace" | "deployment"
}

/**
 * What `bb.models.list()` answers: the models a sign-in or the deployment's key reaches. A
 * provider may still refuse one (an account without access to it): the call then fails with
 * the provider's error.
 */
export type PluginModels = {
  models: PluginModel[]
  /** What a request without `model` is asked with: null where the deployment has no default. */
  defaults: { decide: string | null; chat: string | null }
}

/** One question to a model: at most 20 messages and 40,000 characters, `system` counted. */
export type ModelRequest = {
  /** `provider/model`, one of `bb.models.list()`. Left out: the deployment's default. */
  model?: string
  /** Which default, where `model` is left out. `small` when this is left out too. */
  tier?: ModelTier
  messages: { role: "user" | "assistant"; content: string }[]
  system?: string
  /** 1,000 when left out. More than 2,000 is taken as 2,000. */
  maxTokens?: number
  /** A JSON schema the answer must match. The answer's `json` is it, parsed. */
  schema?: Record<string, Json>
  /** Beside the workspace: a thread of the workspace to show the spend under in /usage. */
  for?: { threadId: string }
}

export type ModelAnswer = {
  text: string
  /** With `schema`: the answer, parsed. Left out when the model's answer was not JSON. */
  json?: Json
  /** What asking cost, in tokens and US dollars. It is counted as the workspace's spend. */
  usage: { inputTokens: number; outputTokens: number; cost: number }
}

/** One question of a decision: a yes or no, or one of a few choices. */
export type DecideQuestion =
  | { type: "yes-no"; instructions: string }
  | { type: "choice"; instructions: string; choices: string[] }

export type DecideRequest = {
  /** `provider/model`, one of `bb.models.list()`. Left out: the deployment's default. */
  model?: string
  /** Which default, where `model` is left out. `decide` when this is left out too. */
  tier?: ModelTier
  /** What the questions are about, as text. */
  input: string
  /** 1 to 20 questions, by names of the plugin's own. */
  questions: Record<string, DecideQuestion>
  for?: { threadId: string }
}

export type DecideAnswer = {
  /** By the question's name: the chance of yes (0 to 1), or the likeliest choice and each one's. */
  answers: Record<
    string,
    { yes: number } | { choice: string; probabilities: Record<string, number> }
  >
  usage: { inputTokens: number; outputTokens: number; cost: number }
}

/** The handle a portable plugin's server part is given. Every power it has arrives through it. */
export type PortableApi = {
  readonly log: Record<
    "debug" | "info" | "warn" | "error",
    (message: string, fields?: Json) => void
  >
  /** Call an operation the plugin's grant covers, by name. It acts in the plugin's own thread. */
  call(op: string | { name: string }, input?: Json): Promise<Json>
  /** Reach a host the workspace approved. A sandboxed plugin has no other way out. */
  fetch(request: FetchRequest): Promise<FetchResponse>
  /**
   * Ask a model, if the manifest grants `models`, beside a thread or the workspace. `list` says
   * which models it may name. The host makes the request, refuses a sixth `complete` (or a
   * twenty-first `decide`) in the same call, and any when the workspace is over budget.
   */
  readonly models: {
    list(): Promise<PluginModels>
    complete(request: ModelRequest): Promise<ModelAnswer>
    decide(request: DecideRequest): Promise<DecideAnswer>
  }
  readonly agent: {
    extend(extension: {
      tools?: Tool<never>[]
      sections?: Section[]
      hooks?: { handlers: ToolHooks & RequestHooks }[]
      wraps?: ToolWrap[]
    }): void
  }
  /** Answer what the plugin's own framed UI asks, by name. */
  readonly ui: {
    handle(name: string, handler: (payload: Json) => MaybePromise<Json | void>): void
    /**
     * Beside the workspace: tell the plugin's open pages (`bb.subscribe(topic, …)` there) and
     * the app's entry for it (its badge is asked again) that something changed. At most 4 KB.
     */
    publish(topic: string, data?: Json): Promise<void>
  }
  /** Where this instance runs: beside a thread, or beside the workspace with no thread. */
  readonly realm: "thread" | "workspace"
  /** An operation of the plugin's own that its manifest states (`contributes.operations`). */
  implement(
    name: string,
    handler: (input: Json, context: { caller: GuestCaller }) => MaybePromise<Json | void>,
  ): void
  /** Hear an event the manifest names (`contributes.events`), in the workspace realm. */
  on(event: string, handler: (payload: Json) => MaybePromise<void>): unknown
  /** Answer requests from outside to a route the manifest states (`contributes.routes`). */
  readonly routes: {
    handle(
      name: string,
      handler: (request: RouteRequest) => MaybePromise<RouteResponse | void>,
    ): void
  }
  /** The workspace, for the instance that runs beside it; null beside a thread. */
  readonly workspace: {
    readonly id: string
    /** A document of the plugin's own, kept with the workspace. */
    doc<T>(def: DocDef<T>): { get(): Promise<T>; update<R>(change: (value: T) => R): Promise<R> }
    tx<R>(work: (view: TxView) => MaybePromise<R>): Promise<R>
  } | null
  /** The thread this invocation is for; null in the workspace realm. */
  readonly thread: {
    readonly id: string
    readonly workspaceId: string
    /** A document of the plugin's own, kept with the thread. */
    doc<T>(def: DocDef<T>): { get(): Promise<T>; update<R>(change: (value: T) => R): Promise<R> }
    /** Write a row into the thread and, with a note, give the agent a turn. Once per key. */
    report(input: { kind: string; data: Json; note?: string; key: string }): Promise<void>
    /**
     * Read and change several documents as one: all of it is applied, or none. `work` may be
     * run more than once (when a document it read was changed meanwhile), so it must only
     * read and write through `view`.
     */
    tx<R>(work: (view: TxView) => MaybePromise<R>): Promise<R>
  } | null
}

/** What a transaction sees: documents read as they stand, and writes kept until the end. */
export type TxView = {
  doc<T>(def: DocDef<T>): {
    get(): Promise<T>
    set(value: T): void
    update<R>(change: (value: T) => R): Promise<R>
  }
  /** A row written only if the transaction is applied. */
  report(input: { kind: string; data: Json; note?: string; key: string }): void
}

export type PortableServer = (bb: PortableApi) => MaybePromise<void>

/** Types a portable plugin's server part. */
export const definePortable = (server: PortableServer): PortableServer => server
/** Types a tool. Its arguments were checked against the schema the manifest states. */
export const defineTool = <Args = Record<string, Json>>(tool: Tool<Args>): Tool<Args> => tool
export const section = (key: string, render: Section["render"]): Section => ({ key, render })
export const toolHooks = (handlers: ToolHooks): { handlers: ToolHooks } => ({ handlers })
export const doc = <T>(kind: string, initial: () => T): DocDef<T> => ({ kind, initial })
export const text = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: String(value) }],
})
