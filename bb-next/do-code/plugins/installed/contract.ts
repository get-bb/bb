import { contract, event, type Manifest, op, service, Type } from "@do-code/plugin"
import type { Isolate, RouteRequest } from "@do-code/isolate"
import { PAGE_CONTENT_POLICY } from "../pages/contract.ts"

/**
 * The policy a plugin's page is served under: the one an agent's page has, with the hosts its
 * manifest names for images and media added to those two lines and nowhere else.
 */
export function pluginPagePolicy(media: readonly string[]): string {
  const hosts = media.map((host) => ` https://${host}`).join("")
  if (hosts === "") return PAGE_CONTENT_POLICY
  return PAGE_CONTENT_POLICY.split("; ")
    .map((line) => (/^(img|media)-src /.test(line) ? `${line}${hosts}` : line))
    .join("; ")
}

/** A plugin a workspace installed: its manifest, and the hash that is its identity. */
export type Installed = {
  id: string
  manifest: Manifest
  /** The hash of the manifest and the code together. */
  hash: string
  installedBy: string
  installedAt: number
  /** Whether it has a server part. One without is only what its manifest says. */
  hasCode: boolean
  /** The pages of its own that the app shows in a frame, by file name. */
  frames: string[]
  /** The skills it brought to the workspace, by name. */
  skills: string[]
  /** For one installed from the deployment's catalog: the hash of the bundle it came as. */
  bundle?: string
}

/** A plugin as it is handed in: its manifest and everything that comes with it. */
export type Bundle = {
  manifest: Manifest
  code?: string
  frames?: Record<string, string>
  skills?: Record<string, Record<string, string>>
}

/** One plugin a deployment's catalog offers. */
export type CatalogEntry = {
  id: string
  name: string
  description: string | null
  version: string | null
  publisher: string | null
  /** Whether whoever keeps the catalog says they have read it. */
  reviewed: boolean
  /** Whether the entry carries a signature of the key this deployment was given. */
  signed: boolean
  /** The hash its bundle must have: what was listed is what gets installed. */
  hash: string
  /** Whether this workspace has it, and whether what it has is what the catalog lists now. */
  installed: boolean
  current: boolean
}

const InstalledShape = Type.Unsafe<Installed>(Type.Any())

/**
 * What a deployment provides to run an installed plugin's code. `isolated` is the provider's
 * own statement that the code it is given runs outside the server's process, with no network,
 * no file system and nothing of the host but the capability handle. One that does not state it
 * is taken not to: a provider nobody vouched for, or one another plugin wrapped, is treated as
 * running code in the server itself. State it with `isolatedProvider`, read it with
 * `runsIsolated`.
 */
export type IsolateProvider = ((options: { id: string; code: string }) => Isolate) & {
  readonly isolated?: true
}

/** Mark a provider as one that really holds a plugin's code apart from the server. */
export const isolatedProvider = (
  provider: (options: { id: string; code: string }) => Isolate,
): IsolateProvider => Object.assign(provider, { isolated: true as const })

/** Whether the deployment's provider says a plugin's code runs apart from the server. None does not. */
export const runsIsolated = (provider: IsolateProvider | null): boolean =>
  provider !== null && provider.isolated === true

export const installed = contract("installed", {
  list: op({
    scope: "workspace",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()) }),
    output: Type.Object({ plugins: Type.Array(InstalledShape) }),
    description: "The plugins this workspace installed",
    doors: {
      http: { method: "GET", path: "/installed" },
      cli: { path: "plugin list", summary: "List the plugins a workspace installed" },
    },
  }),
  install: op({
    scope: "workspace",
    kind: "write",
    // Code that runs for every thread of the workspace is its admins' to install.
    allow: "admin",
    person: true,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      /** The id in the address. The manifest's own id is the one that counts. */
      pluginId: Type.Optional(Type.String()),
      /** The plugin's static manifest: what it is and everything it may do. */
      manifest: Type.Unsafe<Manifest>(Type.Any()),
      /**
       * Its server part, as one JavaScript module whose default export takes `bb`. Left out
       * for a plugin that is only what its manifest says: words for the agent, skills, themes.
       */
      code: Type.Optional(Type.String({ maxLength: 1024 * 1024 })),
      /** The pages its manifest names as frames: each one HTML file, complete in itself. */
      frames: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 512 * 1024 }))),
      /** Skills it brings to the workspace: for each name, its files (`SKILL.md` and others). */
      skills: Type.Optional(Type.Record(Type.String(), Type.Record(Type.String(), Type.String()))),
    }),
    output: Type.Object({
      plugin: InstalledShape,
      /** What this version asks for that the one it replaces did not. */
      widened: Type.Array(Type.String()),
    }),
    description:
      "Install a plugin, or replace the installed one of the same id. It runs sandboxed: it can do only what its manifest states.",
    doors: { http: { method: "PUT", path: "/installed/:pluginId" } },
  }),
  /**
   * Install a plugin in someone's name, for a plugin that has already settled whose it is to
   * install: `extensions`, which takes a person's click or installs what asks for nothing
   * sensitive. Never callable from outside.
   */
  installAs: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      /** The person it is installed by, as the list then says. */
      by: Type.String(),
      bundle: Type.Unsafe<Bundle>(Type.Any()),
    }),
    output: Type.Object({ plugin: InstalledShape, widened: Type.Array(Type.String()) }),
  }),
  uninstall: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), pluginId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    doors: { http: { method: "DELETE", path: "/installed/:pluginId" } },
  }),
  /** A plugin's code, for the thread that is about to run it. */
  code: op({
    scope: "workspace",
    internal: true,
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), pluginId: Type.String() }),
    output: Type.Object({ code: Type.Union([Type.String(), Type.Null()]) }),
  }),
  /**
   * What the deployment's catalog offers: a list its operator chose (`DOCODE_PLUGIN_CATALOG`),
   * kept by someone they trust to have read what is on it. With `DOCODE_PLUGIN_CATALOG_KEY`, only
   * the entries that key signed.
   */
  catalog: op({
    scope: "workspace",
    audit: false,
    input: Type.Object({ workspaceId: Type.Optional(Type.String()) }),
    output: Type.Object({
      /** Null where the deployment has no catalog. */
      name: Type.Union([Type.String(), Type.Null()]),
      plugins: Type.Array(Type.Unsafe<CatalogEntry>(Type.Any())),
    }),
    description: "The plugins this deployment's catalog offers",
    doors: {
      http: { method: "GET", path: "/installed/catalog/list" },
      cli: { path: "plugin catalog", summary: "List the plugins the catalog offers" },
    },
  }),
  /** Install a plugin from the catalog, or bring an installed one up to what is listed. */
  installListed: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    person: true,
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), pluginId: Type.String() }),
    output: Type.Object({ plugin: InstalledShape, widened: Type.Array(Type.String()) }),
    description: "Install a plugin from the deployment's catalog",
    doors: {
      http: { method: "POST", path: "/installed/catalog/:pluginId" },
      cli: {
        path: "plugin add",
        summary: "Install a plugin from the catalog",
        positionals: ["pluginId"],
      },
    },
  }),
  /**
   * Give a plugin one of the secrets its manifest states, or take it away (an empty value).
   * It is kept with the workspace and sent only to the host the manifest gives for it; the
   * plugin's code names it and is never shown it, and nothing returns it.
   */
  setSecret: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    person: true,
    secret: ["value"],
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      value: Type.String({ maxLength: 8000 }),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Give an installed plugin a secret its manifest asks for",
    doors: { http: { method: "PUT", path: "/installed/:pluginId/secrets/:name" } },
  }),
  /** Which of a plugin's secrets have been given. Never their values. */
  secrets: op({
    scope: "workspace",
    audit: false,
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), pluginId: Type.String() }),
    output: Type.Object({
      secrets: Type.Array(
        Type.Object({ name: Type.String(), host: Type.String(), given: Type.Boolean() }),
      ),
    }),
    doors: { http: { method: "GET", path: "/installed/:pluginId/secrets" } },
  }),
  /** A secret's value, for the realm that is about to send it. Never callable from outside. */
  secretValue: op({
    scope: "workspace",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      name: Type.String(),
    }),
    output: Type.Object({ value: Type.Union([Type.String(), Type.Null()]) }),
  }),
  /** One of a plugin's pages, for the app to show in a frame that can reach nothing. */
  frame: op({
    scope: "workspace",
    audit: false,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      file: Type.String({ maxLength: 200 }),
    }),
    output: Type.Object({
      html: Type.String(),
      /** The hosts the manifest lets the page take images and media from. */
      media: Type.Array(Type.String()),
      /** What to serve or frame the page under: `pluginPagePolicy` of `media`. */
      contentSecurityPolicy: Type.String(),
    }),
    doors: { http: { method: "GET", path: "/installed/:pluginId/frame" } },
  }),
  /**
   * What a plugin's page asks of the plugin's server part, for the person looking at it. The
   * page has no network of its own: this is the only way anything reaches it.
   */
  request: op({
    scope: "thread",
    audit: false,
    person: true,
    // What the plugin's server part then does in the thread is not known here, so asking it is
    // for whoever may write in the thread, though the asking itself changes nothing.
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      payload: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
    doors: { http: { method: "POST", path: "/installed/:pluginId/request/:threadId" } },
  }),
  /**
   * Call one of a plugin's own operations: the ones its manifest states and its code answers
   * with `bb.implement`. Whatever the manifest calls it, a call through here is recorded as a
   * write, with the plugin and the name in the record. A thread-scoped one names its thread.
   */
  call: op({
    scope: "workspace",
    kind: "write",
    person: true,
    // What is handed to a plugin may be a secret of its own (a token it is being configured
    // with): the record says which plugin and which operation, and not what it was given.
    secret: ["input"],
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      threadId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      input: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
    description: "Call an operation of an installed plugin",
    doors: {
      http: { method: "POST", path: "/installed/:pluginId/ops/:name" },
      cli: {
        path: "plugin call",
        summary: "Call an operation of an installed plugin",
        positionals: ["pluginId", "name"],
      },
    },
  }),
  /**
   * The same for operations the manifest states as `kind: "read"`, and only those: a read is
   * not audited, and an API token that may only read can call it. An op has one kind, so the
   * two kinds are two ops; a write asked for here is refused before any of its code runs.
   */
  query: op({
    scope: "workspace",
    audit: false,
    person: true,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      threadId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      input: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
    description: "Call a read operation of an installed plugin",
    doors: {
      http: { method: "POST", path: "/installed/:pluginId/queries/:name" },
      cli: {
        path: "plugin query",
        summary: "Call a read operation of an installed plugin",
        positionals: ["pluginId", "name"],
      },
    },
  }),
  /** A thread-scoped operation of a plugin, run where the plugin is loaded beside that thread. */
  operate: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      read: Type.Boolean(),
      input: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
  }),
  /**
   * An event about a thread in another workspace, for the plugins of its starter's own
   * workspace that hear that person's threads (`{ name, of: "mine" }`). Told by the workspace
   * the thread is in; nothing else may call it.
   */
  relay: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId: Type.String(),
      events: Type.Array(Type.String({ maxLength: 60 }), { maxItems: 8 }),
      threadId: Type.String(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /**
   * From beside a thread an installed plugin started out of sight: one of the plugin's own
   * operations beside its workspace, called as that thread. Only the host calls it.
   */
  own: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      threadId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      input: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
  }),
  /** In the gateway: carry `relay` to the own workspace of the person who started the thread. */
  forward: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      userId: Type.String(),
      events: Type.Array(Type.String({ maxLength: 60 }), { maxItems: 8 }),
      threadId: Type.String(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /**
   * What a plugin's page asks of its server part where no thread is concerned: a settings
   * page. Answered by the `bb.ui.handle` handlers of the instance beside the workspace.
   */
  ask: op({
    scope: "workspace",
    audit: false,
    person: true,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      payload: Type.Optional(Type.Unknown()),
    }),
    output: Type.Object({ result: Type.Unknown() }),
    doors: { http: { method: "POST", path: "/installed/:pluginId/ask" } },
  }),
  /**
   * A request from outside to one of a plugin's routes. Nobody is signed in: the server's
   * public address `/api/v1/hooks/<workspace>/<plugin>/<name>` calls this and nothing else can.
   * The answer is a status and a body for the server to send, never a failure with detail.
   */
  inbound: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId: Type.String(),
      pluginId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      request: Type.Unsafe<RouteRequest>(Type.Any()),
    }),
    output: Type.Object({
      status: Type.Number(),
      headers: Type.Record(Type.String(), Type.String()),
      body: Type.String(),
    }),
  }),
  /**
   * Time the sandbox from where it is really used: inside a thread's actor. It runs a plugin
   * that does nothing, so what is measured is the boundary and not the plugin. For an admin
   * to ask; it installs nothing and leaves nothing behind.
   */
  measure: op({
    scope: "thread",
    audit: false,
    allow: "admin",
    person: true,
    input: Type.Object({
      threadId: Type.String(),
      /** Warm calls made one after another. */
      calls: Type.Optional(Type.Number({ minimum: 1, maximum: 1000 })),
      /** Isolates started from nothing, one call each. */
      fresh: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
      /** Calls made at once on one warm isolate. */
      concurrent: Type.Optional(Type.Number({ minimum: 1, maximum: 500 })),
    }),
    output: Type.Object({
      /** Milliseconds for the first call of each new isolate. */
      cold: Type.Array(Type.Number()),
      warm: Type.Object({ calls: Type.Number(), totalMs: Type.Number(), meanMs: Type.Number() }),
      /** The same with one capability call back into the host per call. */
      warmWithCall: Type.Object({
        calls: Type.Number(),
        totalMs: Type.Number(),
        meanMs: Type.Number(),
      }),
      atOnce: Type.Object({ calls: Type.Number(), totalMs: Type.Number() }),
    }),
    description: "Time calls into the plugin sandbox from inside a thread",
    doors: { http: { method: "POST", path: "/installed/measure/:threadId" } },
  }),
  /**
   * Where an installed plugin's code runs. A deployment provides one: an isolate per plugin per
   * workspace where it has them, or a stand-in where its operator trusts what is installed.
   */
  isolate: service<IsolateProvider>({
    description: "Runs an installed plugin's code apart from the host",
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
  /**
   * A plugin beside the workspace said something changed (`bb.ui.publish`). Told to the open
   * tabs of the workspace's people: the app asks the plugin's badge again and hands it to the
   * plugin's open pages.
   */
  published: event(
    Type.Object({ workspaceId: Type.String(), pluginId: Type.String(), topic: Type.String(), data: Type.Unknown() }),
  ),
})
