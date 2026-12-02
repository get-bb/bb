import { type Static, Type } from "typebox"
import { accept } from "./schema.ts"

/**
 * A plugin's static manifest: what it is and everything it may do. Nothing is run to read it.
 * It is shown when the plugin is installed, and where the plugin is sandboxed the host refuses
 * anything the code tries that is not stated here.
 */

/** How the plugin's code may run: `portable` anywhere, `node` only where plugins are trusted. */
export const Runtime = Type.Union([Type.Literal("portable"), Type.Literal("node")])

const SecretUse = Type.Object({
  /** The host the secret is sent to, and no other. */
  host: Type.String(),
  as: Type.Union([Type.Literal("bearer"), Type.Literal("basic"), Type.Literal("header")]),
  header: Type.Optional(Type.String()),
})

const EgressHost = Type.Union([
  /** An exact host name, `*.example.com`, or `*` for any public host. */
  Type.String(),
  /** A host the workspace types into a setting; typing it is the approval. */
  Type.Object({ fromSetting: Type.String() }),
])

/**
 * The deployment's default models a plugin may fall back on where it names none: `decide`, a
 * fast yes/no or choice; `small`, cheap writing; `large`, a strong model. A plugin granted any of
 * them may also name a model of its own (`bb.models.list()`).
 */
export const MODEL_TIERS = ["decide", "small", "large"] as const
export type ModelTier = (typeof MODEL_TIERS)[number]
export const ModelTierShape = Type.Union([
  Type.Literal("decide"),
  Type.Literal("small"),
  Type.Literal("large"),
])

export const Permissions = Type.Object({
  /** What it adds to the agent: `tools`, `sections`, `wraps`, `tasks`, or `hooks:<name>`. */
  agent: Type.Optional(Type.Array(Type.String())),
  /** Whether it sees, or may replace, the messages sent to the model. */
  context: Type.Optional(
    Type.Union([Type.Literal("none"), Type.Literal("read"), Type.Literal("rewrite")]),
  ),
  threads: Type.Optional(
    Type.Union([
      Type.Literal("none"),
      Type.Literal("titles"),
      Type.Literal("read"),
      Type.Literal("write"),
    ]),
  ),
  /** Files, or files and commands, on the machines a thread may use. The largest grant there is. */
  computer: Type.Optional(
    Type.Union([Type.Literal("none"), Type.Literal("fs"), Type.Literal("exec")]),
  ),
  /**
   * Whether it may spend the workspace's model budget: `true` on every tier, or the tiers it
   * may ask (`["decide", "small"]`).
   */
  models: Type.Optional(Type.Union([Type.Boolean(), Type.Array(ModelTierShape)])),
  egress: Type.Optional(Type.Array(EgressHost)),
  secrets: Type.Optional(Type.Record(Type.String(), SecretUse)),
  /** How much it may store, for example `10MB`. */
  storage: Type.Optional(Type.String()),
})

const ToolContribution = Type.Object({
  name: Type.String(),
  description: Type.String(),
  /** JSON Schema of the arguments. */
  parameters: Type.Optional(Type.Unknown()),
  /**
   * `hidden`: offered only in the threads the plugin itself started out of sight
   * (`threads.create` with `hidden`), as the agent it set to work there. Absent: every thread.
   */
  in: Type.Optional(Type.Literal("hidden")),
})

const HookContribution = Type.Object({
  on: Type.String(),
  /** For a tool hook, the tools it wants to hear about. Absent: all of them. */
  tools: Type.Optional(Type.Array(Type.String())),
  /** What happens when it fails or overruns: let the call through, or refuse it. */
  onFailure: Type.Optional(Type.Union([Type.Literal("skip"), Type.Literal("block")])),
})

/** A tool of somebody else's that the plugin's code stands around: it needs `agent: ["wraps"]`. */
const WrapContribution = Type.Object({
  tool: Type.String(),
  /** When the wrap fails or overruns: run the tool as if it were not wrapped, or fail the call. */
  onFailure: Type.Optional(Type.Union([Type.Literal("skip"), Type.Literal("block")])),
})

const ThreadKindName = Type.Union([
  Type.Literal("chat"),
  Type.Literal("sub"),
  Type.Literal("schedule"),
  Type.Literal("plugin"),
])
const ThreadStatusName = Type.Union([
  Type.Literal("idle"),
  Type.Literal("working"),
  Type.Literal("waiting"),
  Type.Literal("error"),
])
const oneOrSome = <T extends import("typebox").TSchema>(one: T) =>
  Type.Union([one, Type.Array(one, { minItems: 1, maxItems: 8 })])

/**
 * When an item is shown. Each field that is given must match the thread, and a list matches
 * any of its values. It is compared, never run: there is no expression in it, so the app can
 * decide without running anything of the plugin's.
 */
export const When = Type.Object(
  {
    threadKind: Type.Optional(oneOrSome(ThreadKindName)),
    status: Type.Optional(oneOrSome(ThreadStatusName)),
    private: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

/** Text with `{{field}}` places, each filled from the row's data by a plain path like `a.b`. */
const Filled = (maxLength: number) => Type.String({ maxLength })

/** What a row is made of. The vocabulary is fixed and small; none of it is HTML. */
export const RowTemplate = Type.Object(
  {
    title: Type.Optional(Filled(300)),
    fields: Type.Optional(
      Type.Array(Type.Object({ label: Filled(80), value: Filled(500) }), { maxItems: 12 }),
    ),
    markdown: Type.Optional(Filled(4000)),
    code: Type.Optional(
      Type.Object({ text: Filled(4000), language: Type.Optional(Type.String({ maxLength: 40 })) }),
    ),
    diff: Type.Optional(Type.Object({ patch: Filled(4000) })),
    /**
     * How the row stands: a place that fills to `pending`, `done` or `error`, drawn the way a
     * tool's status is. Anything else it fills to leaves the row's own status as it was.
     */
    status: Type.Optional(Filled(100)),
    /** Buttons under the row. Each sends a request to the plugin's server part. */
    actions: Type.Optional(
      Type.Array(
        Type.Object({
          label: Type.String({ minLength: 1, maxLength: 40 }),
          run: Type.String({ minLength: 1, maxLength: 100 }),
        }),
        { maxItems: 4 },
      ),
    ),
  },
  { additionalProperties: false },
)

/** The events a plugin can hear. */
export const EVENT_NAMES = [
  "threads.created",
  "threads.idle",
  "threads.turn",
  "resources.changed",
] as const
export type EventName = (typeof EVENT_NAMES)[number]
const EventName = Type.Union(EVENT_NAMES.map((name) => Type.Literal(name)))

export const Contributes = Type.Object({
  /** The tools it adds, or `dynamic` for a plugin that decides them at run time. */
  tools: Type.Optional(Type.Union([Type.Literal("dynamic"), Type.Array(ToolContribution)])),
  hooks: Type.Optional(Type.Array(HookContribution)),
  wraps: Type.Optional(Type.Array(WrapContribution)),
  /**
   * Prompt sections. One with `text` is static: the host shows that text and runs no code for
   * it, so a plugin that only has words for the agent needs no code at all.
   */
  sections: Type.Optional(
    Type.Array(
      Type.Object({ key: Type.String(), text: Type.Optional(Type.String({ maxLength: 8000 })) }),
    ),
  ),
  resources: Type.Optional(
    Type.Array(Type.Object({ kind: Type.String(), template: Type.Optional(Type.Unknown()) })),
  ),
  /**
   * Operations of the plugin's own, which its code answers with `bb.implement(name, handler)`.
   * A bare name stands for `{ name }`: a write, beside the workspace.
   */
  operations: Type.Optional(
    Type.Array(
      Type.Union([
        Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9._-]{0,60}$" }),
        Type.Object({
          name: Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9._-]{0,60}$" }),
          /** Whether it changes anything. Left out, it is taken to: a `write` is audited. */
          kind: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")])),
          /** Where it runs: beside a thread the caller names, or beside the workspace. */
          scope: Type.Optional(Type.Union([Type.Literal("thread"), Type.Literal("workspace")])),
          description: Type.Optional(Type.String({ maxLength: 500 })),
        }),
      ]),
      { maxItems: 50 },
    ),
  ),
  /**
   * Addresses anyone outside may call with no session: `/api/v1/hooks/<workspace>/<plugin>/<name>`.
   * Only these exist, and only with the methods stated (POST where none is).
   */
  routes: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,60}$" }),
        methods: Type.Optional(
          Type.Array(
            Type.Union([
              Type.Literal("GET"),
              Type.Literal("POST"),
              Type.Literal("PUT"),
              Type.Literal("PATCH"),
              Type.Literal("DELETE"),
            ]),
          ),
        ),
      }),
      { maxItems: 20 },
    ),
  ),
  /**
   * Events the plugin wants to hear, from the ones the host offers. A bare name is of the
   * workspace the plugin is installed in. `{ name, of: "mine" }` in a person's own workspace is
   * of every thread that person started, in whatever workspace.
   */
  events: Type.Optional(
    Type.Array(
      Type.Union([
        EventName,
        Type.Object(
          {
            name: EventName,
            of: Type.Optional(Type.Union([Type.Literal("workspace"), Type.Literal("mine")])),
          },
          { additionalProperties: false },
        ),
      ]),
      { maxItems: 20 },
    ),
  ),
  /**
   * Looks a person can choose. A theme is a set of colour tokens and nothing else: each value
   * must be one colour, so a theme cannot carry CSS of its own.
   */
  themes: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }),
        label: Type.Optional(Type.String({ maxLength: 60 })),
        /** Whether it is drawn over the dark look or the light one. */
        base: Type.Optional(Type.Union([Type.Literal("light"), Type.Literal("dark")])),
        tokens: Type.Record(Type.String(), Type.String()),
      }),
      { maxItems: 12 },
    ),
  ),
  /**
   * What it adds to the app. A region (`sidePanel.tab`, `settings.page`, `home`) names a
   * `frame`, a page of its own shown where it can reach nothing. Everything else
   * (`thread.action`, `composer.menu`, `message.action`, `command`, `banner`) is data the app
   * draws itself: a label, an icon, when to show it, and the request to its server part that
   * choosing it sends. A `nav.item` is drawn by the app and either opens a page or sends a
   * request, so it names one of the two.
   */
  ui: Type.Optional(
    Type.Array(
      Type.Object({
        slot: Type.String(),
        id: Type.String(),
        label: Type.Optional(Type.String({ maxLength: 60 })),
        frame: Type.Optional(Type.String()),
        /** A name from the app's icon set. One the app does not have is drawn as a puzzle piece. */
        icon: Type.Optional(Type.String({ maxLength: 60 })),
        /** The request to the plugin's server part that choosing the item sends. */
        run: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
        when: Type.Optional(When),
        /**
         * A `nav.item` only: one of the plugin's own operations (`operations`) of kind `read`,
         * beside the workspace, which answers `{ count: number }`. The app asks it through
         * `installed.query` and draws the count on the item.
         */
        badge: Type.Optional(Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9._-]{0,60}$" })),
      }),
      { maxItems: 40 },
    ),
  ),
  /**
   * How the app draws the rows the plugin puts in a thread, by the row's kind. A template is
   * data: the app fills its `{{field}}` places from the row's data, as text.
   */
  rows: Type.Optional(
    Type.Array(
      Type.Object({
        kind: Type.String({ pattern: "^[a-z][a-zA-Z0-9-]*$" }),
        template: RowTemplate,
      }),
      { maxItems: 20 },
    ),
  ),
})

export const Manifest = Type.Object({
  id: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  version: Type.Optional(Type.String()),
  icon: Type.Optional(Type.String()),
  runtime: Type.Optional(Runtime),
  parts: Type.Optional(
    Type.Object({
      server: Type.Optional(Type.String()),
      app: Type.Optional(Type.String()),
      /** Files, scripts and skills copied onto a workspace's machines. */
      computer: Type.Optional(Type.String()),
    }),
  ),
  /** Plugin ids that must be running first. */
  requires: Type.Optional(Type.Array(Type.String())),
  /** Directories holding one folder per skill with a `SKILL.md`. */
  skills: Type.Optional(Type.Array(Type.String())),
  permissions: Type.Optional(Permissions),
  contributes: Type.Optional(Contributes),
  enabledByDefault: Type.Optional(Type.Boolean()),
  /** A core plugin cannot be switched off. */
  core: Type.Optional(Type.Boolean()),
})

export type Manifest = Static<typeof Manifest>
export type Permissions = Static<typeof Permissions>
export type Contributes = Static<typeof Contributes>
export type When = Static<typeof When>

/** One event a plugin hears, and whose. */
export type EventSubscription = { name: EventName; of: "workspace" | "mine" }

/** The events a manifest states, each with whose threads it is about. */
export function statedEvents(manifest: Manifest): EventSubscription[] {
  return (manifest.contributes?.events ?? []).map((entry) =>
    typeof entry === "string" ? { name: entry, of: "workspace" } : { name: entry.name, of: entry.of ?? "workspace" },
  )
}
export type RowTemplate = Static<typeof RowTemplate>

/** One colour and nothing more: a hex colour, a named one, or one colour function. */
const COLOUR =
  /^(#[0-9a-f]{3,8}|[a-z]{3,30}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([0-9a-z.,%/ +-]{1,80}\))$/i
const TOKEN = /^[a-z][a-z0-9-]{0,40}$/

/** What is wrong with a theme's tokens, or nothing. */
export function themeProblem(tokens: Record<string, string>): string | undefined {
  const entries = Object.entries(tokens)
  if (entries.length === 0) return "it sets no colours"
  if (entries.length > 80) return "it sets more than 80 colours"
  for (const [name, value] of entries) {
    if (!TOKEN.test(name)) return `"${name}" is not a token name`
    if (!COLOUR.test(value.trim())) return `"${name}" is not one colour`
  }
  return undefined
}

/** The slots the app draws from data, and the ones that are a page of the plugin's own. */
export const DATA_SLOTS = ["thread.action", "composer.menu", "message.action", "command"] as const
export const FRAME_SLOTS = ["sidePanel.tab", "settings.page", "home"] as const

/** What is wrong with a `nav.item`'s `badge`, the operation it names, or nothing. */
function badgeProblem(
  badge: string,
  operations: NonNullable<Contributes["operations"]>,
): string | undefined {
  const stated = operations
    .map((operation) => (typeof operation === "string" ? { name: operation } : operation))
    .find((operation) => operation.name === badge)
  if (stated === undefined) {
    return `its \`badge\` names "${badge}", which is not one of its \`operations\``
  }
  // A bare name, or one with no `kind`, is a write; a badge is asked without anyone choosing it.
  if (stated.kind !== "read") {
    return `its \`badge\` names "${badge}", which is not an operation of kind \`read\``
  }
  // The rail is beside no thread: the count is asked of the plugin's copy beside the workspace.
  if (stated.scope === "thread") {
    return `its \`badge\` names "${badge}", which runs beside a thread, and the rail is beside none`
  }
  return undefined
}

/** What is wrong with one thing a plugin adds to the app, or nothing. */
function uiProblem(
  entry: NonNullable<Contributes["ui"]>[number],
  operations: NonNullable<Contributes["operations"]>,
): string | undefined {
  const data = (DATA_SLOTS as readonly string[]).includes(entry.slot)
  const frame = (FRAME_SLOTS as readonly string[]).includes(entry.slot)
  if (entry.badge !== undefined && entry.slot !== "nav.item") {
    return "only a `nav.item` can have a `badge`"
  }
  if (entry.slot === "nav.item") {
    // The app draws the entry in its rail; what choosing it does is one thing or the other.
    if (entry.label === undefined) return "it needs a `label`"
    if ((entry.frame === undefined) === (entry.run === undefined)) {
      return "it needs either a `frame`, the page to open, or a `run`, the request to send"
    }
    if (entry.badge !== undefined) return badgeProblem(entry.badge, operations)
    return undefined
  }
  if (entry.slot === "banner") {
    // A banner is a line of the manifest's own text. Its button, and so its `run`, is optional.
    if (entry.label === undefined) return "it needs a `label`, the text it shows"
    if (entry.frame !== undefined) return "it is drawn by the app and cannot have a `frame`"
    return undefined
  }
  if (data && entry.run === undefined) return "it needs a `run`, the request choosing it sends"
  if (data && entry.frame !== undefined) return "it is drawn by the app and cannot have a `frame`"
  if (data && entry.label === undefined) return "it needs a `label`"
  if (frame && entry.frame === undefined) return "it needs a `frame`, the page to show"
  if (frame && entry.run !== undefined) return "it is a page and cannot have a `run`"
  return undefined
}

export function parseManifest(value: unknown): Manifest {
  const parsed = accept<Manifest>(Manifest, value)
  if (!parsed.ok) throw new Error(`The manifest is not valid: ${parsed.message}`)
  for (const theme of parsed.value.contributes?.themes ?? []) {
    const problem = themeProblem(theme.tokens)
    if (problem !== undefined) {
      throw new Error(`The manifest is not valid: the theme "${theme.id}": ${problem}`)
    }
  }
  for (const entry of parsed.value.contributes?.ui ?? []) {
    const problem = uiProblem(entry, parsed.value.contributes?.operations ?? [])
    if (problem !== undefined) {
      throw new Error(
        `The manifest is not valid: the "${entry.slot}" item "${entry.id}": ${problem}`,
      )
    }
  }
  return parsed.value
}

const CONTEXT_RANK = { none: 0, read: 1, rewrite: 2 } as const
const THREADS_RANK = { none: 0, titles: 1, read: 2, write: 3 } as const
const COMPUTER_RANK = { none: 0, fs: 1, exec: 2 } as const

/** Whether a grant lets a plugin ask a model of one tier. */
export function grantsModelTier(granted: Permissions | undefined, tier: ModelTier): boolean {
  const models = granted?.models
  return models === true || (Array.isArray(models) && models.includes(tier))
}

/** Whether a grant lets a plugin ask any model at all: what makes it spend money. */
export function grantsModels(granted: Permissions | undefined): boolean {
  const models = granted?.models
  return models === true || (Array.isArray(models) && models.length > 0)
}

const hostText = (host: Static<typeof EgressHost>) =>
  typeof host === "string" ? host : `setting:${host.fromSetting}`

/**
 * What a newer manifest asks for that an older one did not, in words for an approval screen.
 * Empty when nothing is new, which is when an update can be applied without asking.
 */
export function widened(before: Permissions | undefined, after: Permissions | undefined): string[] {
  const old = before ?? {}
  const now = after ?? {}
  const more: string[] = []
  const rank = <K extends string>(ranks: Record<K, number>, value: K | undefined) =>
    value === undefined ? 0 : ranks[value]
  for (const ability of now.agent ?? []) {
    if (!(old.agent ?? []).includes(ability)) more.push(`agent: ${ability}`)
  }
  if (rank(CONTEXT_RANK, now.context) > rank(CONTEXT_RANK, old.context)) {
    more.push(`context: ${now.context}`)
  }
  if (rank(THREADS_RANK, now.threads) > rank(THREADS_RANK, old.threads)) {
    more.push(`threads: ${now.threads}`)
  }
  if (rank(COMPUTER_RANK, now.computer) > rank(COMPUTER_RANK, old.computer)) {
    more.push(`computer: ${now.computer}`)
  }
  const tiersOf = (models: Permissions["models"]): readonly ModelTier[] =>
    models === true ? MODEL_TIERS : Array.isArray(models) ? models : []
  const hadTiers = tiersOf(old.models)
  const newTiers = tiersOf(now.models).filter((tier) => !hadTiers.includes(tier))
  if (newTiers.length > 0) {
    more.push(now.models === true ? "models" : `models: ${newTiers.join(", ")}`)
  }
  const hosts = new Set((old.egress ?? []).map(hostText))
  for (const host of (now.egress ?? []).map(hostText)) {
    if (!hosts.has(host)) more.push(`egress: ${host}`)
  }
  for (const [name, use] of Object.entries(now.secrets ?? {})) {
    const had = old.secrets?.[name]
    if (had === undefined || had.host !== use.host) more.push(`secret: ${name} for ${use.host}`)
  }
  return more
}

/** A plugin as a deployment holds it: its manifest and the parts compiled in. */
export interface PluginDefinition {
  readonly manifest: Manifest
  /**
   * The server part. A built-in may be written against the trusted handle; the host gives every
   * part compiled into a deployment that one.
   */
  readonly server?: (bb: never) => void | Promise<void>
  /**
   * The contracts this plugin declares. Listed so that every place knows the plugin's
   * operations, including places where its server part registers nothing.
   */
  readonly contracts?: readonly Readonly<Record<string, import("./contract.ts").ContractMember>>[]
  /**
   * Where its hooks stand: a `policy` plugin's run outermost, before anyone else's, which is
   * what a guard needs. Only a built-in can be one.
   */
  readonly tier?: import("./kernel.ts").Tier
}

export function definePlugin<Api extends import("./server-api.ts").ServerApi>(definition: {
  manifest: Manifest
  server?: (bb: Api) => void | Promise<void>
  contracts?: readonly Readonly<Record<string, import("./contract.ts").ContractMember>>[]
  tier?: import("./kernel.ts").Tier
}): PluginDefinition {
  return {
    ...definition,
    manifest: parseManifest(definition.manifest),
  } as PluginDefinition
}
