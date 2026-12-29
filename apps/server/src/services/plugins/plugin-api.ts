import { requestCaller } from "../../request-access.js";
import {
  rpcInvalidationTags,
  type ContractTagDeclarations,
} from "@get-bb/plugin-sdk/internal/rpc-tags";
import { openTables } from "@get-bb/plugin/internal/tables";
import { listenToThreadWrites } from "./plugin-thread-writes.js";
import {
  createThreadEventGate,
  type ThreadEventGate,
} from "@get-bb/plugin-sdk/internal/thread-event-gate";
import {
  environmentCompositionSchema,
  validateServerAccessProviderDeclaration,
  type NormalizedPluginEnvironmentComposition,
  type NormalizedPluginInteractionRequest,
} from "@get-bb/plugin-sdk/internal/host-policy";
import { createMachineBootstrapApi } from "../machines/bootstrap.js";
import type { MachineEnrollments } from "../machines/enrollments.js";
import { listServerAccessProviders } from "./plugin-server-access-registry.js";
import { detachActivePluginToolCallForUserInput } from "./plugin-tool-calls.js";
import { fillPluginPresentation } from "./plugin-presentation.js";
import { pluginDirectory } from "./plugin-directory.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { CronExpressionParser } from "cron-parser";
import {
  deletePluginKvValue,
  getExperiments,
  getPluginKvValue,
  getHost,
  listPluginKvKeys,
  setPluginKvValue,
  type DbConnection,
  type WalCheckpointer,
} from "@bb/db";
import type { ThreadEventItemPresentation } from "@bb/domain";
import type {
  BbPluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginRowPresentation,
  PluginBbSdk,
  PluginAgentToolResult,
  PluginAgents,
  PluginCli,
  PluginCliCommandInfo,
  PluginCliContext,
  PluginCliResult,
  PluginEnvironments,
  PluginHookHandler,
  PluginHookName,
  PluginEvents,
  PluginHttp,
  PluginHttpAuthMode,
  PluginHttpHandler,
  PluginHosts,
  PluginKvStorage,
  PluginLogger,
  PluginMentionItem,
  PluginMentionProviderRegistration,
  PluginMentionSearchContext,
  PluginMentionTrigger,
  PluginMachines,
  PluginAiServices,
  PluginProviderDeclaration,
  ExperimentalPluginMcpServer,
  ExperimentalPluginProviderEnvContext,
  ExperimentalPluginProviderEnvEntry,
  ExperimentalPluginProviderEnvHealth,
  ExperimentalPluginProviderEnvHealthContext,
  ExperimentalPluginWebSocket,
  ExperimentalPluginWebSocketHandler,
  PluginProviders,
  PluginRealtime,
  PluginRpc,
  PluginServerApi,
  PluginSettingDescriptors,
  PluginSettingValue,
  PluginSettings,
  PluginSettingsValues,
  PluginStatusApi,
  PluginStorage,
  PluginThreadEventHandler,
  PluginThreadEventName,
  PluginUi,
  StandardSchemaV1,
  PluginRpcContract,
  ExperimentalPluginRpcHandlerContext,
  PluginAccess,
  PluginRpcAccess,
} from "@get-bb/plugin-sdk";
import {
  KV_VALUE_MAX_BYTES,
  normalizeAgentToolRegistration,
  normalizePluginToolSourceRegistration,
  normalizeCliRegistration,
  normalizeHttpRouteRegistration,
  normalizeInteractionRequest,
  normalizeMentionProviderRegistration,
  normalizeRealtimePayload,
  normalizeRpcRegistration,
  publishRpcMethod,
  normalizeWebSocketRouteRegistration,
  pluginCliCollisionWarning,
  registerSettingDescriptors,
  runPluginStorageMigrations,
  isStandardSchema,
  aiServiceAlreadyRegisteredMessage,
  createPluginHooks,
  createBackgroundRegistrar,
  createProducts,
  validatePluginEnvironmentProviderDeclaration,
  type AnyPluginEnvironmentProviderDeclaration,
  validatePluginMachineProviderDeclaration,
  providerAlreadyRegisteredMessage,
  providerDeclarationIconRefusal,
  providerIconRefusalMessage,
  undeclaredIconProblem,
  createContributionRegistry,
  validateSettingsUpdate,
  validatePluginAiServiceDeclaration,
  validatePluginProviderDeclaration,
} from "@get-bb/plugin-sdk/internal/host-policy";
import type {
  NormalizedPluginAiService,
  NormalizedPluginToolSource,
  NormalizedPluginEnvironmentProvider,
  NormalizedPluginMachineProvider,
  NormalizedPluginProviderDeclaration,
} from "@get-bb/plugin-sdk/internal/host-policy";
import { createRetiredEnvironmentMembers } from "@bb/sdk";
import type {
  BbSdk,
  ThreadForkArgs,
  PluginThreadMetadataListArgs,
  ThreadPluginMetadataArgs,
  ThreadPluginMetadataUpdateArgs,
  ThreadSpawnArgs,
} from "@bb/sdk";
import { requestEnvironmentProviderRecheck } from "./plugin-environment-provider-registry.js";
import { requestServerAccessRecheck } from "./plugin-server-access-registry.js";
import {
  listenOnLocalNetwork,
  releaseLocalNetwork,
} from "../server-routes/local-network.js";
import { createPluginPeople } from "./plugin-people.js";
import {
  createPluginRpcCallerSdk,
  type PluginRpcCallerCredential,
} from "./plugin-rpc-caller.js";
import {
  eventLoopTurnIsSpent,
  nextEventLoopTurn,
  waitForUnspentEventLoopTurn,
} from "../system/event-loop-turn.js";
import type { PluginInteractionResult } from "../interactions/pending-interactions.js";
import type { PluginEventLog } from "./plugin-log.js";
import {
  readPluginSettingsValues,
  writePluginSettingsUpdate,
} from "./plugin-settings.js";

export type {
  BbPluginApi,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginCliCommandInfo,
  PluginCliContext,
  PluginMentionTrigger,
  PluginThreadEventName,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";

export class PluginContextStaleError extends Error {
  constructor(readonly pluginId: string) {
    super(
      `plugin "${pluginId}" used a stale API handle — it was reloaded or disabled; ` +
        `re-entry happens via a fresh factory call`,
    );
    this.name = "PluginContextStaleError";
  }
}

export function isNeedsConfigurationError(error: unknown): error is Error {
  return error instanceof Error && error.name === "NeedsConfigurationError";
}

/**
 * The handler this plugin registered per hook, or null where it registered
 * none. A mapped type over the hook-name union rather than a loose map: a hook
 * added to the contract without an entry here fails to compile, which is what
 * keeps the registry and the contract from drifting.
 */
export type PluginHookRecords = {
  [K in PluginHookName]: PluginHookHandler<K> | null;
};

/** Per-event handler lists recorded by `bb.events.on`; dropped with the handle. */
type PluginThreadEventHandlers = {
  [E in PluginThreadEventName]: Array<PluginThreadEventHandler<E>>;
};

export interface PluginHttpRouteRecord {
  method: string;
  path: string;
  auth: PluginHttpAuthMode;
  oauthScope: string | null;
  open: boolean;
  handler: PluginHttpHandler;
}

export interface PluginWebSocketRouteRecord {
  path: string;
  auth: PluginHttpAuthMode;
  open: boolean;
  handler: ExperimentalPluginWebSocketHandler;
  active: boolean;
  sockets: Set<ExperimentalPluginWebSocket>;
}

export interface PluginRpcHandler {
  whileWatched?: boolean;
  access: PluginRpcAccess | null;
  declarations: ContractTagDeclarations<unknown, unknown>;
  publication: ReturnType<typeof publishRpcMethod>;
  inputSchema: StandardSchemaV1;
  outputSchema: StandardSchemaV1;
  handler: (
    input: unknown,
    context: ExperimentalPluginRpcHandlerContext,
  ) => unknown;
}

export interface PluginAgentToolRecord {
  name: string;
  description: string;
  presentation: PluginRowPresentation | null;
  instructions: string | null;
  alwaysListed: boolean;
  open: boolean;
  inputSchema: unknown;
  parse(
    input: unknown,
  ): { ok: true; value: unknown } | { ok: false; error: string };
  execute(
    params: unknown,
    ctx: PluginAgentToolContext,
  ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
}

export interface PluginMentionProviderRecord {
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
  open: boolean;
  search: (
    ctx: PluginMentionSearchContext,
  ) => PluginMentionItem[] | Promise<PluginMentionItem[]>;
  resolve: PluginMentionProviderRegistration["resolve"];
}

export interface PluginBackgroundServiceRecord {
  name: string;
  start: (signal: AbortSignal) => void | Promise<void>;
}

interface PluginScheduleRecord {
  name: string;
  cron: string;
  fn: () => void | Promise<void>;
}

interface PluginCliRegistrationRecord {
  name: string;
  summary: string;
  commands: PluginCliCommandInfo[];
  rendersHelp: boolean;
  open: boolean;
  run: (
    argv: string[],
    ctx: PluginCliContext,
  ) => PluginCliResult | Promise<PluginCliResult>;
}

type PluginSettingsListener = (
  next: Record<string, PluginSettingValue | undefined>,
  prev: Record<string, PluginSettingValue | undefined>,
) => void;

export interface PluginApiHandle {
  api: BbPluginApi;
  products: ReturnType<typeof createProducts>["bind"];
  disposeHooks: Array<() => void | Promise<void>>;
  /** Handlers recorded by `bb.onInstall`; run once after a fresh install. */
  installHandlers: Array<() => void | Promise<void>>;
  settings: {
    descriptors: PluginSettingDescriptors;
    listeners: PluginSettingsListener[];
  };
  databaseHandles: Database.Database[];
  /** Each experiment key the plugin read, with the value it was given. */
  experimentsRead: Map<string, boolean>;
  threadEventHandlers: PluginThreadEventHandlers;
  /**
   * Holds this plugin's events for a thread its own `threads.spawn` or
   * `threads.fork` call may have created until that call has returned to it.
   */
  threadEventGate: ThreadEventGate;
  /** Shared decision slots for V1 and Context entries. */
  contributions: ReturnType<typeof createContributionRegistry>["records"];
  hooks: PluginHookRecords;
  environmentCompositions: Map<string, NormalizedPluginEnvironmentComposition>;
  environmentProviders: Map<string, NormalizedPluginEnvironmentProvider>;
  machineProviders: Map<string, NormalizedPluginMachineProvider>;
  serverAccessProviders: Map<
    string,
    import("@get-bb/plugin-sdk").ServerAccessProviderDeclaration
  >;
  /** HTTP routes recorded by `bb.http.route`; dropped with the handle. */
  httpRoutes: PluginHttpRouteRecord[];
  websocketRoutes: PluginWebSocketRouteRecord[];
  rpcHandlers: Map<string, PluginRpcHandler>;
  registerRpc: PluginRpc["register"];
  publishEvent(
    channel: string,
    payload: unknown,
    access: PluginAccess | undefined,
  ): void;
  hostWorkerExitHandlers: PluginHostWorkerExitHandler[];
  hostSignalHandlers: PluginHostSignalHandler[];
  backgroundServices: PluginBackgroundServiceRecord[];
  schedules: PluginScheduleRecord[];
  cli: { registration: PluginCliRegistrationRecord | null };
  agentTools: PluginAgentToolRecord[];
  listProviderDeclarations(): NormalizedPluginProviderDeclaration[];
  providerEnvResolvers: ReadonlyMap<string, PluginProviderEnvResolver>;
  providerEnvHealthResolvers: ReadonlyMap<
    string,
    PluginProviderEnvHealthResolver
  >;
  agentConfigurationProvider: PluginAgentConfigurationProvider | null;
  instructionProvider: PluginInstructionProvider | null;
  mcpServersProvider: PluginMcpServersProvider | null;
  toolSource: NormalizedPluginToolSource | null;
  mentionProviders: PluginMentionProviderRecord[];
  readonly canOverlap: boolean;
  activate(): void;
  closeWebSockets(): void;
  invalidate(): void;
}

type PluginHostWorkerExitHandler = (event: {
  hostId: string;
}) => void | Promise<void>;

interface PluginHostSignalHandler {
  signal: string;
  payloadSchema: StandardSchemaV1;
  handler: (event: {
    hostId: string;
    payload: unknown;
  }) => void | Promise<void>;
}

type PluginInstructionProvider = Parameters<
  BbPluginApi["agents"]["contributeInstructions"]
>[0];

type PluginAgentConfigurationProvider = (
  context: PluginAgentConfigurationContext,
) => PluginAgentConfiguration;

type PluginMcpServersProvider = (
  context: PluginAgentConfigurationContext,
) => readonly ExperimentalPluginMcpServer[] | null;

export type PluginProviderEnvResolver = (
  context: ExperimentalPluginProviderEnvContext,
) =>
  | readonly ExperimentalPluginProviderEnvEntry[]
  | Promise<readonly ExperimentalPluginProviderEnvEntry[]>;

export type PluginProviderEnvHealthResolver = (
  context: ExperimentalPluginProviderEnvHealthContext,
) =>
  | ExperimentalPluginProviderEnvHealth
  | null
  | Promise<ExperimentalPluginProviderEnvHealth | null>;

function withPluginThreadAttribution<
  TArgs extends ThreadForkArgs | ThreadSpawnArgs,
>(args: TArgs, pluginId: string): TArgs {
  const attribution: Pick<ThreadSpawnArgs, "origin" | "originPluginId"> =
    args.pluginMetadata !== undefined
      ? { origin: "plugin", originPluginId: pluginId }
      : args.origin === undefined || args.origin === "plugin"
        ? { origin: "plugin", originPluginId: pluginId }
        : { origin: args.origin };
  return { ...args, ...attribution };
}

function threadOperations(
  sdk: BbSdk,
  pluginId: string,
  threadEventGate: ThreadEventGate,
): PluginBbSdk["threads"] {
  return {
    ...sdk.threads,
    async getPluginMetadata(
      args: Omit<ThreadPluginMetadataArgs, "pluginId"> & {
        pluginId?: string;
      },
    ) {
      return sdk.threads.getPluginMetadata({
        ...args,
        pluginId: args.pluginId ?? pluginId,
      });
    },
    async experimental_listPluginMetadata(
      args: Omit<PluginThreadMetadataListArgs, "pluginId"> & {
        pluginId?: string;
      },
    ) {
      return sdk.threads.experimental_listPluginMetadata({
        ...args,
        pluginId: args.pluginId ?? pluginId,
      });
    },
    async updatePluginMetadata(
      args: Omit<ThreadPluginMetadataUpdateArgs, "pluginId"> & {
        pluginId?: string;
      },
    ) {
      return sdk.threads.updatePluginMetadata({
        ...args,
        pluginId: args.pluginId ?? pluginId,
      });
    },
    fork(args: ThreadForkArgs) {
      return threadEventGate.track(() =>
        sdk.threads.fork(withPluginThreadAttribution(args, pluginId)),
      );
    },
    spawn(args: ThreadSpawnArgs) {
      return threadEventGate.track(() =>
        sdk.threads.spawn(withPluginThreadAttribution(args, pluginId)),
      );
    },
    send(args) {
      return sdk.threads.send({ ...args, originPluginId: pluginId });
    },
  };
}

function wrapSdkForPlugin(
  sdk: BbSdk,
  pluginId: string,
  threads: PluginBbSdk["threads"],
): PluginBbSdk {
  return {
    ...sdk,
    threads,
    environments: {
      ...sdk.environments,
      ...createRetiredEnvironmentMembers(sdk.plugins.callRpc),
      experimental_create(args) {
        return sdk.environments.experimental_create(
          args.hold === "user" ? args : { ...args, pluginId },
        );
      },
    },
  };
}

function createStagedRegistrations<
  TDeclaration,
  TNormalized extends { id: string },
  TBinding,
>(options: {
  validate: (declaration: TDeclaration) => TNormalized;
  bind: (id: string) => TBinding;
  isTaken?: (id: string) => boolean;
  registerLive: (
    declaration: TNormalized,
    binding: TBinding,
  ) => { dispose(): void };
  alreadyRegisteredMessage: (id: string) => string;
  assertLive: () => void;
  isActivated: () => boolean;
  disposeHooks: Array<() => void | Promise<void>>;
}): {
  register(declaration: TDeclaration): { dispose(): void };
  flush(): void;
  values(): TNormalized[];
} {
  const entries = new Map<
    string,
    {
      declaration: TNormalized;
      binding: TBinding;
      disposer: { dispose(): void } | null;
      disposed: boolean;
    }
  >();
  return {
    register(declaration) {
      options.assertLive();
      const normalized = options.validate(declaration);
      const binding = options.bind(normalized.id);
      if (entries.has(normalized.id)) {
        throw new Error(options.alreadyRegisteredMessage(normalized.id));
      }
      const entry = {
        declaration: normalized,
        binding,
        disposer: null as { dispose(): void } | null,
        disposed: false,
      };
      if (options.isActivated()) {
        entry.disposer = options.registerLive(normalized, binding);
      } else if (options.isTaken?.(normalized.id) === true) {
        throw new Error(options.alreadyRegisteredMessage(normalized.id));
      }
      entries.set(normalized.id, entry);
      const dispose = (): void => {
        if (entry.disposed) return;
        entry.disposed = true;
        entry.disposer?.dispose();
        if (entries.get(normalized.id) === entry) {
          entries.delete(normalized.id);
        }
      };
      options.disposeHooks.push(dispose);
      return { dispose };
    },
    flush() {
      for (const entry of entries.values()) {
        if (!entry.disposed && entry.disposer === null) {
          entry.disposer = options.registerLive(
            entry.declaration,
            entry.binding,
          );
        }
      }
    },
    values() {
      return [...entries.values()].map((entry) => entry.declaration);
    },
  };
}

const PLUGIN_HOST_CALL_MAX_TIMEOUT_MS = 30 * 60_000;

export function experimentValue(db: DbConnection, key: string): boolean {
  const experiments: Record<string, boolean | undefined> = getExperiments(db);
  return experiments[key] === true;
}

const TABLES_FROM_CORE: Readonly<Record<string, readonly string[]>> = {
  "bb--prompt-history": ["prompt_history_entries"],
  "bb--threads": ["queued_thread_messages"],
};

export function createPluginApi(options: {
  recordPluginUse: () => void;
  /** Only plugins that ship with bb keep tables in its database. */
  bundled: boolean;
  terminalShells: (
    onDispose: (dispose: () => void) => void,
  ) => BbPluginApi["internal_DO_NOT_USE_terminalShells"] | undefined;
  messageDelivery: () =>
    | BbPluginApi["internal_DO_NOT_USE_messageDelivery"]
    | undefined;
  pluginId: string;
  pluginLog: PluginEventLog;
  db: DbConnection;
  dataDir: string;
  walCheckpointer: Pick<WalCheckpointer, "attach" | "detach"> | null;
  getSdk: () => BbSdk | undefined;
  getMachineEnrollments: () => MachineEnrollments;
  getAppUrl: () => string | null;
  tunnelMarker: { header: string; value: string } | null;
  tunnelAccounts: () => { accountIds: string[]; acceptsJoins: boolean };
  getLoopbackBaseUrl: () => string | undefined;
  /**
   * This load's rpc caller token, attached to the plugin's
   * `bb.sdk.plugins.callRpc` requests so handlers see it as the caller.
   * Revoked when the handle is invalidated.
   */
  rpcCaller: PluginRpcCallerCredential;
  invalidateRpc: (tags: readonly string[] | null) => void;
  whileRpcWatched?: (
    method: string,
    handler: Parameters<PluginRpc["experimental_whileWatched"]>[1],
  ) => () => void;
  publishSignal: (
    channel: string,
    payload: unknown,
    access: PluginAccess | undefined,
  ) => void;
  settingsChanged: () => void;
  reportNeedsConfiguration: (message: string) => void;
  isAgentToolNameTaken: (name: string) => string | undefined;
  isEnvironmentProviderIdTaken: (id: string) => string | undefined;
  isMachineProviderIdTaken: (id: string) => string | undefined;
  reportRegistrationProblem: (message: string) => void;
  /**
   * Schedules a re-attempt of every plugin-queued row
   * (`bb.experimental_hooks.recheck`). Coalescing, pacing and the walk
   * itself belong to the queue; this only asks for it.
   */
  requestQueueDrain: () => void;
  /**
   * The names this plugin's manifest declares under
   * `bb.branding.experimental_icons`: what a namespaced glyph
   * (`"<pluginId>/<name>"`) in a tool presentation or a provider icon must
   * name. Empty when the manifest declares none.
   */
  declaredIconNames: ReadonlySet<string>;
  brandingIcon: string | undefined;
  requestInteraction: (
    args: Omit<NormalizedPluginInteractionRequest, "presentation"> & {
      presentation: ThreadEventItemPresentation;
      signal?: AbortSignal;
    },
  ) => Promise<PluginInteractionResult>;
  ensureSharedPortTunnel: PluginHosts["ensureSharedPortTunnel"];
  validateSharedPortDeclaration: (
    hostId: string,
    ports: readonly number[],
  ) => readonly number[];
  declareSharedPorts: PluginHosts["declareSharedPorts"];
  replaceDeclaredSharedPorts: (
    declarations: readonly {
      hostId: string;
      ports: readonly number[];
    }[],
  ) => void;
  callPluginHost: (args: {
    contract: PluginRpcContract;
    method: string;
    input: unknown;
    hostId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<unknown>;
  registerProvider: (declaration: NormalizedPluginProviderDeclaration) => {
    dispose(): void;
  };
  registerAiService: (declaration: NormalizedPluginAiService) => {
    dispose(): void;
  };
  isProviderIdTaken: (providerId: string) => boolean;
  assertProviderRegistrable: (providerId: string) => void;
}): PluginApiHandle {
  const {
    pluginId,
    pluginLog,
    db,
    dataDir,
    walCheckpointer,
    getSdk,
    getAppUrl,
    tunnelMarker,
    tunnelAccounts,
    getLoopbackBaseUrl,
    rpcCaller,
    publishSignal,
    invalidateRpc: optionsInvalidate,
    settingsChanged,
    reportNeedsConfiguration,
    isAgentToolNameTaken,
    reportRegistrationProblem,
    requestQueueDrain,
    declaredIconNames,
    brandingIcon,
    requestInteraction,
    ensureSharedPortTunnel,
    validateSharedPortDeclaration,
    declareSharedPorts,
    replaceDeclaredSharedPorts,
    callPluginHost,
    registerProvider,
    registerAiService,
    isProviderIdTaken,
    assertProviderRegistrable,
  } = options;
  let invalidated = false;
  let activated = false;
  let wrappedSdk: PluginBbSdk | undefined;
  let caller: BbSdk | undefined;
  function callerSdk() {
    assertLive();
    const loopbackBaseUrl = getLoopbackBaseUrl();
    if (!getSdk() || loopbackBaseUrl === undefined) {
      throw new Error(
        "bb.sdk is not available until the server is listening — " +
          "use it inside handlers, services, or timers, not at factory load time",
      );
    }
    return (caller ??= createPluginRpcCallerSdk({
      baseUrl: loopbackBaseUrl,
      token: rpcCaller.token,
    }));
  }
  let operations: PluginBbSdk["threads"] | undefined;
  function callerThreads() {
    const sdk = callerSdk();
    return (operations ??= threadOperations(sdk, pluginId, threadEventGate));
  }
  function callerProducts() {
    const sdk = callerSdk();
    return (wrappedSdk ??= wrapSdkForPlugin(sdk, pluginId, callerThreads()));
  }
  let pendingNeedsConfiguration: string | null = null;
  const pendingRegistrationProblems: string[] = [];
  const pendingSharedPorts = new Map<string, readonly number[]>();
  let declaredPorts = false;
  const pendingWatches: Array<() => void> = [];
  const disposeHooks: Array<() => void | Promise<void>> = [];
  const installHandlers: Array<() => void | Promise<void>> = [];
  const settingsRecord: PluginApiHandle["settings"] = {
    descriptors: {},
    listeners: [],
  };
  const databaseHandles: Database.Database[] = [];
  const threadEventGate = createThreadEventGate();
  const threadEventHandlers: PluginThreadEventHandlers = {
    "experimental_thread.events": [],
    "experimental_thread.parentChanged": [],
    "experimental_thread.read": [],
    "experimental_terminal.input": [],
    "experimental_host.deleted": [],
    "experimental_environment.removed": [],
    "thread.created": [],
    "thread.active": [],
    "thread.idle": [],
    "thread.failed": [],
    "thread.archived": [],
    "thread.deleted": [],
    "interaction.pending": [],
    "message.queued": [],
    "message.dispatched": [],
    "turn.failed": [],
    "message.cancelled": [],
    "experimental_thread.settled": [],
    "thread.unarchived": [],
  };
  const environmentCompositions = new Map<
    string,
    NormalizedPluginEnvironmentComposition
  >();
  const environmentProviders = new Map<
    string,
    NormalizedPluginEnvironmentProvider
  >();
  const machineProviders = new Map<string, NormalizedPluginMachineProvider>();
  const serverAccessProviders = new Map<
    string,
    import("@get-bb/plugin-sdk").ServerAccessProviderDeclaration
  >();
  const httpRoutes: PluginHttpRouteRecord[] = [];
  const websocketRoutes: PluginWebSocketRouteRecord[] = [];
  const rpcHandlers = new Map<string, PluginRpcHandler>();
  const hostWorkerExitHandlers: PluginHostWorkerExitHandler[] = [];
  const hostSignalHandlers: PluginHostSignalHandler[] = [];
  const backgroundServices: PluginBackgroundServiceRecord[] = [];
  const schedules: PluginScheduleRecord[] = [];

  let staleError: PluginContextStaleError | undefined;
  function stale(): PluginContextStaleError {
    staleError ??= new PluginContextStaleError(pluginId);
    return staleError;
  }

  function assertLive(): void {
    if (invalidated) throw stale();
  }

  function emitLog(
    level: "debug" | "info" | "warn" | "error",
    message: string,
  ): void {
    pluginLog[level](pluginId, message);
  }
  const log: PluginLogger = {
    debug: (message) => emitLog("debug", message),
    info: (message) => emitLog("info", message),
    warn: (message) => emitLog("warn", message),
    error: (message) => emitLog("error", message),
  };

  async function requestInput(
    request: Parameters<PluginUi["requestInput"]>[0],
    requestOptions?: Parameters<PluginUi["requestInput"]>[1],
  ) {
    assertLive();
    const normalized = normalizeInteractionRequest(request);
    const glyph = normalized.presentation?.icon?.glyph;
    const iconProblem =
      glyph === undefined
        ? null
        : undeclaredIconProblem(pluginId, declaredIconNames, glyph);
    if (iconProblem !== null) {
      throw new Error(`ui.requestInput presentation.icon ${iconProblem}`);
    }
    const pending = requestInteraction({
      ...normalized,
      presentation: fillPluginPresentation({
        declared: normalized.presentation,
        brandingIcon,
        label: {
          pending: `Waiting for ${normalized.title}`,
          completed: `Submitted ${normalized.title}`,
        },
      }),
      signal: requestOptions?.signal,
    });
    if (!requestOptions?.signal?.aborted) {
      detachActivePluginToolCallForUserInput();
    }
    return pending;
  }

  const kv: PluginKvStorage = {
    async get(key) {
      assertLive();
      if (eventLoopTurnIsSpent()) {
        await waitForUnspentEventLoopTurn();
        assertLive();
      }
      const raw = getPluginKvValue(db, pluginId, key);
      if (raw === undefined) return undefined;
      return JSON.parse(raw);
    },
    async set(key, value) {
      assertLive();
      const json = JSON.stringify(value);
      if (json === undefined) {
        throw new Error(`kv value for "${key}" is not JSON-serializable`);
      }
      const bytes = Buffer.byteLength(json, "utf8");
      if (bytes > KV_VALUE_MAX_BYTES) {
        throw new Error(
          `kv value for "${key}" is ${bytes} bytes; the limit is ${KV_VALUE_MAX_BYTES} (256KB). ` +
            `Store large data in storage.database() instead.`,
        );
      }
      setPluginKvValue(db, pluginId, key, json);
      if (eventLoopTurnIsSpent()) await nextEventLoopTurn();
    },
    async delete(key) {
      assertLive();
      deletePluginKvValue(db, pluginId, key);
      if (eventLoopTurnIsSpent()) await nextEventLoopTurn();
    },
    async list(kvPrefix) {
      assertLive();
      if (eventLoopTurnIsSpent()) {
        await waitForUnspentEventLoopTurn();
        assertLive();
      }
      return listPluginKvKeys(db, pluginId, kvPrefix);
    },
  };

  let databaseHandle: Database.Database | undefined;
  const storage: PluginStorage = {
    kv,
    database() {
      assertLive();
      if (databaseHandle?.open) return databaseHandle;
      if (databaseHandle) {
        const index = databaseHandles.indexOf(databaseHandle);
        if (index !== -1) databaseHandles.splice(index, 1);
        void walCheckpointer?.detach(databaseHandle);
      }
      const databasePath = pluginDirectory(dataDir, pluginId, "data.db");
      mkdirSync(dirname(databasePath), { recursive: true });
      const database = new Database(databasePath);
      database.pragma("auto_vacuum = INCREMENTAL");
      database.pragma("journal_mode = WAL");
      database.pragma("busy_timeout = 5000");
      walCheckpointer?.attach(database);
      databaseHandle = database;
      databaseHandles.push(database);
      return database;
    },
    migrate(database, statements) {
      assertLive();
      runPluginStorageMigrations(database, statements);
    },
    experimental_directory() {
      assertLive();
      const directory = pluginDirectory(dataDir, pluginId, "files");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      return directory;
    },
  };

  const settings: PluginSettings = {
    define(descriptors) {
      assertLive();
      const validated = registerSettingDescriptors(
        settingsRecord.descriptors,
        descriptors as Record<string, unknown>,
      );
      type Values = PluginSettingsValues<typeof descriptors>;
      return {
        async get() {
          assertLive();
          return (await readPluginSettingsValues({
            db,
            dataDir,
            pluginId,
            descriptors: validated,
          })) as Values;
        },
        async experimental_set(values) {
          assertLive();
          const rawValues: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(values)) {
            rawValues[key] = value;
          }
          const errors = validateSettingsUpdate(validated, rawValues);
          if (errors.length > 0) {
            throw new Error(errors.join("; "));
          }
          const storeArgs = {
            db,
            dataDir,
            pluginId,
            descriptors: settingsRecord.descriptors,
          };
          const prev = await readPluginSettingsValues(storeArgs);
          await writePluginSettingsUpdate({ ...storeArgs, values: rawValues });
          const next = await readPluginSettingsValues(storeArgs);
          if (JSON.stringify(next) !== JSON.stringify(prev)) {
            for (const listener of settingsRecord.listeners) {
              try {
                listener(next, prev);
              } catch (error) {
                emitLog(
                  "warn",
                  `settings onChange listener failed: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
            if (activated) settingsChanged();
          }
          return (await readPluginSettingsValues({
            db,
            dataDir,
            pluginId,
            descriptors: validated,
          })) as Values;
        },
        onChange(listener) {
          assertLive();
          settingsRecord.listeners.push(listener as PluginSettingsListener);
        },
      };
    },
  };

  const http: PluginHttp = {
    experimental_caller(context) {
      assertLive();
      return requestCaller(context, db, dataDir);
    },
    route(method, path, handler, opts) {
      assertLive();
      const route = normalizeHttpRouteRegistration(
        method,
        path,
        handler,
        opts,
        httpRoutes,
      );
      httpRoutes.push({ ...route, handler });
    },
    experimental_websocket(path, handler, opts) {
      assertLive();
      const route = normalizeWebSocketRouteRegistration(
        path,
        handler,
        opts,
        websocketRoutes,
      );
      websocketRoutes.push({
        ...route,
        handler,
        active: true,
        sockets: new Set(),
      });
    },
  };

  const registerRpc: PluginRpc["register"] = (contract, handlers, options) => {
    assertLive();
    for (const [name, record] of normalizeRpcRegistration(
      contract,
      handlers,
      rpcHandlers,
      options,
    ))
      rpcHandlers.set(name, record);
  };
  const rpc: PluginRpc = {
    experimental_whileWatched(method, handler) {
      assertLive();
      const record = rpcHandlers.get(method);
      if (!record) throw new Error(`Unknown RPC method: ${method}`);
      if (record.whileWatched)
        throw new Error(`RPC producer already registered: ${method}`);
      const watch = options.whileRpcWatched;
      if (!watch) throw new Error("RPC watching is unavailable");
      record.whileWatched = true;
      const start = () => {
        disposeHooks.push(watch(method, handler));
      };
      if (activated) start();
      else pendingWatches.push(start);
    },
    experimental_invalidate(tags) {
      assertLive();
      optionsInvalidate(rpcInvalidationTags.parse(tags));
    },
    experimental_invalidateAll() {
      assertLive();
      optionsInvalidate(null);
    },
    register: registerRpc,
  };

  const publishEvent: PluginApiHandle["publishEvent"] = (
    channel,
    payload,
    access,
  ) => {
    assertLive();
    publishSignal(channel, normalizeRealtimePayload(channel, payload), access);
  };
  const realtime: PluginRealtime = {
    publish: (channel, payload) => publishEvent(channel, payload, undefined),
  };

  const background = createBackgroundRegistrar(
    assertLive,
    backgroundServices,
    schedules,
    (expression) => {
      CronExpressionParser.parse(expression);
    },
  );

  const agentTools: PluginAgentToolRecord[] = [];
  const providerRegistrations = createStagedRegistrations({
    validate: (declaration: PluginProviderDeclaration) => {
      const normalized = validatePluginProviderDeclaration(declaration);
      const refusal = providerDeclarationIconRefusal(
        pluginId,
        declaredIconNames,
        normalized,
      );
      if (refusal !== null) {
        throw new Error(refusal);
      }
      if (normalized.experimental_placement !== "server") {
        assertProviderRegistrable(normalized.id);
      }
      return normalized;
    },
    bind: () => undefined,
    isTaken: isProviderIdTaken,
    registerLive: registerProvider,
    alreadyRegisteredMessage: providerAlreadyRegisteredMessage,
    assertLive,
    isActivated: () => activated,
    disposeHooks,
  });
  const registry = createContributionRegistry(assertLive);
  const { records: contributions } = registry;
  const { providerEnvResolvers, providerEnvHealthResolvers } = contributions;
  let toolSource: NormalizedPluginToolSource | null = null;

  const agents: PluginAgents = {
    ...registry.agents,
    experimental_registerToolSource(source) {
      assertLive();
      if (toolSource !== null) {
        throw new Error("agent tool source is already registered");
      }
      toolSource = normalizePluginToolSourceRegistration({
        pluginId,
        declaredIconNames,
        source,
      });
    },
    registerTool(tool: {
      name: string;
      description: string;
      instructions?: string;
      presentation?: PluginRowPresentation;
      experimental_alwaysListed?: boolean;
      access?: "everyone";
      parameters: unknown;
      execute(
        params: never,
        ctx: PluginAgentToolContext,
      ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    }) {
      assertLive();
      const record = normalizeAgentToolRegistration({
        pluginId,
        declaredIconNames,
        tool,
      });
      const owner = isAgentToolNameTaken(record.name);
      if (owner !== undefined) {
        const problem = `tool "${record.name}" is already registered by plugin "${owner}" — not registered`;
        if (activated) reportRegistrationProblem(problem);
        else pendingRegistrationProblems.push(problem);
        return;
      }
      if (agentTools.some((existing) => existing.name === record.name)) {
        throw new Error(`tool "${record.name}" is already registered`);
      }
      agentTools.push(record);
    },
  };

  const mentionProviders: PluginMentionProviderRecord[] = [];
  const ui: PluginUi = {
    requestInput,
    registerMentionProvider(provider) {
      assertLive();
      mentionProviders.push(
        normalizeMentionProviderRegistration(provider, mentionProviders),
      );
    },
  };

  const cliRecord: PluginApiHandle["cli"] = { registration: null };
  const cli: PluginCli = {
    register(registration) {
      assertLive();
      cliRecord.registration = normalizeCliRegistration(
        registration,
        cliRecord.registration !== null,
      );
    },
  };

  const status: PluginStatusApi = {
    needsConfiguration(message) {
      assertLive();
      const normalized =
        typeof message === "string" && message.length > 0
          ? message
          : "needs configuration";
      if (activated) reportNeedsConfiguration(normalized);
      else pendingNeedsConfiguration = normalized;
    },
  };

  const server: PluginServerApi = {
    get experimental_appUrl(): string | null {
      assertLive();
      return getAppUrl();
    },
    get loopbackBaseUrl(): string {
      assertLive();
      const baseUrl = getLoopbackBaseUrl();
      if (baseUrl === undefined) {
        throw new Error(
          "bb.server.loopbackBaseUrl is not available until the server is listening — " +
            "use it inside handlers, services, or timers, not at factory load time",
        );
      }
      return baseUrl;
    },
    get experimental_tunnelMarker(): { header: string; value: string } {
      assertLive();
      if (tunnelMarker === null) {
        throw new Error(
          "bb.server.experimental_tunnelMarker is not available in this plugin host",
        );
      }
      return tunnelMarker;
    },
    experimental_tunnelAccounts() {
      assertLive();
      return tunnelAccounts();
    },
    get experimental_dataDir(): string {
      assertLive();
      return dataDir;
    },
  };

  const hosts: PluginHosts = {
    experimental_client({ contract, experimental_signals }) {
      assertLive();
      return {
        async call(method, input, callOptions) {
          assertLive();
          if (!activated) {
            throw new Error(
              "host plugin calls are unavailable during factory registration; call from a handler, service, or timer",
            );
          }
          if (typeof method !== "string" || contract[method] === undefined) {
            throw new Error(`unknown host rpc method "${String(method)}"`);
          }
          if (
            typeof callOptions !== "object" ||
            callOptions === null ||
            typeof callOptions.hostId !== "string" ||
            callOptions.hostId.length === 0
          ) {
            throw new Error(`host rpc method "${method}" requires a host id`);
          }
          return callPluginHost({
            contract,
            method,
            input,
            hostId: callOptions.hostId,
            ...(callOptions.signal === undefined
              ? {}
              : { signal: callOptions.signal }),
            ...(callOptions.timeoutMs === undefined
              ? {}
              : {
                  timeoutMs: Math.min(
                    Math.max(1_000, Math.floor(callOptions.timeoutMs)),
                    PLUGIN_HOST_CALL_MAX_TIMEOUT_MS,
                  ),
                }),
          });
        },
        experimental_onWorkerExit(handler) {
          assertLive();
          if (typeof handler !== "function") {
            throw new Error("host worker exit subscription requires a handler");
          }
          hostWorkerExitHandlers.push(handler);
          let subscribed = true;
          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostWorkerExitHandlers.indexOf(handler);
            if (index >= 0) hostWorkerExitHandlers.splice(index, 1);
          };
        },
        experimental_onSignal(signal, handler) {
          assertLive();
          const descriptor = experimental_signals?.[signal];
          if (
            typeof signal !== "string" ||
            signal.length === 0 ||
            typeof descriptor !== "object" ||
            descriptor === null ||
            !isStandardSchema(descriptor.payload)
          ) {
            throw new Error(`unknown host signal "${String(signal)}"`);
          }
          if (typeof handler !== "function") {
            throw new Error("host signal subscription requires a handler");
          }
          const record: PluginHostSignalHandler = {
            signal,
            payloadSchema: descriptor.payload,
            handler,
          };
          hostSignalHandlers.push(record);
          let subscribed = true;
          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostSignalHandlers.indexOf(record);
            if (index >= 0) hostSignalHandlers.splice(index, 1);
          };
        },
      };
    },
    ensureSharedPortTunnel(hostId) {
      assertLive();
      return ensureSharedPortTunnel(hostId);
    },
    declareSharedPorts(hostId, ports) {
      assertLive();
      declaredPorts = true;
      if (activated) declareSharedPorts(hostId, ports);
      else {
        pendingSharedPorts.set(
          hostId,
          validateSharedPortDeclaration(hostId, ports),
        );
      }
    },
  };
  const events: PluginEvents = {
    on(event, handler) {
      assertLive();
      const handlers = threadEventHandlers[event];
      if (handlers === undefined) {
        throw new Error(
          `unknown event "${String(event)}" — supported events: ${Object.keys(
            threadEventHandlers,
          ).join(", ")}`,
        );
      }
      handlers.push(handler);
    },
  };

  const hooks = createPluginHooks(assertLive, (hook) => {
    if (hook === "message.dispatch") requestQueueDrain();
  });
  const providers: PluginProviders = {
    register: providerRegistrations.register,
    ...registry.providers,
  };

  const experimental_environments: PluginEnvironments = {
    register(
      declaration:
        | AnyPluginEnvironmentProviderDeclaration
        | NormalizedPluginEnvironmentComposition,
    ) {
      assertLive();
      if ("machineProviderId" in declaration) {
        const composition = environmentCompositionSchema.parse(declaration);
        const problem =
          composition.icon === null
            ? null
            : undeclaredIconProblem(
                pluginId,
                declaredIconNames,
                composition.icon,
              );
        if (problem !== null)
          throw new Error(providerIconRefusalMessage(composition.id, problem));
        const owner = options.isEnvironmentProviderIdTaken(composition.id);
        if (owner !== undefined)
          throw new Error(
            `environment provider "${composition.id}" is already registered by plugin "${owner}"`,
          );
        if (environmentProviders.has(composition.id))
          throw new Error(
            "Environment ID is already registered as a concrete provider",
          );
        environmentCompositions.set(composition.id, composition);
        return;
      }
      if (environmentCompositions.has(declaration.id))
        throw new Error(
          "Environment ID is already registered as a composition",
        );
      const provider =
        validatePluginEnvironmentProviderDeclaration(declaration);
      if (provider.apiVersion === 1) {
        const problem = `environment provider "${provider.id}" uses the version-1 provider API, which bb still runs but will remove. Declare apiVersion: 2 and use locate(), branchName() and setup()`;
        if (activated) reportRegistrationProblem(problem);
        else pendingRegistrationProblems.push(problem);
      }
      const problem =
        provider.icon === null
          ? null
          : undeclaredIconProblem(pluginId, declaredIconNames, provider.icon);
      if (problem !== null)
        throw new Error(providerIconRefusalMessage(provider.id, problem));
      const owner = options.isEnvironmentProviderIdTaken(provider.id);
      if (owner !== undefined) {
        throw new Error(
          `environment provider "${provider.id}" is already registered by plugin "${owner}"`,
        );
      }
      environmentProviders.set(provider.id, provider);
    },
    async recheck() {
      assertLive();
      requestEnvironmentProviderRecheck(options.pluginId);
    },
  };

  const releaseListeners = () => releaseLocalNetwork(serverAccessProviders);
  const experimental_serverAccess: import("@get-bb/plugin-sdk").PluginServerAccess =
    {
      register(declaration) {
        assertLive();
        const provider = validateServerAccessProviderDeclaration(declaration);
        if (
          serverAccessProviders.has(declaration.id) ||
          listServerAccessProviders().some(
            (entry) =>
              entry.provider.id === declaration.id &&
              entry.pluginId !== pluginId,
          )
        ) {
          throw new Error(
            `Server access provider "${declaration.id}" is already registered`,
          );
        }
        serverAccessProviders.set(provider.id, provider);
      },
      recheck() {
        assertLive();
        requestServerAccessRecheck(options.pluginId);
      },
      listenOn(addresses) {
        assertLive();
        const listening = listenOnLocalNetwork(
          serverAccessProviders,
          addresses,
        );
        if (!disposeHooks.includes(releaseListeners))
          disposeHooks.push(releaseListeners);
        return listening;
      },
    };

  const enrollmentApi: MachineEnrollments = {
    clearPending(key) {
      assertLive();
      options.getMachineEnrollments().clearPending(key);
    },
    prepare(request) {
      assertLive();
      return options.getMachineEnrollments().prepare(request);
    },
    waitForConnection(request) {
      assertLive();
      return options.getMachineEnrollments().waitForConnection(request);
    },
  };
  const experimental_machines: PluginMachines = {
    ...createMachineBootstrapApi(enrollmentApi),
    async getResource(hostId) {
      assertLive();
      return getHost(db, hostId)?.resource ?? null;
    },
    register(declaration) {
      assertLive();
      const provider = validatePluginMachineProviderDeclaration(declaration);
      const problem = undeclaredIconProblem(
        pluginId,
        declaredIconNames,
        provider.icon,
      );
      if (problem !== null) {
        throw new Error(providerIconRefusalMessage(provider.id, problem));
      }
      const owner = options.isMachineProviderIdTaken(provider.id);
      if (owner !== undefined) {
        throw new Error(
          `machine provider "${provider.id}" is already registered by plugin "${owner}"`,
        );
      }
      machineProviders.set(provider.id, provider);
    },
  };

  const aiServiceRegistrations = createStagedRegistrations({
    validate: validatePluginAiServiceDeclaration,
    bind: () => null,
    registerLive: (declaration) => registerAiService(declaration),
    alreadyRegisteredMessage: aiServiceAlreadyRegisteredMessage,
    assertLive,
    isActivated: () => activated,
    disposeHooks,
  });
  const experimental_aiServices: PluginAiServices = {
    register: aiServiceRegistrations.register,
  };

  const experimentsRead = new Map<string, boolean>();

  const api: BbPluginApi = {
    experimental_experiment(key) {
      assertLive();
      const value = experimentValue(options.db, key);
      experimentsRead.set(key, value);
      return value;
    },
    internal_DO_NOT_USE_recordPluginUse() {
      assertLive();
      options.recordPluginUse();
    },
    get internal_DO_NOT_USE_database() {
      assertLive();
      if (!options.bundled)
        throw new Error(
          "Only plugins that ship with bb can keep tables in its database for now. Use Storage.",
        );
      return openTables({
        pluginId,
        database: db,
        adopted: TABLES_FROM_CORE[pluginId],
        assertLive,
      });
    },
    internal_DO_NOT_USE_onThreadWrite(event, listener) {
      assertLive();
      if (!options.bundled)
        throw new Error(
          "Only plugins that ship with bb can listen while bb saves a thread for now. Use the events of Threads.",
        );
      const stop = listenToThreadWrites(db, {
        event,
        listener,
        onError: (error) =>
          log.error(
            `thread-writes/${event}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
          ),
      });
      disposeHooks.push(stop);
      return stop;
    },
    internal_DO_NOT_USE_people: createPluginPeople(db, assertLive),
    get internal_DO_NOT_USE_messageDelivery() {
      assertLive();
      const delivery = options.messageDelivery();
      if (delivery === undefined) throw new Error("This bb sends no messages");
      return delivery;
    },
    get internal_DO_NOT_USE_terminalShells() {
      assertLive();
      const shells = options.terminalShells((dispose) => {
        disposeHooks.push(dispose);
      });
      if (shells === undefined) throw new Error("This bb runs no terminals");
      return shells;
    },
    pluginId,
    log,
    settings,
    storage,
    http,
    rpc,
    realtime,
    background,
    cli,
    agents,
    providers,
    ui,
    events,
    experimental_hooks: hooks.api,
    experimental_environments,
    experimental_machines,
    experimental_serverAccess,
    status,
    server,
    hosts,
    experimental_aiServices,
    get sdk(): PluginBbSdk {
      return callerProducts();
    },
    onDispose(hook) {
      assertLive();
      disposeHooks.push(hook);
    },
    onInstall(handler) {
      assertLive();
      if (typeof handler !== "function") {
        throw new Error("onInstall expects a function");
      }
      installHandlers.push(handler);
    },
  };

  return {
    api,
    products: createProducts(
      callerProducts,
      threadEventHandlers["experimental_thread.events"],
      {
        agents,
        providers,
        ui,
        realtime,
        experimental_hooks: hooks.api,
        experimental_environments,
        experimental_machines,
        http,
        server,
      },
    ).bind,
    disposeHooks,
    installHandlers,
    settings: settingsRecord,
    databaseHandles,
    experimentsRead,
    threadEventHandlers,
    threadEventGate,
    contributions,
    hooks: hooks.records,
    environmentCompositions,
    environmentProviders,
    machineProviders,
    serverAccessProviders,
    httpRoutes,
    websocketRoutes,
    rpcHandlers,
    registerRpc,
    publishEvent,
    hostWorkerExitHandlers,
    hostSignalHandlers,
    backgroundServices,
    schedules,
    cli: cliRecord,
    agentTools,
    listProviderDeclarations: providerRegistrations.values,
    providerEnvResolvers,
    providerEnvHealthResolvers,
    get agentConfigurationProvider() {
      return contributions.agentConfigurationProvider;
    },
    get instructionProvider() {
      return contributions.instructionProvider;
    },
    get mcpServersProvider() {
      return contributions.mcpServersProvider;
    },
    get toolSource() {
      return toolSource;
    },
    mentionProviders,
    get canOverlap() {
      return (
        backgroundServices.length === 0 &&
        providerRegistrations.values().length === 0 &&
        aiServiceRegistrations.values().length === 0 &&
        !declaredPorts
      );
    },
    activate() {
      if (activated) return;
      assertLive();
      replaceDeclaredSharedPorts(
        [...pendingSharedPorts].map(([hostId, ports]) => ({ hostId, ports })),
      );
      providerRegistrations.flush();
      aiServiceRegistrations.flush();
      for (const start of pendingWatches.splice(0)) start();
      activated = true;
      const cliWarning = cliRecord.registration
        ? pluginCliCollisionWarning(pluginId, cliRecord.registration.name)
        : null;
      if (cliWarning) emitLog("warn", cliWarning);
      pendingSharedPorts.clear();
      for (const problem of pendingRegistrationProblems) {
        reportRegistrationProblem(problem);
      }
      pendingRegistrationProblems.length = 0;
      if (pendingNeedsConfiguration !== null) {
        reportNeedsConfiguration(pendingNeedsConfiguration);
        pendingNeedsConfiguration = null;
      }
    },
    closeWebSockets() {
      for (const route of websocketRoutes) {
        route.active = false;
        for (const socket of route.sockets) {
          try {
            socket.close(1012, "Plugin reloaded or disabled");
          } catch (error) {
            emitLog(
              "warn",
              `websocket ${route.path} close failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    },
    invalidate() {
      invalidated = true;
      rpcCaller.revoke();
    },
  };
}
