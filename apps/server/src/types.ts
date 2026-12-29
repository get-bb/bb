import type { PromptHistory } from "./services/prompt-history.js";
import type { ThreadTitles } from "./services/threads/thread-titles.js";
import type { StoredTimelines } from "./services/threads/stored-timelines.js";
import type { CustomProviderModel } from "@bb/config/bb-app-managed-config";
import type { DbConnection, WalCheckpointer } from "@bb/db";
import type { FeatureFlags, ProviderNativeSkillRoots } from "@bb/domain";
import type { Logger } from "@bb/logger";
import type { PendingInteractionLifecycle } from "./services/interactions/pending-interactions.js";
import type { MachineAuthService } from "./services/machine-auth.js";
import type { ThreadTokens } from "./services/threads/thread-tokens.js";
import type { ScheduledAppUpdateService } from "./services/system/app-update-schedule.js";
import type { CliCommandService } from "./services/system/cli-command.js";
import type { AppVersionService } from "./services/system/app-version.js";
import type { BbAppManagedConfigReloader } from "./services/system/bb-app-managed-config.js";
import type { TelemetryService } from "./services/system/telemetry.js";
import type { AgentSkills } from "./services/skills/agent-skills.js";
import type { SkillRegistry } from "./services/skills/skill-registry.js";
import type { TerminalSessions } from "./services/terminals/terminal-sessions.js";
import type { MessageQueue } from "./services/threads/message-queue.js";
import type { TerminalShells } from "./services/terminals/terminal-shells.js";
import type { LifecycleDedupers } from "./lifecycle-dedupers.js";
import type { NotificationHub } from "./ws/hub.js";
import type { WatchInterestCoordinator } from "./ws/watch-interests.js";
import type { HostSharedPortCoordinator } from "./ws/host-shared-ports.js";
import type { SkillTreeRegistry } from "./services/skills/injected-skills.js";
import type { ProviderRegistryService } from "./services/providers/provider-registry.js";
import type { AiServices } from "./services/ai/ai-services.js";
import type { PluginHostArtifactRegistry } from "./services/plugins/plugin-host-artifact-registry.js";
import type { ProjectSkillIndexCache } from "./services/skills/skill-listing.js";
import type { ProviderLiveCommandsCache } from "./services/providers/provider-live-commands.js";
import type { AccessService } from "./services/access/access-service.js";

export type ServerLogger = Pick<Logger, "debug" | "error" | "info" | "warn">;

export interface ServerRuntimeConfig {
  appVersion: string;
  builtinSkillsRootPath: string;
  customModels: CustomProviderModel[];
  dataDir: string;
  featureFlags: FeatureFlags;
  hostDaemonPort: number;
  inheritedSkillsRootPaths: string[];
  isDevelopment: boolean;
  performanceDiagnosticsAvailable: boolean;
  marketplaceUrl: string;
  serverPort: number;
  sharedSkillRoots: ProviderNativeSkillRoots;
  appUrl?: string;
  devAppPort?: number;
  launchId?: string;
}

export interface AppDeps {
  config: ServerRuntimeConfig;
  db: DbConnection;
  hub: NotificationHub;
  lifecycleDedupers: LifecycleDedupers;
  logger: ServerLogger;
  machineAuth: MachineAuthService;
  threadTokens: ThreadTokens;
  pendingInteractions: PendingInteractionLifecycle;
  providerRegistry: ProviderRegistryService;
  pluginHostArtifacts: PluginHostArtifactRegistry;
  projectSkillIndexes: ProjectSkillIndexCache;
  providerLiveCommands: ProviderLiveCommandsCache;
  aiServices: AiServices;
  agentSkills: AgentSkills;
  threadTitles: ThreadTitles;
  messageQueue: MessageQueue;
  skillRegistry: SkillRegistry;
  promptHistory: PromptHistory;
  storedTimelines: StoredTimelines;
  skillTreeRegistry: SkillTreeRegistry;
  telemetry: TelemetryService;
  terminalSessions: TerminalSessions;
  terminalShells: TerminalShells;
  watchInterests: WatchInterestCoordinator;
  sharedPorts: HostSharedPortCoordinator;
  walCheckpointer: WalCheckpointer;
}

export interface ServerAppDeps extends AppDeps {
  access: AccessService;
  appUpdate: ScheduledAppUpdateService;
  appVersion: AppVersionService;
  bbAppManagedConfig: BbAppManagedConfigReloader;
  cliCommand: CliCommandService;
}

export type WorkSessionDeps = Pick<
  AppDeps,
  | "config"
  | "db"
  | "hub"
  | "logger"
  | "lifecycleDedupers"
  | "machineAuth"
  | "threadTokens"
  | "providerRegistry"
  | "pluginHostArtifacts"
  | "agentSkills"
  | "threadTitles"
  | "aiServices"
  | "skillTreeRegistry"
  | "telemetry"
>;

export type LoggedWorkSessionDeps = WorkSessionDeps & Pick<AppDeps, "logger">;

export type LoggedPendingInteractionWorkSessionDeps = WorkSessionDeps &
  Pick<AppDeps, "logger" | "pendingInteractions" | "terminalSessions">;
