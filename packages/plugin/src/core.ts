import type {
  BbPluginApi,
  PluginThreadEventName,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import type * as Graph from "@get-bb/plugin-sdk/internal/graph-types";
import type {
  ChangeEvents,
  DecisionEvents,
} from "@get-bb/plugin-sdk/internal/graph-types";
import type { CoreParts } from "@get-bb/plugin-sdk/internal/core-parts";
import {
  type AppView,
  type Local,
  type Members,
  type NativeEvent,
  type NativeHook,
  type Runtime,
  type Service,
} from "./contract.js";
import { createPart } from "./runtime.js";

export type { Person, Place } from "@get-bb/plugin-sdk/internal/graph-types";

/** A server service whose calls bb validates at its own boundary. */
export type CoreService<
  Id extends string,
  Api extends object,
  More extends Members = {},
  App = never,
> = Service<Id, Locals<Api> & More, "server"> &
  ([App] extends [never] ? unknown : AppView<App>) & {
    readonly extra?: More;
  };
export type Locals<Api extends object> = {
  readonly [K in keyof Api]: Local<Api[K]>;
};

/** The components and hooks of one of bb's own services. */
export type PartsOf<Id extends keyof CoreParts> = CoreParts[Id];
export type PartNames<Id extends keyof CoreParts> = {
  readonly [K in keyof CoreParts[Id]]: K extends `use${string}`
    ? "reactHook"
    : "component";
};

type Declared = Service & { readonly extra?: Members };
type Kinds<M extends Members> = { readonly [K in keyof M]: M[K]["kind"] };
/**
 * Declare a core contract. Only events, hooks and slots exist at runtime: the
 * calls are plain typed functions that the active provider implements.
 */
export function core<S extends Declared>(
  id: S["id"],
  members: Kinds<NonNullable<S["extra"]>>,
  parts?: S["id"] extends keyof CoreParts ? PartNames<S["id"]> : never,
): S {
  return declare(id, { ...members, ...parts }, "server") as S;
}
export function declare(
  id: string,
  members: Readonly<Record<string, string>>,
  on: Runtime,
): Service {
  const service: Service = Object.freeze({
    ...Object.fromEntries(
      Object.keys(members)
        .filter((name) => /^(component|reactHook)$/.test(members[name]!))
        .map((name) => [name, createPart(() => service, name)]),
    ),
    id,
    on,
    core: true,
    members: Object.freeze(
      Object.fromEntries(
        Object.entries(members).map(([name, kind]) => [
          name,
          Object.freeze({ kind, native: true }),
        ]),
      ),
    ),
  }) as unknown as Service;
  return service;
}

type Listener<T> = (payload: T) => void | Promise<void>;
type Happened<E extends PluginThreadEventName> = NativeEvent<
  Listener<PluginThreadEventPayloads[E]>
>;
type Changed<E extends keyof ChangeEvents, Id extends string> = NativeEvent<
  Listener<ChangeEvents[E]>,
  { readonly [K in Id]?: string }
>;

type ThreadMembers = {
  /** A thread, or something shown with it, changed. */
  changed: Changed<"thread", "threadId">;
  created: Happened<"thread.created">;
  active: Happened<"thread.active">;
  idle: Happened<"thread.idle">;
  failed: Happened<"thread.failed">;
  archived: Happened<"thread.archived">;
  unarchived: Happened<"thread.unarchived">;
  deleted: Happened<"thread.deleted">;
  /** One terminal outcome of the work on a thread: completed, failed, cancelled, archived or deleted. */
  settled: Happened<"experimental_thread.settled">;
  read: Happened<"experimental_thread.read">;
  parentChanged: Happened<"experimental_thread.parentChanged">;
  /** New history rows. At most one a second for each thread. */
  appended: Happened<"experimental_thread.events">;
  turnFailed: Happened<"turn.failed">;
  interactionPending: Happened<"interaction.pending">;
  messageQueued: Happened<"message.queued">;
  messageDispatched: Happened<"message.dispatched">;
  messageCancelled: Happened<"message.cancelled">;
  /** Let a message go, hold it with a reason, or reject it. bb collects every reason to wait; the first rejection wins. */
  beforeDispatch: NativeHook<DecisionEvents["message/beforeDispatch"]>;
  /** Finish or refuse work before bb permanently deletes a thread. */
  beforePurge: NativeHook<DecisionEvents["thread/beforePurge"]>;
};
/** Threads, their messages, queue, timeline and history. */
export const Threads: CoreService<
  "threads",
  Graph.Threads &
    Graph.MoreOfThreads & {
      /** Try every held message again, for example when a limit frees up. */
      recheckQueue(): Promise<void>;
    },
  ThreadMembers,
  Graph.ThreadsInApp
> = core("threads", {
  changed: "event",
  created: "event",
  active: "event",
  idle: "event",
  failed: "event",
  archived: "event",
  unarchived: "event",
  deleted: "event",
  settled: "event",
  read: "event",
  parentChanged: "event",
  appended: "event",
  turnFailed: "event",
  interactionPending: "event",
  messageQueued: "event",
  messageDispatched: "event",
  messageCancelled: "event",
  beforeDispatch: "hook",
  beforePurge: "hook",
});

export const Projects: CoreService<
  "projects",
  Graph.Projects & Graph.MoreOfProjects,
  { changed: Changed<"project", "projectId"> },
  Graph.ProjectsInApp
> = core("projects", { changed: "event" });

export const Environments: CoreService<
  "environments",
  Graph.Environments,
  {
    changed: Changed<"environment", "environmentId">;
    removed: Happened<"experimental_environment.removed">;
  },
  Graph.EnvironmentsInApp
> = core("environments", { changed: "event", removed: "event" });

/** Connected machines. */
export const Hosts: CoreService<
  "hosts",
  Graph.Hosts & Graph.MoreOfHosts,
  {
    /** Read again after `reconnected`: bb may have missed changes while it was disconnected. */
    changed: Changed<"host", "hostId">;
    deleted: Happened<"experimental_host.deleted">;
  },
  Graph.HostsInApp
> = core("hosts", { changed: "event", deleted: "event" });

/** Tools, instructions and MCP servers for agents. */
export const Agents: CoreService<
  "agents",
  Graph.Agents,
  {
    configure: NativeHook<DecisionEvents["agent/configure"]>;
    instructions: NativeHook<DecisionEvents["agent/instructions"]>;
    mcpServers: NativeHook<DecisionEvents["agent/mcpServers"]>;
  }
> = core("agents", {
  configure: "hook",
  instructions: "hook",
  mcpServers: "hook",
});

type ForProvider = { readonly providerId: string };
/** Model providers: register one, read the catalog, and add to a provider's environment. */
export const Providers: CoreService<
  "providers",
  Graph.Providers,
  {
    environment: NativeHook<
      DecisionEvents["provider/environment"],
      ForProvider
    >;
    environmentHealth: NativeHook<
      DecisionEvents["provider/environmentHealth"],
      ForProvider
    >;
  },
  Graph.ProvidersInApp
> = core("providers", { environment: "hook", environmentHealth: "hook" });

/** Panes and tabs in the user's window. */
export const Workspace: CoreService<
  "workspace",
  Graph.Workspace,
  {},
  Graph.WorkspaceInApp
> &
  PartsOf<"workspace"> = core(
  "workspace",
  {},
  {
    PanelTabIcon: "component",
    usePanel: "reactHook",
    usePanelTabs: "reactHook",
    useTabTarget: "reactHook",
    useTabVisible: "reactHook",
    usePlace: "reactHook",
    useSplitLayout: "reactHook",
    useBranches: "reactHook",
    useCheckout: "reactHook",
    useEnvironment: "reactHook",
    useEnvironmentProviders: "reactHook",
  },
);

export const Files: CoreService<"files", Graph.Files, {}, Graph.FilesInApp> =
  core("files", {});

/** Shells in bb. The bundled Terminals plugin provides this, so put it in `optional` when your plugin also works without terminals. */
export const Terminals: CoreService<
  "terminals",
  Graph.Terminals,
  {
    /** Someone typed in a terminal. */
    typed: Happened<"experimental_terminal.input">;
  },
  Graph.TerminalsInApp
> = core("terminals", { typed: "event" });

/** bb itself: its version, updates, settings and what it is working on. */
export const System: CoreService<
  "system",
  Graph.System & Graph.MoreOfSystem,
  {
    changed: Changed<"system", never>;
    configChanged: Changed<"config", never>;
    /** The connection that carries these `changed` events went away or came back. After `reconnected`, read again what you keep: a change may have been missed. */
    connectionChanged: Changed<"connection", never>;
  },
  Graph.SystemInApp
> = core("system", {
  changed: "event",
  configChanged: "event",
  connectionChanged: "event",
});

/** UI preferences that sync between the user's devices. */
export const Preferences: CoreService<
  "preferences",
  Graph.Preferences,
  {},
  Graph.PreferencesInApp
> = core("preferences", {});

type PluginStorage = BbPluginApi["storage"];
export interface StorageApi {
  /** JSON values up to 256 KB each, in bb's own database. */
  readonly kv: PluginStorage["kv"];
  /** This plugin's SQLite database. The same open handle every time; bb closes it. */
  readonly sqlite: PluginStorage["database"];
  /** Run each statement once, in order. Append to the list; never edit a shipped statement. */
  readonly migrate: PluginStorage["migrate"];
  /** This plugin's folder for files. */
  readonly directory: PluginStorage["experimental_directory"];
}
export const Storage: CoreService<"storage", StorageApi> = core("storage", {});

/** Long-running services that restart after a crash, and cron schedules. Register them during `apply`. */
export const Background: CoreService<"background", Graph.Background> = core(
  "background",
  {},
);

/** Add a `bb` subcommand. */
export const Cli: CoreService<"cli", BbPluginApi["cli"]> = core("cli", {});

/** HTTP and WebSocket routes under this plugin's own path. */
export const Http: CoreService<
  "http",
  import("@get-bb/plugin-sdk/internal/graph-types").Http
> = core("http", {});

/** Facts about the running server. */
export const Server: CoreService<
  "server",
  import("@get-bb/plugin-sdk/internal/graph-types").Server & Graph.MoreOfServer
> = core("server", {});

/** Who uses this bb, and what the caller may do. */
export const People: CoreService<
  "people",
  import("@get-bb/plugin-sdk/internal/graph-types").People,
  {
    /** Someone joined, left, got another role or name, or opened a thread. */
    changed: Changed<"people", never>;
  },
  import("@get-bb/plugin-sdk/internal/graph-types").PeopleInApp
> = core("people", { changed: "event" });

/** Things a user can @-mention in a message. */
export const Mentions: CoreService<
  "mentions",
  import("@get-bb/plugin-sdk/internal/graph-types").Mentions
> = core("mentions", {});

/** Ask the user a question inside a thread. The app side draws it. */
export const Interactions: CoreService<
  "interactions",
  import("@get-bb/plugin-sdk/internal/graph-types").Interactions,
  {},
  import("@get-bb/plugin-sdk/internal/graph-types").AppInteractions
> = core("interactions", {});
