// bb's own services, one row for each. A core domain that moves into a plugin
// provides its contract there and loses its row here.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  accessCalls,
  moreOfSystem,
  pluginCalls,
  serverMoveService,
  skillCalls,
  themeCalls,
  threadSectionCalls,
} from "@get-bb/plugin-sdk/internal/graph-server";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import type {
  Consumer,
  GraphProvider,
} from "@get-bb/plugin-sdk/internal/graph-runtime";
import type {
  CoreEvents,
  ServerParts,
} from "@get-bb/plugin-sdk/internal/graph-server";
import type { Client, Service } from "../contract.js";
import type * as Stable from "../core.js";
import type * as BbOnly from "../bb-only/index.js";
import type * as Tables from "../bb-only/tables.js";
import type * as More from "../services.js";

export interface CoreScope {
  readonly api: BbPluginApi;
  /** Ends when the version that uses the service stops. */
  readonly signal: AbortSignal;
  readonly products: ServerParts["products"];
  readonly background: Client<typeof Stable.Background>;
}

type ServerContracts<M> = {
  [
    K in keyof M as M[K] extends Service<infer Id, infer _M, "server">
      ? Id
      : never
  ]: M[K];
};
type Contracts = ServerContracts<typeof Stable> &
  ServerContracts<typeof More> &
  ServerContracts<typeof BbOnly> &
  ServerContracts<typeof Tables>;
/** Core contracts that a plugin that ships with bb implements. */
const moved = [
  "agent-skills",
  "ai-services",
  "prompt-history",
  "skill-registry",
  "terminals",
] as const;
type CoreServices = {
  readonly [Id in Exclude<keyof Contracts, (typeof moved)[number]>]: (
    scope: CoreScope,
  ) => Client<Contracts[Id]>;
};

/** `bb.sdk` opens once bb listens, but a plugin gets its services before that. */
function later<T extends object>(open: () => T): T {
  return new Proxy({} as T, {
    get: (_, key) => Reflect.get(open(), key),
    has: (_, key) => key in open(),
  });
}

const services: CoreServices = {
  threads({ products }) {
    const threads = products["@bb/threads"];
    return {
      ...threads,
      recheckQueue: () => threads.queue.recheck(),
      sidebarPage: products["@bb/sidebar"].page,
    };
  },
  projects: ({ products }) => ({
    ...products["@bb/projects"],
    sidebarBootstrap: products["@bb/sidebar"].bootstrap,
  }),
  environments: ({ products }) => products["@bb/environments"],
  hosts: ({ api, products }) => ({
    ...products["@bb/hosts"],
    pickFolder: (hostId, options) =>
      products["@bb/dialogs"].pickFolder({ ...options, hostId }),
    ensureSharedPortTunnel: (hostId) =>
      api.hosts.ensureSharedPortTunnel(hostId),
    declareSharedPorts: (hostId, ports) =>
      api.hosts.declareSharedPorts(hostId, ports),
  }),
  agents: ({ products }) => products["@bb/agents"],
  providers: ({ products }) => products["@bb/providers"],
  workspace: ({ products }) => products["@bb/workspace"],
  files: ({ products }) => products["@bb/files"],
  system: ({ api, products, signal }) => ({
    ...products["@bb/system"],
    ...moreOfSystem(() => api.sdk, signal),
  }),
  preferences: ({ products }) => products["@bb/preferences"],
  storage: ({ api: { storage } }) => ({
    kv: storage.kv,
    sqlite: () => storage.database(),
    migrate: (database, statements) => storage.migrate(database, statements),
    directory: () => storage.experimental_directory(),
  }),
  database: ({ api }) =>
    api.internal_DO_NOT_USE_database as Client<typeof Tables.Database>,
  "thread-writes": () => ({}),
  background: ({ background }) => background,
  cli: ({ api }) => api.cli,
  http: ({ products }) => products["@bb/http"],
  server: ({ api, products }) => {
    const server = products["@bb/server"];
    return {
      get appUrl() {
        return server.appUrl;
      },
      get loopbackBaseUrl() {
        return server.loopbackBaseUrl;
      },
      get dataDir() {
        return server.dataDir;
      },
      get tunnelMarker() {
        return api.server.experimental_tunnelMarker;
      },
    };
  },
  mentions: ({ products }) => products["@bb/mentions"],
  interactions: ({ products }) => products["@bb/interactions"],
  "environment-providers": ({ products }) =>
    products["@bb/environmentProviders"],
  "machine-providers": ({ products }) => products["@bb/machineProviders"],
  "server-access": ({ api }) => api.experimental_serverAccess,
  "terminal-shells": ({ api }) => api.internal_DO_NOT_USE_terminalShells,
  lifecycle: ({ api }) => ({
    onInstall: (handler) => api.onInstall(handler),
    experiment: (key) => api.experimental_experiment(key),
  }),
  "plugin-use": ({ api }) => ({
    record: () => api.internal_DO_NOT_USE_recordPluginUse(),
  }),
  plugins: ({ api }) => pluginCalls(() => api.sdk),
  skills: ({ api }) => skillCalls(() => api.sdk),
  theme: ({ api }) => themeCalls(() => api.sdk),
  "thread-sections": ({ api }) => threadSectionCalls(() => api.sdk),
  "desktop-browsers": ({ api }) =>
    later(() => api.sdk.experimental_desktopBrowsers),
  access: ({ api }) => accessCalls(() => api.sdk),
  "server-move": ({ api }) => serverMoveService(() => api.sdk),
  sdk: ({ api }) => later(() => api.sdk),
};

export const coreServiceIds: ReadonlySet<string> = new Set(
  Object.keys(services),
);

/**
 * Every service named by bb: the ones core still provides, which only a plugin
 * that ships with bb may take over, and the ones that moved into a plugin.
 * Another plugin can provide a moved one, but only once the user picks it.
 */
export const coreContractIds: ReadonlySet<string> = new Set([
  ...coreServiceIds,
  ...moved,
]);

/**
 * A call that runs when a version stops is cut off with it. Its cleanup can still
 * call bb: a call that starts after the stop lives until the cleanup is done.
 */
function withCleanup(
  signal: AbortSignal,
  client: object,
  duringCleanup: () => object,
): object {
  if (
    Object.getPrototypeOf(client) !== Object.prototype ||
    !Object.keys(client).length
  )
    return client;
  let last: object | undefined;
  return Object.defineProperties(
    {},
    Object.fromEntries(
      Object.keys(client).map((key) => [
        key,
        {
          enumerable: true,
          get: () =>
            Reflect.get(
              signal.aborted ? (last ??= duringCleanup()) : client,
              key,
            ) as unknown,
        },
      ]),
    ),
  );
}

export function coreProvider(
  service: GraphService,
  scope: (signal: AbortSignal) => Omit<CoreScope, "signal">,
  released: AbortSignal,
): GraphProvider {
  const make = (signal: AbortSignal) =>
    services[service.id as keyof CoreServices]({ ...scope(signal), signal });
  return {
    service,
    client: ({ signal }: Consumer) =>
      withCleanup(signal, make(signal), () => make(released)),
    listen(member, consumer, listener, options, signal) {
      if (service.id === "thread-writes")
        return scope(signal).api.internal_DO_NOT_USE_onThreadWrite(
          member,
          (payload) => {
            if (consumer.live() && !signal.aborted)
              return Reflect.apply(listener, undefined, [payload]);
          },
        );
      if (!consumer.native)
        throw new Error(`"${service.id}/${member}" is not available here`);
      return consumer.native(service, member, listener, options, signal);
    },
  };
}

export const coreEvents: CoreEvents = {
  "threads/changed": "thread.changed",
  "threads/created": "thread.created",
  "threads/active": "thread.active",
  "threads/idle": "thread.idle",
  "threads/failed": "thread.failed",
  "threads/archived": "thread.archived",
  "threads/unarchived": "thread.unarchived",
  "threads/deleted": "thread.deleted",
  "threads/settled": "experimental_thread.settled",
  "threads/read": "experimental_thread.read",
  "threads/parentChanged": "experimental_thread.parentChanged",
  "threads/appended": "experimental_thread.events",
  "threads/turnFailed": "turn.failed",
  "threads/interactionPending": "interaction.pending",
  "threads/messageQueued": "message.queued",
  "threads/messageDispatched": "message.dispatched",
  "threads/messageCancelled": "message.cancelled",
  "threads/beforeDispatch": { decision: "message/beforeDispatch" },
  "threads/beforePurge": { decision: "thread/beforePurge" },
  "projects/changed": "project.changed",
  "environments/changed": "environment.changed",
  "environments/removed": "experimental_environment.removed",
  "hosts/changed": "host.changed",
  "hosts/deleted": "experimental_host.deleted",
  "agents/configure": { decision: "agent/configure" },
  "agents/instructions": { decision: "agent/instructions" },
  "agents/mcpServers": { decision: "agent/mcpServers" },
  "providers/environment": { decision: "provider/environment" },
  "providers/environmentHealth": { decision: "provider/environmentHealth" },
  "terminals/typed": "experimental_terminal.input",
  "system/changed": "system.changed",
  "system/configChanged": "system.configChanged",
  "system/connectionChanged": "connection.changed",
};

export function coreServiceOf(token: string): string | undefined {
  const name = /^@bb\/([^/]+)(?:\/.+)?$/.exec(token)?.[1];
  if (name === undefined) return undefined;
  if (token.includes("/", 4))
    return {
      message: "threads",
      thread: "threads",
      agent: "agents",
      provider: "providers",
    }[name];
  const joined = {
    dialogs: "hosts",
    machineEnvironment: "system",
    platform: "system",
    sidebar: "projects",
    systemSettings: "system",
  }[name];
  if (joined !== undefined) return joined;
  const id = name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
  return coreServiceIds.has(id) ? id : undefined;
}
