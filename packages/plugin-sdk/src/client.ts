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
  | {
      readonly status: "loading";
      readonly data?: undefined;
      readonly error?: undefined;
    }
  | {
      readonly status: "ready";
      readonly data: T;
      readonly error?: undefined;
    }
  | {
      readonly status: "error";
      readonly error: Error;
      /** The last value that was read. */
      readonly data: T;
    }
  | {
      readonly status: "error";
      readonly error: Error;
      /** Nothing was read before the error. */
      readonly data?: undefined;
    };

/** An error keeps the last value, so a view can go on showing it. */
export function failedSnapshot<T>(
  error: Error,
  last: StreamSnapshot<T> | undefined,
): StreamSnapshot<T> {
  return last && "data" in last
    ? { status: "error", error, data: last.data as T }
    : { status: "error", error };
}

/** An app service identity shared by key across independently bundled plugins. */
export interface ClientService<T extends object> {
  readonly key: `${string}:${string}`;
  readonly model?: T;
}

export interface StreamRead {
  /** Show the last value at once when a view comes back, and read again behind it. */
  remember?: boolean;
  legacyGroup?: import("./service.js").LegacyGroup;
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
export interface AppThreads {
  /** Subscribe to the latest state, not a history of events. */
  observe(threadId: string): Observable<ThreadSnapshot>;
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
  readonly "@bb/threadsView": import("./surface.js").ThreadRequests;
  readonly "@bb/sdk": import("./app-contract.js").PluginBrowserBbSdk;
  readonly [providers]: AppProviders;
  readonly [projects]: AppProjects;
  readonly [environments]: AppEnvironments;
  readonly [hosts]: AppHosts;
}
export type ClientBinding = Pick<ClientContext, "service" | "provide"> & {
  /** Provide a service that is named after another plugin. */
  provideFor(
    owner: string,
    service: ClientService<object>,
    model: object,
  ): void;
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
