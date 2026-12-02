/**
 * What crosses the boundary between the host and a sandboxed plugin. Everything is plain data:
 * types are erased at the boundary and a hostile peer can send anything, so the host checks
 * every argument it is handed and the guest is given nothing but this.
 */

/** JSON as it crosses the boundary. */
export type Wire = null | boolean | number | string | Wire[] | { [key: string]: Wire }

/** Who a call is for, as far as a sandboxed plugin is told. */
export type GuestCaller = {
  user: string | null
  door: string
  thread: string | null
  workspace: string | null
  /**
   * Beside the workspace: the thread the plugin itself started out of sight that this call came
   * from, when its code there called one of the plugin's own operations.
   */
  from?: string
}

/** One thing the host asks the plugin to do. A plugin keeps nothing between two of these. */
export type Invocation =
  /** Say what the code registers, for writing the manifest and for seeing drift from it. */
  | { kind: "describe" }
  | { kind: "tool"; name: string; args: Wire; caller: GuestCaller }
  | { kind: "section"; key: string; caller: GuestCaller }
  | { kind: "hook"; on: string; payload: Wire; caller: GuestCaller }
  /** A call of somebody else's tool that the plugin's wrap stands around: see `next`. */
  | { kind: "wrap"; tool: string; call: { name: string; arguments: Wire }; caller: GuestCaller }
  | { kind: "event"; name: string; payload: Wire; caller: GuestCaller }
  /** Something the plugin's own framed UI asked of it, which is answered. */
  | { kind: "request"; name: string; payload: Wire; caller: GuestCaller }
  /** An operation of the plugin's own, which its manifest states, called through the kernel. */
  | { kind: "operation"; name: string; input: Wire; caller: GuestCaller }
  /** A request from outside to one of the routes its manifest states. Nobody is signed in. */
  | { kind: "route"; name: string; request: RouteRequest; caller: GuestCaller }

/** A request from outside as a plugin's route is handed it. */
export type RouteRequest = {
  method: string
  path: string
  query: Record<string, string>
  /** Lower-cased names. What was meant for this server (cookies, authorization) is left out. */
  headers: Record<string, string>
  /** The body as it was sent, so that a signature over it can be checked. */
  body: string
  encoding: "text" | "base64"
}

/** What a plugin's route answers. The host keeps only headers that are safe to pass on. */
export type RouteResponse = {
  status?: number
  headers?: Record<string, string>
  body?: string
}

/** What the code of a plugin registers when it is run. */
export type Described = {
  tools: string[]
  sections: string[]
  hooks: string[]
  /** The tools it wraps. */
  wraps: string[]
  events: string[]
  operations: string[]
  routes: string[]
  requests: string[]
}

export type FetchRequest = {
  url: string
  method?: string
  headers?: Record<string, string>
  /** Text, or bytes as base64 with `encoding: "base64"`. */
  body?: string
  encoding?: "text" | "base64"
  /**
   * The name of a secret of the workspace's to send along, as the manifest says it is sent.
   * The plugin names it and never sees it: the host adds it, and only to the one host the
   * manifest gives for it.
   */
  secret?: string
}

export type FetchResponse = {
  status: number
  headers: Record<string, string>
  body: string
  encoding: "text" | "base64"
}

/**
 * A deployment default, for a plugin that names no model: `decide` (a decision model), `small`
 * (cheap writing) or `large` (the deployment's own model). Kept so older plugins work.
 */
export type ModelTier = "decide" | "small" | "large"

/** A model a plugin may ask, as `listModels` gives it. */
export type PluginModel = {
  /** `provider/model`: what `model` names in a request. */
  id: string
  name: string
  /** The provider's name, for people. */
  provider: string
  /** `decision`: answers `decide` only (a classifier). `chat`: answers both, and runs agents. */
  kind: "decision" | "chat"
  /** US dollars per million tokens, where the provider says. */
  inputCost?: number
  outputCost?: number
  /** Whose sign-in pays: the person's own, the workspace's, or the deployment's key. */
  source: "personal" | "workspace" | "deployment"
}

/** The models a plugin may ask in its workspace, and what is asked where it names none. */
export type PluginModels = {
  models: PluginModel[]
  /** The deployment's defaults: null where it has none (no OpenRouter key). */
  defaults: { decide: string | null; chat: string | null }
}

/** What a plugin asks a model: see `HostCapabilities.complete`. The host checks all of it. */
export type ModelRequest = {
  /** `provider/model`, one of `listModels`. Left out: the deployment's default. */
  model?: string
  /** Which default, where `model` is left out: `small` when this is left out too. */
  tier?: ModelTier
  messages: { role: "user" | "assistant"; content: string }[]
  /** What the model is told before the messages. */
  system?: string
  /** The most the model may write. The host never allows more than its own cap. */
  maxTokens?: number
  /** A JSON schema the answer must match: the answer's `json` is it, parsed. */
  schema?: Record<string, Wire>
  /** Beside the workspace: the thread of its own workspace the spend is shown under in /usage. */
  for?: { threadId: string }
}

/** What the model answered, and what asking cost: tokens in, tokens out, and US dollars. */
export type ModelAnswer = {
  text: string
  /** With `schema`: the answer, parsed. Left out when it could not be read as JSON. */
  json?: Wire
  usage: { inputTokens: number; outputTokens: number; cost: number }
}

/** One question of a decision: a yes or no, or one of a few choices. */
export type DecideQuestion =
  | { type: "yes-no"; instructions: string }
  | { type: "choice"; instructions: string; choices: string[] }

/** What a plugin asks a decision model: see `HostCapabilities.decide`. */
export type DecideRequest = {
  /** `provider/model`, one of `listModels`. Left out: the deployment's default. */
  model?: string
  /** Which default, where `model` is left out: `decide` when this is left out too. */
  tier?: ModelTier
  /** What the questions are about. */
  input: string
  /** 1 to 20 questions, by a name of the plugin's. */
  questions: Record<string, DecideQuestion>
  for?: { threadId: string }
}

/** How likely each answer is: `yes` from 0 to 1, or the likeliest choice and each one's chance. */
export type DecideAnswer = {
  answers: Record<
    string,
    { yes: number } | { choice: string; probabilities: Record<string, number> }
  >
  usage: { inputTokens: number; outputTokens: number; cost: number }
}

/** What a plugin wants done at once: see `HostCapabilities.commit`. */
export type CommitPlan = {
  /** The revision each document was read at, by kind. */
  reads: Record<string, number>
  /** The new value of each document written, by kind. */
  writes: Record<string, Wire>
  /** Rows to write once the documents are changed. Each happens once per key. */
  reports?: { kind: string; data: Wire; note?: string; key: string }[]
}

/**
 * The capability handle: every power a sandboxed plugin has. On Cloudflare it is an RPC stub
 * that dies when the invocation ends, so a plugin cannot keep one for later.
 */
export interface HostCapabilities {
  /** Call an operation, if the plugin's grant covers it. */
  call(op: string, input: Wire): Promise<Wire>
  /** A document of the plugin's own, kept with the thread or the workspace it runs in. */
  docGet(kind: string): Promise<{ value: Wire; rev: number }>
  /** Replace it, if it has not changed since `rev`. Resolves false when it has. */
  docSet(kind: string, value: Wire, rev: number): Promise<boolean>
  /**
   * Several documents changed together or not at all. It is applied only if every document
   * named in `reads` is still at the revision given: the plugin read them, decided, and this is
   * what it decided. Resolves false when one has moved on, and nothing is changed.
   */
  commit(plan: CommitPlan): Promise<boolean>
  /** Write a row of the plugin's own kind into the thread, and give the agent a turn with `note`. */
  report(input: { kind: string; data: Wire; note?: string; key: string }): Promise<void>
  /** Reach a host the workspace approved. The plugin has no other way out. */
  fetch(request: FetchRequest): Promise<FetchResponse>
  /**
   * Run the tool a wrap stands around, with these arguments or, given null, the ones the call
   * came with, and resolve with its result. Only while that wrap's invocation runs, and once.
   */
  next(args: Wire): Promise<Wire>
  /**
   * The models the plugin may ask in its workspace, if it was granted `models`: the sign-ins
   * of whoever its requests are made for, and the deployment's key.
   */
  listModels(): Promise<PluginModels>
  /**
   * Ask a model for one answer, if the plugin was granted `models`. The host makes
   * the request with the plugin's workspace's sign-in or the deployment's key, and counts what
   * it cost as the workspace's spend.
   */
  complete(request: ModelRequest): Promise<ModelAnswer>
  /**
   * Tell the plugin's pages that are open, and the app's entry for it, that something changed
   * (`topic`), with a little JSON. Beside the workspace only.
   */
  publish(topic: string, data: Wire): Promise<void>
  /** Ask a decision model (or a chat model standing in for one) the chance of each answer. */
  decide(request: DecideRequest): Promise<DecideAnswer>
  log(level: "debug" | "info" | "warn" | "error", message: string, fields?: Wire): Promise<void>
}

/** Somewhere a plugin's code runs apart from the host: an isolate, or a stand-in for one. */
export interface Isolate {
  invoke(invocation: Invocation, capabilities: HostCapabilities): Promise<Wire>
}
