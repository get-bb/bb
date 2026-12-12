import type { Agents } from "./agents.js";
export type {
  Agents,
  AgentTool,
  AgentToolSource,
  AgentMcpServer,
  AgentCall,
  AgentToolResult,
  AgentSession,
  AgentConfiguration,
} from "./agents.js";
export type {
  Navigation,
  Composer,
  ComposeOptions,
  LiveFileTarget,
  FilePreviewOptions,
} from "./surface.js";
import type { Providers } from "./providers.js";
export type {
  Providers,
  Provider,
  ProviderState,
  ProviderRoute,
  ProviderModelsOptions,
  AppProviders,
  AppProvider,
  AppProviderModelsOptions,
  AppProviderRoute,
  ProviderDeclaration,
} from "./providers.js";
export type { Sidebar, Dialogs, AppSidebar, AppDialogs } from "./sidebar.js";
import type { Workspace } from "./workspace.js";
export type {
  Workspace,
  WorkspaceThread,
  AppWorkspace,
  AppWorkspaceThread,
  WorkspaceSnapshot,
} from "./workspace.js";
import type { Files } from "./files.js";
export type { Files, HostFiles } from "./files.js";
import type { Terminals } from "./terminals.js";
export type {
  Terminals,
  Terminal,
  CreatedTerminal,
  AppTerminal,
  AppTerminals,
} from "./terminals.js";
import type { System } from "./system.js";
export type { System, AppSystem } from "./system.js";
import type { Preferences } from "./preferences.js";
export type { Preferences, AppPreferences } from "./preferences.js";
import { setupEffect } from "./effects.js";
import type { Projects, Environments, Hosts } from "./resources.js";
export type {
  Hosts,
  Host,
  HostChange,
  ChangeEvent,
  Projects,
  Project,
  AppProjects,
  Environments,
  Environment,
  AppEnvironments,
  AppHosts,
  AppResource,
  ResourceSnapshot,
} from "./resources.js";
import type { Threads } from "./threads.js";
export type {
  Threads,
  Thread,
  CreatedThread,
  ThreadInput,
  SendOptions,
  ThreadQueue,
  QueueRow,
  QueueTarget,
  QueueSendMode,
  RetryOptions,
} from "./threads.js";
import { bindBackground, type Background } from "./background.js";
export type { Background, BackgroundRun } from "./background.js";
import {
  bind,
  preferences,
  system,
  terminals,
  files,
  workspace,
  providers,
  agents,
  projects,
  environments,
  hosts,
  threads,
  testApply,
  background,
  legacy,
  storage,
  logger,
  settings,
  cli,
} from "./injection.js";
export {
  legacy,
  logger,
  storage,
  settings,
  cli,
  background,
  threads,
  hosts,
  environments,
  projects,
  agents,
  providers,
  workspace,
  files,
  terminals,
  system,
  preferences,
  slots,
  paths,
} from "./injection.js";
import {
  mountServices,
  type StreamKey,
  type Clients,
  type Namespaces,
  type ServiceDefinition,
  type ServiceImplementation,
  type ServiceInstance,
  type Publication,
} from "./service.js";
export {
  defineService,
  state,
  observable,
  type Published,
  stream,
  local,
  remote,
  type ServiceDefinition,
  type ServiceImplementation,
  type ServiceInstance,
  type ServiceCall,
  type ServiceClient,
  type StreamKey,
} from "./service.js";
export {
  defineClientService,
  type ClientService,
  type AppThread,
  type AppThreads,
  type ThreadSnapshot,
  type Observable,
  type StreamSnapshot,
} from "./client.js";
import { createRemote, serverTransport, type Remote } from "./remote.js";
export {
  defineAppPlugin,
  type AppContext,
  type AppOutlet,
} from "./next-app.js";
export { defineRemote, type Remote } from "./remote.js";
export {
  defineHostPlugin,
  type HostContext,
  type HostCall,
  type HostHandlers,
  type HostWorkerLease,
} from "./next-host.js";
import type {
  BbPluginApi,
  PluginSettingDescriptor,
  PluginSettingsHandle,
  PluginThreadEventHandler,
  PluginThreadEventName,
} from "@get-bb/plugin-sdk";

/** Providers augment this interface in a type-only public module. Keys are plugin-id:name. */
export interface Services {}

type ServiceKey = keyof Services & `${string}:${string}`;
type Imports = Readonly<
  Record<string, ServiceKey | ServiceDefinition | keyof ServerServices>
>;
type Cleanup = () => void | Promise<void>;

/** Local services are records of asynchronous methods, never the provider's bound API. */
type Methods<T> = { [K in keyof T]: (...args: never[]) => Promise<unknown> };

type PlainName<K> = K extends `experimental_${infer Name}` ? Name : K;
type Plain<T> = { [K in keyof T as PlainName<K>]: T[K] };
type Renamed<K extends string> = {
  [P in Extract<K, `experimental_${string}`> as PlainName<P>]: true;
};

const events: Renamed<PluginThreadEventName> = {
  "environment.removed": true,
  "thread.events": true,
  "thread.parentChanged": true,
  "thread.read": true,
  "terminal.input": true,
  "host.deleted": true,
  "thread.settled": true,
};
type EventName = PlainName<PluginThreadEventName>;
type LegacyEvent<E extends EventName> = E extends keyof typeof events
  ? `experimental_${E}`
  : E;

function legacyName(table: object, key: string) {
  return Object.hasOwn(table, key) ? `experimental_${key}` : key;
}

type DescriptorKeys<T> = T extends unknown ? keyof T : never;
const fields: Renamed<DescriptorKeys<PluginSettingDescriptor>> = {
  multiline: true,
  schema: true,
  optionLabels: true,
};
type Descriptors = Record<string, Plain<PluginSettingDescriptor>>;

function defineSettings<D extends Descriptors>(
  bb: BbPluginApi,
  descriptors: D,
): Plain<PluginSettingsHandle<D>> {
  const translated = Object.fromEntries(
    Object.entries(descriptors).map(([key, descriptor]) => [
      key,
      Object.fromEntries(
        Object.entries(descriptor).map(([name, value]) => [
          legacyName(fields, name),
          value,
        ]),
      ),
    ]),
  );
  const handle = bb.settings.define(translated as D);
  return {
    get: () => handle.get(),
    set: (values) => handle.experimental_set(values),
    onChange: (listen) => handle.onChange(listen),
  };
}

interface Products {
  readonly "@bb/realtime": import("./next-realtime.js").Realtime;
  readonly "@bb/machineEnvironment": import("./next-system.js").MachineEnvironment;
  readonly "@bb/aiServices": import("./next-system.js").AiServices;
  readonly "@bb/platform": import("./next-system.js").Platform;
  readonly "@bb/systemSettings": import("./next-system.js").SystemSettings;
  readonly [preferences]: Preferences;
  readonly [system]: System;
  readonly [terminals]: Terminals;
  readonly [files]: Files;
  readonly "@bb/mentions": import("./mentions.js").Mentions;
  readonly "@bb/interactions": import("./interactions.js").Interactions;
  readonly "@bb/sidebar": import("./sidebar.js").Sidebar;
  readonly "@bb/dialogs": import("./sidebar.js").Dialogs;
  readonly [workspace]: Workspace;
  readonly [providers]: Providers;
  readonly [agents]: Agents;
  readonly [projects]: Projects;
  readonly [environments]: Environments;
  readonly [hosts]: Hosts;
  readonly [threads]: Threads;
}
type ServerServices = Products & Capabilities;
interface Capabilities {
  readonly [logger]: BbPluginApi["log"];
  readonly [settings]: {
    define<D extends Descriptors>(
      descriptors: D,
    ): Plain<PluginSettingsHandle<D>>;
  };
  readonly [storage]: Plain<BbPluginApi["storage"]>;
  /** Entry-only escape hatch for APIs not yet migrated. */
  readonly [legacy]: BbPluginApi;
  readonly [cli]: BbPluginApi["cli"];
  readonly [background]: Background;
}

/** Framework primitives plus exactly the services declared by this entry. */
type ResourceEvents = {
  "thread.changed": [typeof threads, Threads["onChange"]];
  "environment.changed": [typeof environments, Environments["onChange"]];
  "project.changed": [typeof projects, Projects["onChange"]];
  "host.changed": [typeof hosts, Hosts["onChange"]];
  "system.changed": [typeof system, System["onChange"]];
  "system.configChanged": [typeof system, System["onConfigChange"]];
  "connection.changed": [
    "@bb/realtime",
    import("./next-realtime.js").Realtime["onConnection"],
  ];
};
type Allowed<I extends Imports> = {
  [K in keyof ResourceEvents]: ResourceEvents[K][0] extends I[keyof I]
    ? K
    : never;
}[keyof ResourceEvents];
type Events<S extends ServiceDefinition> = NonNullable<S["options"]["events"]>;
export type Context<I extends Imports = {}> = ServerContext<I> & Injected<I>;
interface ServerContext<I extends Imports> {
  readonly signal: AbortSignal;
  readonly remote: Remote;
  on<E extends EventName>(
    event: E,
    handler: PluginThreadEventHandler<LegacyEvent<E>>,
    options?: { signal?: AbortSignal },
  ): () => void;
  on<E extends Allowed<I>>(
    event: E,
    ...args: Parameters<ResourceEvents[E][1]>
  ): () => void;
  on<S extends ServiceDefinition, K extends keyof Events<S> & string>(
    service: S,
    event: K,
    handler: (
      value: import("@get-bb/plugin-sdk").StandardSchemaV1InferOutput<
        Events<S>[K]
      >,
    ) => void,
  ): () => void;
  emit<S extends ServiceDefinition, K extends keyof Events<S> & string>(
    service: S,
    event: K,
    value: import("@get-bb/plugin-sdk").StandardSchemaV1InferInput<
      Events<S>[K]
    >,
  ): Promise<void>;
  /** Synchronous setup; return cleanup for failed activation, replacement, disable or shutdown. */
  effect(setup: () => Cleanup): void;
  /** Start work for each distinct watched stream. Stop on final unwatch or unload. */
  whileObserved<S extends ServiceDefinition, K extends StreamKey<S>>(
    service: S,
    method: K,
    start: (read: ObservedRead<S, K>) => void | (() => void),
  ): void;
  /** Refresh subscribed clients after the authoritative state changes, including CLI writes. */
  invalidate<S extends ServiceDefinition, K extends StreamKey<S>>(
    service: S,
    method: K,
    input?: S["methods"][K] extends {
      input: infer Schema extends import("@get-bb/plugin-sdk").StandardSchemaV1;
    }
      ? import("@get-bb/plugin-sdk").StandardSchemaV1InferInput<Schema>
      : never,
  ): void;
  provide<S extends ServiceDefinition>(
    service: S,
    implementation: ServiceImplementation<NoInfer<S>>,
  ): import("./service.js").Published<S>;
  provide<K extends ServiceKey>(
    key: K,
    methods: Services[K] & Methods<Services[K]>,
  ): void;
  /** Look up an optional service at point of use, not once at activation. */
  get<S extends ServiceDefinition>(service: S): ServiceInstance<S> | undefined;
  get<K extends ServiceKey>(key: K): Services[K] | undefined;
}

export type ObservedRead<
  S extends ServiceDefinition,
  K extends StreamKey<S>,
> = { readonly signal: AbortSignal } & (S["methods"][K] extends { keyed: true }
  ? { readonly key: string }
  : S["methods"][K] extends {
        input: infer Schema extends
          import("@get-bb/plugin-sdk").StandardSchemaV1;
      }
    ? {
        readonly input: import("@get-bb/plugin-sdk").StandardSchemaV1InferOutput<Schema>;
      }
    : never);
interface Binding {
  runtime?: ReturnType<
    typeof import("./internal/context-runtime.js").createContextRuntime
  >;
  readTags?: typeof import("./internal/read-tags.js").readTags;
  watch?: import("./internal/stream-owner.js").Watch;
  products?: Products | undefined;
  signal: AbortSignal;
  get(key: string): unknown;
  provide(key: string, methods: object): void;
  publish?(key: string, methods: object, publication: Publication): void;
}

interface Definition {
  readonly apiVersion: "context-preview.1";
  readonly inject: Readonly<Record<string, string>>;
  apply(bb: BbPluginApi, binding: Binding): void | Promise<void>;
}

type Injected<I extends Imports> = {
  readonly [K in keyof I]: I[K] extends ServiceDefinition
    ? ServiceInstance<I[K]>
    : I[K] extends keyof ServerServices
      ? ServerServices[I[K]]
      : I[K] extends ServiceKey
        ? Services[I[K]]
        : never;
};

/** Opt a server entry into the context preview. Required services are bound by alias. */
export function definePlugin<
  const I extends Imports = {},
  const R extends Namespaces = {},
>(options: {
  inject?: I;
  remotes?: R;
  apply(
    ctx: Context<I> & { readonly remote: Remote & Clients<R> },
  ): void | Promise<void>;
}): Definition {
  const inject = Object.freeze(
    Object.fromEntries(
      Object.entries(options.inject ?? {}).map(([alias, key]) => [
        alias,
        typeof key === "string" ? key : key.key,
      ]),
    ),
  );
  return Object.freeze({
    apiVersion: "context-preview.1",
    inject,
    async apply(bb: BbPluginApi, binding: Binding) {
      let registering = true;
      const { signal } = binding;
      function runtime() {
        if (!binding.runtime)
          throw new Error("Requires bb Plugin SDK >=0.6.310");
        return binding.runtime;
      }
      const ctx: Context = {
        signal,
        remote: Object.freeze({
          ...createRemote(bb, signal),
          ...mountServices(options.remotes, serverTransport(bb, signal)),
        }),
        on: ((
          event: string | ServiceDefinition,
          handler: unknown,
          options: unknown,
        ) => {
          if (binding.runtime)
            return Reflect.apply(binding.runtime.on, undefined, [
              typeof event === "string" ? legacyName(events, event) : event,
              handler,
              options,
            ]);
          if (typeof event !== "string")
            throw new Error("Requires bb Plugin SDK >=0.6.310");
          let live = true;
          Reflect.apply(bb.events.on, bb.events, [
            legacyName(events, event),
            (...args: unknown[]) => {
              if (live && !signal.aborted)
                return Reflect.apply(
                  handler as (...args: unknown[]) => unknown,
                  undefined,
                  args,
                );
            },
          ]);
          return () => {
            live = false;
          };
        }) as Context["on"],
        emit(service, name, value) {
          return runtime().emit(service, name, value);
        },
        effect(setup) {
          bb.onDispose(setupEffect(signal, setup));
        },
        whileObserved(service, method, start) {
          runtime().whileObserved(
            service,
            method,
            start as unknown as Parameters<NonNullable<Binding["watch"]>>[2],
          );
        },
        invalidate(service, method, input) {
          runtime().invalidate(service, method, input);
        },
        provide: ((key: ServiceKey | ServiceDefinition, methods: object) => {
          signal.throwIfAborted();
          if (typeof key === "string") return binding.provide(key, methods);
          if (!binding.publish)
            throw new Error("Requires bb Plugin SDK >=0.6.269");
          if (!binding.runtime?.prepare)
            throw new Error("Requires bb Plugin SDK >=0.6.311");
          const {
            methods: local,
            publication,
            commit,
          } = binding.runtime.prepare(key, methods);
          binding.publish(key.key, local, publication);
          return commit();
        }) as Context["provide"],
        get: ((key: ServiceKey | ServiceDefinition) => {
          signal.throwIfAborted();
          return binding.get(typeof key === "string" ? key : key.key);
        }) as Context["get"],
      };
      const services: Capabilities & Partial<Products> = {
        ...binding.products,
        [legacy]: bb,
        get [background]() {
          return bindBackground(bb.background, signal, () => registering);
        },
        [logger]: bb.log,
        [cli]: bb.cli,
        get [storage](): ServerServices[typeof storage] {
          return {
            kv: bb.storage.kv,
            database: () => bb.storage.database(),
            migrate: (db, statements) => bb.storage.migrate(db, statements),
            directory: () => bb.storage.experimental_directory(),
          };
        },
        [settings]: {
          define: (descriptors) => defineSettings(bb, descriptors),
        },
      };
      try {
        await options.apply(
          bind(ctx, inject, services, binding.get) as Context<I> & {
            readonly remote: Remote & Clients<R>;
          },
        );
      } finally {
        registering = false;
      }
    },
  });
}

/** Run with createFakePluginHost; supply test doubles for required or optional services. */
export function testFactory(
  entry: Definition,
  services: Partial<Services> &
    Readonly<Record<string, object | undefined>> = {},
) {
  return (bb: BbPluginApi) =>
    (
      bb as BbPluginApi & {
        [testApply]: (
          entry: Definition,
          services: Readonly<Record<string, object | undefined>>,
        ) => Promise<void>;
      }
    )[testApply](entry, services);
}
