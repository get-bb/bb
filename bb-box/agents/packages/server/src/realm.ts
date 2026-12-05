import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AgentExtension,
  type Audience,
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
  type StoreApi,
} from "@bb-box/agents-plugin";
import type {
  TrustedDatabase,
  TrustedServerApi,
} from "@bb-box/agents-plugin/trusted";
import type { Extension, Harness } from "@earendil-works/pi-durable";

type MaybePromise<T> = T | Promise<T>;

/** A plugin's share of an actor's one alarm. */
export type Wake = {
  plugin: string;
  tick(): MaybePromise<void>;
  working?(): MaybePromise<boolean>;
  next?(): MaybePromise<number | null>;
};

export type RealmOptions = {
  readonly realm: Realm;
  readonly plugins: readonly PluginDefinition[];
  now(): number;
  /** Receives what plugins log, and failures that did not fail a call. */
  log(
    level: keyof Logger,
    plugin: string,
    message: string,
    fields?: Record<string, unknown>,
  ): void;
  record(entry: AuditRecord): void;
  /** Whether an operation runs here for this input. */
  home(op: Op, input: unknown): boolean;
  /** Carry a call to where it runs. */
  forward(op: Op, input: unknown, context: CallContext): Promise<unknown>;
  changed?(name: string, audience: Audience): void;
  emitted?(event: EventDef, payload: unknown, audience: Audience): void;
  readonly thread?: ThreadApi;
  readonly store?: StoreApi;
  readonly db?: TrustedDatabase;
  harness?(): Promise<Harness>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The actor this place is, for a trusted plugin that keeps something with it. */
  readonly actor?: {
    readonly name: string;
    readonly sql: import("@bb-box/agents-runtime").SqliteDatabase;
    readonly blobs?: import("@bb-box/agents-runtime").BlobStore;
  };
  /** Looks a person up by id, where this place can. */
  person?(
    userId: string,
  ): Promise<
    | { id: string; name: string; member?: boolean; role?: "owner" | "member" }
    | undefined
  >;
  /** Called when a plugin's agent extension is added or replaced. */
  extended?(extension: Extension): void;
  /**
   * Who the agent of this thread acts for. What a plugin adds to the agent runs as this caller:
   * its tools, its hooks and its prompt sections. Without it they would run as whoever's request
   * happened to set the work going, or as nobody after a restart.
   */
  agentCaller?(): Promise<Caller>;
};

/**
 * One place plugins run: the gateway, a store's actor or a thread's. It holds the kernel of
 * that place and a copy of every plugin's server part, each given a handle scoped to its plugin.
 */
export type RealmHost = {
  readonly realm: Realm;
  readonly kernel: Kernel;
  readonly plugins: readonly PluginDefinition[];
  /** The host's own scope, for what core implements. */
  readonly core: PluginScope;
  /** Run `work` with `caller` as the current caller. */
  as<T>(caller: Caller, work: () => T): T;
  call<O extends Op>(
    caller: Caller,
    op: O,
    input: In<O>,
    signal?: AbortSignal,
  ): Promise<Out<O>>;
  /** What plugins add to an agent, one extension per plugin, in the order plugins were loaded. */
  extensions(): Extension[];
  /** Every plugin loaded here: part of the core, or a feature beside it. */
  sources(): ThreadTool["source"][];
  /** Whether work that nobody is waiting for is still going: a listener's, or a plugin's own. */
  busy(): boolean;
  readonly wakes: readonly Wake[];
  /** Ask to be called again, as the host itself: a wake of core's beside the plugins'. */
  wake(wake: Omit<Wake, "plugin">): void;
  /**
   * Load every plugin's server part, then run what each asked to run once all are loaded.
   * `between` runs after the parts are loaded and before any of them is started: where a host
   * opens what the parts registered against.
   */
  start(between?: () => Promise<void>): Promise<void>;
  dispose(): Promise<void>;
};

/**
 * Where a realm's plugins' log lines go: a warning or an error is reported as an error is, what
 * a plugin has to say about how something went (`info`) is a line of the deployment's own log,
 * and `debug` is dropped.
 */
export function realmLog(report: (error: Error) => void): RealmOptions["log"] {
  return (level, plugin, message, fields) => {
    if (level === "debug") return;
    const line = `[${plugin}] ${message} ${JSON.stringify(fields ?? {})}`;
    if (level === "info") console.log(line);
    else report(new Error(line));
  };
}

export function createRealm(options: RealmOptions): RealmHost {
  const callers = new AsyncLocalStorage<Caller>();
  /** Work in flight that no call is waiting for. */
  const working = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    working.add(work);
    void work.finally(() => working.delete(work)).catch(() => undefined);
  };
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
  });
  const core = kernel.scope("core", "product");
  const extensions = new Map<string, Extension>();
  const wakes: Wake[] = [];
  const starts: { plugin: string; start: () => MaybePromise<void | Stop> }[] =
    [];
  const stops: { plugin: string; stop: Stop }[] = [];
  const scopes: PluginScope[] = [];
  const scopeOf = new Map<string, PluginScope>();
  let started = false;

  const begin = async (
    plugin: string,
    start: () => MaybePromise<void | Stop>,
  ) => {
    try {
      const stop = await start();
      if (typeof stop === "function") stops.push({ plugin, stop });
    } catch (error) {
      options.log("error", plugin, "A plugin could not start", {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Run a function of a plugin's agent extension as the agent's own caller. */
  const acting =
    <Args extends unknown[], Result>(run: (...args: Args) => Result) =>
    async (...args: Args): Promise<Awaited<Result>> => {
      const caller = await options.agentCaller!();
      return callers.run(caller, () => run(...args)) as Awaited<Result>;
    };
  const asAgent = (extension: Extension): Extension => {
    if (options.agentCaller === undefined) return extension;
    const tool = <Tool extends { execute: (...args: never[]) => unknown }>(
      one: Tool,
    ): Tool => ({
      ...one,
      execute: acting(one.execute as (...args: unknown[]) => unknown),
    });
    return {
      ...extension,
      ...(extension.tools === undefined
        ? {}
        : { tools: extension.tools.map(tool) }),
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
                    wrap: (inner: Parameters<typeof wrap.wrap>[0]) =>
                      tool(wrap.wrap(inner)),
                  }
                : wrap,
            ),
          }),
    };
  };

  const sources = new Map<string, ThreadTool["source"]>();
  const load = async (definition: PluginDefinition) => {
    const id = definition.manifest.id;
    sources.set(id, {
      kind: definition.manifest.core === true ? "builtin" : "plugin",
      id,
      name: definition.manifest.name ?? id,
    });
    for (const members of definition.contracts ?? [])
      kernel.declare(id, members);
    if (definition.server === undefined) return;
    const scope = kernel.scope(id, definition.tier ?? "product");
    scopes.push(scope);
    scopeOf.set(id, scope);
    const log = Object.fromEntries(
      (["debug", "info", "warn", "error"] as const).map((level) => [
        level,
        (message: string, fields?: Record<string, unknown>) =>
          options.log(level, id, message, fields),
      ]),
    ) as Logger;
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
          if (options.realm !== "thread") return;
          const named: Extension = asAgent({ ...extension, name: id });
          extensions.set(id, named);
          options.extended?.(named);
        },
      },
      thread: options.thread ?? null,
      store: options.store ?? null,
      wake: (wake) => void wakes.push({ plugin: id, ...wake }),
      background: (work) =>
        track(
          // Outside whichever call asked for it: the plugin acts for itself here.
          callers
            .run({ ...SYSTEM_CALLER, via: [id] }, async () => {
              await Promise.resolve();
              await work();
            })
            .catch((error: unknown) =>
              options.log("warn", id, "A plugin's background work failed", {
                reason: error instanceof Error ? error.message : String(error),
              }),
            ),
        ),
      person: async (userId) =>
        (await options.person?.(userId).catch(() => undefined)) ?? null,
      db: options.db ?? null,
      harness: () => options.harness?.() ?? null,
      env: options.env ?? {},
      actor: options.actor ?? null,
    };
    await (definition.server as (bb: TrustedServerApi) => void | Promise<void>)(
      bb,
    );
  };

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
    wake: (wake) => void wakes.push({ plugin: "core", ...wake }),
    async start(between) {
      if (started) return;
      started = true;
      for (const definition of options.plugins) await load(definition);
      await between?.();
      for (const { plugin, start } of starts.splice(0))
        await begin(plugin, start);
    },
    sources: () => [...sources.values()],
    busy: () => working.size > 0,
    async dispose() {
      for (const { plugin, stop } of stops.reverse()) {
        try {
          await stop();
        } catch (error) {
          options.log("warn", plugin, "A plugin could not stop cleanly", {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      for (const scope of scopes.reverse()) scope.dispose();
      core.dispose();
    },
  };
  return host;
}
