import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Observable } from "./client.js";

type WithoutId<T, K extends string> = T extends unknown ? Omit<T, K> : never;
export type BoundCall<F, K extends string> = F extends (
  args: infer Input,
) => infer Result
  ? keyof Input extends K
    ? (id: string) => Result
    : {} extends WithoutId<Input, K>
      ? (id: string, options?: WithoutId<Input, K>) => Result
      : (id: string, options: WithoutId<Input, K>) => Result
  : never;

type Machines = PluginBbSdk["hosts"];
type HostCall<F> = BoundCall<F, "hostId">;
type Jobs = Machines["experimental_providerCliInstallJobs"];
type Subscription = Parameters<PluginBbSdk["subscribe"]>[0];
export type ChangeEvent<E extends Subscription["event"]> = Parameters<
  Extract<Subscription, { event: E }>["callback"]
>[0];
type Changed = ChangeEvent<"host:changed">;
export type HostChange = Changed | { readonly type: "reconnected" };

export interface Hosts {
  list: Machines["list"];
  listProviders: Machines["experimental_listProviders"];
  create: Machines["experimental_create"];
  /** @deprecated Use `create` and `enrollmentCommand`. */
  createJoinCode: Machines["createJoinCode"];
  /** Reread after reconnect: changes during a disconnect may have been missed. */
  onChange(
    listener: (event: HostChange) => void,
    options?: { hostId?: string; signal?: AbortSignal },
  ): () => void;
  get: HostCall<Machines["get"]>;
  update: HostCall<Machines["update"]>;
  delete: HostCall<Machines["delete"]>;
  suspend: HostCall<Machines["experimental_suspend"]>;
  resume: HostCall<Machines["experimental_resume"]>;
  reconnect: HostCall<Machines["experimental_reconnect"]>;
  reconcile: HostCall<Machines["experimental_reconcile"]>;
  retryCleanup: HostCall<Machines["experimental_retryCleanup"]>;
  retryUpdate: HostCall<Machines["retryUpdate"]>;
  enrollmentCommand: HostCall<Machines["experimental_getEnrollmentCommand"]>;
  directory: HostCall<Machines["directory"]>;
  discoverRepos: HostCall<Machines["experimental_discoverRepos"]>;
  pathsExist: HostCall<Machines["pathsExist"]>;
  cloneDefaultPath: HostCall<Machines["cloneDefaultPath"]>;
  readonly providerCli: {
    status: HostCall<Machines["providerCliStatus"]>;
    install: HostCall<Machines["installProviderCli"]>;
    start: HostCall<Machines["experimental_startProviderCliInstall"]>;
    readonly jobs: {
      list: HostCall<Jobs["list"]>;
      get: HostCall<Jobs["get"]>;
      wait: HostCall<Jobs["wait"]>;
    };
  };
}

/** Current app data, not a server handle. Empty or failed reads have no data. */
export type ResourceSnapshot<T> =
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "loading" | "notFound"; readonly data: null }
  | {
      readonly status: "error";
      readonly data: null;
      readonly error?: Error;
    };
export interface AppHosts {
  observe(): Observable<
    ResourceSnapshot<Readonly<Awaited<ReturnType<Machines["list"]>>>>
  >;
  observe(
    id: string,
  ): Observable<
    ResourceSnapshot<Awaited<ReturnType<Machines["list"]>>[number]>
  >;
}

type EnvApi = PluginBbSdk["environments"];
type EnvCall<K extends keyof EnvApi> = BoundCall<EnvApi[K], "environmentId">;
export interface Environments {
  onChange(
    listener: (event: ChangeEvent<"environment:changed">) => void,
    options?: { environmentId?: string; signal?: AbortSignal },
  ): () => void;
  list: EnvApi["list"];
  listProviders: EnvApi["listProviders"];
  create: EnvApi["experimental_create"];
  get: EnvCall<"get">;
  update: EnvCall<"update">;
  repos: EnvCall<"experimental_repos">;
  paths: EnvCall<"paths">;
  commit: EnvCall<"commit">;
  cleanup: EnvCall<"experimental_cleanup">;
  archiveThreads: EnvCall<"archiveThreads">;
  delete: EnvCall<"delete">;
}
export interface AppEnvironments {
  observe(
    id: string,
  ): Observable<ResourceSnapshot<Awaited<ReturnType<EnvApi["get"]>>>>;
}

type ProjectApi = PluginBbSdk["projects"];
type ProjectCall<F> = BoundCall<F, "projectId">;
export interface Projects {
  onChange(
    listener: (event: ChangeEvent<"project:changed">) => void,
    options?: { projectId?: string; signal?: AbortSignal },
  ): () => void;
  list: ProjectApi["list"];
  create: ProjectApi["create"];
  get: ProjectCall<ProjectApi["get"]>;
  update: ProjectCall<ProjectApi["update"]>;
  delete: ProjectCall<ProjectApi["delete"]>;
  reorder: ProjectCall<ProjectApi["reorder"]>;
  branches: ProjectCall<ProjectApi["branches"]>;
  commands: ProjectCall<ProjectApi["commands"]>;
  defaultExecutionOptions: ProjectCall<ProjectApi["defaultExecutionOptions"]>;
  newThreadExecution: ProjectCall<ProjectApi["newThreadExecution"]>;
  files: ProjectCall<ProjectApi["files"]>;
  fileContent: ProjectCall<ProjectApi["fileContent"]>;
  paths: ProjectCall<ProjectApi["paths"]>;
  promptHistory: ProjectCall<ProjectApi["promptHistory"]>;
  readonly attachments: {
    copy: ProjectCall<ProjectApi["attachments"]["copy"]>;
    read: ProjectCall<ProjectApi["attachments"]["read"]>;
    upload: ProjectCall<ProjectApi["attachments"]["upload"]>;
  };
  readonly sources: {
    add: ProjectCall<ProjectApi["sources"]["add"]>;
    delete: ProjectCall<ProjectApi["sources"]["delete"]>;
    update: ProjectCall<ProjectApi["sources"]["update"]>;
    readonly folders: {
      add: ProjectCall<ProjectApi["sources"]["experimental_folders"]["add"]>;
      list: ProjectCall<ProjectApi["sources"]["experimental_folders"]["list"]>;
      remove: ProjectCall<
        ProjectApi["sources"]["experimental_folders"]["remove"]
      >;
      update: ProjectCall<
        ProjectApi["sources"]["experimental_folders"]["update"]
      >;
    };
  };
  readonly machineEnvironment: {
    list: ProjectCall<ProjectApi["machineEnvironment"]>;
    replace: ProjectCall<ProjectApi["replaceMachineEnvironment"]>;
    set: ProjectCall<ProjectApi["setMachineEnvironmentVariable"]>;
    delete: ProjectCall<ProjectApi["deleteMachineEnvironmentVariable"]>;
  };
}
export interface AppProjects {
  /** All projects, also the personal one. */
  observe(): Observable<
    ResourceSnapshot<Readonly<Awaited<ReturnType<ProjectApi["list"]>>>>
  >;
  observe(
    id: string,
  ): Observable<ResourceSnapshot<Awaited<ReturnType<ProjectApi["get"]>>>>;
}
