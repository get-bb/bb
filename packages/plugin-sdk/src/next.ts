import type { Agents } from "./agents.js";
export type {
  Agents,
  AgentTool,
  AgentToolSource,
  AgentMcpServer,
  AgentWorkspaceSources,
  AgentWorkspaceSourcesContext,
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
  ProviderState,
  ProviderRoute,
  ProviderModelsOptions,
  AppProviders,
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
export type { Terminals, CreatedTerminal, AppTerminals } from "./terminals.js";
import type { System as SystemBinding } from "./system.js";
export type { AppSystem } from "./system.js";
import type { Preferences } from "./preferences.js";
export type { Preferences, AppPreferences } from "./preferences.js";
import {
  injectOptional,
  type ObserveServices,
  type OptionalImports,
  type OptionalContext,
} from "./internal/optional.js";
import { setupEffect } from "./effects.js";
import type {
  Projects as ProjectsBinding,
  Environments as EnvironmentsBinding,
  Hosts as HostsBinding,
} from "./resources.js";
export type {
  HostChange,
  ChangeEvent,
  AppProjects,
  AppEnvironments,
  AppHosts,
  ResourceSnapshot,
} from "./resources.js";
import type { Threads as ThreadsBinding } from "./threads.js";
export type {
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
  declarations,
  type Grants,
  type Named,
  type Contracts,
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
import type { DecisionEvents, DecisionGrant } from "./decision-events.js";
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
  ownedKey,
  type StreamKey,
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
  local,
  remote,
  type ServiceDefinition,
  type ServiceImplementation,
  type ServiceInstance,
  type ServiceCall,
  type ServiceClient,
} from "./service.js";
export {
  type ClientService,
  type AppThreads,
  type ThreadSnapshot,
  type Observable,
  type StreamSnapshot,
} from "./client.js";
import { serviceAccess, type Discover, type Remote } from "./remote.js";
import {
  defineAppPlugin,
  type AppImports,
  type AppContext,
} from "./next-app.js";
export { type AppContext, type AppOutlet } from "./next-app.js";
export type { Remote } from "./remote.js";
import {
  defineHostPlugin,
  type HostImports,
  type HostContext,
  type HostHandlers,
} from "./next-host.js";
export {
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
type Imports = Grants<ServerInjection | ServiceKey, ServiceDefinition>;
import type { ServiceEvents } from "./plugin-events.js";
/** Entry-private hooks. Use local/name keys; return values never cross RPC. */
export interface Events {}
export type ServerInjection = keyof ServerServices | DecisionGrant;
export type { AppInjection } from "./next-app.js";
type Cleanup = () => void | Promise<void>;

/** Local services are records of asynchronous methods, never the provider's bound API. */
type Methods<T> = { [K in keyof T]: (...args: never[]) => Promise<unknown> };

type PlainName<K> = K extends `experimental_${infer Name}` ? Name : K;
type Plain<T> = { [K in keyof T as PlainName<K>]: T[K] };
type Renamed<K extends string> = {
  [P in Extract<K, `experimental_${string}`> as PlainName<P>]: true;
};

type EventName = PlainName<PluginThreadEventName>;
type LegacyEvent<E extends EventName> =
  `experimental_${E}` extends PluginThreadEventName ? `experimental_${E}` : E;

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
  readonly "@bb/environmentProviders": BbPluginApi["experimental_environments"];
  readonly "@bb/machineProviders": BbPluginApi["experimental_machines"];
  readonly "@bb/http": import("./internal/server-services.js").Http;
  readonly "@bb/server": import("./internal/server-services.js").Server;
  readonly "@bb/realtime": import("./internal/legacy-realtime.js").Realtime;
  readonly "@bb/machineEnvironment": import("./next-system.js").MachineEnvironment;
  readonly "@bb/aiServices": import("./next-system.js").AiServices;
  readonly "@bb/platform": import("./next-system.js").Platform;
  readonly "@bb/systemSettings": import("./next-system.js").SystemSettings;
  readonly [preferences]: Preferences;
  readonly [system]: SystemBinding;
  readonly [terminals]: Terminals;
  readonly [files]: Files;
  readonly "@bb/mentions": import("./mentions.js").Mentions;
  readonly "@bb/interactions": import("./interactions.js").Interactions;
  readonly "@bb/sidebar": import("./sidebar.js").Sidebar;
  readonly "@bb/dialogs": import("./sidebar.js").Dialogs;
  readonly [workspace]: Workspace;
  readonly [providers]: Providers;
  readonly [agents]: Agents;
  readonly [projects]: ProjectsBinding;
  readonly [environments]: EnvironmentsBinding;
  readonly [hosts]: HostsBinding;
  readonly [threads]: ThreadsBinding;
}
type ServerServices = {
  readonly [K in Exclude<keyof Products, "@bb/realtime">]: PublicService<
    Products[K]
  >;
} & Capabilities;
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
  "thread.changed": [typeof threads, ThreadsBinding["onChange"]];
  "environment.changed": [typeof environments, EnvironmentsBinding["onChange"]];
  "project.changed": [typeof projects, ProjectsBinding["onChange"]];
  "host.changed": [typeof hosts, HostsBinding["onChange"]];
  "system.changed": [typeof system, SystemBinding["onChange"]];
  "system.configChanged": [typeof system, SystemBinding["onConfigChange"]];
  "connection.changed": [
    never,
    import("./internal/legacy-realtime.js").Realtime["onConnection"],
  ];
};
type Slash<T> = T extends `${infer A}.${infer B}` ? `${A}/${B}` : T;
type Allowed<I extends Imports> = {
  [
    K in keyof ResourceEvents
  ]: ResourceEvents[K][0] extends Named<I>[keyof Named<I>] ? K : never;
}[keyof ResourceEvents];
export type Context<
  I extends Imports = {},
  P extends Namespaces = {},
> = ServerContext<I, P> & Injected<Named<I>> & ServiceEvents<Contracts<I>, P>;
type Lifecycle<I extends Imports> = {
  [
    E in keyof DecisionEvents as `@bb/${E}` extends Named<I>[keyof Named<I>]
      ? E
      : never
  ]: E extends "provider/environment" | "provider/environmentHealth"
    ? [
        handler: DecisionEvents[E],
        options: { providerId: string; signal?: AbortSignal },
      ]
    : [handler: DecisionEvents[E], options?: { signal?: AbortSignal }];
} & {
  "plugin/install": [
    handler: Parameters<BbPluginApi["onInstall"]>[0],
    options?: { signal?: AbortSignal },
  ];
} & {
  [E in EventName as Slash<E>]: [
    handler: PluginThreadEventHandler<LegacyEvent<E> & PluginThreadEventName>,
    options?: { signal?: AbortSignal },
  ];
} & {
  [E in Allowed<I> as Slash<E>]: Parameters<ResourceEvents[E][1]>;
};
type Listen<T> = <E extends keyof T & string>(
  event: E,
  ...args: T[E] extends unknown[] ? T[E] : never
) => () => void;
interface ServerContext<I extends Imports, P extends Namespaces> {
  /** The installed id of this server entry, including when installed under a different name. */
  readonly pluginId: string;
  readonly signal: AbortSignal;
  readonly remote: Remote;
  /** Find implementations by projected wire method, across owners. A multi-method service needs { by }. */
  readonly discover: Discover;
  on: Listen<Lifecycle<I>>;
  once: Listen<Lifecycle<I>>;
  provide<K extends keyof P & string>(
    name: K,
    implementation: ServiceImplementation<P[K]>,
  ): import("./service.js").Published<P[K]>;
  /** Synchronous setup; return cleanup for failed activation, replacement, disable or shutdown. */
  effect(setup: () => Cleanup): void;
  provide<S extends ServiceDefinition>(
    service: S,
    implementation: ServiceImplementation<NoInfer<S>>,
  ): import("./service.js").Published<S>;
  provide<K extends ServiceKey>(
    key: K,
    methods: Services[K] & Methods<Services[K]>,
  ): void;
  /** Run synchronous child setup while every named local service is available. Returns a disposer. */
  inject<const D extends OptionalImports>(
    services: D,
    setup: (ctx: OptionalContext<Contracts<D>>) => void | (() => void),
  ): () => void;
  /** Look up an optional service at point of use, not once at activation. */
  get<S extends ServiceDefinition>(service: S): ServiceInstance<S> | undefined;
  get<K extends ServiceKey>(key: K): Services[K] | undefined;
}

export type ObservedRead<
  S extends ServiceDefinition,
  K extends StreamKey<S>,
> = {
  readonly signal: AbortSignal;
  /** Schedule a reread of this input or key only. Inert after release. */
  readonly refresh: () => void;
} & (S["methods"][K] extends { keyed: true }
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
  observe?: ObserveServices;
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
  readonly direct?: boolean;
  readonly apiVersion: "context-preview.1";
  readonly inject: Readonly<Record<string, string>>;
  apply(bb: BbPluginApi, binding: Binding): void | Promise<void>;
}

type PublicService<T> = T extends { onChange: unknown }
  ? Omit<T, "onChange" | "onConfigChange">
  : T;
type Injected<I> = {
  readonly [
    K in keyof I as I[K] extends DecisionGrant ? never : K
  ]: I[K] extends ServiceDefinition
    ? ServiceInstance<I[K]>
    : I[K] extends keyof ServerServices
      ? ServerServices[I[K]]
      : I[K] extends ServiceKey
        ? Services[I[K]]
        : never;
};

type ServerOptions<I extends Imports, P extends Namespaces> = {
  runtime?: "server";
  inject?: I;
  provides?: P;
  apply(ctx: Context<I, P>): void | Promise<void>;
};
import type {
  PluginRpcContract,
  ExperimentalHostSignals,
} from "@get-bb/plugin-sdk";
import type { Shared } from "./plugin-events.js";
/** Define a scoped plugin. Server is the default; app and host retain their own lifetimes. */
export function definePlugin<
  const I extends Namespaces | readonly ServiceDefinition[],
  C = undefined,
>(options: {
  runtime: "shared";
  inject: I;
  apply: Shared<Contracts<I>, C>["apply"];
}): Shared<Contracts<I>, C>;
export function definePlugin<const I extends AppImports = {}>(options: {
  runtime: "app";
  inject?: I;
  apply(ctx: AppContext<NoInfer<I>>): void;
}): ReturnType<typeof defineAppPlugin<I>>;
export function definePlugin<
  const C extends PluginRpcContract,
  const S extends ExperimentalHostSignals = {},
  const I extends HostImports = {},
>(options: {
  runtime: "host";
  inject?: I;
  contract: C;
  signals?: S;
  apply(ctx: HostContext<I>): HostHandlers<C, S, I>;
}): ReturnType<typeof defineHostPlugin<C, S, I>>;
export function definePlugin<
  const I extends Imports = {},
  const P extends Namespaces = {},
>(options: ServerOptions<I, P>): Definition;
export function definePlugin(options: { runtime?: string }): unknown {
  switch (options.runtime) {
    case "shared":
      return Object.freeze({
        ...options,
        inject: declarations((options as Shared<Namespaces, unknown>).inject)
          .services,
      });
    case "app":
      return defineAppPlugin(options as Parameters<typeof defineAppPlugin>[0]);
    case "host":
      return defineHostPlugin(
        options as Parameters<typeof defineHostPlugin>[0],
      );
    case undefined:
    case "server":
      return defineServer(options as ServerOptions<Imports, Namespaces>);
    default:
      throw Error("Unknown plugin runtime");
  }
}
function defineServer<I extends Imports, P extends Namespaces>(
  options: ServerOptions<I, P>,
): Definition {
  if ("remotes" in options) throw Error("Use ctx.remote.connect()");
  const { inject, services: contracts } = declarations(
    options.inject,
    "server",
  );
  const declared: Namespaces = Object.freeze({ ...options.provides });
  for (const service of Object.values(declared)) ownedKey(service, true);
  return Object.freeze({
    direct: true,
    apiVersion: "context-preview.1",
    inject,
    async apply(bb: BbPluginApi, binding: Binding) {
      let registering = true;
      const { signal } = binding;
      const { runtime } = binding;
      if (!runtime?.bindPlugin) throw Error("Requires bb Plugin SDK >=0.6.313");
      const {
        hooks,
        remote,
        provides = declared,
      } = runtime.bindPlugin(contracts, declared);
      const ctx = {
        signal,
        ...serviceAccess(remote),
        ...hooks,
        inject(
          services: OptionalImports,
          setup: Parameters<typeof injectOptional>[2],
        ) {
          signal.throwIfAborted();
          return injectOptional(binding.observe, services, setup);
        },
        effect(setup: () => Cleanup) {
          bb.onDispose(setupEffect(signal, setup));
        },
        provide: ((key: ServiceKey | ServiceDefinition, methods: object) => {
          signal.throwIfAborted();
          if (typeof key === "string") {
            if (!Object.hasOwn(provides, key))
              return binding.provide(key, methods);
            key = provides[key]!;
          }
          const id = ownedKey(key);
          if (!binding.publish || !runtime.prepare)
            throw Error("Requires bb Plugin SDK >=0.6.313");
          const {
            methods: local,
            publication,
            commit,
          } = runtime.prepare(key, methods);
          binding.publish(id, local, publication);
          return commit();
        }) as Context["provide"],
        get: ((key: ServiceKey | ServiceDefinition) => {
          signal.throwIfAborted();
          return binding.get(typeof key === "string" ? key : ownedKey(key));
        }) as Context["get"],
      } as unknown as Context;
      Object.defineProperty(ctx, "pluginId", {
        value: bb.pluginId,
        enumerable: true,
      });
      const services: Capabilities & Partial<ServerServices> = {
        ...(runtime.products ?? binding.products),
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
          bind(ctx, inject, services, binding.get) as Context<I, P>,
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

export type Hosts = PublicService<HostsBinding>;

export type Threads = PublicService<ThreadsBinding>;

export type Projects = PublicService<ProjectsBinding>;

export type Environments = PublicService<EnvironmentsBinding>;

export type System = PublicService<SystemBinding>;
