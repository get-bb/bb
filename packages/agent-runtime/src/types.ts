import type {
  PermissionMode,
  AvailableModel,
  ClientTurnRequestId,
  DynamicTool,
  InstructionMode,
  JsonObject,
  PendingInteractionCreate,
  PendingInteractionResolution,
  PromptInput,
  ProviderFork,
  ProviderRecoveryKind,
  RuntimeThreadExecutionOptions,
  ThreadEvent,
  ToolCallRequest,
  ToolCallResponse,
} from "@bb/domain";
import type {
  ProviderHealthResult,
  CommandListResult,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
  ProviderUsageResult,
  SkillsConfigureRoot,
} from "@bb/provider-bridge-protocol";
import type { RuntimeOpenBackgroundWork } from "./runtime-background-work-state.js";

export type AgentRuntimeShellEnvironment = Record<string, string>;

export interface AgentRuntimeContributedEnvEntry {
  name: string;
  value: string | { serverPath: string };
  source:
    | { plugin: string }
    | {
        core:
          | "machine-git"
          | "machine-environment"
          | "project-environment"
          | "thread-token";
      };
  reason: string;
  recordValue: boolean;
}

export interface AgentRuntimeMcpServer {
  name: string;
  url: string | { serverPath: string };
  headers: Record<string, string>;
  source: { plugin: string };
}

export type AgentRuntimeExecutionOptions = RuntimeThreadExecutionOptions;

export type AgentRuntimeSkillRoot = SkillsConfigureRoot;

export interface AgentRuntimeProcessExitThreadState {
  activeTurnId: string | null;
  pendingTurnStart: boolean;
  providerThreadId: string | null;
  threadId: string;
}

export interface AgentRuntimeProcessExitInfo {
  providerId: string;
  threads: AgentRuntimeProcessExitThreadState[];
  code: number | null;
  expected: boolean;
  signal: string | null;
  stderr: string | null;
}

export interface AgentRuntimeOptions {
  workspacePath: string;

  env?: Record<string, string>;

  shellEnv?: AgentRuntimeShellEnvironment;

  localAccessToken?: () => string | null;

  threadStorageRootPath?: string;

  bridgeBundleDir?: string;
  turnStartWatchdog?: { thresholdMs?: number; intervalMs?: number };
  rateLimitRetry?: { delaysMs?: readonly number[] };
  threadCreation?: { requestTimeoutMs?: number };

  skillRoots?: readonly AgentRuntimeSkillRoot[];

  onEvent: (event: ThreadEvent) => void;

  onToolCall: (
    request: ToolCallRequest,
    signal?: AbortSignal,
  ) => Promise<ToolCallResponse>;

  onInteractiveRequest?: (
    request: PendingInteractionCreate,
    signal: AbortSignal,
  ) => Promise<PendingInteractionResolution>;

  onStderr?: (line: string, threadId?: string) => void;

  onProcessExit?: (info: AgentRuntimeProcessExitInfo) => void;

  onProviderRecovery?: (hint: AgentRuntimeProviderRecoveryHint) => void;
}

export interface AgentRuntimeProviderRecoveryHint {
  providerId: string;
  threadId?: string;
  kind: ProviderRecoveryKind;
  message: string;
  retryable: boolean;
}

export interface AgentRuntimeBridgeLaunch {
  pluginId: string;
  dataDir: string;
  source: { kind: "artifact"; digest: string; artifactPath: string };
  capabilities: {
    providerInstallation: boolean;
    supportsServiceTier: boolean;
    permissionModes: PermissionMode[];
    supportsThreadArchive: boolean;
    supportsThreadRename: boolean;
    fork: ProviderFork;
  };
  providerOptions: JsonObject;
  envPassthrough: readonly string[];
}

export interface EnsureProviderArgs {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  providerId: string;
}

export interface StartThreadArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  projectId: string;
  providerId: string;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  clientRequestId?: ClientTurnRequestId;
  input?: PromptInput[];
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: readonly AgentRuntimeMcpServer[];
  instructionMode?: InstructionMode;
  fork?: {
    sourceProviderThreadId: string;
    sourceProviderCheckpointId?: string;
  };
}

export interface StartThreadResult {
  providerThreadId: string;
}

interface PrepareThreadRewindArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  leaseId: string;
  projectId: string;
  providerId: string;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  sourceProviderThreadId: string;
  retainThroughProviderCheckpoint: string;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: readonly AgentRuntimeMcpServer[];
  instructionMode?: InstructionMode;
}

interface PrepareThreadRewindResult {
  providerThreadId: string;
}

interface DiscardThreadRewindArgs {
  leaseId: string;
}

export interface ResumeThreadArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  projectId?: string;
  providerThreadId: string;
  providerThreadPrompted: boolean;
  providerId: string;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: readonly AgentRuntimeMcpServer[];
  instructionMode?: InstructionMode;
}

export interface ResumeThreadResult {
  providerThreadId: string;
}

export interface RunTurnArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  threadId: string;
  input: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  instructions?: string;
}

export type RunTurnResult = { status: "started" } | { status: "unconfirmed" };

export interface SteerTurnArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  threadId: string;
  expectedTurnId: string;
  input: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  interrupt: boolean;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  instructions?: string;
}

interface SteerTurnAppliedResult {
  status: "steered";
}

interface SteerTurnStaleResult {
  status: "stale";
  activeTurnId: string | null;
}

interface SteerTurnUnconfirmedResult {
  status: "unconfirmed";
}

export type SteerTurnResult =
  | SteerTurnAppliedResult
  | SteerTurnStaleResult
  | SteerTurnUnconfirmedResult;

export interface StopThreadArgs {
  threadId: string;
}

export interface StopThreadResult {
  providerCheckpointId: string | null;
}

export interface AgentRuntimeProviderSession {
  providerId: string;
  providerThreadId: string;
}

export interface WaitForActiveTurnArgs {
  timeoutMs: number;
}

export interface ReapIdleProviderSessionsArgs {
  idleForMs: number;
  nowMs: number;
  runThreadExclusive?: (
    threadId: string,
    work: () => Promise<ReapedIdleProviderSession | null>,
  ) => Promise<ReapedIdleProviderSession | null>;
}

export interface ReapedIdleProviderSession {
  idleForMs: number;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ReapIdleProviderSessionsResult {
  reapedSessions: ReapedIdleProviderSession[];
}

export interface ReconfigureSkillRootsArgs {
  skillRoots: readonly AgentRuntimeSkillRoot[];
}

export interface ReconfigureSkillRootsResult {
  appliedToEveryProvider: boolean;
}

export interface RenameThreadArgs {
  threadId: string;
  title: string;
}

interface ClearThreadGoalArgs {
  threadId: string;
}

interface StopBackgroundTaskArgs {
  threadId: string;
  itemId: string;
}

interface StartMcpSignInArgs {
  threadId: string;
  server: string;
  scope: string | null;
}

interface CompleteMcpSignInArgs {
  threadId: string;
  server: string;
  scope: string | null;
  callbackUrl: string | null;
}

interface ArchiveThreadArgs {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

interface UnarchiveThreadArgs {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ListModelsArgs {
  selectedModel?: string;
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd?: string;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

export interface ListCommandsArgs {
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd: string;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

interface ProviderUsageArgs {
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd?: string;
}

interface ProviderMaintenanceArgs extends ProviderUsageArgs {
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

interface ProviderInstallationStatusArgs extends ProviderMaintenanceArgs {
  requirement?: "thread_rewind";
  checkUpdates?: boolean;
}

export interface AgentRuntime {
  ensureProvider(args: EnsureProviderArgs): Promise<void>;

  startThread(args: StartThreadArgs): Promise<StartThreadResult>;

  prepareThreadRewind(
    args: PrepareThreadRewindArgs,
  ): Promise<PrepareThreadRewindResult>;

  discardThreadRewind(args: DiscardThreadRewindArgs): Promise<void>;

  resumeThread(args: ResumeThreadArgs): Promise<ResumeThreadResult>;

  runTurn(args: RunTurnArgs): Promise<RunTurnResult>;

  steerTurn(args: SteerTurnArgs): Promise<SteerTurnResult>;

  stopThread(args: StopThreadArgs): Promise<StopThreadResult>;

  clearThreadGoal(args: ClearThreadGoalArgs): Promise<{ cleared: boolean }>;

  stopBackgroundTask(
    args: StopBackgroundTaskArgs,
  ): Promise<{ stopped: boolean }>;

  startMcpSignIn(
    args: StartMcpSignInArgs,
  ): Promise<{ authorizationUrl: string | null }>;

  completeMcpSignIn(
    args: CompleteMcpSignInArgs,
  ): Promise<{ signedIn: boolean }>;

  renameThread(args: RenameThreadArgs): Promise<void>;

  archiveThread(args: ArchiveThreadArgs): Promise<void>;

  unarchiveThread(args: UnarchiveThreadArgs): Promise<void>;

  listModels(args: ListModelsArgs): Promise<{
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  }>;

  listCommands(args: ListCommandsArgs): Promise<CommandListResult>;

  providerHealth(args: ProviderMaintenanceArgs): Promise<ProviderHealthResult>;

  providerUsage(args: ProviderUsageArgs): Promise<ProviderUsageResult>;

  providerInstallationStatus(
    args: ProviderInstallationStatusArgs,
  ): Promise<ProviderInstallationStatus>;

  providerInstallationRun(
    args: ProviderMaintenanceArgs & { action: "install" | "update" },
  ): Promise<ProviderInstallationRunResult>;

  listRunningProviders(): string[];

  getActiveTurnId(threadId: string): string | null;

  getActiveTurnRequestIds(threadId: string): string[];

  waitForActiveTurn(
    threadId: string,
    args: WaitForActiveTurnArgs,
  ): Promise<string | null>;

  getProviderSession(threadId: string): AgentRuntimeProviderSession | null;

  reapIdleProviderSessions(
    args: ReapIdleProviderSessionsArgs,
  ): Promise<ReapIdleProviderSessionsResult>;

  hasThread(threadId: string): boolean;

  getLiveThreadIds(): string[];

  hasOpenBackgroundWork(): boolean;

  reconfigureSkillRoots(
    args: ReconfigureSkillRootsArgs,
  ): Promise<ReconfigureSkillRootsResult>;

  listOpenBackgroundWork(): RuntimeOpenBackgroundWork[];

  shutdown(): Promise<void>;
}
