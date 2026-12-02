import { AsyncLocalStorage } from "node:async_hooks"
import {
  type AgentExtension,
  type AuditRecord,
  type CallContext,
  type Caller,
  createKernel,
  type EventDef,
  type In,
  type Kernel,
  type Logger,
  type Op,
  type Out,
  type PluginDefinition,
  type PluginScope,
  type Realm,
  type Stop,
  SYSTEM_CALLER,
  type ThreadApi,
  type ThreadTool,
  type WorkspaceApi,
} from "@do-code/plugin"
import type { TrustedDatabase, TrustedServerApi } from "@do-code/plugin/trusted"
import type { ActorNamespace } from "@do-code/runtime"
import type { Extension, Harness } from "@earendil-works/pi-durable"

type MaybePromise<T> = T | Promise<T>

/** A plugin's share of an actor's one alarm. */
export type Wake = {
  plugin: string
  tick(): MaybePromise<void>
  working?(): MaybePromise<boolean>
  next?(): MaybePromise<number | null>
}

export type RealmOptions = {
  readonly realm: Realm
  readonly plugins: readonly PluginDefinition[]
  now(): number
  /** Receives what plugins log, and failures that did not fail a call. */
  log(level: keyof Logger, plugin: string, message: string, fields?: Record<string, unknown>): void
  record(entry: AuditRecord): void
  /** Whether an operation runs here for this input. */
  home(op: Op, input: unknown): boolean
  /** Carry a call to where it runs. */
  forward(op: Op, input: unknown, context: CallContext): Promise<unknown>
  changed?(name: string, userId?: string): void
  emitted?(event: EventDef, payload: unknown, userId?: string): void
  readonly thread?: ThreadApi
  readonly workspace?: WorkspaceApi
  readonly db?: TrustedDatabase
  harness?(): Promise<Harness>
  readonly env?: Readonly<Record<string, string | undefined>>
  /** The links to paired computers, for the trusted plugin that owns them. */
  readonly computers?: ActorNamespace
  /** The actor this place is, for a trusted plugin that keeps something with it. */
  readonly actor?: {
    readonly name: string
    readonly sql: import("@do-code/runtime").SqliteDatabase
    readonly blobs?: import("@do-code/runtime").BlobStore
  }
  /** Looks a person up by id, where this place can. */
  person?(userId: string): Promise<{ id: string; name: string } | undefined>
  /** Called when a plugin's agent extension is added or replaced. */
  extended?(extension: Extension): void
  /** Called when a plugin that added to the agent is unloaded while the place runs. */
  unextended?(extension: Extension): void
  /**
   * Who the agent of this thread acts for. What a plugin adds to the agent runs as this caller:
   * its tools, its hooks and its prompt sections. Without it they would run as whoever's request
   * happened to set the work going, or as nobody after a restart.
   */
  agentCaller?(): Promise<Caller>
}

/**
 * One place plugins run: the gateway, a workspace's actor or a thread's. It holds the kernel of
 * that place and a copy of every plugin's server part, each given a handle scoped to its plugin.
 */
export type RealmHost = {
  readonly realm: Realm
  readonly kernel: Kernel
  readonly plugins: readonly PluginDefinition[]
  /** The host's own scope, for what core implements. */
  readonly core: PluginScope
  /** Run `work` with `caller` as the current caller. */
  as<T>(caller: Caller, work: () => T): T
  call<O extends Op>(caller: Caller, op: O, input: In<O>, signal?: AbortSignal): Promise<Out<O>>
  /** What plugins add to an agent, one extension per plugin, in the order plugins were loaded. */
  extensions(): Extension[]
  /** Every plugin loaded here, by what kind of thing it is to the people who switch plugins. */
  sources(): ThreadTool["source"][]
  /**
   * Load one more plugin into this place while it runs, and start it: a plugin that arrived
   * after the place was loaded, such as one a repository carries. It stands where what a
   * workspace installed stands, after the built-in guards.
   */
  load(definition: PluginDefinition): Promise<void>
  /** Unload a plugin loaded with `load`, undoing everything it registered. */
  unload(pluginId: string): Promise<void>
  /** The plugins loaded with `load`, by id. */
  loaded(): string[]
  /** Whether work that nobody is waiting for is still going: a listener's, or a plugin's own. */
  busy(): boolean
  /** Resolves once the work that is going now is done. */
  settled(): Promise<void>
  readonly wakes: readonly Wake[]
  /**
   * Load every plugin's server part, then run what each asked to run once all are loaded.
   * `between` runs after the parts are loaded and before any of them is started: where a host
   * opens what the parts registered against.
   */
  start(between?: () => Promise<void>): Promise<void>
  dispose(): Promise<void>
}

/**
 * Where a realm's plugins' log lines go: a warning or an error is reported as an error is, what
 * a plugin has to say about how something went (`info`) is a line of the deployment's own log,
 * and `debug` is dropped.
 */
export function realmLog(report: (error: Error) => void): RealmOptions["log"] {
  return (level, plugin, message, fields) => {
    if (level === "debug") return
    const line = `[${plugin}] ${message} ${JSON.stringify(fields ?? {})}`
    if (level === "info") console.log(line)
    else report(new Error(line))
  }
}

export function createRealm(options: RealmOptions): RealmHost {
  const callers = new AsyncLocalStorage<Caller>()
  /** Work in flight that no call is waiting for. */
  const working = new Set<Promise<unknown>>()
  const track = (work: Promise<unknown>) => {
    working.add(work)
    void work.finally(() => working.delete(work)).catch(() => undefined)
  }
  const kernel = createKernel({
    pending: track,
    currentCaller: () => callers.getStore() ?? SYSTEM_CALLER,
    enter: (caller, work) => callers.run(caller, work),
    record: options.record,
    now: options.now,
    warn: (message, fields) => options.log("warn", "kernel", message, fields),
    home: options.home,
    forward: options.forward,
    ...(options.changed === undefined ? {} : { changed: options.changed }),
    ...(options.emitted === undefined ? {} : { emitted: options.emitted }),
  })
  const core = kernel.scope("core", "product")
  const extensions = new Map<string, Extension>()
  const wakes: Wake[] = []
  const starts: { plugin: string; start: () => MaybePromise<void | Stop> }[] = []
  const stops: { plugin: string; stop: Stop }[] = []
  const scopes: PluginScope[] = []
  const scopeOf = new Map<string, PluginScope>()
  /** Plugins that arrived while the place was running. */
  const late = new Set<string>()
  let started = false

  const begin = async (plugin: string, start: () => MaybePromise<void | Stop>) => {
    try {
      const stop = await start()
      if (typeof stop === "function") stops.push({ plugin, stop })
    } catch (error) {
      options.log("error", plugin, "A plugin could not start", {
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /** Run a function of a plugin's agent extension as the agent's own caller. */
  const acting =
    <Args extends unknown[], Result>(run: (...args: Args) => Result) =>
    async (...args: Args): Promise<Awaited<Result>> => {
      const caller = await options.agentCaller!()
      return callers.run(caller, () => run(...args)) as Awaited<Result>
    }
  const asAgent = (extension: Extension): Extension => {
    if (options.agentCaller === undefined) return extension
    const tool = <Tool extends { execute: (...args: never[]) => unknown }>(one: Tool): Tool => ({
      ...one,
      execute: acting(one.execute as (...args: unknown[]) => unknown),
    })
    return {
      ...extension,
      ...(extension.tools === undefined ? {} : { tools: extension.tools.map(tool) }),
      ...(extension.sections === undefined
        ? {}
        : {
            sections: extension.sections.map((one) => ({
              ...one,
              render: acting(one.render) as typeof one.render,
            })),
          }),
      ...(extension.hooks === undefined
        ? {}
        : {
            hooks: extension.hooks.map((registration) => ({
              ...registration,
              handlers: Object.fromEntries(
                Object.entries(registration.handlers).map(([name, handler]) => [
                  name,
                  typeof handler === "function"
                    ? acting(handler as (...args: unknown[]) => unknown)
                    : handler,
                ]),
              ),
            })),
          }),
      ...(extension.wraps === undefined
        ? {}
        : {
            wraps: extension.wraps.map((wrap) =>
              "tool" in wrap
                ? {
                    ...wrap,
                    wrap: (inner: Parameters<typeof wrap.wrap>[0]) => tool(wrap.wrap(inner)),
                  }
                : wrap,
            ),
          }),
    }
  }

  const sources = new Map<string, ThreadTool["source"]>()
  const load = async (definition: PluginDefinition) => {
    const id = definition.manifest.id
    sources.set(id, {
      kind:
        definition.tier === "installed"
          ? "installed"
          : definition.manifest.core === true
            ? "builtin"
            : "plugin",
      id,
      name: definition.manifest.name ?? id,
    })
    for (const members of definition.contracts ?? []) kernel.declare(id, members)
    if (definition.server === undefined) return
    const scope = kernel.scope(id, definition.tier ?? "product")
    scopes.push(scope)
    scopeOf.set(id, scope)
    const log = Object.fromEntries(
      (["debug", "info", "warn", "error"] as const).map((level) => [
        level,
        (message: string, fields?: Record<string, unknown>) =>
          options.log(level, id, message, fields),
      ]),
    ) as Logger
    const bb: TrustedServerApi = {
      ...scope,
      pluginId: id,
      log,
      realm: options.realm,
      now: options.now,
      onStart: (start) => void starts.push({ plugin: id, start }),
      onDispose: (stop) => void stops.push({ plugin: id, stop }),
      agent: {
        extend(extension: AgentExtension) {
          if (options.realm !== "thread") return
          const named: Extension = asAgent({ ...extension, name: id })
          extensions.set(id, named)
          options.extended?.(named)
        },
      },
      thread: options.thread ?? null,
      workspace: options.workspace ?? null,
      wake: (wake) => void wakes.push({ plugin: id, ...wake }),
      background: (work) =>
        track(
          // Outside whichever call asked for it: the plugin acts for itself here.
          callers
            .run({ ...SYSTEM_CALLER, via: [id] }, async () => {
              await Promise.resolve()
              await work()
            })
            .catch((error: unknown) =>
              options.log("warn", id, "A plugin's background work failed", {
                reason: error instanceof Error ? error.message : String(error),
              }),
            ),
        ),
      person: async (userId) => (await options.person?.(userId).catch(() => undefined)) ?? null,
      db: options.db ?? null,
      harness: () => options.harness?.() ?? null,
      env: options.env ?? {},
      computers: options.computers ?? null,
      actor: options.actor ?? null,
      plugins: {
        load: (other) => host.load(other),
        unload: (other) => host.unload(other),
        loaded: () => host.loaded(),
      },
    }
    await (definition.server as (bb: TrustedServerApi) => void | Promise<void>)(bb)
  }

  const host: RealmHost = {
    realm: options.realm,
    kernel,
    plugins: options.plugins,
    core,
    as: (caller, work) => callers.run(caller, work),
    call: (caller, op, input, signal) =>
      callers.run(caller, () =>
        kernel.call(op, input, signal === undefined ? {} : { signal }),
      ) as never,
    extensions: () => [...extensions.values()],
    wakes,
    async start(between) {
      if (started) return
      started = true
      for (const definition of options.plugins) await load(definition)
      await between?.()
      for (const { plugin, start } of starts.splice(0)) await begin(plugin, start)
    },
    async load(definition) {
      const id = definition.manifest.id
      if (scopeOf.has(id)) throw new Error(`A plugin called "${id}" is already loaded`)
      late.add(id)
      // Never a guard: what arrives late stands with what a workspace installed.
      await load({ ...definition, tier: "installed" })
      for (const { plugin, start } of starts.splice(0)) await begin(plugin, start)
    },
    async unload(id) {
      if (!late.delete(id)) return
      for (const entry of stops.filter((one) => one.plugin === id).reverse()) {
        stops.splice(stops.indexOf(entry), 1)
        await Promise.resolve(entry.stop()).catch(() => undefined)
      }
      for (let index = wakes.length - 1; index >= 0; index--) {
        if (wakes[index]!.plugin === id) wakes.splice(index, 1)
      }
      const extension = extensions.get(id)
      if (extension !== undefined) {
        extensions.delete(id)
        options.unextended?.(extension)
      }
      sources.delete(id)
      const scope = scopeOf.get(id)
      scopeOf.delete(id)
      if (scope !== undefined) {
        scopes.splice(scopes.indexOf(scope), 1)
        scope.dispose()
      }
    },
    loaded: () => [...late],
    sources: () => [...sources.values()],
    busy: () => working.size > 0,
    settled: async () => {
      while (working.size > 0) await Promise.allSettled([...working])
    },
    async dispose() {
      for (const { plugin, stop } of stops.reverse()) {
        try {
          await stop()
        } catch (error) {
          options.log("warn", plugin, "A plugin could not stop cleanly", {
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }
      for (const scope of scopes.reverse()) scope.dispose()
      core.dispose()
    },
  }
  return host
}
