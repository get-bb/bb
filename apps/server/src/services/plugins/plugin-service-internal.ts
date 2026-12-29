import type { PromptHistory } from "../prompt-history.js";
import type { EnvironmentRemoval, DynamicToolNamespace } from "@bb/domain";
import type { MachineEnrollmentService } from "../machines/machine-services.js";
import type { AiServices } from "../ai/ai-services.js";
import type { MessageQueue } from "../threads/message-queue.js";
import type { ThreadTitles } from "../threads/thread-titles.js";
import type { AgentSkills } from "../skills/agent-skills.js";
import type { SkillRegistry } from "../skills/skill-registry.js";
import type { TerminalSessions } from "../terminals/terminal-sessions.js";
import type { DbConnection, HostRow, WalCheckpointer } from "@bb/db";
import type {
  DynamicTool,
  PendingInteraction,
  Thread,
  ThreadQueuedMessage,
} from "@bb/domain";
import type {
  HostDaemonConnectTunnelIdentity,
  HostDaemonContributedEnvEntry,
} from "@bb/host-daemon-contract";
import type {
  PluginApplyUpdateResult,
  PluginRuntimeStatus,
} from "@bb/server-contract";
import type { ServerLogger } from "../../types.js";
import type { TelemetryService } from "../system/telemetry.js";
import type { NotificationHub } from "../../ws/hub.js";
import type {
  BundledPluginRegistration,
  RetiredBundledPlugin,
} from "./builtin-registry.js";
import type { PluginManifest } from "./manifest.js";
import type {
  PluginApiHandle,
  PluginBackgroundServiceRecord,
  PluginMentionTrigger,
} from "./plugin-api.js";
import type { HostSharedPortCoordinator } from "../../ws/host-shared-ports.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import type { ServerBridgeRuntime } from "../providers/server-bridge-runtime.js";
import type { experimental_PluginServerBridgeFactory as PluginServerBridgeFactory } from "@get-bb/plugin-sdk";
import type { PluginHostArtifactRegistry } from "./plugin-host-artifact-registry.js";

type PluginServiceState = "running" | "backoff" | "stopped";

export interface ServiceRuntime {
  record: PluginBackgroundServiceRecord;
  state: PluginServiceState;
  controller: AbortController | null;
  current: Promise<void> | null;
  restartTimer: NodeJS.Timeout | null;
  consecutiveCrashes: number;
  startedAt: number;
  disposed: boolean;
}

export interface LoadedPlugin {
  pluginId: string;
  manifest: PluginManifest;
  handle: PluginApiHandle;
  services: ServiceRuntime[];
  moduleRootUrls: Set<string>;
  hostArtifact: PluginHostArtifactSnapshot | null;
  stopping: AbortController;
  released: AbortController;
  invocations: Set<Promise<void>>;
}

export interface PluginHostArtifactSnapshot {
  path: string;
  byteLength: number;
  digest: string;
  generation: string;
}

export interface PluginServiceDeps {
  machineEnrollments?: MachineEnrollmentService;
  db: DbConnection;
  sharedPorts?: Pick<
    HostSharedPortCoordinator,
    | "declareSharedPorts"
    | "validateSharedPortDeclaration"
    | "replaceDeclarationsForOwner"
    | "clearDeclarationsForOwner"
  >;
  ensureSharedPortTunnel?: (
    hostId: string,
  ) => Promise<HostDaemonConnectTunnelIdentity>;
  providerRegistry?: ProviderRegistryService;
  serverBridges?: {
    create(args: {
      factory: PluginServerBridgeFactory;
      providerId: string;
      reportProblem: (message: string) => void;
    }): ServerBridgeRuntime;
    registered(providerId: string): void;
  };
  pluginHostArtifacts?: PluginHostArtifactRegistry;
  aiServices: AiServices;
  agentSkills?: Pick<AgentSkills, "connect">;
  skillRegistry?: Pick<SkillRegistry, "connect">;
  promptHistory?: Pick<PromptHistory, "connect">;
  threadTitles?: Pick<ThreadTitles, "connect">;
  messageQueue?: Pick<MessageQueue, "connect" | "delivery">;
  terminalSessions?: Pick<TerminalSessions, "connect" | "shellsFor">;
  onSettingsChanged?: (pluginId: string) => void;
  onPluginsChanged?: () => void;
  /**
   * Fired after a plugin stops being a registered owner — disabled or
   * uninstalled, but *not* reloaded. Core state keyed by `plugin:<id>` (queue
   * rows waiting on it) is cleared here instead of waiting for a sweep.
   */
  onPluginUnregistered?: (pluginId: string) => void;
  /**
   * Backs `bb.experimental_hooks.recheck()`: schedules a re-attempt of
   * every plugin-queued row. Omitted only by isolated plugin tests, which have
   * no thread queue — the call is then a no-op, exactly as it was when core
   * drove this signal itself and no app had registered a listener.
   */
  requestQueueDrain?: () => void;
  /** Thread DTO assembly for lifecycle events + plugin-signal broadcast +
   * the `plugins-changed` system broadcast on lifecycle completion. */
  hub: Pick<
    NotificationHub,
    | "getDaemonSessionIdForHost"
    | "notifyPluginSignal"
    | "notifySystem"
    | "notifyPluginChanged"
    | "onWatchedTargets"
  >;
  logger: ServerLogger;
  walCheckpointer?: Pick<WalCheckpointer, "attach" | "detach">;
  telemetry: TelemetryService;
  pendingInteractions?: Pick<
    import("../interactions/pending-interactions.js").PendingInteractionLifecycle,
    | "requestPluginInteraction"
    | "interruptPluginInteractions"
    | "interruptOwnedPluginInteractions"
    | "setPluginDirectory"
  >;
  getAppUrl?: () => string | null;
  tunnelMarker?: { header: string; value: string };
  tunnelAccounts?: () => { accountIds: string[]; acceptsJoins: boolean };
  dataDir: string;
  appVersion: string;
  bundledPlugins?: readonly BundledPluginRegistration[];
  retiredBundledPlugins?: readonly RetiredBundledPlugin[];
  watchBuiltinPluginSources?: boolean;
  loadTimeoutMs?: number;
  preparationTimeoutMs?: number;
  /** How long an install waits for `bb.onInstall` handlers. Defaults to 30s. */
  installHandlerTimeoutMs?: number;
  serviceStopTimeoutMs?: number;
  serviceRestartBaseMs?: number;
  mentionSearchTimeoutMs?: number;
  mentionResolveTimeoutMs?: number;
  providerEnvResolveTimeoutMs?: number;
  stabilizationWindowMs?: number;
  artifactRetentionMs?: number;
  now?: () => number;
  scheduleStabilizationWindow?: (
    durationMs: number,
    onElapsed: () => void,
  ) => () => void;
  scheduleUpdateCheck?: (
    delayMs: number,
    onElapsed: () => Promise<void>,
  ) => () => void;
  afterPluginRollbackStateRestored?: (args: {
    pluginId: string;
    snapshotId: string;
  }) => Promise<void>;
  afterArtifactPromoted?: (args: {
    pluginId: string;
    artifactId: string;
    path: string;
  }) => Promise<void>;
  onArtifactMaterialize?: (args: { path: string }) => void;
  callPluginHost?: (args: {
    pluginId: string;
    contract: import("@get-bb/plugin-sdk").PluginRpcContract;
    method: string;
    input: unknown;
    hostId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    artifact: PluginHostArtifactSnapshot;
  }) => Promise<unknown>;
  disposePluginHost?: (args: {
    pluginId: string;
    generation: string;
  }) => Promise<void>;
}

export interface PluginAgentToolContribution {
  pluginId: string;
  tool: DynamicTool;
  instructions: string | null;
}

export interface PluginInstructionContribution {
  pluginId: string;
  provider: (ctx: { threadId: string; projectId: string }) => string | null;
}

export interface PluginResolvedAgentConfiguration {
  tools: PluginAgentToolContribution[];
  /** Every namespace the plugins' tool sources listed, sorted by name, also
   * those no tool in `tools` uses. */
  toolNamespaces: DynamicToolNamespace[];
  selectedSkillIdsByPlugin: ReadonlyMap<string, ReadonlySet<string>>;
  dynamicInstructions: Array<{ pluginId: string; text: string }>;
}

export interface PluginResolvedMcpServer {
  name: string;
  url: string | { serverPath: string };
  headers: Record<string, string>;
  source: { plugin: string };
}

export interface PluginResolvedProviderEnv {
  entries: HostDaemonContributedEnvEntry[];
}

export interface PluginResolvedProviderEnvHealth {
  label: string;
  statusMessage: string;
}

export interface PluginMentionProviderContribution {
  pluginId: string;
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
}

export interface PluginMentionSearchItem {
  itemId: string;
  title: string;
  subtitle: string | null;
  icon: string | null;
}

export interface PluginMentionSearchGroup {
  pluginId: string;
  providerId: string;
  label: string;
  items: PluginMentionSearchItem[];
}

export type PluginMentionResolveResult =
  | {
      ok: true;
      context: string;
      images: Array<
        | { type: "image"; url: string; context?: string }
        | { type: "localImage"; path: string; context?: string }
      >;
    }
  | { ok: false; error: string };

export interface PluginThreadEventEmitter {
  emitEnvironmentRemoved(removal: EnvironmentRemoval): void;
  emitThreadEvents(threadId: string): void;
  emitTerminalInput(
    terminal: import("@bb/server-contract").TerminalSession,
  ): void;
  emitHostDeleted(host: HostRow): void;
  emitThreadCreated(thread: Thread): void;
  emitThreadActive(thread: Thread): void;
  emitThreadIdle(thread: Thread): void;
  emitThreadFailed(thread: Thread): void;
  emitThreadArchived(thread: Thread): void;
  emitThreadUnarchived(thread: Thread): void;
  emitThreadParentChanged(
    thread: Thread,
    previousParentThreadId: string | null,
  ): void;
  emitThreadDeleted(thread: Thread): void;
  emitThreadRead(threadId: string): void;
  emitInteractionPending(thread: Thread, interaction: PendingInteraction): void;
  /**
   * Queue lifecycle. The row is already in its new state when these fire; the
   * DTO is built once and shared by every listener, exactly like the thread
   * events above.
   */
  emitMessageQueued(entry: ThreadQueuedMessage): void;
  emitMessageDispatched(entry: ThreadQueuedMessage): void;
  emitMessageCancelled(entry: ThreadQueuedMessage): void;
  /**
   * A turn on this thread failed and the thread has already landed in `error`.
   * Takes the id alone: the payload is read from the failed turn's own records,
   * and only when a plugin is listening.
   */
  emitTurnFailed(threadId: string): void;
}

export type PluginWireLookup<T> =
  | { outcome: "unknown-plugin" }
  | {
      outcome: "not-running";
      status: PluginRuntimeStatus;
      detail: string | null;
    }
  | { outcome: "not-found" }
  | { outcome: "found"; value: T; owner: LoadedPlugin };

export type PluginApplyUpdateOutcome =
  | { ok: true; result: PluginApplyUpdateResult }
  | { ok: false; error: string };
