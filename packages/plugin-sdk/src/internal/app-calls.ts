// The calls that core services have in the app: the same ones as on the server,
// made with the app's SDK, next to the live values that the app reads.
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { AppThreads, AppProducts, Observable } from "../client.js";
import type { AppWorkspace, Workspace, WorkspaceThread } from "../workspace.js";
import type {
  MoreOfHosts,
  MoreOfProjects,
  MoreOfThreads,
  PromptHistory,
} from "./graph-types.js";
import type { Files } from "../files.js";
import type {
  AppProviders,
  AppProviderModelsOptions,
  AppProviderRoute,
  Providers,
} from "../providers.js";
import type { AppPreferences, Preferences } from "../preferences.js";
import type {
  AppEnvironments,
  AppHosts,
  AppProjects,
  Environments,
  Hosts,
  Projects,
} from "../resources.js";
import type { AppSystem, System } from "../system.js";
import type { AppTerminals, Terminals } from "../terminals.js";
import type { Threads } from "../threads.js";
import { fileService } from "./files.js";
import { providerCalls } from "./providers.js";
import {
  environmentResources,
  hostResources,
  projectResources,
  type ResolveSdk,
} from "./resources.js";
import {
  moreOfSystem,
  preferenceService,
  systemService,
  type MoreOfSystem,
} from "./system.js";
import { wrapAppAction } from "./app-actions.js";
import {
  accessCalls,
  pluginCalls,
  skillCalls,
  themeCalls,
  threadSectionCalls,
} from "./more-services.js";
import { aiServiceClient } from "./next-system.js";
import { serverMoveService } from "./server-move.js";
import { terminalService } from "./terminals.js";
import { threadService } from "./threads.js";
import { workspaceService } from "./workspace.js";

type Calls<T> = Omit<T, "onChange" | "onConfigChange">;
type ThreadCalls = Omit<Calls<Threads>, "events" | "queue"> & {
  readonly events: Omit<Threads["events"], "follow">;
  readonly queue: Omit<Threads["queue"], "recheck">;
};
type Followed<Value, Call extends (...args: never[]) => unknown> = Value &
  PromiseLike<Awaited<ReturnType<Call>>>;

export type ThreadsInApp = ThreadCalls & MoreOfThreads & AppThreads;
export type ProjectsInApp = Calls<Projects> & MoreOfProjects & AppProjects;
export type EnvironmentsInApp = Calls<Environments> & AppEnvironments;
export interface HostsInApp extends Calls<Hosts>, AppHosts {
  /** Open this computer's own folder dialog. */
  pickFolder(
    hostId: string,
    options?: { signal?: AbortSignal },
  ): ReturnType<MoreOfHosts["pickFolder"]>;
}
export type SystemInApp = Omit<Calls<System>, "guide"> &
  MoreOfSystem &
  AppSystem;
export interface WorkspaceInApp extends Omit<AppWorkspace, "thread"> {
  thread(
    id: string,
  ): ReturnType<AppWorkspace["thread"]> &
    Pick<WorkspaceThread, "pane" | "tabs">;
}
export type PreferencesInApp = Preferences & AppPreferences;
export type TerminalsInApp = Terminals & AppTerminals;
export type FilesInApp = Files;
/** Await `models`, `state` and `usage` to read once, or follow them with `useObserve`. */
export interface ProvidersInApp
  extends
    Pick<Providers, "catalog" | "list" | "states" | "setEnabled">,
    Pick<AppProviders, "observe"> {
  models(
    providerId: string,
    options?: AppProviderModelsOptions,
  ): Followed<ReturnType<AppProviders["models"]>, Providers["models"]>;
  state(
    providerId: string,
    options?: AppProviderRoute,
  ): Followed<ReturnType<AppProviders["state"]>, Providers["state"]>;
  usage(
    providerId: string,
    options?: { hostId?: string },
  ): Followed<ReturnType<AppProviders["usage"]>, Providers["usage"]>;
}

const onServer = () => {
  throw new Error("Only a server entry can do this");
};
function threads(
  sdk: ResolveSdk,
  signal: AbortSignal,
): ThreadCalls & MoreOfThreads {
  const {
    onChange: _,
    events: { follow: _follow, ...events },
    queue: { recheck: _recheck, ...queue },
    ...calls
  } = threadService(sdk, signal, true, { follow: onServer, recheck: onServer });
  return {
    ...calls,
    events,
    queue,
    sidebarPage: async (options) => sdk().threads.sidebarPage(options),
  };
}
function withoutListeners<T extends object>(service: T): Calls<T> {
  const {
    onChange: _,
    onConfigChange: _config,
    ...calls
  } = service as T & { onChange?: unknown; onConfigChange?: unknown };
  return calls;
}

function followed(
  name: string,
  source: Observable<unknown>,
  args: readonly unknown[],
  read: () => Promise<unknown>,
) {
  return {
    key: name + ":" + JSON.stringify(args),
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener: () => void) => source.subscribe(listener),
    then: (
      resolve?: (value: unknown) => unknown,
      reject?: (error: unknown) => unknown,
    ) => read().then(resolve, reject),
  };
}
function providers(
  sdk: ResolveSdk,
  signal: AbortSignal,
  live: AppProviders | undefined,
): object {
  const { catalog, list, states, setEnabled, ...reads } = providerCalls(
    sdk,
    signal,
  );
  if (!live) return { catalog, list, states, setEnabled };
  const both =
    (name: "models" | "state" | "usage") => (id: string, options?: object) =>
      followed(
        "providers." + name,
        (live[name] as (id: string, options?: object) => Observable<unknown>)(
          id,
          options,
        ),
        [id, options],
        () =>
          (reads[name] as (id: string, options?: object) => Promise<unknown>)(
            id,
            options,
          ),
      );
  return {
    catalog,
    list,
    states,
    setEnabled,
    models: both("models"),
    state: both("state"),
    usage: both("usage"),
  };
}

type Make = (
  sdk: ResolveSdk,
  signal: AbortSignal,
  products: Partial<AppProducts>,
) => object;
/** An area of the SDK as it is. It opens when a plugin first uses it. */
const area =
  (name: keyof PluginBbSdk): Make =>
  (sdk) =>
    new Proxy(
      {},
      {
        get: (_, key) => Reflect.get(sdk()[name], key) as unknown,
        has: (_, key) => key in sdk()[name],
      },
    );
const calls: Readonly<Record<string, Make>> = {
  threads,
  projects: (sdk, signal) =>
    ({
      ...withoutListeners(projectResources(sdk, signal, true)),
      sidebarBootstrap: async (options) =>
        sdk().projects.sidebarBootstrap(options),
    }) satisfies Calls<Projects> & MoreOfProjects,
  environments: (sdk, signal) =>
    withoutListeners(environmentResources(sdk, signal, true)),
  hosts: (sdk, signal, products) =>
    ({
      ...withoutListeners(hostResources(sdk, signal, true)),
      async pickFolder(hostId, options) {
        const dialogs = products["@bb/dialogs"];
        if (!dialogs)
          throw new Error("The folder dialog is not available in this app");
        return dialogs.pickFolder({ ...options, hostId });
      },
    }) satisfies Omit<HostsInApp, "observe">,
  providers: (sdk, signal, products) =>
    providers(sdk, signal, products["@bb/providers"]),
  files: fileService,
  terminals: (sdk, signal) => terminalService(sdk, signal, true),
  system(sdk, signal) {
    const { guide: _, ...system } = systemService(sdk, signal);
    return { ...withoutListeners(system), ...moreOfSystem(sdk, signal) };
  },
  workspace: workspaceService,
  "ai-services": aiServiceClient,
  "server-move": serverMoveService,
  "prompt-history": (sdk): PromptHistory => ({
    list: async (options) => sdk().experimental_promptHistory.list(options),
    ofProject: async (projectId, options) =>
      sdk().projects.promptHistory({ ...options, projectId }),
    ofThread: async (threadId, options) =>
      sdk().threads.promptHistory({ ...options, threadId }),
  }),
  theme: themeCalls,
  access: accessCalls,
  "desktop-browsers": area("experimental_desktopBrowsers"),
  preferences: preferenceService,
  plugins: pluginCalls,
  skills: skillCalls,
  "thread-sections": threadSectionCalls,
};

/** The app's own way to open a thread, with the panes and tabs of the server next to it. */
export function workspaceInApp(
  product: AppWorkspace,
  calls: Workspace,
): WorkspaceInApp {
  return wrapAppAction(product, (inner) =>
    Object.freeze({
      ...inner,
      thread(id: string) {
        const thread = inner.thread(id);
        const { pane, tabs } = calls.thread(id);
        return { ...thread, pane, tabs: { ...tabs, ...thread.tabs } };
      },
    }),
  ) as WorkspaceInApp;
}

export function appCalls(
  id: string,
  products: Partial<AppProducts> | undefined,
  signal: AbortSignal,
): object | undefined {
  const sdk = products?.["@bb/sdk"];
  if (!sdk || !Object.hasOwn(calls, id)) return undefined;
  const open = () => {
    signal.throwIfAborted();
    return sdk as unknown as PluginBbSdk;
  };
  return calls[id]!(open, signal, products);
}
