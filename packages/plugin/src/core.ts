import type {
  BbPluginApi,
  PluginThreadEventName,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import type * as Next from "@get-bb/plugin-sdk/next";
import type {
  ChangeEvents,
  DecisionEvents,
} from "@get-bb/plugin-sdk/internal/graph-types";
import {
  type AppView,
  type Local,
  type Members,
  type NativeEvent,
  type NativeHook,
  type Runtime,
  type Service,
} from "./contract.js";

/** A server service whose calls bb validates at its own boundary. */
export type CoreService<
  Id extends string,
  Api extends object,
  More extends Members = {},
  App = never,
> = Service<Id, Locals<Api> & More, "server"> &
  ([App] extends [never] ? unknown : AppView<App>);
export type Locals<Api extends object> = {
  readonly [K in keyof Api]: Local<Api[K]>;
};

type Kinds<M extends Members> = { readonly [K in keyof M]: M[K]["kind"] };
/**
 * Declare a core contract. Only events, hooks and slots exist at runtime: the
 * calls are plain typed functions that the active provider implements.
 */
export function core<
  const Id extends string,
  Api extends object,
  More extends Members = {},
  App = never,
>(id: Id, members: Kinds<More>): CoreService<Id, Api, More, App> {
  return declare(id, members, "server") as CoreService<Id, Api, More, App>;
}
export function declare(
  id: string,
  members: Readonly<Record<string, string>>,
  on: Runtime,
): Service {
  return Object.freeze({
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
export const Threads = core<
  "threads",
  Next.Threads & {
    /** Try every held message again, for example when a limit frees up. */
    recheckQueue(): Promise<void>;
  },
  ThreadMembers,
  Next.AppThreads
>("threads", {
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

export const Projects = core<
  "projects",
  Next.Projects,
  { changed: Changed<"project", "projectId"> },
  Next.AppProjects
>("projects", { changed: "event" });

export const Environments = core<
  "environments",
  Next.Environments,
  {
    changed: Changed<"environment", "environmentId">;
    removed: Happened<"experimental_environment.removed">;
  },
  Next.AppEnvironments
>("environments", { changed: "event", removed: "event" });

/** Connected machines. */
export const Hosts = core<
  "hosts",
  Next.Hosts,
  {
    /** Read again after `reconnected`: bb may have missed changes while it was disconnected. */
    changed: Changed<"host", "hostId">;
    deleted: Happened<"experimental_host.deleted">;
  },
  Next.AppHosts
>("hosts", { changed: "event", deleted: "event" });

/** Tools, instructions and MCP servers for agents. */
export const Agents = core<
  "agents",
  Next.Agents,
  {
    configure: NativeHook<DecisionEvents["agent/configure"]>;
    instructions: NativeHook<DecisionEvents["agent/instructions"]>;
    mcpServers: NativeHook<DecisionEvents["agent/mcpServers"]>;
  }
>("agents", { configure: "hook", instructions: "hook", mcpServers: "hook" });

type ForProvider = { readonly providerId: string };
/** Model providers: register one, read the catalog, and add to a provider's environment. */
export const Providers = core<
  "providers",
  Next.Providers,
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
  Next.AppProviders
>("providers", { environment: "hook", environmentHealth: "hook" });

/** Panes and tabs in the user's window. */
export const Workspace = core<
  "workspace",
  Next.Workspace,
  {},
  Next.AppWorkspace
>("workspace", {});

export const Files = core<"files", Next.Files>("files", {});

export const Terminals = core<
  "terminals",
  Next.Terminals,
  { input: Happened<"experimental_terminal.input"> },
  Next.AppTerminals
>("terminals", { input: "event" });

export const System = core<
  "system",
  Next.System,
  {
    changed: Changed<"system", never>;
    configChanged: Changed<"config", never>;
  },
  Next.AppSystem
>("system", { changed: "event", configChanged: "event" });

/** UI preferences that sync between the user's devices. */
export const Preferences = core<
  "preferences",
  Next.Preferences,
  {},
  Next.AppPreferences
>("preferences", {});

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
export const Storage = core<"storage", StorageApi>("storage", {});

/** Long-running services that restart after a crash, and cron schedules. Register them during `apply`. */
export const Background = core<"background", Next.Background>("background", {});

/** Add a `bb` subcommand. */
export const Cli = core<"cli", BbPluginApi["cli"]>("cli", {});

/** HTTP and WebSocket routes under this plugin's own path. */
export const Http = core<
  "http",
  import("@get-bb/plugin-sdk/internal/graph-types").Http
>("http", {});

/** Facts about the running server. */
export const Server = core<
  "server",
  import("@get-bb/plugin-sdk/internal/graph-types").Server
>("server", {});

/** Things a user can @-mention in a message. */
export const Mentions = core<
  "mentions",
  import("@get-bb/plugin-sdk/internal/graph-types").Mentions
>("mentions", {});

/** Ask the user a question inside a thread. The app side draws it. */
export const Interactions = core<
  "interactions",
  import("@get-bb/plugin-sdk/internal/graph-types").Interactions,
  {},
  import("@get-bb/plugin-sdk/internal/graph-types").AppInteractions
>("interactions", {});
