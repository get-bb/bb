import type { AppProjects, AppEnvironments, AppHosts } from "./resources.js";
import type { AppProviders } from "./providers.js";
import type { providers, projects, environments, hosts } from "./injection.js";
import type { ExperimentalThreadState } from "@get-bb/plugin-sdk";
import type { PluginRpcMethodContract } from "./rpc-contract.js";
import type { JsonValue } from "./json-value.js";

/** A framework-independent external store. Read again after every notification. */
export interface Observable<T> {
  readonly getSnapshot: () => T;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Live streams deliver current state, not a lossless history of changes. */
export type StreamSnapshot<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: Error };

/** An app service identity shared by key across independently bundled plugins. */
export interface ClientService<T extends object> {
  readonly key: `${string}:${string}`;
  readonly model?: T;
}

export interface StreamRead {
  keyed?: boolean;
  tagsForKey?: (key: string) => readonly string[];
  pluginId: string;
  method: string;
  schema: PluginRpcMethodContract;
  input: JsonValue;
}

export interface ClientContext {
  /** Publish a model on successful activation. Withdrawal follows the generation signal. */
  provide<T extends object>(service: ClientService<T>, model: NoInfer<T>): void;
  /** Observe a client service, including late installation, replacement and withdrawal. */
  service<T extends object>(
    service: ClientService<T>,
  ): Observable<T | undefined>;
}

/** App thread reads share the same state as the sidebar and the thread detail view. */
export type ThreadSnapshot = ExperimentalThreadState;
export interface AppThread {
  readonly id: string;
  /** Subscribe to the latest state, not a history of events. */
  observe(): Observable<ThreadSnapshot>;
}
export interface AppThreads {
  /** Make a reference without fetching or subscribing. */
  byId(id: string): AppThread;
}

export interface AppProducts {
  readonly "@bb/realtime": import("./internal/legacy-realtime.js").AppRealtime;
  readonly "@bb/preferences": import("./preferences.js").AppPreferences;
  readonly "@bb/system": import("./system.js").AppSystem;
  readonly "@bb/terminals": import("./terminals.js").AppTerminals;
  readonly "@bb/sidebar": import("./sidebar.js").AppSidebar;
  readonly "@bb/dialogs": import("./sidebar.js").AppDialogs;
  readonly "@bb/workspace": import("./workspace.js").AppWorkspace;
  readonly "@bb/composer": import("./surface.js").Composer;
  readonly "@bb/navigate": import("./surface.js").Navigation;
  readonly [providers]: AppProviders;
  readonly [projects]: AppProjects;
  readonly [environments]: AppEnvironments;
  readonly [hosts]: AppHosts;
}
export type ClientBinding = Pick<ClientContext, "service" | "provide"> & {
  bindPlugin?(
    services: import("./service.js").Namespaces,
    transport: import("./service.js").Transport | undefined,
    ready: () => boolean,
  ): { hooks: object; clients: Readonly<Record<string, object>> };
  events?(
    service: import("./service.js").ServiceDefinition,
  ): (
    name: string,
    handler: (input: unknown) => void,
    options?: { signal?: AbortSignal },
  ) => () => void;
  readonly products?: Partial<AppProducts>;
  readonly threads: AppThreads;
  observe(read: StreamRead): Observable<StreamSnapshot<unknown>>;
};
