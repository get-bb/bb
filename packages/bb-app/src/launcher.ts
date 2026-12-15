#!/usr/bin/env node
import { readLocalAccessTokenSync } from "@bb/config/local-access-token";
import {
  hostToolchain,
  nodeNetworkArgs,
  spawnHostProcess as spawn,
} from "@bb/process-utils";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { relayDesktopAppUpdates } from "@bb/config/desktop-app-update";
import { announceDesktopRuntimeReady } from "@bb/config/desktop-runtime-ready";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnLoggedProcess } from "./logged-process.js";
import {
  formatServerMovedNotice,
  startMovedResponder,
  type MovedResponder,
  type StartMovedResponderArgs,
} from "./moved-responder.js";
import { mutateManagedJsonFile } from "@bb/config/managed-json-file";
import { access, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  bbAppRuntimeVerifyTokens,
  claimBbAppRuntimeFile,
  clearOwnBbAppRuntimeFile,
  formatBbAppRuntimeFilePath,
  readBbAppRuntimeFile,
} from "@bb/config/app-runtime-file";
import {
  isProcessRunning,
  stopVerifiedProcess,
} from "@bb/config/verified-process-stop";
import {
  findMachineServiceFile,
  HOST_DAEMON_AUTH_REJECTED_EXIT_CODE,
  HOST_DAEMON_RESTART_EXIT_CODE,
  MACHINE_INSTALLER_ENV_NAME,
} from "@bb/config/machine-service";
import {
  formatServerServiceProgram,
  readServerServiceProgram,
  SERVER_SERVICE_PROGRAM_ENV_NAME,
  type ServerServiceProgram,
} from "@bb/config/server-service";
import {
  hasProcessExited,
  waitForProcessExit,
  waitForProcessExitWithTimeout,
  type ChildProcessExitResult,
} from "@bb/config/child-process-exit";
import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_ENV_NAME,
  APP_SURFACE_WEB,
  parseAppSurface,
  type AppSurface,
} from "@bb/config/app-surface";
import {
  BB_APP_MANAGED_CONFIG_KEYS,
  bbAppManagedEnvFileSchema,
  formatBbAppConfigPath,
  formatBbAppEnvPath,
  parseBbAppManagedConfig,
  REMOVED_AI_SERVICE_CONFIG_KEYS,
  REMOVED_AI_SERVICE_CONFIG_MESSAGE,
  type BbAppManagedConfig,
  type BbAppManagedConfigKey,
  type BbAppManagedConfigValues,
  type BbAppManagedEnvConfig,
  type BbAppManagedEnvFile,
} from "@bb/config/bb-app-managed-config";
import {
  formatClientConfigPath,
  normalizeClientServerOrigin,
  parseClientConfig,
  type ClientConfig,
} from "@bb/config/client-config";
import { validateLogLevel } from "@bb/config/log-level";
import { validateOptionalUrl } from "@bb/config/public-url";
import { parseServerBindHost, type ServerBindHost } from "@bb/config/server";
import { toOptionalString } from "@bb/config/strings";
import {
  BB_PROD_HOST_DAEMON_PORT,
  BB_LOOPBACK_HOST,
  BB_PROD_SERVER_PORT,
  parseDataDirEnvValue,
  parsePortValue,
  resolveConfiguredDataDir,
  resolveDataDirDatabasePath,
  resolvePortFromEnv,
  resolveProdDataDir,
  stripThreadContextEnv,
} from "@bb/config/runtime";
import {
  readServerImportFile,
  readServerMovedFile,
  type ServerMovedFile,
} from "@bb/server-archive";
import {
  APP_UPDATE_MODE_ENV_NAME,
  APP_UPDATE_SHIM_PROTOCOL_ENV_NAME,
  APP_UPDATE_SHIM_PROTOCOL_VERSION,
  appUpdateModeSchema,
  type AppRevision,
  type AppUpdateMode,
} from "@bb/config/app-update";
import {
  APP_INSTALL_KIND_ENV_NAME,
  APP_SOURCE_COMMIT_ENV_NAME,
  APP_SOURCE_ORIGIN_ENV_NAME,
  appInstallEnv,
  type AppInstall,
} from "@bb/config/app-install";
import {
  CLI_LAUNCHER_ENV_NAME,
  CLI_REEXEC_ENV_NAME,
} from "@bb/config/cli-command";
import { z } from "zod";
import { resolveAppInstall } from "./app-install.js";
import {
  formatCliLauncherPath,
  renderCliLauncher,
  resolveCliLauncherTarget,
  writeCliLauncher,
} from "./cli-launcher.js";
import {
  createLauncherAppUpdateController,
  type LauncherAppUpdateController,
} from "./app-update/launcher-controller.js";
import { runNpmShim, spawnNpmLauncher } from "./app-update/npm-shim.js";
import { runCheckedCommand, runCommand } from "./app-update/run-command.js";
import { readSourceRevision } from "./app-update/source-checkout.js";
import { runSourceShim } from "./app-update/source-shim.js";
import {
  createLauncherEnv,
  readLiveShimLock,
  spawnLauncherProcess,
  type ShimOutput,
} from "./app-update/shim-support.js";
import {
  bold,
  cyan,
  dim,
  green,
  red,
  yellow,
  log,
  beginStep,
  endStep,
} from "./launcher-output.js";

const HOST_AUTH_FILE_NAME = "auth.json";
const HOST_ID_FILE_NAME = "host-id";
const HEALTH_CHECK_TIMEOUT_MS = 60_000;
const HEALTH_CHECK_INTERVAL_MS = 100;
const HEALTH_CHECK_REQUEST_TIMEOUT_MS = 1_000;
const MANAGED_PROCESS_TERMINATION_TIMEOUT_MS = 5_000;
const MANAGED_PROCESS_KILL_TIMEOUT_MS = 1_000;
const MANAGED_PROCESS_RESTART_RETRY_DELAY_MS = 1_000;
const HOST_DAEMON_RESTART_INITIAL_DELAY_MS = 1_000;
const HOST_DAEMON_RESTART_MAX_DELAY_MS = 30_000;
const HOST_DAEMON_RESTART_STABLE_UPTIME_MS = 60_000;
const MOVED_SERVER_EXIT_POLL_INTERVAL_MS = 1_000;
const MOVED_SERVER_EXIT_GRACE_MS = 20_000;
const MOVED_MODE_MARKER_POLL_INTERVAL_MS = 1_000;
const BB_SERVER_MOVED_EXIT_CODE = 3;
const START_COMMAND = "start";
const STOP_COMMAND = "stop";
const STOP_TIMEOUT_MS = 15_000;
const STOP_KILL_TIMEOUT_MS = 3_000;
const HOST_DAEMON_COMMAND = "host-daemon";
const HOST_DAEMON_JOIN_COMMAND = "join";
const CLIENT_COMMAND = "client";
const CLIENT_SSH_TARGET_COMMAND = "ssh-target";
const CONFIG_COMMAND = "config";
const ENV_COMMAND = "env";
const SET_COMMAND = "set";
const REMOVE_COMMAND = "remove";
const CONFIG_UNSET_COMMAND = "unset";
const CONFIG_LIST_COMMAND = "list";
const CONFIG_REFRESH_COMMAND = "refresh";

type ManagedConfigValueKey = BbAppManagedConfigKey;
type ManagedConfigKey = "BB_SERVER_URL" | "serverUrl" | ManagedConfigValueKey;

const MANAGED_CONFIG_KEYS = BB_APP_MANAGED_CONFIG_KEYS;
const MANAGED_CONFIG_KEY_VALUES = new Set<string>(MANAGED_CONFIG_KEYS);
const STARTUP_ONLY_MANAGED_CONFIG_KEYS = new Set<string>(["BB_LOG_LEVEL"]);
const STARTUP_ONLY_MANAGED_ENV_KEYS = new Set<string>([
  "NODE_USE_ENV_PROXY",
  "NODE_USE_SYSTEM_CA",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "BB_APP_SURFACE",
  "BB_APP_URL",
  "BB_DATA_DIR",
  "BB_DEV_APP_PORT",
  "BB_EXTERNAL_URL",
  "BB_HOST_DAEMON_PORT",
  "BB_INHERITED_SKILLS_ROOTS",
  "BB_LOG_LEVEL",
  "BB_PERF_DIAGNOSTICS",
  "BB_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD",
  "BB_TELEMETRY_URL",
  "BB_SERVER_BIND_HOST",
  "BB_SERVER_PORT",
  "BB_TELEMETRY",
]);
const PORTABLE_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const SECRET_SHAPED_ENV_NAME_PATTERN =
  /(?:^|_)(?:API_KEY|TOKEN|SECRET|PASSWORD)$/u;

const bbAppPackageJsonSchema = z
  .object({
    version: z.string().min(1),
  })
  .passthrough();

const hostEnrollKeyResponseSchema = z
  .object({
    enrollKey: z.string().min(1),
    hostId: z.string().min(1),
  })
  .passthrough();

const persistedHostAuthSchema = z
  .object({
    hostId: z.string().min(1),
  })
  .passthrough();

const hostDaemonStatusSchema = z
  .object({
    connected: z.boolean(),
    hostId: z.string().min(1),
    serverUrl: z.string().min(1),
  })
  .passthrough();

const serverHealthResponseSchema = z
  .object({
    ok: z.boolean(),
    launchId: z.string().min(1).optional(),
  })
  .passthrough();

const clientHostSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    status: z.string().min(1).optional(),
  })
  .passthrough();
const clientHostsResponseSchema = z.array(clientHostSchema);

const apiErrorResponseSchema = z.object({
  message: z.string(),
});

type HostEnrollKeyResponse = z.infer<typeof hostEnrollKeyResponseSchema>;
type ClientHost = z.infer<typeof clientHostSchema>;
type ManagedConfigValues = BbAppManagedConfigValues;
type ManagedEnvConfig = BbAppManagedEnvConfig;
type ManagedEnvFile = BbAppManagedEnvFile;
type ManagedConfig = BbAppManagedConfig;
type ManagedConfigForWrite = Omit<ManagedConfig, "customModels"> & {
  customModels?: unknown[];
};

interface HostEnrollKeyRequestBody {
  hostId?: string;
}

interface CreateHostEnrollKeyRequestBodyArgs {
  requestedHostId: string | null;
}

interface ResolveDataDirArgs {
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

interface ResolveBbAppStartContextArgs {
  entrypointUrl: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

interface WorktreeRuntimePolicy {
  dataDir: string;
  hostDaemonPort: number;
  inheritedSkillsRoots: string;
  serverBindHost: ServerBindHost;
  serverPort: number;
}

interface ResolveWorktreeRuntimePolicyArgs {
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

interface RunBbAppOptions {
  dryRun?: boolean;
  beforeServerStart?: () => Promise<void> | void;
  worktreePolicy: WorktreeRuntimePolicy | null;
}

export interface BbAppStartContext {
  appDistDir: string;
  appVersion: string;
  configFile: string;
  daemonBundleDir: string;
  daemonEntry: string;
  daemonLockDir: string;
  daemonLockFile: string;
  daemonPort: number;
  dataDir: string;
  dbPath: string;
  envFile: string;
  logDir: string;
  packageRoot: string;
  serverEntry: string;
  serverPort: number;
  serverUrl: string;
}

interface BbAppRuntimeState {
  config: ManagedConfig;
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  serverEnv: NodeJS.ProcessEnv;
  usesDefaultServerUrl: boolean;
}

interface StartCommand {
  kind: "start";
}

interface StopCommand {
  kind: "stop";
}

export interface HostDaemonCommand {
  args: string[];
  kind: "host-daemon";
}

interface ClientCommand {
  args: string[];
  kind: "client";
}

interface ConfigCommand {
  args: string[];
  kind: "config";
}

interface EnvCommand {
  args: string[];
  kind: "env";
}

interface HelpCommand {
  kind: "help";
}

interface InvalidCommand {
  command: string;
  kind: "invalid";
}

interface LauncherCliOptions {
  autoUpdate?: boolean;
  bundled?: boolean;
  dataDir?: string;
  enrollKey?: string;
  help: boolean;
  performanceDiagnostics?: boolean;
  hostDaemonPort?: string;
  hostId?: string;
  joinCode?: string;
  json?: boolean;
  noInAppUpdates?: boolean;
  serverBindHost?: string;
  serverPort?: string;
  serverUrl?: string;
  service?: boolean;
  supervise?: boolean;
}

interface ParsedLauncherArgs {
  options: LauncherCliOptions;
  positionals: string[];
}

export type ProcessExitResult = ChildProcessExitResult;

export type ManagedProcessName = "daemon" | "server";
type StartManagedProcess = () => Promise<ManagedProcessRun>;
export type DelayMillisecondsFn = (
  args: DelayMillisecondsArgs,
) => Promise<void>;
export type FullStackSupervisionResult = "shutdown" | "stopped";
type BbAppCommand =
  | ClientCommand
  | ConfigCommand
  | EnvCommand
  | HelpCommand
  | HostDaemonCommand
  | InvalidCommand
  | StartCommand
  | StopCommand;

interface WaitForNamedProcessExitArgs {
  childProcess: ChildProcess;
  processName: ManagedProcessName;
}

interface TerminateProcessIfRunningArgs {
  childProcess: ChildProcess;
  processName: ManagedProcessName;
  signal: NodeJS.Signals;
}

export interface NamedProcessExitResult {
  processName: ManagedProcessName;
  result: ProcessExitResult;
}

export interface ManagedProcessRun {
  exit: Promise<NamedProcessExitResult>;
  terminate(signal: NodeJS.Signals): Promise<void>;
}

interface ChildManagedProcessRun extends ManagedProcessRun {
  childProcess: ChildProcess;
}

export interface ManagedFullStackProcesses {
  daemonRun: ManagedProcessRun | null;
  serverRun: ManagedProcessRun | null;
}

interface SpawnNamedManagedProcessArgs {
  ipc?: boolean;
  logDir: string;
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
  processName: ManagedProcessName;
}

interface StartFullStackServerProcessArgs {
  beforeStart?: () => Promise<void> | void;
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  onSpawned?: (childProcess: ChildProcess) => void;
  processes: ManagedFullStackProcesses;
}

interface StartDaemonProcessArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  processes: ManagedFullStackProcesses;
  serverUrl: string;
}

interface RestartManagedProcessArgs {
  context: BbAppStartContext;
  delayMilliseconds: DelayMillisecondsFn;
  isShutdownRequested: () => boolean;
  processName: ManagedProcessName;
  start: StartManagedProcess;
}

export type ReadServerMovedFileFn = () => Promise<ServerMovedFile | null>;

type StartMovedResponderFn = (
  args: StartMovedResponderArgs,
) => Promise<MovedResponder | null>;

interface SuperviseFullStackProcessesArgs {
  context: BbAppStartContext;
  delayMilliseconds: DelayMillisecondsFn;
  isHealthyServerAnswering?: (url: string) => Promise<boolean>;
  isShutdownRequested: () => boolean;
  onServerMoved: (
    movedFile: ServerMovedFile,
  ) => Promise<FullStackSupervisionResult>;
  processes: ManagedFullStackProcesses;
  readServerMovedFile: ReadServerMovedFileFn;
  startDaemon: StartManagedProcess;
  startServer: StartManagedProcess;
}

interface WaitForServerExitWhileMovedArgs {
  delayMilliseconds: DelayMillisecondsFn;
  isShutdownRequested: () => boolean;
  readServerMovedFile: ReadServerMovedFileFn;
  serverRun: ManagedProcessRun;
}

export interface ServerMoveMarkers {
  movedFile: ServerMovedFile | null;
  pendingMoveImport: boolean;
}

export type ReadServerMoveMarkersFn = () => Promise<ServerMoveMarkers>;

export type MovedModeResult = "shutdown" | "unlocked";

interface SuperviseMovedDaemonProcessArgs {
  context: BbAppStartContext;
  delayMilliseconds: DelayMillisecondsFn;
  isMovedModeOver: () => boolean;
  isServerUnlocked: () => Promise<boolean>;
  processes: ManagedFullStackProcesses;
  startDaemon: StartManagedProcess;
}

interface RunMovedModeArgs {
  bindHost: ServerBindHost;
  context: BbAppStartContext;
  delayMilliseconds: DelayMillisecondsFn;
  findMachineService: () => Promise<string | null>;
  isShutdownRequested: () => boolean;
  movedFile: ServerMovedFile;
  processes: ManagedFullStackProcesses;
  readServerMoveMarkers: ReadServerMoveMarkersFn;
  startDaemon: StartManagedProcess;
  startResponder: StartMovedResponderFn;
  waitForMarkerPoll: () => Promise<void>;
}

export type FullStackEntry = "startup" | "unlocked";

interface FullStackStarters {
  prepareDaemon: () => Promise<StartManagedProcess>;
  startServer: StartManagedProcess;
}

interface SuperviseBbAppStartArgs {
  context: BbAppStartContext;
  delayMilliseconds: DelayMillisecondsFn;
  findMachineService: () => Promise<string | null>;
  isShutdownRequested: () => boolean;
  onFullStackReady?: () => Promise<void>;
  onRuntimeReady: () => void;
  prepareFullStack: (entry: FullStackEntry) => Promise<FullStackStarters>;
  processes: ManagedFullStackProcesses;
  readServerMoveMarkers: ReadServerMoveMarkersFn;
  readServerMovedFile: ReadServerMovedFileFn;
  serverBindHost: ServerBindHost;
  serverListenerUrl: string;
  shutdown: (signal: NodeJS.Signals) => Promise<void>;
  startMovedDaemon: (movedFile: ServerMovedFile) => Promise<ManagedProcessRun>;
  startMovedResponder: StartMovedResponderFn;
  waitForMarkerPoll: () => Promise<void>;
}

interface ReadServerMoveMarkersArgs {
  dataDir: string;
}

interface ResolveMovedDaemonLaunchArgs {
  entrypointUrl: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
  movedFile: ServerMovedFile;
  options: LauncherCliOptions;
  worktreePolicy: WorktreeRuntimePolicy | null;
}

interface MovedDaemonLaunch {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

interface PrintMovedModeReadyOutputArgs {
  context: BbAppStartContext;
  movedFile: ServerMovedFile;
}

interface TerminateManagedFullStackProcessesArgs {
  processes: ManagedFullStackProcesses;
  signal: NodeJS.Signals;
}

interface CompleteFullStackSupervisionArgs {
  shutdownPromise: Promise<void> | null;
  supervisionResult: FullStackSupervisionResult;
}

interface LogManagedProcessStartupFailureContextArgs {
  context: BbAppStartContext;
  processName: ManagedProcessName;
}

export interface DelayMillisecondsArgs {
  ms: number;
}

interface WaitForServerHealthArgs {
  childProcess: ChildProcess | null;
  expectedLaunchId: string;
  timeoutMs?: number;
  url: string;
}

interface WaitForHostDaemonStatusArgs {
  childProcess: ChildProcess | null;
  expectedHostId: string;
  expectedServerUrl: string;
  port: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface RequestHostEnrollKeyArgs {
  dataDir: string;
  requestedHostId: string | null;
  serverUrl: string;
}

interface MaybeAddAutoJoinEnvArgs {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

type ArtifactPath =
  | { kind: "file"; label: string; path: string }
  | { kind: "chunk-dir"; label: string; path: string };

interface CreateCliEnvArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}

interface CreateSharedEnvArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}

interface CreateServerEnvArgs {
  cliLauncherPath: string | null;
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  install: AppInstall;
}

interface CreateServerBaseEnvArgs {
  config: ManagedConfig;
  env: NodeJS.ProcessEnv;
  envFile: ManagedEnvFile;
  serverBindHostOverride?: string;
  performanceDiagnostics?: boolean;
}

interface CreateDaemonEnvArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

interface EnrollmentRequirements {
  enrollKey?: string;
  enrolled: boolean;
}

interface ResolveEnrollmentRequirementsArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}

interface ResolveHostDaemonServerUrlArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}

interface CreateHostDaemonJoinEnvArgs {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

interface CreateEnvFromOptionsArgs {
  env: NodeJS.ProcessEnv;
  options: LauncherCliOptions;
}

interface ResolveManagedConfigArgs {
  dataDir: string;
}

interface WriteManagedConfigArgs {
  config: ManagedConfigForWrite;
  dataDir: string;
}

interface ReadJsonConfigFileArgs<T> {
  label: string;
  missing: T;
  parse: (value: unknown) => T;
  path: string;
}

interface ResolveConfiguredServerUrlArgs {
  config: ManagedConfig;
  env: NodeJS.ProcessEnv;
  optionServerUrl?: string;
}

interface ResolveServerListenerUrlArgs {
  bindHost: string | undefined;
  port: number;
}

interface ApplyManagedConfigEnvArgs {
  config: ManagedConfig;
  env: NodeJS.ProcessEnv;
  envFile: ManagedEnvFile;
}

interface ResolveBbAppRuntimeStateArgs {
  entrypointUrl: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
  options: LauncherCliOptions;
  serverUrlMode: "local" | "managed";
  worktreePolicy?: WorktreeRuntimePolicy;
}

interface RunConfigCommandArgs {
  args: string[];
  dataDir: string;
  serverUrl: string;
}

interface RunEnvCommandArgs {
  args: string[];
  dataDir: string;
  serverUrl: string;
}

interface RunClientCommandArgs {
  args: string[];
  dataDir: string;
  hostId?: string;
  json: boolean;
}

interface ResolveClientSshTargetHostIdArgs {
  requestedHostId?: string;
  serverOrigin: string;
}

interface RefreshRunningServerConfigArgs {
  dataDir: string;
  required: boolean;
  serverUrl: string;
}

interface RunHostDaemonOnlyArgs {
  args: string[];
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  supervise: boolean;
}

export interface SuperviseHostDaemonProcessArgs {
  delayMilliseconds: DelayMillisecondsFn;
  firstRun: ManagedProcessRun;
  isShutdownRequested: () => boolean;
  now: () => number;
  startDaemon: () => ManagedProcessRun;
}

interface RunBundledCliCommandArgs {
  args: string[];
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}

interface AssertConfiguredServerBindHostArgs {
  optionServerBindHost: string | undefined;
  runtime: BbAppRuntimeState;
}

interface ResolveHostDaemonCommandResult {
  kind: "join" | "start";
}

function formatReadyOutputRow(label: string, value: string): string {
  return `${dim(label.padEnd("daemon".length))} ${value}`;
}

function warnExistingDaemonLock(lockDir: string): void {
  log(yellow("!"), "Daemon lock exists - waiting or reclaiming if stale");
  log(" ", dim(`lock: ${lockDir}`));
  log(" ", dim("If startup fails, stop the other bb process or remove it."));
  process.stdout.write("\n");
}

const SERVICE_TAKEOVER_POLL_MS = 2_000;

async function waitForDataDirAsService(args: {
  dataDir: string;
  healthUrl: string;
}): Promise<boolean> {
  let stopRequested = false;
  const removeSignalForwarding = installTerminationSignalForwarding(() => {
    stopRequested = true;
  });
  let announced = false;
  try {
    while (!stopRequested) {
      const runtimeFile = await readBbAppRuntimeFile(args.dataDir);
      const otherRuntimeRuns =
        runtimeFile !== null &&
        runtimeFile.pid !== process.pid &&
        isProcessRunning(runtimeFile.pid);
      if (
        !otherRuntimeRuns &&
        !(await isHealthyServerAnswering(args.healthUrl))
      ) {
        return true;
      }
      if (!announced) {
        announced = true;
        log(
          dim("●"),
          runtimeFile === null
            ? `Waiting for the bb that answers ${args.healthUrl} to stop before this service takes over`
            : `Waiting for the bb that runs now (pid ${String(runtimeFile.pid)}) to stop before this service takes over`,
        );
      }
      await delayMilliseconds({ ms: SERVICE_TAKEOVER_POLL_MS });
    }
    return false;
  } finally {
    removeSignalForwarding();
  }
}

function warnExistingRuntimeRecord(dataDir: string): void {
  log(yellow("!"), "Another bb already runs on this data directory");
  log(" ", dim(`record: ${formatBbAppRuntimeFilePath(dataDir)}`));
  log(" ", dim("Run `bb-app stop` to stop it."));
  process.stdout.write("\n");
}

function isManagedConfigValueKey(
  value: string,
): value is ManagedConfigValueKey {
  return MANAGED_CONFIG_KEY_VALUES.has(value);
}

function supportedConfigKeysText(): string {
  return ["BB_SERVER_URL", ...MANAGED_CONFIG_KEYS].join(", ");
}

function createDefaultLauncherOptions(): LauncherCliOptions {
  return { help: false, json: false };
}

function readStringOption(
  value: boolean | string | string[] | undefined,
): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return toOptionalString(value);
}

function readBooleanOption(
  value: boolean | string | string[] | undefined,
): boolean {
  return value === true;
}

function chooseServerUrlOption(
  serverUrl: string | undefined,
  server: string | undefined,
): string | undefined {
  if (serverUrl !== undefined && server !== undefined && serverUrl !== server) {
    throw new Error("--server-url and --server must match when both are set");
  }
  return serverUrl ?? server;
}

export function parseLauncherArgs(args: string[]): ParsedLauncherArgs {
  const parsed = parseArgs({
    allowPositionals: true,
    args,
    options: {
      "auto-update": { type: "boolean" },
      bundled: { type: "boolean" },
      "data-dir": { type: "string" },
      "enroll-key": { type: "string" },
      "host-daemon-port": { type: "string" },
      "in-app-updates": { type: "boolean" },
      "no-in-app-updates": { type: "boolean" },
      "perf-diagnostics": { type: "boolean" },
      "host-id": { type: "string" },
      "join-code": { type: "string" },
      "server-bind-host": { type: "string" },
      "server-port": { type: "string" },
      "server-url": { type: "string" },
      help: { short: "h", type: "boolean" },
      json: { type: "boolean" },
      server: { type: "string" },
      service: { type: "boolean" },
      supervise: { type: "boolean" },
    },
  });
  const options: LauncherCliOptions = {
    help: readBooleanOption(parsed.values.help),
    json: readBooleanOption(parsed.values.json),
  };
  if (readBooleanOption(parsed.values["auto-update"])) {
    options.autoUpdate = true;
  }
  if (readBooleanOption(parsed.values.supervise)) {
    options.supervise = true;
  }
  if (readBooleanOption(parsed.values.service)) {
    options.service = true;
  }
  if (readBooleanOption(parsed.values.bundled)) {
    options.bundled = true;
  }
  if (readBooleanOption(parsed.values["no-in-app-updates"])) {
    if (readBooleanOption(parsed.values["in-app-updates"])) {
      throw new Error(
        "--in-app-updates and --no-in-app-updates cannot be used together",
      );
    }
    options.noInAppUpdates = true;
  }
  if (readBooleanOption(parsed.values["perf-diagnostics"])) {
    options.performanceDiagnostics = true;
  }
  const dataDir = readStringOption(parsed.values["data-dir"]);
  const enrollKey = readStringOption(parsed.values["enroll-key"]);
  const hostDaemonPort = readStringOption(parsed.values["host-daemon-port"]);
  const hostId = readStringOption(parsed.values["host-id"]);
  const joinCode = readStringOption(parsed.values["join-code"]);
  const serverBindHost = readStringOption(parsed.values["server-bind-host"]);
  const serverPort = readStringOption(parsed.values["server-port"]);
  const serverUrl = chooseServerUrlOption(
    readStringOption(parsed.values["server-url"]),
    readStringOption(parsed.values.server),
  );
  if (dataDir !== undefined) {
    options.dataDir = dataDir;
  }
  if (enrollKey !== undefined) {
    options.enrollKey = enrollKey;
  }
  if (hostDaemonPort !== undefined) {
    options.hostDaemonPort = hostDaemonPort;
  }
  if (hostId !== undefined) {
    options.hostId = hostId;
  }
  if (joinCode !== undefined) {
    options.joinCode = joinCode;
  }
  if (serverBindHost !== undefined) {
    options.serverBindHost = serverBindHost;
  }
  if (serverPort !== undefined) {
    options.serverPort = serverPort;
  }
  if (serverUrl !== undefined) {
    options.serverUrl = serverUrl;
  }

  return {
    options,
    positionals: parsed.positionals,
  };
}

export function resolveDataDir(args: ResolveDataDirArgs): string {
  return resolveConfiguredDataDir({
    defaultDataDir: resolveProdDataDir({ homeDir: args.homeDir }),
    env: args.env,
    homeDir: args.homeDir,
  });
}

function requireWorktreePolicyEnvValue(
  env: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = env[name];
  if (value === undefined) {
    throw new Error(`${name} is required for worktree startup`);
  }
  return value;
}

export function resolveWorktreeRuntimePolicy(
  args: ResolveWorktreeRuntimePolicyArgs,
): WorktreeRuntimePolicy {
  const rawDataDir = requireWorktreePolicyEnvValue(args.env, "BB_DATA_DIR");
  const rawHostDaemonPort = requireWorktreePolicyEnvValue(
    args.env,
    "BB_HOST_DAEMON_PORT",
  );
  const inheritedSkillsRoots = requireWorktreePolicyEnvValue(
    args.env,
    "BB_INHERITED_SKILLS_ROOTS",
  );
  const rawServerPort = requireWorktreePolicyEnvValue(
    args.env,
    "BB_SERVER_PORT",
  );
  return {
    dataDir: parseDataDirEnvValue({
      homeDir: args.homeDir,
      rawDataDir,
    }),
    hostDaemonPort: parsePortValue({
      name: "BB_HOST_DAEMON_PORT",
      rawPort: rawHostDaemonPort,
    }),
    inheritedSkillsRoots,
    serverBindHost: parseServerBindHost(
      args.env.BB_SERVER_BIND_HOST ?? BB_LOOPBACK_HOST,
    ),
    serverPort: parsePortValue({
      name: "BB_SERVER_PORT",
      rawPort: rawServerPort,
    }),
  };
}

function applyWorktreeRuntimePolicy(
  env: NodeJS.ProcessEnv,
  policy: WorktreeRuntimePolicy,
): NodeJS.ProcessEnv {
  const nextEnv: NodeJS.ProcessEnv = {
    ...env,
    BB_DATA_DIR: policy.dataDir,
    BB_HOST_DAEMON_PORT: String(policy.hostDaemonPort),
    BB_INHERITED_SKILLS_ROOTS: policy.inheritedSkillsRoots,
    BB_SERVER_BIND_HOST: policy.serverBindHost,
    BB_SERVER_PORT: String(policy.serverPort),
    BB_TELEMETRY: "false",
  };
  delete nextEnv.BB_DEV_APP_PORT;
  return nextEnv;
}

function createEnvFromOptions(
  args: CreateEnvFromOptionsArgs,
): NodeJS.ProcessEnv {
  const env = { ...args.env };
  if (args.options.performanceDiagnostics === true) {
    env.BB_PERF_DIAGNOSTICS = "1";
  }
  if (args.options.dataDir !== undefined) {
    env.BB_DATA_DIR = args.options.dataDir;
  }
  if (args.options.autoUpdate === true) {
    env.BB_HOST_DAEMON_AUTO_UPDATE = "1";
  }
  if (args.options.supervise === true) {
    env.BB_HOST_DAEMON_SUPERVISED = "1";
  }
  if (args.options.hostDaemonPort !== undefined) {
    env.BB_HOST_DAEMON_PORT = args.options.hostDaemonPort;
  }
  if (args.options.serverBindHost !== undefined) {
    env.BB_SERVER_BIND_HOST = args.options.serverBindHost;
  }
  if (args.options.serverPort !== undefined) {
    env.BB_SERVER_PORT = args.options.serverPort;
  }
  if (args.options.serverUrl !== undefined) {
    env.BB_SERVER_URL = args.options.serverUrl;
  }
  if (args.options.hostId !== undefined) {
    env.BB_HOST_ID = args.options.hostId;
  }
  if (args.options.joinCode !== undefined) {
    env.BB_HOST_ENROLL_KEY = args.options.joinCode;
  }
  if (args.options.enrollKey !== undefined) {
    env.BB_HOST_ENROLL_KEY = args.options.enrollKey;
  }
  return env;
}

function resolveConfiguredServerUrl(
  args: ResolveConfiguredServerUrlArgs,
): string | undefined {
  return (
    toOptionalString(args.optionServerUrl) ??
    args.config.serverUrl ??
    toOptionalString(args.env.BB_SERVER_URL)
  );
}

export function resolveServerListenerUrl(
  args: ResolveServerListenerUrlArgs,
): string {
  const bindHost = parseServerBindHost(args.bindHost ?? BB_LOOPBACK_HOST);
  return `http://${bindHost}:${String(args.port)}`;
}

function applyManagedConfigEnv(
  args: ApplyManagedConfigEnvArgs,
): NodeJS.ProcessEnv {
  return {
    ...args.env,
    ...(args.config.serverHeaders !== undefined ||
    args.config.machineCredential !== undefined
      ? {
          BB_SERVER_HEADERS: JSON.stringify(
            args.config.serverHeaders ?? {
              "x-bb-connect-machine": args.config.machineCredential,
            },
          ),
        }
      : {}),
    ...args.config.config,
    ...args.envFile.env,
  };
}

function createServerBaseEnv(args: CreateServerBaseEnvArgs): NodeJS.ProcessEnv {
  return {
    ...args.env,
    ...args.config.config,
    ...args.envFile.env,
    ...(args.performanceDiagnostics === true
      ? { BB_PERF_DIAGNOSTICS: "1" }
      : {}),
    ...(args.serverBindHostOverride !== undefined
      ? { BB_SERVER_BIND_HOST: args.serverBindHostOverride }
      : {}),
  };
}

async function readJsonConfigFile<T>(
  args: ReadJsonConfigFileArgs<T>,
): Promise<T> {
  try {
    const rawConfig = await readFile(args.path, "utf8");
    return args.parse(JSON.parse(rawConfig));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid ${args.label} JSON at ${args.path}`);
    }
    if (error instanceof z.ZodError) {
      throw new Error(
        `Invalid ${args.label} at ${args.path}: ${error.message}`,
      );
    }
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return args.missing;
    }
    throw error;
  }
}

function readManagedConfig(
  args: ResolveManagedConfigArgs,
): Promise<ManagedConfig> {
  return readJsonConfigFile<ManagedConfig>({
    label: "bb-app config",
    missing: {},
    parse: (value) =>
      parseBbAppManagedConfig(value, {
        logger: launcherConfigWarningLogger,
      }),
    path: formatBbAppConfigPath(args.dataDir),
  });
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const launcherConfigWarningLogger = {
  warn(fields: Record<string, unknown>, message: string): void {
    process.stderr.write(`${message}: ${JSON.stringify(fields)}\n`);
  },
};

function readManagedConfigForWrite(
  args: ResolveManagedConfigArgs,
): Promise<ManagedConfigForWrite> {
  return readJsonConfigFile<ManagedConfigForWrite>({
    label: "bb-app config",
    missing: {},
    parse: (parsedJson) => {
      const parsedConfig = parseBbAppManagedConfig(parsedJson, {
        logger: launcherConfigWarningLogger,
      });
      if (!isJsonObject(parsedJson)) {
        return parsedConfig;
      }
      const configForWrite: ManagedConfigForWrite = { ...parsedConfig };
      if (Array.isArray(parsedJson.customModels)) {
        configForWrite.customModels = parsedJson.customModels;
      }
      return configForWrite;
    },
    path: formatBbAppConfigPath(args.dataDir),
  });
}

function readManagedEnvFile(
  args: ResolveManagedConfigArgs,
): Promise<ManagedEnvFile> {
  return readJsonConfigFile<ManagedEnvFile>({
    label: "bb-app env",
    missing: {},
    parse: (value) => bbAppManagedEnvFileSchema.parse(value),
    path: formatBbAppEnvPath(args.dataDir),
  });
}

function readClientConfig(
  args: ResolveManagedConfigArgs,
): Promise<ClientConfig> {
  return readJsonConfigFile<ClientConfig>({
    label: "client config",
    missing: { servers: {} },
    parse: parseClientConfig,
    path: formatClientConfigPath(args.dataDir),
  });
}

function createManagedConfigValuePatch(
  key: ManagedConfigValueKey,
  value: string,
): ManagedConfigValues {
  const config: ManagedConfigValues = {};
  config[key] = value;
  return config;
}

function mergeManagedConfig(
  currentConfig: ManagedConfigForWrite,
  patchConfig: ManagedConfigForWrite,
): ManagedConfigForWrite {
  const nextConfig: ManagedConfigForWrite = {
    ...currentConfig,
  };

  if (patchConfig.serverUrl !== undefined) {
    nextConfig.serverUrl = patchConfig.serverUrl;
  }
  if (patchConfig.serverHeaders !== undefined) {
    nextConfig.serverHeaders = patchConfig.serverHeaders;
  }
  if (patchConfig.sharedSkillRoots !== undefined) {
    nextConfig.sharedSkillRoots = patchConfig.sharedSkillRoots;
  }
  if (patchConfig.machineCredential !== undefined) {
    nextConfig.machineCredential = patchConfig.machineCredential;
  }
  if (patchConfig.connectMachineId !== undefined) {
    nextConfig.connectMachineId = patchConfig.connectMachineId;
  }

  if (patchConfig.config !== undefined) {
    nextConfig.config = {
      ...currentConfig.config,
      ...patchConfig.config,
    };
  }

  if (patchConfig.customModels !== undefined) {
    nextConfig.customModels = patchConfig.customModels;
  }

  return nextConfig;
}

function pruneManagedConfig(
  config: ManagedConfigForWrite,
): ManagedConfigForWrite {
  const nextConfig: ManagedConfigForWrite = { ...config };
  if (nextConfig.config && Object.keys(nextConfig.config).length === 0)
    delete nextConfig.config;
  if (nextConfig.customModels?.length === 0) delete nextConfig.customModels;
  return nextConfig;
}

function mergeManagedEnvFile(
  currentConfig: ManagedEnvFile,
  patchConfig: ManagedEnvFile,
): ManagedEnvFile {
  const nextConfig: ManagedEnvFile = {
    ...currentConfig,
  };

  if (patchConfig.env !== undefined) {
    nextConfig.env = {
      ...currentConfig.env,
      ...patchConfig.env,
    };
  }

  return nextConfig;
}

function pruneManagedEnvFile(config: ManagedEnvFile): ManagedEnvFile {
  const nextConfig: ManagedEnvFile = {};
  if (config.env !== undefined && Object.keys(config.env).length > 0) {
    nextConfig.env = config.env;
  }
  return nextConfig;
}

async function mutateManagedConfig(
  dataDir: string,
  mutate: (current: ManagedConfigForWrite) => ManagedConfigForWrite,
): Promise<void> {
  await mutateManagedJsonFile({
    path: formatBbAppConfigPath(dataDir),
    read: () => readManagedConfigForWrite({ dataDir }),
    mutate: (current) => {
      const next = mutate(current);
      validateManagedConfigForWrite(next);
      return pruneManagedConfig(next);
    },
  });
}

async function mutateManagedEnv(
  dataDir: string,
  mutate: (current: ManagedEnvFile) => ManagedEnvFile,
): Promise<void> {
  await mutateManagedJsonFile({
    path: formatBbAppEnvPath(dataDir),
    read: () => readManagedEnvFile({ dataDir }),
    mutate: (current) => pruneManagedEnvFile(mutate(current)),
  });
}

async function mutateClientConfig(
  dataDir: string,
  mutate: (current: ClientConfig) => ClientConfig,
): Promise<void> {
  await mutateManagedJsonFile({
    path: formatClientConfigPath(dataDir),
    read: () => readClientConfig({ dataDir }),
    mutate,
  });
}

function validateManagedConfigForWrite(config: ManagedConfigForWrite): void {
  if (config.serverUrl !== undefined) {
    validateOptionalUrl("BB_SERVER_URL", config.serverUrl);
  }
  const configValues = config.config;
  if (configValues === undefined) {
    return;
  }
  if (configValues.BB_APP_URL !== undefined) {
    validateOptionalUrl("BB_APP_URL", configValues.BB_APP_URL);
  }
  if (configValues.BB_LOG_LEVEL !== undefined) {
    validateLogLevel(configValues.BB_LOG_LEVEL);
  }
}

async function writeManagedConfig(args: WriteManagedConfigArgs): Promise<void> {
  validateManagedConfigForWrite(args.config);
  await mutateManagedConfig(args.dataDir, (current) =>
    mergeManagedConfig(current, args.config),
  );
}

const BB_APP_VERSION_DEV_FALLBACK = "0.0.0-dev";

export function readBbAppPackageVersion(packageRoot: string): string {
  try {
    const packageJsonPath = join(packageRoot, "package.json");
    const rawContents = readFileSync(packageJsonPath, "utf8");
    return bbAppPackageJsonSchema.parse(JSON.parse(rawContents)).version;
  } catch {
    return BB_APP_VERSION_DEV_FALLBACK;
  }
}

function runsFromSourceCheckout(entrypointUrl: string): boolean {
  const entrypointDir = dirname(fileURLToPath(entrypointUrl));
  return entrypointDir === resolve(entrypointDir, "..", "src");
}

export function resolveBbAppStartContext(
  args: ResolveBbAppStartContextArgs,
): BbAppStartContext {
  const entrypointDir = dirname(fileURLToPath(args.entrypointUrl));
  const packageRoot = resolve(entrypointDir, "..");
  const workspaceRoot = resolve(packageRoot, "..", "..");
  const fromSourceCheckout = runsFromSourceCheckout(args.entrypointUrl);
  const dataDir = resolveDataDir({ env: args.env, homeDir: args.homeDir });
  const serverPort = resolvePortFromEnv({
    defaultPort: BB_PROD_SERVER_PORT,
    env: args.env,
    name: "BB_SERVER_PORT",
  });
  const daemonPort = resolvePortFromEnv({
    defaultPort: BB_PROD_HOST_DAEMON_PORT,
    env: args.env,
    name: "BB_HOST_DAEMON_PORT",
  });
  const appDistDir = fromSourceCheckout
    ? resolve(workspaceRoot, "apps", "app", "dist")
    : resolve(packageRoot, "app", "dist");
  const daemonBundleDir = fromSourceCheckout
    ? resolve(workspaceRoot, "apps", "host-daemon", "dist")
    : resolve(packageRoot, "host-daemon", "dist");
  const serverEntry = fromSourceCheckout
    ? resolve(workspaceRoot, "apps", "server", "dist", "index.js")
    : resolve(packageRoot, "server", "dist", "index.js");

  return {
    appDistDir,
    appVersion: readBbAppPackageVersion(packageRoot),
    configFile: formatBbAppConfigPath(dataDir),
    daemonBundleDir,
    daemonEntry: resolve(daemonBundleDir, "daemon-bundle.mjs"),
    daemonLockDir: `${join(dataDir, "daemon.lock")}.lock`,
    daemonLockFile: join(dataDir, "daemon.lock"),
    daemonPort,
    dataDir,
    dbPath: resolveDataDirDatabasePath({ dataDir }),
    envFile: formatBbAppEnvPath(dataDir),
    logDir: join(dataDir, "logs"),
    packageRoot,
    serverEntry,
    serverPort,
    serverUrl:
      toOptionalString(args.env.BB_SERVER_URL) ??
      `http://${BB_LOOPBACK_HOST}:${serverPort}`,
  };
}

export async function resolveBbAppRuntimeState(
  args: ResolveBbAppRuntimeStateArgs,
): Promise<BbAppRuntimeState> {
  const initialEnv = createEnvFromOptions({
    env: args.env,
    options: args.options,
  });
  const initialContext = resolveBbAppStartContext({
    entrypointUrl: args.entrypointUrl,
    env: initialEnv,
    homeDir: args.homeDir,
  });
  const config = await readManagedConfig({ dataDir: initialContext.dataDir });
  const envFile = await readManagedEnvFile({ dataDir: initialContext.dataDir });
  const persistedEnv = applyManagedConfigEnv({
    config,
    envFile,
    env: initialEnv,
  });
  const applyRuntimePolicy = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    args.worktreePolicy === undefined
      ? env
      : applyWorktreeRuntimePolicy(env, args.worktreePolicy);
  const managedEnv = applyRuntimePolicy(persistedEnv);

  if (args.serverUrlMode === "local") {
    const localEnv = { ...managedEnv };
    const localServerEnv = stripThreadContextEnv(
      applyRuntimePolicy(
        createServerBaseEnv({
          config,
          envFile,
          env: initialEnv,
          serverBindHostOverride: args.options.serverBindHost,
          performanceDiagnostics: args.options.performanceDiagnostics,
        }),
      ),
    );
    delete localEnv.BB_SERVER_URL;
    delete localServerEnv.BB_SERVER_URL;
    return {
      config,
      context: resolveBbAppStartContext({
        entrypointUrl: args.entrypointUrl,
        env: localEnv,
        homeDir: args.homeDir,
      }),
      env: localEnv,
      serverEnv: localServerEnv,
      usesDefaultServerUrl: false,
    };
  }

  const configuredServerUrl = resolveConfiguredServerUrl({
    config,
    env: managedEnv,
    optionServerUrl: args.options.serverUrl,
  });
  const finalEnv = {
    ...managedEnv,
    BB_SERVER_URL: configuredServerUrl ?? initialContext.serverUrl,
  };
  return {
    config,
    context: resolveBbAppStartContext({
      entrypointUrl: args.entrypointUrl,
      env: finalEnv,
      homeDir: args.homeDir,
    }),
    env: finalEnv,
    usesDefaultServerUrl:
      configuredServerUrl === undefined &&
      toOptionalString(initialEnv.BB_SERVER_PORT) === undefined,
    serverEnv: stripThreadContextEnv(
      applyRuntimePolicy(
        createServerBaseEnv({
          config,
          envFile,
          env: initialEnv,
          serverBindHostOverride: args.options.serverBindHost,
          performanceDiagnostics: args.options.performanceDiagnostics,
        }),
      ),
    ),
  };
}

export function createHostEnrollKeyRequestBody(
  args: CreateHostEnrollKeyRequestBodyArgs,
): HostEnrollKeyRequestBody {
  const requestBody: HostEnrollKeyRequestBody = {};
  if (args.requestedHostId !== null) {
    requestBody.hostId = args.requestedHostId;
  }
  return requestBody;
}

function resolveLauncherEntryPath(): string {
  const scriptArgument = toOptionalString(process.argv[1]);
  return scriptArgument ?? fileURLToPath(import.meta.url);
}

function isHelpArgument(arg: string | undefined): boolean {
  return arg === "help" || arg === "--help" || arg === "-h";
}

export function resolveBbAppCommand(args: string[]): BbAppCommand {
  if (args.length === 0) {
    return { kind: "start" };
  }

  if (args[0] === START_COMMAND && args.length === 1) {
    return { kind: "start" };
  }

  if (args[0] === STOP_COMMAND && args.length === 1) {
    return { kind: "stop" };
  }

  if (args[0] === HOST_DAEMON_COMMAND) {
    return {
      args: args.slice(1),
      kind: "host-daemon",
    };
  }

  if (args[0] === CLIENT_COMMAND) {
    return {
      args: args.slice(1),
      kind: "client",
    };
  }

  if (args[0] === CONFIG_COMMAND) {
    return {
      args: args.slice(1),
      kind: "config",
    };
  }

  if (args[0] === ENV_COMMAND) {
    return {
      args: args.slice(1),
      kind: "env",
    };
  }

  if (isHelpArgument(args[0])) {
    return { kind: "help" };
  }

  return {
    command: args[0],
    kind: "invalid",
  };
}

function printConfigHelp(dataDir: string): void {
  process.stdout.write(`bb-app config

Usage:
  bb-app config
  bb-app config list
  bb-app config refresh
  bb-app config set <key> <value>
  bb-app config unset <key>

Supported keys:
  ${supportedConfigKeysText()}

Startup-only:
  BB_LOG_LEVEL changes require a full bb-app restart with
  bb-app stop && bb-app start, or a desktop app restart.

Config file:
  ${formatBbAppConfigPath(dataDir)}
`);
}

function printEnvHelp(dataDir: string): void {
  process.stdout.write(`bb-app env

Usage:
  bb-app env
  bb-app env list
  bb-app env set <key> <value>
  bb-app env unset <key>

Startup-only server and launcher keys:
  BB_APP_SURFACE, BB_APP_URL, BB_DATA_DIR, BB_DEV_APP_PORT,
  BB_EXTERNAL_URL, BB_HOST_DAEMON_PORT, BB_INHERITED_SKILLS_ROOTS,
  BB_LOG_LEVEL, BB_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD, BB_PERF_DIAGNOSTICS,
  BB_TELEMETRY_URL,
  BB_SERVER_BIND_HOST, BB_SERVER_PORT, BB_TELEMETRY, and BB_FF_* feature
  flags.
  Changes require a full bb-app restart with bb-app stop && bb-app start,
  or a desktop app restart. BB_APP_URL can instead be changed live with
  bb-app config.

Env file:
  ${formatBbAppEnvPath(dataDir)}
`);
}

function printClientHelp(dataDir: string): void {
  process.stdout.write(`bb-app client

Usage:
  bb-app client ssh-target list [--json]
  bb-app client ssh-target set <server-origin> <ssh-target> [--host-id <id>]
  bb-app client ssh-target remove <server-origin> [--host-id <id>]

Config file:
  ${formatClientConfigPath(dataDir)}
`);
}

function resolveManagedConfigKey(rawKey: string): ManagedConfigKey {
  const key = rawKey.trim();
  if (key === "BB_SERVER_URL" || key === "serverUrl") {
    return key;
  }
  if (isManagedConfigValueKey(key)) {
    return key;
  }
  if (REMOVED_AI_SERVICE_CONFIG_KEYS.includes(key)) {
    throw new Error(REMOVED_AI_SERVICE_CONFIG_MESSAGE);
  }
  if (SECRET_SHAPED_ENV_NAME_PATTERN.test(key)) {
    throw new Error(
      `bb-app config does not store secrets. Use "bb-app env set ${key} <value>" instead.`,
    );
  }
  throw new Error(
    `Unsupported bb-app config key "${rawKey}". Supported keys: ${supportedConfigKeysText()}`,
  );
}

function createManagedConfigPatch(
  key: ManagedConfigKey,
  value: string,
): ManagedConfig {
  if (key === "BB_SERVER_URL" || key === "serverUrl") {
    return { serverUrl: value };
  }
  return { config: createManagedConfigValuePatch(key, value) };
}

function unsetManagedConfigKey(
  config: ManagedConfigForWrite,
  key: ManagedConfigKey,
): ManagedConfigForWrite {
  const nextConfig: ManagedConfigForWrite = {
    ...config,
  };
  if (key === "BB_SERVER_URL" || key === "serverUrl") {
    delete nextConfig.serverUrl;
    return pruneManagedConfig(nextConfig);
  }
  const nextConfigValues: ManagedConfigValues = {
    ...config.config,
  };
  delete nextConfigValues[key];
  nextConfig.config = nextConfigValues;
  return pruneManagedConfig(nextConfig);
}

function resolveManagedEnvKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!PORTABLE_ENV_NAME_PATTERN.test(key)) {
    throw new Error(
      `Invalid env key "${rawKey}". Env keys must match ${PORTABLE_ENV_NAME_PATTERN.source}`,
    );
  }
  return key;
}

function createManagedEnvPatch(key: string, value: string): ManagedEnvFile {
  return {
    env: {
      [key]: value,
    },
  };
}

function unsetManagedEnvKey(
  config: ManagedEnvFile,
  key: string,
): ManagedEnvFile {
  const nextConfig: ManagedEnvFile = {
    ...config,
  };
  const nextEnv: ManagedEnvConfig = {
    ...config.env,
  };
  delete nextEnv[key];
  nextConfig.env = nextEnv;
  return pruneManagedEnvFile(nextConfig);
}

function formatManagedConfig(config: ManagedConfig): string {
  const lines: string[] = [];
  if (config.serverUrl !== undefined) {
    lines.push(`BB_SERVER_URL=${config.serverUrl}`);
  }
  for (const key of MANAGED_CONFIG_KEYS) {
    const value = config.config?.[key];
    if (value !== undefined) {
      lines.push(`${key}=${value}`);
    }
  }
  for (const [index, customModel] of (config.customModels ?? []).entries()) {
    lines.push(
      `customModels[${index}]=${customModel.providerId}:${customModel.model}`,
    );
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "No bb-app config set.\n";
}

function formatManagedEnv(config: ManagedEnvFile): string {
  const env = config.env;
  if (env === undefined) {
    return "No bb-app env set.\n";
  }
  const keys = Object.keys(env).sort();
  if (keys.length === 0) {
    return "No bb-app env set.\n";
  }
  return `${keys.map((key) => `${key}=<set>`).join("\n")}\n`;
}

function formatClientHost(host: ClientHost): string {
  return host.name === undefined || host.name === host.id
    ? host.id
    : `${host.id} (${host.name})`;
}

async function resolveClientSshTargetHostId(
  args: ResolveClientSshTargetHostIdArgs,
): Promise<string> {
  if (args.requestedHostId !== undefined) {
    return args.requestedHostId;
  }
  const serverOrigin = normalizeClientServerOrigin(args.serverOrigin);
  const hostsUrl = new URL("/api/v1/hosts", serverOrigin);
  const response = await fetch(hostsUrl);
  if (!response.ok) {
    throw new Error(
      `Failed to list hosts from ${serverOrigin}: HTTP ${response.status}`,
    );
  }

  const hosts = clientHostsResponseSchema.parse(await response.json());
  const connectedHosts = hosts.filter((host) => host.status === "connected");
  const candidates = connectedHosts.length > 0 ? connectedHosts : hosts;

  if (candidates.length === 1) {
    return candidates[0].id;
  }
  if (candidates.length === 0) {
    throw new Error(`No hosts found on ${serverOrigin}`);
  }

  throw new Error(
    [
      `Expected exactly one host on ${serverOrigin}, but found ${candidates.length}.`,
      `Hosts: ${candidates.map(formatClientHost).join(", ")}`,
      "Pass --host-id <id> to select one.",
    ].join(" "),
  );
}

function setClientSshTarget(
  config: ClientConfig,
  rawServerOrigin: string,
  hostId: string,
  sshAuthority: string,
): ClientConfig {
  const serverOrigin = normalizeClientServerOrigin(rawServerOrigin);
  const nextConfig: ClientConfig = {
    servers: {
      ...config.servers,
    },
  };
  const serverConfig = nextConfig.servers[serverOrigin] ?? { hosts: {} };
  nextConfig.servers[serverOrigin] = {
    hosts: {
      ...serverConfig.hosts,
      [hostId]: { sshAuthority },
    },
  };
  return parseClientConfig(nextConfig);
}

function removeClientSshTarget(
  config: ClientConfig,
  rawServerOrigin: string,
  hostId?: string,
): ClientConfig {
  const serverOrigin = normalizeClientServerOrigin(rawServerOrigin);
  const nextServers = { ...config.servers };
  if (hostId === undefined) {
    delete nextServers[serverOrigin];
    return { servers: nextServers };
  }

  const serverConfig = nextServers[serverOrigin];
  if (serverConfig === undefined) {
    return { servers: nextServers };
  }
  const nextHosts = { ...serverConfig.hosts };
  delete nextHosts[hostId];
  if (Object.keys(nextHosts).length === 0) {
    delete nextServers[serverOrigin];
  } else {
    nextServers[serverOrigin] = { hosts: nextHosts };
  }
  return parseClientConfig({ servers: nextServers });
}

function formatClientSshTargets(config: ClientConfig, json: boolean): string {
  if (json) {
    return `${JSON.stringify(config, null, 2)}\n`;
  }

  const lines: string[] = [];
  for (const serverOrigin of Object.keys(config.servers).sort()) {
    const hosts = config.servers[serverOrigin]?.hosts ?? {};
    for (const hostId of Object.keys(hosts).sort()) {
      const sshAuthority = hosts[hostId]?.sshAuthority;
      if (sshAuthority !== undefined) {
        lines.push(`${serverOrigin} ${hostId} ${sshAuthority}`);
      }
    }
  }

  return lines.length > 0
    ? `${lines.join("\n")}\n`
    : "No client SSH targets set.\n";
}

function localServerHeaders(dataDir: string): Record<string, string> {
  const token = readLocalAccessTokenSync(dataDir);
  return token === null ? {} : { authorization: `Bearer ${token}` };
}

async function mintLocalSignInLink(args: {
  dataDir: string;
  serverUrl: string;
}): Promise<string | null> {
  try {
    const session = z.object({ requireSignIn: z.boolean() }).safeParse(
      await (
        await fetch(new URL("/api/v1/access/session", args.serverUrl), {
          headers: localServerHeaders(args.dataDir),
        })
      ).json(),
    );
    if (!session.success || !session.data.requireSignIn) return null;
    const response = await fetch(
      new URL("/api/v1/access/pairings", args.serverUrl),
      { method: "POST", headers: localServerHeaders(args.dataDir) },
    );
    if (!response.ok) return null;
    const pairing = z
      .object({ code: z.string() })
      .safeParse(await response.json());
    if (!pairing.success) return null;
    const link = new URL(`/pair#code=${pairing.data.code}`, args.serverUrl);
    if (link.hostname === "0.0.0.0" || link.hostname === "[::]") {
      link.hostname = "127.0.0.1";
    }
    return link.toString();
  } catch {
    return null;
  }
}

async function refreshRunningServerConfig(
  args: RefreshRunningServerConfigArgs,
): Promise<boolean> {
  const reloadUrl = new URL("/api/v1/system/config/reload", args.serverUrl);
  let response: Response;
  try {
    response = await fetch(reloadUrl, {
      method: "POST",
      headers: localServerHeaders(args.dataDir),
    });
  } catch {
    if (args.required) {
      throw new Error(`Could not reach bb server at ${args.serverUrl}`);
    }
    return false;
  }

  if (response.ok) {
    return true;
  }

  let message = `bb server rejected config reload with HTTP ${response.status}`;
  try {
    const parsed = apiErrorResponseSchema.safeParse(await response.json());
    if (parsed.success) {
      message = parsed.data.message;
    }
  } catch {}
  throw new Error(message);
}

function isStartupOnlyManagedKey(
  source: "config" | "env",
  key: string,
): boolean {
  if (source === "config") {
    return STARTUP_ONLY_MANAGED_CONFIG_KEYS.has(key);
  }
  return STARTUP_ONLY_MANAGED_ENV_KEYS.has(key) || key.startsWith("BB_FF_");
}

function printStartupOnlyChangeNotice(key: string): void {
  process.stdout.write(
    `${key} is startup-only. The running process keeps its current value; a full bb-app restart is required to apply this change. Run \`bb-app stop && bb-app start\`, or restart the desktop app.\n`,
  );
  if (key === "BB_SERVER_BIND_HOST") {
    process.stdout.write(
      "Until then, the server keeps its previous bind address. If it was bound to 0.0.0.0, that network exposure remains open.\n",
    );
  }
}

async function readConfiguredStartupOnlyManagedKeys(
  dataDir: string,
): Promise<string[]> {
  const [config, envFile] = await Promise.all([
    readManagedConfig({ dataDir }),
    readManagedEnvFile({ dataDir }),
  ]);
  const configuredKeys = new Set<string>();
  for (const key of Object.keys(config.config ?? {})) {
    if (isStartupOnlyManagedKey("config", key)) {
      configuredKeys.add(key);
    }
  }
  for (const key of Object.keys(envFile.env ?? {})) {
    if (isStartupOnlyManagedKey("env", key)) {
      configuredKeys.add(key);
    }
  }
  return [...configuredKeys].sort();
}

async function refreshRunningServerConfigAfterWrite(
  target: { dataDir: string; serverUrl: string },
  source: "config" | "env",
  key: string,
): Promise<void> {
  const refreshed = await refreshRunningServerConfig({
    dataDir: target.dataDir,
    required: false,
    serverUrl: target.serverUrl,
  });
  if (refreshed) {
    if (isStartupOnlyManagedKey(source, key)) {
      printStartupOnlyChangeNotice(key);
    } else {
      process.stdout.write("Reloaded running bb server config.\n");
    }
    return;
  }
  process.stdout.write(
    `No running bb server found at ${target.serverUrl}; config will apply on next start.\n`,
  );
}

async function runConfigCommand(args: RunConfigCommandArgs): Promise<void> {
  const commandArgs = args.args;
  if (
    commandArgs.length === 0 ||
    (commandArgs.length === 1 && commandArgs[0] === CONFIG_LIST_COMMAND)
  ) {
    process.stdout.write(
      formatManagedConfig(await readManagedConfig({ dataDir: args.dataDir })),
    );
    return;
  }
  if (commandArgs.length === 1 && isHelpArgument(commandArgs[0])) {
    printConfigHelp(args.dataDir);
    return;
  }
  if (commandArgs.length === 1 && commandArgs[0] === CONFIG_REFRESH_COMMAND) {
    await refreshRunningServerConfig({
      dataDir: args.dataDir,
      required: true,
      serverUrl: args.serverUrl,
    });
    process.stdout.write("Reloaded running bb server config.\n");
    const startupOnlyKeys = await readConfiguredStartupOnlyManagedKeys(
      args.dataDir,
    );
    if (startupOnlyKeys.length > 0) {
      process.stdout.write(
        `Startup-only settings currently configured (${startupOnlyKeys.join(", ")}) apply on the next full bb-app restart.\n`,
      );
    }
    return;
  }
  if (commandArgs[0] === CONFIG_UNSET_COMMAND) {
    if (commandArgs.length !== 2) {
      throw new Error("Usage: bb-app config unset <key>");
    }
    const key = resolveManagedConfigKey(commandArgs[1]);
    await mutateManagedConfig(args.dataDir, (current) =>
      unsetManagedConfigKey(current, key),
    );
    process.stdout.write(
      `Unset ${key} in ${formatBbAppConfigPath(args.dataDir)}\n`,
    );
    await refreshRunningServerConfigAfterWrite(args, "config", key);
    return;
  }
  if (commandArgs[0] !== SET_COMMAND || commandArgs.length !== 3) {
    throw new Error("Usage: bb-app config set <key> <value>");
  }

  const value = commandArgs[2].trim();
  if (value.length === 0) {
    throw new Error("Config value must not be empty. Use unset to remove it.");
  }
  const key = resolveManagedConfigKey(commandArgs[1]);
  await writeManagedConfig({
    config: createManagedConfigPatch(key, value),
    dataDir: args.dataDir,
  });
  process.stdout.write(
    `Set ${key} in ${formatBbAppConfigPath(args.dataDir)}\n`,
  );
  await refreshRunningServerConfigAfterWrite(args, "config", key);
}

async function runEnvCommand(args: RunEnvCommandArgs): Promise<void> {
  const commandArgs = args.args;
  if (
    commandArgs.length === 0 ||
    (commandArgs.length === 1 && commandArgs[0] === CONFIG_LIST_COMMAND)
  ) {
    process.stdout.write(
      formatManagedEnv(await readManagedEnvFile({ dataDir: args.dataDir })),
    );
    return;
  }
  if (commandArgs.length === 1 && isHelpArgument(commandArgs[0])) {
    printEnvHelp(args.dataDir);
    return;
  }
  if (commandArgs[0] === CONFIG_UNSET_COMMAND) {
    if (commandArgs.length !== 2) {
      throw new Error("Usage: bb-app env unset <key>");
    }
    const key = resolveManagedEnvKey(commandArgs[1]);
    await mutateManagedEnv(args.dataDir, (current) =>
      unsetManagedEnvKey(current, key),
    );
    process.stdout.write(
      `Unset ${key} in ${formatBbAppEnvPath(args.dataDir)}\n`,
    );
    await refreshRunningServerConfigAfterWrite(args, "env", key);
    return;
  }
  if (commandArgs[0] !== SET_COMMAND || commandArgs.length !== 3) {
    throw new Error("Usage: bb-app env set <key> <value>");
  }

  const key = resolveManagedEnvKey(commandArgs[1]);
  const value = commandArgs[2].trim();
  if (value.length === 0) {
    throw new Error("Env value must not be empty. Use unset to remove it.");
  }
  if (key === "BB_SERVER_BIND_HOST") {
    parseServerBindHost(value);
  }
  const patch = createManagedEnvPatch(key, value);
  await mutateManagedEnv(args.dataDir, (current) =>
    mergeManagedEnvFile(current, patch),
  );
  process.stdout.write(`Set ${key} in ${formatBbAppEnvPath(args.dataDir)}\n`);
  await refreshRunningServerConfigAfterWrite(args, "env", key);
}

async function writeOwnCliLauncher(
  context: BbAppStartContext,
): Promise<string | null> {
  const launcherPath = formatCliLauncherPath({
    dataDir: context.dataDir,
    platform: process.platform,
  });
  try {
    const written = await writeCliLauncher({
      content: renderCliLauncher({
        dataDir: context.dataDir,
        platform: process.platform,
        target: resolveCliLauncherTarget({
          electron: process.versions.electron !== undefined,
          env: process.env,
          execPath: process.execPath,
          packageRoot: context.packageRoot,
          platform: process.platform,
        }),
      }),
      launcherPath,
    });
    return written === "foreign" ? null : launcherPath;
  } catch (error) {
    log(
      yellow("!"),
      `Could not write the bb command launcher at ${launcherPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function runClientCommand(args: RunClientCommandArgs): Promise<void> {
  const commandArgs = args.args;
  if (
    commandArgs.length === 0 ||
    (commandArgs.length === 1 && isHelpArgument(commandArgs[0]))
  ) {
    printClientHelp(args.dataDir);
    return;
  }

  if (commandArgs[0] !== CLIENT_SSH_TARGET_COMMAND) {
    throw new Error(
      `Unsupported bb-app client command "${commandArgs[0]}". Use "ssh-target".`,
    );
  }

  const subcommand = commandArgs[1];
  if (subcommand === CONFIG_LIST_COMMAND || subcommand === undefined) {
    if (commandArgs.length > 2) {
      throw new Error("Usage: bb-app client ssh-target list [--json]");
    }
    process.stdout.write(
      formatClientSshTargets(
        await readClientConfig({ dataDir: args.dataDir }),
        args.json,
      ),
    );
    return;
  }

  if (subcommand === SET_COMMAND) {
    if (commandArgs.length !== 4) {
      throw new Error(
        "Usage: bb-app client ssh-target set <server-origin> <ssh-target> [--host-id <id>]",
      );
    }
    const serverOrigin = commandArgs[2];
    const sshAuthority = commandArgs[3].trim();
    if (sshAuthority.length === 0) {
      throw new Error("SSH target must not be empty");
    }
    const hostId = await resolveClientSshTargetHostId({
      ...(args.hostId !== undefined ? { requestedHostId: args.hostId } : {}),
      serverOrigin,
    });
    await mutateClientConfig(args.dataDir, (current) =>
      setClientSshTarget(current, serverOrigin, hostId, sshAuthority),
    );
    process.stdout.write(
      `Set client SSH target in ${formatClientConfigPath(args.dataDir)}\n`,
    );
    return;
  }

  if (subcommand === REMOVE_COMMAND) {
    if (commandArgs.length !== 3) {
      throw new Error(
        "Usage: bb-app client ssh-target remove <server-origin> [--host-id <id>]",
      );
    }
    await mutateClientConfig(args.dataDir, (current) =>
      removeClientSshTarget(current, commandArgs[2], args.hostId),
    );
    process.stdout.write(
      `Removed client SSH target from ${formatClientConfigPath(args.dataDir)}\n`,
    );
    return;
  }

  throw new Error(
    `Unsupported bb-app client ssh-target command "${subcommand}". Use list, set, or remove.`,
  );
}

function requiredHostArtifactPaths(context: BbAppStartContext): ArtifactPath[] {
  return [
    { kind: "file", label: "host daemon entry", path: context.daemonEntry },
    {
      kind: "file",
      label: "bundled bb CLI",
      path: join(context.daemonBundleDir, "bb"),
    },
    {
      kind: "chunk-dir",
      label: "bundled bb CLI chunks",
      path: join(context.daemonBundleDir, "bb-chunks"),
    },
    {
      kind: "file",
      label: "provider bridge worker",
      path: join(context.daemonBundleDir, "bb-provider-bridge-worker.mjs"),
    },
    {
      kind: "file",
      label: "parcel watcher child",
      path: join(context.daemonBundleDir, "bb-parcel-watcher-child.mjs"),
    },
    {
      kind: "file",
      label: "plugin host worker",
      path: join(context.daemonBundleDir, "bb-plugin-host-worker.mjs"),
    },
  ];
}

function requiredFullStackArtifactPaths(
  context: BbAppStartContext,
): ArtifactPath[] {
  return [
    ...requiredHostArtifactPaths(context),
    { kind: "file", label: "server entry", path: context.serverEntry },
    {
      kind: "file",
      label: "web app",
      path: join(context.appDistDir, "index.html"),
    },
  ];
}

function artifactPresent(artifact: ArtifactPath): boolean {
  switch (artifact.kind) {
    case "file":
      return existsSync(artifact.path);
    case "chunk-dir":
      try {
        return readdirSync(artifact.path).some((name) => name.endsWith(".js"));
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "ENOENT" || error.code === "ENOTDIR")
        ) {
          return false;
        }
        throw error;
      }
  }
}

export function assertBbAppArtifacts(context: BbAppStartContext): void {
  const missingArtifact = requiredFullStackArtifactPaths(context).find(
    (artifact) => !artifactPresent(artifact),
  );
  if (missingArtifact) {
    throw new Error(
      `Missing ${missingArtifact.label} at ${missingArtifact.path}. Rebuild bb-app before running this package.`,
    );
  }
}

export function assertBbHostArtifacts(context: BbAppStartContext): void {
  const missingArtifact = requiredHostArtifactPaths(context).find(
    (artifact) => !artifactPresent(artifact),
  );
  if (missingArtifact) {
    throw new Error(
      `Missing ${missingArtifact.label} at ${missingArtifact.path}. Rebuild the bb host artifact before running this package.`,
    );
  }
}

async function pathExists(pathToCheck: string): Promise<boolean> {
  try {
    await access(pathToCheck);
    return true;
  } catch {
    return false;
  }
}

async function readPersistedHostId(dataDir: string): Promise<string | null> {
  try {
    const value = (
      await readFile(join(dataDir, HOST_ID_FILE_NAME), "utf8")
    ).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function readPersistedHostAuthId(
  dataDir: string,
): Promise<string | null> {
  try {
    const auth = persistedHostAuthSchema.parse(
      JSON.parse(await readFile(join(dataDir, HOST_AUTH_FILE_NAME), "utf8")),
    );
    return auth.hostId;
  } catch {
    return null;
  }
}

async function requireExpectedHostDaemonId(args: {
  dataDir: string;
  env: NodeJS.ProcessEnv;
}): Promise<string> {
  const hostId =
    toOptionalString(args.env.BB_HOST_ID) ??
    (await readPersistedHostId(args.dataDir)) ??
    (await readPersistedHostAuthId(args.dataDir));
  if (hostId === null) {
    throw new Error("Could not resolve the expected host daemon ID");
  }
  return hostId;
}

async function requestMatchingHostEnrollKey(
  args: RequestHostEnrollKeyArgs,
): Promise<HostEnrollKeyResponse> {
  const response = await fetch(`${args.serverUrl}/internal/hosts/enroll-key`, {
    body: JSON.stringify(
      createHostEnrollKeyRequestBody({
        requestedHostId: args.requestedHostId,
      }),
    ),
    headers: {
      ...localServerHeaders(args.dataDir),
      "content-type": "application/json",
    },
    method: "POST",
  });

  if (response.status !== 201) {
    const detail = await response.text();
    throw new Error(
      `Failed to request host enroll key: ${response.status} ${response.statusText}${detail ? ` - ${detail}` : ""}`,
    );
  }

  const enrollKeyResponse = hostEnrollKeyResponseSchema.parse(
    await response.json(),
  );
  if (
    args.requestedHostId !== null &&
    enrollKeyResponse.hostId !== args.requestedHostId
  ) {
    throw new Error(
      `Enroll key response host ID ${enrollKeyResponse.hostId} does not match persisted host ID ${args.requestedHostId}`,
    );
  }
  return enrollKeyResponse;
}

async function maybeAddAutoJoinEnv(
  args: MaybeAddAutoJoinEnvArgs,
): Promise<NodeJS.ProcessEnv> {
  if (toOptionalString(args.env.BB_HOST_ENROLL_KEY) !== undefined) {
    return args.env;
  }
  if (await pathExists(join(args.dataDir, HOST_AUTH_FILE_NAME))) {
    return args.env;
  }

  const requestedHostId =
    toOptionalString(args.env.BB_HOST_ID) ??
    (await readPersistedHostId(args.dataDir));
  const enrollKeyResponse = await requestMatchingHostEnrollKey({
    dataDir: args.dataDir,
    requestedHostId,
    serverUrl: args.serverUrl,
  });

  return {
    ...args.env,
    BB_HOST_ENROLL_KEY: enrollKeyResponse.enrollKey,
    BB_HOST_ID: enrollKeyResponse.hostId,
  };
}

async function readServerHealthLaunchId(
  response: Response,
): Promise<string | null> {
  try {
    const health = serverHealthResponseSchema.safeParse(await response.json());
    return health.success ? (health.data.launchId ?? null) : null;
  } catch {
    return null;
  }
}

async function isHealthyServerAnswering(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(HEALTH_CHECK_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      return false;
    }
    const health = serverHealthResponseSchema.safeParse(await response.json());
    return health.success && health.data.ok;
  } catch {
    return false;
  }
}

export async function waitForServerHealth(
  args: WaitForServerHealthArgs,
): Promise<void> {
  const timeoutMs = args.timeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let foreignServerAnswered = false;
  const describeFailure = (reason: string): string =>
    foreignServerAnswered
      ? `${reason}: another server is already answering at ${args.url}`
      : reason;
  while (Date.now() <= deadline) {
    if (args.childProcess && hasProcessExited(args.childProcess)) {
      throw new Error(
        describeFailure("Process exited before becoming healthy"),
      );
    }
    try {
      const response = await fetch(args.url, {
        signal: AbortSignal.timeout(HEALTH_CHECK_REQUEST_TIMEOUT_MS),
      });
      if (response.ok) {
        const launchId = await readServerHealthLaunchId(response);
        if (launchId === args.expectedLaunchId) {
          return;
        }
        foreignServerAnswered = true;
      }
    } catch {}
    await delayMilliseconds({ ms: HEALTH_CHECK_INTERVAL_MS });
  }
  throw new Error(
    describeFailure(`Timed out waiting for health at ${args.url}`),
  );
}

function normalizeServerUrlForComparison(serverUrl: string): string {
  const url = new URL(serverUrl);
  if (url.hostname === "localhost") url.hostname = BB_LOOPBACK_HOST;
  return url.href.replace(/\/$/u, "");
}

export async function waitForHostDaemonStatus(
  args: WaitForHostDaemonStatusArgs,
): Promise<void> {
  const timeoutMs = args.timeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const expectedServerUrl = normalizeServerUrlForComparison(
    args.expectedServerUrl,
  );
  const statusUrl = `http://${BB_LOOPBACK_HOST}:${args.port}/status`;

  while (Date.now() <= deadline) {
    args.signal?.throwIfAborted();
    if (args.childProcess && hasProcessExited(args.childProcess)) {
      throw new Error("Host daemon exited before becoming ready");
    }
    try {
      const response = await fetch(statusUrl, {
        signal: AbortSignal.any([
          AbortSignal.timeout(HEALTH_CHECK_REQUEST_TIMEOUT_MS),
          ...(args.signal ? [args.signal] : []),
        ]),
      });
      if (response.ok) {
        const status = hostDaemonStatusSchema.parse(await response.json());
        if (
          status.connected &&
          status.hostId === args.expectedHostId &&
          normalizeServerUrlForComparison(status.serverUrl) ===
            expectedServerUrl
        ) {
          return;
        }
      }
    } catch {}
    await sleep(HEALTH_CHECK_INTERVAL_MS, undefined, { signal: args.signal });
  }
  throw new Error(
    `Timed out waiting for host daemon ${args.expectedHostId} to connect to ${expectedServerUrl} at ${statusUrl}`,
  );
}

function spawnNamedManagedProcess(
  args: SpawnNamedManagedProcessArgs,
): ChildManagedProcessRun {
  const childProcess = spawnLoggedProcess({
    ...args,
    logName: args.processName === "server" ? "server" : "host-daemon",
  });
  return {
    childProcess,
    exit: waitForNamedProcessExit({
      childProcess,
      processName: args.processName,
    }),
    async terminate(signal): Promise<void> {
      await terminateProcessIfRunning({
        childProcess,
        processName: args.processName,
        signal,
      });
    },
  };
}

async function waitForNamedProcessExit(
  args: WaitForNamedProcessExitArgs,
): Promise<NamedProcessExitResult> {
  return {
    processName: args.processName,
    result: await waitForProcessExit(args.childProcess),
  };
}

function formatProcessExitResult(result: ProcessExitResult): string {
  if (result.code !== null) {
    return `code ${result.code}`;
  }
  if (result.signal !== null) {
    return `signal ${result.signal}`;
  }
  return "no exit code or signal";
}

function formatManagedProcessName(processName: ManagedProcessName): string {
  return processName === "server" ? "Server" : "Host daemon";
}

function formatManagedProcessLabel(processName: ManagedProcessName): string {
  return processName === "server" ? "server" : "host daemon";
}

function toExitCode(result: ProcessExitResult): number {
  if (result.code !== null) {
    return result.code;
  }
  return result.signal === null ? 1 : 128;
}

function delayMilliseconds(args: DelayMillisecondsArgs): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, args.ms);
  });
}

async function terminateProcessIfRunning(
  args: TerminateProcessIfRunningArgs,
): Promise<void> {
  if (hasProcessExited(args.childProcess)) {
    return;
  }
  args.childProcess.kill(args.signal);
  const gracefulResult = await waitForProcessExitWithTimeout({
    childProcess: args.childProcess,
    timeoutMs: MANAGED_PROCESS_TERMINATION_TIMEOUT_MS,
  });
  if (gracefulResult === "exited") {
    return;
  }

  log(
    yellow("!"),
    `${args.processName} did not stop after ${MANAGED_PROCESS_TERMINATION_TIMEOUT_MS}ms - sending SIGKILL`,
  );
  if (!hasProcessExited(args.childProcess)) {
    args.childProcess.kill("SIGKILL");
  }
  await waitForProcessExitWithTimeout({
    childProcess: args.childProcess,
    timeoutMs: MANAGED_PROCESS_KILL_TIMEOUT_MS,
  });
}

function createSharedEnv(args: CreateSharedEnvArgs): NodeJS.ProcessEnv {
  return {
    ...args.env,
    BB_APP_VERSION: args.context.appVersion,
    BB_DATA_DIR: args.context.dataDir,
    BB_HOST_DAEMON_PORT: String(args.context.daemonPort),
    BB_SERVER_PORT: String(args.context.serverPort),
    NODE_ENV: "production",
  };
}

function resolveServerAppSurface(env: NodeJS.ProcessEnv): AppSurface {
  return parseAppSurface(env[APP_SURFACE_ENV_NAME]) ?? APP_SURFACE_WEB;
}

function resolveOwnAppInstall(args: {
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
}): Promise<AppInstall> {
  return resolveAppInstall({
    desktop: resolveServerAppSurface(args.env) === APP_SURFACE_DESKTOP,
    runner: runCommand,
    sourceRoot: runsFromSourceCheckout(import.meta.url)
      ? resolve(args.context.packageRoot, "..", "..")
      : null,
  });
}

export function createServerEnv(args: CreateServerEnvArgs): NodeJS.ProcessEnv {
  const inheritedEnv = hostToolchain.environment(args.env);
  delete inheritedEnv[APP_INSTALL_KIND_ENV_NAME];
  delete inheritedEnv[APP_SOURCE_COMMIT_ENV_NAME];
  delete inheritedEnv[APP_SOURCE_ORIGIN_ENV_NAME];
  delete inheritedEnv[CLI_LAUNCHER_ENV_NAME];
  return {
    ...inheritedEnv,
    ...appInstallEnv(args.install),
    ...(args.cliLauncherPath === null
      ? {}
      : { [CLI_LAUNCHER_ENV_NAME]: args.cliLauncherPath }),
    BB_APP_VERSION: args.context.appVersion,
    [APP_SURFACE_ENV_NAME]: resolveServerAppSurface(args.env),
    BB_CLI: join(args.context.daemonBundleDir, "bb"),
    BB_CLI_DIR: args.context.daemonBundleDir,
    BB_DATA_DIR: args.context.dataDir,
    BB_HOST_DAEMON_PORT: String(args.context.daemonPort),
    BB_SERVER_PORT: String(args.context.serverPort),
    ...serverServiceProgramEnv({ context: args.context, env: args.env }),
    NODE_ENV: "production",
  };
}

export function resolveLauncherServiceProgram(args: {
  context: Pick<BbAppStartContext, "packageRoot">;
  electron: boolean;
  env: NodeJS.ProcessEnv;
  execPath: string;
}): ServerServiceProgram | null {
  if (args.electron && toOptionalString(args.env.APPIMAGE) !== undefined) {
    return null;
  }
  const entryPath = join(args.context.packageRoot, "dist", "bb-app.js");
  if (!existsSync(entryPath)) {
    return null;
  }
  return {
    electron: args.electron,
    entryPath,
    runtimePath: args.execPath,
  };
}

function serverServiceProgramEnv(args: {
  context: Pick<BbAppStartContext, "packageRoot">;
  env: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const inherited = readServerServiceProgram(args.env);
  const program =
    inherited ??
    resolveLauncherServiceProgram({
      context: args.context,
      electron: process.versions.electron !== undefined,
      env: args.env,
      execPath: process.execPath,
    });
  return program === null
    ? {}
    : {
        [SERVER_SERVICE_PROGRAM_ENV_NAME]: formatServerServiceProgram(program),
      };
}

export function createDaemonEnv(args: CreateDaemonEnvArgs): NodeJS.ProcessEnv {
  return {
    ...hostToolchain.environment(stripThreadContextEnv(args.env)),
    BB_APP_VERSION: args.context.appVersion,
    BB_BRIDGE_DIR: args.context.daemonBundleDir,
    BB_CLI_DIR: args.context.daemonBundleDir,
    BB_DATA_DIR: args.context.dataDir,
    BB_HOST_DAEMON_PORT: String(args.context.daemonPort),
    BB_SERVER_URL: args.serverUrl,
    NODE_ENV: "production",
  };
}

function createCliEnv(args: CreateCliEnvArgs): NodeJS.ProcessEnv {
  const cliEnv: NodeJS.ProcessEnv = {
    ...args.env,
    BB_APP_VERSION: args.context.appVersion,
    BB_HOST_DAEMON_PORT: String(args.context.daemonPort),
    [MACHINE_INSTALLER_ENV_NAME]: join(
      dirname(args.context.serverEntry),
      "assets",
      "install-machine.sh",
    ),
    ...serverServiceProgramEnv({ context: args.context, env: args.env }),
    NODE_ENV: "production",
  };

  if (toOptionalString(cliEnv.BB_SERVER_URL) === undefined) {
    cliEnv.BB_SERVER_URL = args.context.serverUrl;
  }
  if (toOptionalString(cliEnv.BB_DATA_DIR) === undefined) {
    cliEnv.BB_DATA_DIR = args.context.dataDir;
  }

  return cliEnv;
}

function resolveHostDaemonServerUrl(
  args: ResolveHostDaemonServerUrlArgs,
): string {
  return toOptionalString(args.env.BB_SERVER_URL) ?? args.context.serverUrl;
}

export async function resolveMovedDaemonLaunch(
  args: ResolveMovedDaemonLaunchArgs,
): Promise<MovedDaemonLaunch> {
  const options: LauncherCliOptions = { ...args.options };
  delete options.serverUrl;
  const runtime = await resolveBbAppRuntimeState({
    entrypointUrl: args.entrypointUrl,
    env: args.env,
    homeDir: args.homeDir,
    options,
    serverUrlMode: "managed",
    ...(args.worktreePolicy === null
      ? {}
      : { worktreePolicy: args.worktreePolicy }),
  });
  const serverUrl = runtime.config.serverUrl ?? args.movedFile.serverUrl;
  return {
    context: runtime.context,
    env: createDaemonEnv({
      context: runtime.context,
      env: createSharedEnv({
        context: runtime.context,
        env: stripThreadContextEnv(runtime.env),
      }),
      serverUrl,
    }),
    serverUrl,
  };
}

function resolveEnrollmentRequirements(
  args: ResolveEnrollmentRequirementsArgs,
): EnrollmentRequirements {
  const enrollKey = toOptionalString(args.env.BB_HOST_ENROLL_KEY);
  return {
    enrolled: existsSync(join(args.context.dataDir, HOST_AUTH_FILE_NAME)),
    ...(enrollKey !== undefined ? { enrollKey } : {}),
  };
}

function resolveHostDaemonCommand(
  args: string[],
): ResolveHostDaemonCommandResult {
  if (args.length === 0) {
    return { kind: "start" };
  }
  if (args.length === 1 && args[0] === HOST_DAEMON_JOIN_COMMAND) {
    return { kind: "join" };
  }
  throw new Error(
    `bb-app host-daemon accepts no subcommand except ${HOST_DAEMON_JOIN_COMMAND}`,
  );
}

export async function createHostDaemonJoinEnv(
  args: CreateHostDaemonJoinEnvArgs,
): Promise<NodeJS.ProcessEnv> {
  const requestedHostId =
    toOptionalString(args.env.BB_HOST_ID) ??
    (await readPersistedHostId(args.context.dataDir));
  const suppliedJoinCode = toOptionalString(args.env.BB_HOST_ENROLL_KEY);
  const machineCredential = toOptionalString(
    args.env.BB_CONNECT_MACHINE_CREDENTIAL,
  );
  const connectMachineId = toOptionalString(args.env.BB_CONNECT_MACHINE_ID);
  const writeJoinConfig = (): Promise<void> =>
    writeManagedConfig({
      config: {
        serverUrl: args.serverUrl,
        ...(machineCredential !== undefined ? { machineCredential } : {}),
        ...(connectMachineId !== undefined ? { connectMachineId } : {}),
      },
      dataDir: args.context.dataDir,
    });
  if (suppliedJoinCode !== undefined) {
    if (requestedHostId === null) {
      throw new Error("--host-id is required when --join-code is supplied");
    }
    await writeJoinConfig();
    return {
      ...args.env,
      BB_HOST_ENROLL_KEY: suppliedJoinCode,
      BB_HOST_ID: requestedHostId,
    };
  }
  const enrollKeyResponse = await requestMatchingHostEnrollKey({
    dataDir: args.context.dataDir,
    requestedHostId,
    serverUrl: args.serverUrl,
  });

  await writeJoinConfig();

  return {
    ...args.env,
    BB_HOST_ENROLL_KEY: enrollKeyResponse.enrollKey,
    BB_HOST_ID: enrollKeyResponse.hostId,
  };
}

interface ResolveBundledCliLaunchArgs {
  args: string[];
  bundledCliPath: string;
  cliOverride: string | null;
  nodePath: string;
  platform: NodeJS.Platform;
}

export function resolveBundledCliLaunch(args: ResolveBundledCliLaunchArgs): {
  command: string;
  args: string[];
} {
  if (args.cliOverride === null) {
    return {
      command: args.nodePath,
      args: [args.bundledCliPath, ...args.args],
    };
  }
  return args.platform === "win32" && win32.extname(args.cliOverride) === ""
    ? { command: args.nodePath, args: [args.cliOverride, ...args.args] }
    : { command: args.cliOverride, args: args.args };
}

export async function runBundledCliCommand(
  args: RunBundledCliCommandArgs,
): Promise<number> {
  const cliOverride =
    args.env[CLI_REEXEC_ENV_NAME] === "1"
      ? null
      : (toOptionalString(args.env.BB_CLI) ?? null);
  const launch = resolveBundledCliLaunch({
    args: args.args,
    bundledCliPath: join(args.context.daemonBundleDir, "bb"),
    cliOverride,
    nodePath: process.execPath,
    platform: process.platform,
  });
  const env = createCliEnv({ context: args.context, env: args.env });
  if (cliOverride !== null) {
    env[CLI_REEXEC_ENV_NAME] = "1";
  }
  const childProcess = spawn(launch.command, launch.args, {
    cwd: process.cwd(),
    env,
    stdio: "inherit",
  });

  return toExitCode(await waitForProcessExit(childProcess));
}

interface ResolveBbCliRuntimeArgs {
  entrypointUrl: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

export async function resolveBbCliRuntime(
  args: ResolveBbCliRuntimeArgs,
): Promise<{
  context: BbAppStartContext;
  env: NodeJS.ProcessEnv;
  serverUrlWarning?: string;
}> {
  if (toOptionalString(args.env.BB_CLI) !== undefined) {
    return {
      context: resolveBbAppStartContext(args),
      env: args.env,
    };
  }
  const runtime = await resolveBbAppRuntimeState({
    ...args,
    options: createDefaultLauncherOptions(),
    serverUrlMode: "managed",
  });
  const { context, env } = runtime;
  const serverUrlWarning =
    runtime.usesDefaultServerUrl &&
    context.dataDir !== resolveProdDataDir({ homeDir: args.homeDir })
      ? `Warning: BB_DATA_DIR does not select a server. Using ${context.serverUrl}; set BB_SERVER_URL to target a different server.`
      : undefined;
  return { context, env, serverUrlWarning };
}

export async function runBbCli(
  cliArgs: string[] = process.argv.slice(2),
): Promise<void> {
  const runtime = await resolveBbCliRuntime({
    entrypointUrl: import.meta.url,
    env: process.env,
    homeDir: homedir(),
  });
  assertBbHostArtifacts(runtime.context);
  if (runtime.serverUrlWarning !== undefined) {
    process.stderr.write(`${runtime.serverUrlWarning}\n`);
  }
  process.exitCode = await runBundledCliCommand({
    args: cliArgs,
    context: runtime.context,
    env: runtime.env,
  });
}

async function assertConfiguredServerBindHost(
  args: AssertConfiguredServerBindHostArgs,
): Promise<void> {
  const configuredServerBindHost = args.runtime.serverEnv.BB_SERVER_BIND_HOST;
  if (configuredServerBindHost === undefined) {
    return;
  }
  try {
    parseServerBindHost(configuredServerBindHost);
  } catch (error) {
    const envFile = await readManagedEnvFile({
      dataDir: args.runtime.context.dataDir,
    });
    if (
      args.optionServerBindHost === undefined &&
      envFile.env?.BB_SERVER_BIND_HOST === configuredServerBindHost &&
      error instanceof Error
    ) {
      throw new Error(
        `Invalid bb-app env at ${args.runtime.context.envFile}: ${error.message}`,
      );
    }
    throw error;
  }
}

export async function runBbServer(
  cliArgs: string[] = process.argv.slice(2),
): Promise<void> {
  const parsedArgs = parseLauncherArgs(cliArgs);
  if (parsedArgs.options.help) {
    process.stdout.write(`bb-server

Usage:
  bb-server [--data-dir <path>] [--server-bind-host <host>] [--server-port <port>]

Logs rotate in <data-dir>/logs/server.N.log. Startup errors and crashes append to <data-dir>/logs/server-stdio.log.
Exits with code 3 without starting when the server on this data directory moved to another machine, unless a move back to this computer is in progress.
`);
    return;
  }
  if (parsedArgs.positionals.length > 0) {
    throw new Error("bb-server does not accept arguments.");
  }

  const runtime = await resolveBbAppRuntimeState({
    entrypointUrl: import.meta.url,
    env: process.env,
    homeDir: homedir(),
    options: parsedArgs.options,
    serverUrlMode: "local",
  });
  const movedFile = await readBbServerMoveRefusal({
    dataDir: runtime.context.dataDir,
  });
  if (movedFile !== null) {
    process.stderr.write(`${formatServerMovedNotice(movedFile)}\n`);
    process.exitCode = BB_SERVER_MOVED_EXIT_CODE;
    return;
  }
  await assertConfiguredServerBindHost({
    optionServerBindHost: parsedArgs.options.serverBindHost,
    runtime,
  });
  assertBbAppArtifacts(runtime.context);

  log(" ", dim(`logs: ${runtime.context.logDir}/`));
  const childProcess = spawnLoggedProcess({
    command: process.execPath,
    args: [...nodeNetworkArgs(runtime.serverEnv), runtime.context.serverEntry],
    logDir: runtime.context.logDir,
    logName: "server",
    env: createServerEnv({
      cliLauncherPath: null,
      context: runtime.context,
      env: runtime.serverEnv,
      install: await resolveOwnAppInstall({
        context: runtime.context,
        env: runtime.serverEnv,
      }),
    }),
  });
  process.exitCode = toExitCode(await waitForProcessExit(childProcess));
}

async function runHostDaemonOnly(args: RunHostDaemonOnlyArgs): Promise<void> {
  const command = resolveHostDaemonCommand(args.args);
  const baseDaemonEnv = args.env;
  const serverUrl = resolveHostDaemonServerUrl({
    context: args.context,
    env: baseDaemonEnv,
  });
  const joinEnv =
    command.kind === "join"
      ? await createHostDaemonJoinEnv({
          context: args.context,
          env: baseDaemonEnv,
          serverUrl,
        })
      : baseDaemonEnv;
  const daemonEnv = createDaemonEnv({
    context: args.context,
    env: joinEnv,
    serverUrl,
  });
  const enrollment = resolveEnrollmentRequirements({
    context: args.context,
    env: daemonEnv,
  });

  process.stdout.write(`\n  ${bold("bb host-daemon")}\n\n`);

  if (existsSync(args.context.daemonLockDir)) {
    warnExistingDaemonLock(args.context.daemonLockDir);
  }

  if (!enrollment.enrolled && enrollment.enrollKey === undefined) {
    endStep(
      red("✗"),
      `Not enrolled - set BB_HOST_ENROLL_KEY to join ${serverUrl}`,
    );
    process.stdout.write("\n");
    log(" ", dim("Run this command to request enrollment and start daemon:"));
    log(" ", dim(`  bb-app host-daemon join --server-url ${serverUrl}`));
    process.stdout.write("\n");
    process.exitCode = 1;
    return;
  }

  const expectedHostId = await requireExpectedHostDaemonId({
    dataDir: args.context.dataDir,
    env: daemonEnv,
  });

  beginStep(
    enrollment.enrolled ? "Starting daemon" : "Enrolling and starting daemon",
  );

  const startDaemon = (): ChildManagedProcessRun =>
    spawnNamedManagedProcess({
      args: [...nodeNetworkArgs(daemonEnv), args.context.daemonEntry],
      command: process.execPath,
      env: daemonEnv,
      logDir: args.context.logDir,
      processName: "daemon",
    });
  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write("\n");
    log(dim("●"), "Shutting down");
    await currentRun.terminate(signal);
  };

  const removeSignalForwarding = installTerminationSignalForwarding(
    (signal) => {
      void shutdown(signal);
    },
  );

  const firstRun = startDaemon();
  let currentRun: ManagedProcessRun = firstRun;

  const supervise = args.supervise && command.kind === "start";
  const readiness = new AbortController();
  const daemonExit = supervise
    ? superviseHostDaemonProcess({
        delayMilliseconds,
        firstRun,
        isShutdownRequested: () => shuttingDown,
        now: Date.now,
        startDaemon: () => {
          currentRun = startDaemon();
          return currentRun;
        },
      })
    : firstRun.exit.then(({ result }) => result);

  try {
    try {
      const ready = waitForHostDaemonStatus({
        childProcess: supervise ? null : firstRun.childProcess,
        expectedHostId,
        expectedServerUrl: serverUrl,
        port: args.context.daemonPort,
        timeoutMs: supervise ? Infinity : HEALTH_CHECK_TIMEOUT_MS,
        signal: readiness.signal,
      });
      const exited = supervise
        ? await Promise.race([ready.then(() => null), daemonExit])
        : await ready.then(() => null);
      if (exited !== null) {
        process.exitCode = toExitCode(exited);
        return;
      }
    } catch {
      endStep(red("✗"), "Host daemon failed to start");
      log(" ", dim(`lock: ${args.context.daemonLockDir}`));
      log(" ", dim(`logs: ${args.context.logDir}/`));
      process.exitCode = 1;
      await shutdown("SIGTERM");
      return;
    }

    endStep(green("✓"), "Host daemon running");

    process.stdout.write("\n");
    log(green("●"), bold("bb host-daemon is ready"));
    process.stdout.write("\n");
    log(" ", formatReadyOutputRow("server", cyan(serverUrl)));
    log(" ", formatReadyOutputRow("daemon", String(args.context.daemonPort)));
    log(" ", formatReadyOutputRow("data", args.context.dataDir));
    log(" ", formatReadyOutputRow("logs", `${args.context.logDir}/`));
    log(" ", formatReadyOutputRow("lock", args.context.daemonLockFile));
    log(
      " ",
      formatReadyOutputRow(
        "auth",
        join(args.context.dataDir, HOST_AUTH_FILE_NAME),
      ),
    );
    process.stdout.write("\n");
    log(" ", dim("Press Ctrl+C to stop"));

    process.exitCode = toExitCode(await daemonExit);
  } finally {
    readiness.abort();
    removeSignalForwarding();
  }
}

export async function superviseHostDaemonProcess(
  args: SuperviseHostDaemonProcessArgs,
): Promise<ProcessExitResult> {
  let run = args.firstRun;
  let startedAt = args.now();
  let backoffMs = HOST_DAEMON_RESTART_INITIAL_DELAY_MS;
  for (;;) {
    const { result } = await run.exit;
    if (args.isShutdownRequested() || result.code === 0) {
      return result;
    }
    if (args.now() - startedAt >= HOST_DAEMON_RESTART_STABLE_UPTIME_MS) {
      backoffMs = HOST_DAEMON_RESTART_INITIAL_DELAY_MS;
    }
    const restartRequested = result.code === HOST_DAEMON_RESTART_EXIT_CODE;
    const delayMs = restartRequested ? 0 : backoffMs;
    if (!restartRequested) {
      backoffMs = Math.min(backoffMs * 2, HOST_DAEMON_RESTART_MAX_DELAY_MS);
    }
    log(
      yellow("!"),
      `host daemon exited with ${formatProcessExitResult(result)} - restarting host daemon${
        delayMs === 0 ? "" : ` in ${delayMs / 1_000}s`
      }`,
    );
    await args.delayMilliseconds({ ms: delayMs });
    if (args.isShutdownRequested()) {
      return result;
    }
    run = args.startDaemon();
    startedAt = args.now();
  }
}

export async function runBbHostDaemon(
  cliArgs: string[] = process.argv.slice(2),
): Promise<void> {
  const parsedArgs = parseLauncherArgs(cliArgs);
  if (parsedArgs.options.help) {
    process.stdout.write(`bb-host-daemon

Usage:
  bb-host-daemon [--server-url <url>] [--host-daemon-port <port>] [--host-id <id>] [--enroll-key <key>] [--auto-update] [--supervise]
  bb-host-daemon join --server-url <url> [--host-daemon-port <port>] [--join-code <code> --host-id <id>] [--auto-update]
`);
    return;
  }

  const runtime = await resolveBbAppRuntimeState({
    entrypointUrl: import.meta.url,
    env: process.env,
    homeDir: homedir(),
    options: parsedArgs.options,
    serverUrlMode: "managed",
  });
  assertBbHostArtifacts(runtime.context);
  await runHostDaemonOnly({
    args: parsedArgs.positionals,
    context: runtime.context,
    env: runtime.env,
    supervise: parsedArgs.options.supervise === true,
  });
}

function installTerminationSignalForwarding(
  callback: (signal: NodeJS.Signals) => void,
): () => void {
  const sigintHandler = (): void => callback("SIGINT");
  const sigtermHandler = (): void => callback("SIGTERM");
  process.on("SIGINT", sigintHandler);
  process.on("SIGTERM", sigtermHandler);

  return () => {
    process.off("SIGINT", sigintHandler);
    process.off("SIGTERM", sigtermHandler);
  };
}

function printBbAppHelp(): void {
  process.stdout.write(`bb-app

Usage:
  bb-app [--data-dir <path>] [--server-bind-host <host>] [--server-port <port>] [--host-daemon-port <port>] [--no-in-app-updates] [--bundled]
  bb-app start

  --perf-diagnostics permits CPU profiles and detailed logs when the performanceDiagnostics experiment is also on.
  Settings → Updates and bb updates app can update and restart bb. bb-app
  runs the newest of this package and any version installed by an in-app
  update; --bundled runs this package regardless. --no-in-app-updates turns
  in-app updates off and runs this package.

  bb-app stop
  bb-app config set <key> <value>
  bb-app config refresh
  bb-app env set <key> <value>
  bb-app client ssh-target set <server-origin> <ssh-target> [--host-id <id>]
  bb-app host-daemon [--server-url <url>] [--host-daemon-port <port>] [--host-id <id>] [--enroll-key <key>] [--auto-update] [--supervise]
  bb-app host-daemon join --server-url <url> [--host-daemon-port <port>] [--join-code <code> --host-id <id>] [--auto-update]

  --supervise restarts the host daemon when it crashes or installs an
  update, for machines where no service manager restarts it. A daemon
  that stops on purpose (exit 0) is not restarted.

  --service is how the background service from bb server install-service
  starts bb: while another bb runs on the same data directory, it waits
  for that bb to stop and then takes over.

CLI:
  npx --package bb-app bb <command>
  Settings → General → bb CLI, or bb settings cli-command install,
  installs the bb CLI for use outside bb.
`);
}

function logManagedProcessStartupFailureContext(
  args: LogManagedProcessStartupFailureContextArgs,
): void {
  if (args.processName === "server") {
    log(" ", dim(`Check logs: ${args.context.logDir}/`));
    return;
  }

  log(" ", dim(`lock: ${args.context.daemonLockDir}`));
  log(" ", dim(`logs: ${args.context.logDir}/`));
}

export async function startFullStackServerProcess(
  args: StartFullStackServerProcessArgs,
): Promise<ManagedProcessRun> {
  await args.beforeStart?.();

  const launchId = randomUUID();
  const serverRun = spawnNamedManagedProcess({
    args: [...nodeNetworkArgs(args.env), args.context.serverEntry],
    command: process.execPath,
    env: { ...args.env, BB_SERVER_LAUNCH_ID: launchId },
    ipc: args.onSpawned !== undefined,
    logDir: args.context.logDir,
    processName: "server",
  });
  args.processes.serverRun = serverRun;
  args.onSpawned?.(serverRun.childProcess);

  try {
    await waitForServerHealth({
      childProcess: serverRun.childProcess,
      expectedLaunchId: launchId,
      url: `${args.context.serverUrl}/health`,
    });
    return serverRun;
  } catch (error) {
    await terminateProcessIfRunning({
      childProcess: serverRun.childProcess,
      processName: "server",
      signal: "SIGTERM",
    });
    if (args.processes.serverRun === serverRun) {
      args.processes.serverRun = null;
    }
    throw new Error(
      `Server failed to become healthy: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function startDaemonProcess(
  args: StartDaemonProcessArgs,
): Promise<ManagedProcessRun> {
  const daemonRun = spawnNamedManagedProcess({
    args: [...nodeNetworkArgs(args.env), args.context.daemonEntry],
    command: process.execPath,
    env: args.env,
    logDir: args.context.logDir,
    processName: "daemon",
  });
  args.processes.daemonRun = daemonRun;

  try {
    const expectedHostId = await requireExpectedHostDaemonId({
      dataDir: args.context.dataDir,
      env: args.env,
    });
    await waitForHostDaemonStatus({
      childProcess: daemonRun.childProcess,
      expectedHostId,
      expectedServerUrl: args.serverUrl,
      port: args.context.daemonPort,
    });
    return daemonRun;
  } catch {
    await terminateProcessIfRunning({
      childProcess: daemonRun.childProcess,
      processName: "daemon",
      signal: "SIGTERM",
    });
    if (args.processes.daemonRun === daemonRun) {
      args.processes.daemonRun = null;
    }
    if (
      daemonRun.childProcess.exitCode === HOST_DAEMON_AUTH_REJECTED_EXIT_CODE
    ) {
      throw new HostDaemonAuthRejectedError();
    }
    throw new Error("Host daemon failed to become healthy");
  }
}

export class HostDaemonAuthRejectedError extends Error {
  constructor() {
    super("The server rejected the host key saved in auth.json");
    this.name = "HostDaemonAuthRejectedError";
  }
}

export async function createOwnedServerDaemonStarter<T>(args: {
  dataDir: string;
  prepareEnv: () => Promise<NodeJS.ProcessEnv>;
  start: (env: NodeJS.ProcessEnv) => Promise<T>;
}): Promise<() => Promise<T>> {
  let env = await args.prepareEnv();
  return async () => {
    try {
      return await args.start(env);
    } catch (error) {
      if (!(error instanceof HostDaemonAuthRejectedError)) {
        throw error;
      }
      log(
        yellow("!"),
        "The server rejected this computer's saved host key - enrolling it again",
      );
      await rm(join(args.dataDir, HOST_AUTH_FILE_NAME), { force: true });
      env = await args.prepareEnv();
      return args.start(env);
    }
  };
}

async function restartManagedProcess(
  args: RestartManagedProcessArgs,
): Promise<ManagedProcessRun | null> {
  while (!args.isShutdownRequested()) {
    beginStep(`Restarting ${formatManagedProcessLabel(args.processName)}`);
    try {
      const processRun = await args.start();
      endStep(
        green("✓"),
        `${formatManagedProcessName(args.processName)} restarted`,
      );
      return processRun;
    } catch {
      if (args.isShutdownRequested()) {
        return null;
      }
      endStep(
        red("✗"),
        `${formatManagedProcessName(args.processName)} failed to restart`,
      );
      logManagedProcessStartupFailureContext({
        context: args.context,
        processName: args.processName,
      });
      await args.delayMilliseconds({
        ms: MANAGED_PROCESS_RESTART_RETRY_DELAY_MS,
      });
    }
  }

  return null;
}

export async function terminateManagedFullStackProcesses(
  args: TerminateManagedFullStackProcessesArgs,
): Promise<void> {
  const terminationPromises: Promise<void>[] = [];
  const serverRun = args.processes.serverRun;
  const daemonRun = args.processes.daemonRun;
  if (serverRun !== null) {
    terminationPromises.push(serverRun.terminate(args.signal));
  }
  if (daemonRun !== null) {
    terminationPromises.push(daemonRun.terminate(args.signal));
  }
  await Promise.all(terminationPromises);
}

async function waitForServerExitWhileMoved(
  args: WaitForServerExitWhileMovedArgs,
): Promise<NamedProcessExitResult | null> {
  const serverExit = args.serverRun.exit.then(
    (exit): NamedProcessExitResult | null => exit,
  );
  let waitedMs = 0;
  while (!args.isShutdownRequested()) {
    const exit = await Promise.race([
      serverExit,
      args
        .delayMilliseconds({ ms: MOVED_SERVER_EXIT_POLL_INTERVAL_MS })
        .then(() => null),
    ]);
    if (exit !== null) {
      return exit;
    }
    if ((await args.readServerMovedFile()) === null) {
      return null;
    }
    waitedMs += MOVED_SERVER_EXIT_POLL_INTERVAL_MS;
    if (waitedMs >= MOVED_SERVER_EXIT_GRACE_MS) {
      log(
        yellow("!"),
        `server did not stop within ${String(MOVED_SERVER_EXIT_GRACE_MS / 1_000)}s after the move - stopping it`,
      );
      await args.serverRun.terminate("SIGTERM");
      return await serverExit;
    }
  }
  return null;
}

export async function superviseFullStackProcesses(
  args: SuperviseFullStackProcessesArgs,
): Promise<FullStackSupervisionResult> {
  while (!args.isShutdownRequested()) {
    const serverRun = args.processes.serverRun;
    if (serverRun === null) {
      return "stopped";
    }
    const daemonRun = args.processes.daemonRun;
    if (daemonRun === null) {
      const restartedDaemon = await restartManagedProcess({
        context: args.context,
        delayMilliseconds: args.delayMilliseconds,
        isShutdownRequested: args.isShutdownRequested,
        processName: "daemon",
        start: args.startDaemon,
      });
      if (restartedDaemon === null) {
        return "shutdown";
      }
      continue;
    }

    const exitedProcess = await Promise.race([serverRun.exit, daemonRun.exit]);
    if (args.isShutdownRequested()) {
      return "shutdown";
    }

    let serverExitResult = exitedProcess.result;
    if (exitedProcess.processName === "daemon") {
      if (args.processes.daemonRun === daemonRun) {
        args.processes.daemonRun = null;
      }
      if ((await args.readServerMovedFile()) === null) {
        log(
          yellow("!"),
          `host daemon exited with ${formatProcessExitResult(
            exitedProcess.result,
          )} - restarting host daemon`,
        );
        await args.delayMilliseconds({
          ms: MANAGED_PROCESS_RESTART_RETRY_DELAY_MS,
        });
        continue;
      }
      log(
        yellow("!"),
        `host daemon exited with ${formatProcessExitResult(
          exitedProcess.result,
        )} - the server is moving; waiting for it to stop`,
      );
      const movedServerExit = await waitForServerExitWhileMoved({
        delayMilliseconds: args.delayMilliseconds,
        isShutdownRequested: args.isShutdownRequested,
        readServerMovedFile: args.readServerMovedFile,
        serverRun,
      });
      if (movedServerExit === null || args.isShutdownRequested()) {
        continue;
      }
      serverExitResult = movedServerExit.result;
    }

    if (args.processes.serverRun === serverRun) {
      args.processes.serverRun = null;
    }
    const movedFile = await args.readServerMovedFile();
    if (movedFile !== null) {
      return args.onServerMoved(movedFile);
    }
    if (
      await (args.isHealthyServerAnswering ?? isHealthyServerAnswering)(
        `${args.context.serverUrl}/health`,
      )
    ) {
      log(
        yellow("!"),
        `server exited with ${formatProcessExitResult(
          serverExitResult,
        )} - another server is healthy; stopping host daemon`,
      );
      await terminateManagedFullStackProcesses({
        processes: args.processes,
        signal: "SIGTERM",
      });
      return "stopped";
    }

    log(
      yellow("!"),
      `server exited with ${formatProcessExitResult(
        serverExitResult,
      )} - restarting server`,
    );
    await args.delayMilliseconds({
      ms: MANAGED_PROCESS_RESTART_RETRY_DELAY_MS,
    });
    if (args.isShutdownRequested()) {
      return "shutdown";
    }
    const restartedServer = await restartManagedProcess({
      context: args.context,
      delayMilliseconds: args.delayMilliseconds,
      isShutdownRequested: args.isShutdownRequested,
      processName: "server",
      start: args.startServer,
    });
    if (restartedServer === null) {
      return "shutdown";
    }
  }
  return "shutdown";
}

export async function readServerMoveMarkers(
  args: ReadServerMoveMarkersArgs,
): Promise<ServerMoveMarkers> {
  const [movedFile, importFile] = await Promise.all([
    readServerMovedFile(args.dataDir),
    readServerImportFile(args.dataDir),
  ]);
  return { movedFile, pendingMoveImport: importFile?.kind === "move" };
}

async function readBbServerMoveRefusal(
  args: ReadServerMoveMarkersArgs,
): Promise<ServerMovedFile | null> {
  const markers = await readServerMoveMarkers(args);
  return markers.pendingMoveImport ? null : markers.movedFile;
}

function isServerUnlockedByMarkers(markers: ServerMoveMarkers): boolean {
  return markers.movedFile === null && !markers.pendingMoveImport;
}

async function superviseMovedDaemonProcess(
  args: SuperviseMovedDaemonProcessArgs,
): Promise<void> {
  while (!args.isMovedModeOver()) {
    const daemonRun = args.processes.daemonRun;
    if (daemonRun !== null) {
      const exitedDaemon = await daemonRun.exit;
      if (args.processes.daemonRun === daemonRun) {
        args.processes.daemonRun = null;
      }
      if (args.isMovedModeOver() || (await args.isServerUnlocked())) {
        return;
      }
      log(
        yellow("!"),
        `host daemon exited with ${formatProcessExitResult(
          exitedDaemon.result,
        )} - restarting host daemon`,
      );
      await args.delayMilliseconds({
        ms: MANAGED_PROCESS_RESTART_RETRY_DELAY_MS,
      });
      if (args.isMovedModeOver()) {
        return;
      }
    }
    const restartedDaemon = await restartManagedProcess({
      context: args.context,
      delayMilliseconds: args.delayMilliseconds,
      isShutdownRequested: args.isMovedModeOver,
      processName: "daemon",
      start: args.startDaemon,
    });
    if (restartedDaemon === null) {
      return;
    }
  }
}

function printMovedModeReadyOutput(args: PrintMovedModeReadyOutputArgs): void {
  process.stdout.write("\n");
  log(green("●"), bold("bb is running as a regular machine"));
  process.stdout.write("\n");
  log(" ", formatReadyOutputRow("server", cyan(args.movedFile.serverUrl)));
  log(" ", formatReadyOutputRow("daemon", String(args.context.daemonPort)));
  log(" ", formatReadyOutputRow("data", args.context.dataDir));
  log(" ", formatReadyOutputRow("logs", `${args.context.logDir}/`));
  log(" ", formatReadyOutputRow("lock", args.context.daemonLockFile));
  process.stdout.write("\n");
  log(
    " ",
    dim(
      "This computer stays connected only while bb-app runs. Run `bb server install-machine-service` to keep it connected with a background service.",
    ),
  );
  log(" ", dim("Press Ctrl+C to stop"));
}

export async function runMovedMode(
  args: RunMovedModeArgs,
): Promise<MovedModeResult> {
  log(yellow("!"), formatServerMovedNotice(args.movedFile));
  await terminateManagedFullStackProcesses({
    processes: args.processes,
    signal: "SIGTERM",
  });
  args.processes.serverRun = null;
  args.processes.daemonRun = null;

  const responderUrl = resolveServerListenerUrl({
    bindHost: args.bindHost,
    port: args.context.serverPort,
  });
  let responder: MovedResponder | null = null;
  let lastProblem: string | null = null;
  let leaving = false;
  let watching = true;
  let stopWatching = (): void => undefined;
  const watchingStopped = new Promise<void>((resolvePromise) => {
    stopWatching = () => {
      watching = false;
      resolvePromise();
    };
  });
  const isMovedModeOver = (): boolean => args.isShutdownRequested() || leaving;
  const reportProblem = (message: string): void => {
    if (message !== lastProblem) {
      lastProblem = message;
      log(yellow("!"), message);
    }
  };
  const readMarkers = async (): Promise<ServerMoveMarkers | null> => {
    try {
      return await args.readServerMoveMarkers();
    } catch (error) {
      reportProblem(
        `Could not read the server move markers in ${args.context.dataDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  const isServerUnlocked = async (): Promise<boolean> => {
    const markers = await readMarkers();
    if (markers !== null && isServerUnlockedByMarkers(markers)) {
      leaving = true;
    }
    return leaving;
  };
  const closeResponder = async (): Promise<boolean> => {
    const current = responder;
    responder = null;
    if (current === null) {
      return false;
    }
    await current.close();
    return true;
  };
  const syncResponder = async (): Promise<void> => {
    const markers = await readMarkers();
    if (markers === null) {
      return;
    }
    if (markers.pendingMoveImport) {
      if (await closeResponder()) {
        log(
          dim("●"),
          `Released ${responderUrl} for the server moving to this computer`,
        );
      }
      return;
    }
    if (markers.movedFile === null) {
      leaving = true;
      return;
    }
    if (responder !== null) {
      return;
    }
    responder = await args.startResponder({
      bindHost: args.bindHost,
      movedFile: markers.movedFile,
      onError: (error) => {
        reportProblem(
          `Could not answer at ${responderUrl} with the new server address: ${error.message}`,
        );
      },
      port: args.context.serverPort,
    });
    if (responder !== null) {
      lastProblem = null;
      log(
        green("✓"),
        `Answering at ${cyan(responderUrl)} with the new server address`,
      );
    }
  };
  const watchMarkers = async (): Promise<void> => {
    while (watching && !args.isShutdownRequested()) {
      await Promise.race([args.waitForMarkerPoll(), watchingStopped]);
      if (!watching || args.isShutdownRequested()) {
        return;
      }
      if (!leaving) {
        await syncResponder();
      }
      if (leaving) {
        await closeResponder();
        await terminateManagedFullStackProcesses({
          processes: args.processes,
          signal: "SIGTERM",
        });
      }
    }
  };

  await syncResponder();
  const watcher = watchMarkers();
  try {
    const machineService = isMovedModeOver()
      ? null
      : await args.findMachineService();
    if (machineService !== null) {
      log(
        green("●"),
        `A background service runs this computer as a machine (${machineService}); not starting another host daemon`,
      );
      while (!isMovedModeOver()) {
        await args.delayMilliseconds({
          ms: MOVED_MODE_MARKER_POLL_INTERVAL_MS,
        });
      }
    } else if (!isMovedModeOver()) {
      beginStep("Starting host daemon");
      try {
        await args.startDaemon();
        endStep(green("✓"), "Host daemon running");
        printMovedModeReadyOutput({
          context: args.context,
          movedFile: args.movedFile,
        });
      } catch {
        if (!isMovedModeOver()) {
          endStep(red("✗"), "Host daemon failed to start");
          logManagedProcessStartupFailureContext({
            context: args.context,
            processName: "daemon",
          });
        }
      }
      await superviseMovedDaemonProcess({
        context: args.context,
        delayMilliseconds: args.delayMilliseconds,
        isMovedModeOver,
        isServerUnlocked,
        processes: args.processes,
        startDaemon: args.startDaemon,
      });
    }
  } finally {
    stopWatching();
    await watcher;
    await closeResponder();
    if (leaving) {
      await terminateManagedFullStackProcesses({
        processes: args.processes,
        signal: "SIGTERM",
      });
      args.processes.daemonRun = null;
    }
  }

  if (args.isShutdownRequested()) {
    return "shutdown";
  }
  log(
    yellow("!"),
    "The server lock was removed - starting the bb server on this computer",
  );
  return "unlocked";
}

export async function superviseBbAppStart(
  args: SuperviseBbAppStartArgs,
): Promise<FullStackSupervisionResult> {
  const runFullStack = async (
    entry: FullStackEntry,
  ): Promise<FullStackSupervisionResult> => {
    const starters = await args.prepareFullStack(entry);
    beginStep("Starting server");
    try {
      await starters.startServer();
    } catch (error) {
      endStep(red("✗"), "Server failed to start");
      log(" ", dim(error instanceof Error ? error.message : String(error)));
      logManagedProcessStartupFailureContext({
        context: args.context,
        processName: "server",
      });
      process.exitCode = 1;
      await args.shutdown("SIGTERM");
      return "stopped";
    }

    endStep(green("✓"), `Server listening on ${cyan(args.serverListenerUrl)}`);

    beginStep("Starting host daemon");
    const startDaemon = await starters.prepareDaemon();
    try {
      await startDaemon();
    } catch {
      endStep(red("✗"), "Host daemon failed to start");
      logManagedProcessStartupFailureContext({
        context: args.context,
        processName: "daemon",
      });
      process.exitCode = 1;
      await args.shutdown("SIGTERM");
      return "stopped";
    }

    endStep(green("✓"), "Host daemon running");

    process.stdout.write("\n");
    log(green("●"), bold("bb is ready"));
    process.stdout.write("\n");
    log(" ", formatReadyOutputRow("app", cyan(args.serverListenerUrl)));
    const signInLink =
      process.stdout.isTTY &&
      resolveServerAppSurface(process.env) !== APP_SURFACE_DESKTOP
        ? await mintLocalSignInLink({
            dataDir: args.context.dataDir,
            serverUrl: args.serverListenerUrl,
          })
        : null;
    if (signInLink !== null) {
      log(" ", formatReadyOutputRow("signin", cyan(signInLink)));
    }
    log(" ", formatReadyOutputRow("daemon", String(args.context.daemonPort)));
    log(" ", formatReadyOutputRow("data", args.context.dataDir));
    log(" ", formatReadyOutputRow("db", args.context.dbPath));
    log(" ", formatReadyOutputRow("logs", `${args.context.logDir}/`));
    log(" ", formatReadyOutputRow("lock", args.context.daemonLockFile));
    process.stdout.write("\n");
    log(" ", dim("Press Ctrl+C to stop"));
    args.onRuntimeReady();
    await args.onFullStackReady?.();

    return superviseFullStackProcesses({
      context: args.context,
      delayMilliseconds: args.delayMilliseconds,
      isShutdownRequested: args.isShutdownRequested,
      onServerMoved: enterMovedMode,
      processes: args.processes,
      readServerMovedFile: args.readServerMovedFile,
      startDaemon,
      startServer: starters.startServer,
    });
  };

  const enterMovedMode = async (
    movedFile: ServerMovedFile,
  ): Promise<FullStackSupervisionResult> => {
    args.onRuntimeReady();
    const movedModeResult = await runMovedMode({
      bindHost: args.serverBindHost,
      context: args.context,
      delayMilliseconds: args.delayMilliseconds,
      findMachineService: args.findMachineService,
      isShutdownRequested: args.isShutdownRequested,
      movedFile,
      processes: args.processes,
      readServerMoveMarkers: args.readServerMoveMarkers,
      startDaemon: () => args.startMovedDaemon(movedFile),
      startResponder: args.startMovedResponder,
      waitForMarkerPoll: args.waitForMarkerPoll,
    });
    return movedModeResult === "shutdown"
      ? "shutdown"
      : runFullStack("unlocked");
  };

  const initialMovedFile = await args.readServerMovedFile();
  return initialMovedFile === null
    ? runFullStack("startup")
    : enterMovedMode(initialMovedFile);
}

export async function completeFullStackSupervision(
  args: CompleteFullStackSupervisionArgs,
): Promise<void> {
  if (args.shutdownPromise !== null) {
    await args.shutdownPromise;
  }
  if (args.supervisionResult === "shutdown") {
    process.exitCode = 0;
  }
}

async function stopAppUpdateShim(dataDir: string): Promise<boolean> {
  const shim = await readLiveShimLock(dataDir);
  if (shim === null) {
    return false;
  }
  const result = await stopVerifiedProcess({
    killTimeoutMs: STOP_KILL_TIMEOUT_MS,
    pid: shim.pid,
    signal: "SIGTERM",
    startedAt: shim.startedAt,
    timeoutMs: STOP_TIMEOUT_MS,
    verifyTokens: bbAppRuntimeVerifyTokens(shim.entryPath),
  });
  if (result.kind !== "stopped") {
    return false;
  }
  log(
    green("✓"),
    `Stopped bb (pid ${String(shim.pid)})${result.usedKill ? " with SIGKILL" : ""}`,
  );
  return true;
}

async function runStopCommand(args: { dataDir: string }): Promise<void> {
  if (await stopAppUpdateShim(args.dataDir)) {
    return;
  }
  const runtimeFile = await readBbAppRuntimeFile(args.dataDir);
  if (runtimeFile === null) {
    log(dim("●"), `No running bb recorded in ${args.dataDir}`);
    return;
  }

  const result = await stopVerifiedProcess({
    killTimeoutMs: STOP_KILL_TIMEOUT_MS,
    pid: runtimeFile.pid,
    signal: "SIGTERM",
    startedAt: runtimeFile.startedAt,
    timeoutMs: STOP_TIMEOUT_MS,
    verifyTokens: bbAppRuntimeVerifyTokens(runtimeFile.entryPath),
  });

  if (result.kind === "not-running") {
    await clearOwnBbAppRuntimeFile({
      dataDir: args.dataDir,
      pid: runtimeFile.pid,
    });
    log(
      dim("●"),
      `bb was not running (removed a stale record of pid ${String(runtimeFile.pid)})`,
    );
    return;
  }

  if (result.kind === "unverified") {
    const detail =
      result.reason === "start-time"
        ? "started at a different time than the record"
        : "does not look like bb";
    process.stderr.write(
      `Process ${String(runtimeFile.pid)} ${detail}, so it was left alone.\n`,
    );
    process.exitCode = 1;
    return;
  }

  if (result.kind === "still-running") {
    process.stderr.write(
      `bb (pid ${String(runtimeFile.pid)}) did not stop, even after SIGKILL.\n`,
    );
    process.exitCode = 1;
    return;
  }

  await clearOwnBbAppRuntimeFile({
    dataDir: args.dataDir,
    pid: runtimeFile.pid,
  });
  log(
    green("✓"),
    `Stopped bb (pid ${String(runtimeFile.pid)})${result.usedKill ? " with SIGKILL" : ""}`,
  );
}

function takeAppUpdateModeFromEnv(
  env: NodeJS.ProcessEnv,
): AppUpdateMode | null {
  const protocol = env[APP_UPDATE_SHIM_PROTOCOL_ENV_NAME];
  const mode = appUpdateModeSchema.safeParse(env[APP_UPDATE_MODE_ENV_NAME]);
  delete env[APP_UPDATE_SHIM_PROTOCOL_ENV_NAME];
  delete env[APP_UPDATE_MODE_ENV_NAME];
  if (protocol === undefined) {
    return null;
  }
  return Number(protocol) === APP_UPDATE_SHIM_PROTOCOL_VERSION && mode.success
    ? mode.data
    : null;
}

function isRunningUnderAppUpdateShim(env: NodeJS.ProcessEnv): boolean {
  return env[APP_UPDATE_SHIM_PROTOCOL_ENV_NAME] !== undefined;
}

function shouldRunNpmAppUpdateShim(args: {
  enabled: boolean;
  options: RunBbAppOptions;
  runtime: BbAppRuntimeState;
  underShim: boolean;
}): boolean {
  return (
    args.enabled &&
    !args.underShim &&
    args.options.worktreePolicy === null &&
    !runsFromSourceCheckout(import.meta.url) &&
    parseAppSurface(args.runtime.env[APP_SURFACE_ENV_NAME]) !==
      APP_SURFACE_DESKTOP
  );
}

async function resolveOwnAppRevision(args: {
  context: BbAppStartContext;
  mode: AppUpdateMode;
}): Promise<AppRevision | null> {
  if (args.mode === "npm") {
    return {
      kind: "npm",
      packageRoot: args.context.packageRoot,
      version: args.context.appVersion,
    };
  }
  try {
    return await readSourceRevision({
      repoRoot: resolve(args.context.packageRoot, "..", ".."),
      runner: runCommand,
    });
  } catch (error) {
    log(
      yellow("!"),
      `In-app updates are unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

const shimOutput: ShimOutput = {
  error: (message) => log(red("✗"), message),
  info: (message) => log(dim("●"), message),
  warn: (message) => log(yellow("!"), message),
};

export function shouldRunSourceAppUpdateShim(cliArgs: string[]): boolean {
  const parsed = parseLauncherArgs(cliArgs);
  return (
    parsed.options.noInAppUpdates !== true &&
    !parsed.options.help &&
    resolveBbAppCommand(parsed.positionals).kind === "start"
  );
}

interface RunSourceAppUpdateShimArgs {
  cliArgs: string[];
  launcherArgs: string[];
  prepareRuntime: () => Promise<void>;
  repoRoot: string;
}

function resolvePackageManagerCommand(): { args: string[]; command: string } {
  const execPath = toOptionalString(process.env.npm_execpath);
  if (execPath === undefined || !/pnpm/u.test(execPath)) {
    return { args: [], command: "pnpm" };
  }
  return /\.[cm]?js$/u.test(execPath)
    ? { args: [execPath], command: process.execPath }
    : { args: [], command: execPath };
}

export async function runSourceAppUpdateShim(
  args: RunSourceAppUpdateShimArgs,
): Promise<number> {
  const parsedArgs = parseLauncherArgs(args.cliArgs);
  const runtime = await resolveBbAppRuntimeState({
    entrypointUrl: import.meta.url,
    env: process.env,
    homeDir: homedir(),
    options: parsedArgs.options,
    serverUrlMode: "local",
  });
  const packageManager = resolvePackageManagerCommand();
  const installEnv: NodeJS.ProcessEnv = { ...process.env };
  delete installEnv.NODE_ENV;
  return runSourceShim({
    dataDir: runtime.context.dataDir,
    installDependencies: async () => {
      log(dim("●"), "Installing dependencies");
      await runCheckedCommand(runCommand, "pnpm install", {
        args: [...packageManager.args, "install", "--frozen-lockfile"],
        command: packageManager.command,
        cwd: args.repoRoot,
        env: installEnv,
        onLine: (line) => process.stdout.write(`  ${dim(line)}\n`),
      });
    },
    output: shimOutput,
    prepareRuntime: async () => {
      log(dim("●"), "Rebuilding bb");
      await args.prepareRuntime();
    },
    repoRoot: args.repoRoot,
    runner: runCommand,
    spawnLauncher: (mode) =>
      spawnLauncherProcess({
        args: args.launcherArgs,
        env: createLauncherEnv(mode),
      }),
  });
}

export async function runBbApp(
  cliArgs: string[] = process.argv.slice(2),
  options: RunBbAppOptions = { worktreePolicy: null },
): Promise<void> {
  const parsedArgs = parseLauncherArgs(cliArgs);
  const underAppUpdateShim = isRunningUnderAppUpdateShim(process.env);
  const appUpdateMode = takeAppUpdateModeFromEnv(process.env);

  if (parsedArgs.options.help) {
    printBbAppHelp();
    return;
  }

  const command = resolveBbAppCommand(parsedArgs.positionals);
  if (command.kind === "help") {
    printBbAppHelp();
    return;
  }
  if (command.kind === "invalid") {
    process.stderr.write(`Unknown bb-app command: ${command.command}\n\n`);
    printBbAppHelp();
    process.exitCode = 1;
    return;
  }

  const runtime = await resolveBbAppRuntimeState({
    entrypointUrl: import.meta.url,
    env: process.env,
    homeDir: homedir(),
    options: parsedArgs.options,
    serverUrlMode:
      command.kind === "config" ||
      command.kind === "env" ||
      command.kind === "host-daemon"
        ? "managed"
        : "local",
    ...(options.worktreePolicy === null
      ? {}
      : { worktreePolicy: options.worktreePolicy }),
  });

  if (command.kind === "start") {
    await assertConfiguredServerBindHost({
      optionServerBindHost: parsedArgs.options.serverBindHost,
      runtime,
    });
  }

  if (options.dryRun) {
    if (command.kind !== "start") {
      throw new Error("--dryrun is supported only for server startup.");
    }
    process.stdout.write(
      `${JSON.stringify(
        {
          dryRun: true,
          ...runtime.context,
          serverBindHost:
            runtime.serverEnv.BB_SERVER_BIND_HOST ?? BB_LOOPBACK_HOST,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (command.kind === "config") {
    await runConfigCommand({
      args: command.args,
      dataDir: runtime.context.dataDir,
      serverUrl: runtime.context.serverUrl,
    });
    return;
  }

  if (command.kind === "env") {
    await runEnvCommand({
      args: command.args,
      dataDir: runtime.context.dataDir,
      serverUrl: runtime.context.serverUrl,
    });
    return;
  }

  if (command.kind === "stop") {
    await runStopCommand({ dataDir: runtime.context.dataDir });
    return;
  }

  if (command.kind === "client") {
    await runClientCommand({
      args: command.args,
      dataDir: runtime.context.dataDir,
      ...(parsedArgs.options.hostId !== undefined
        ? { hostId: parsedArgs.options.hostId }
        : {}),
      json: parsedArgs.options.json === true,
    });
    return;
  }

  if (command.kind === "host-daemon") {
    assertBbHostArtifacts(runtime.context);
    await runHostDaemonOnly({
      args: command.args,
      context: runtime.context,
      env: runtime.env,
      supervise: parsedArgs.options.supervise === true,
    });
    return;
  }

  assertBbAppArtifacts(runtime.context);

  if (
    parsedArgs.options.service === true &&
    !(await waitForDataDirAsService({
      dataDir: runtime.context.dataDir,
      healthUrl: `${resolveServerListenerUrl({
        bindHost: parseServerBindHost(
          runtime.serverEnv.BB_SERVER_BIND_HOST ?? BB_LOOPBACK_HOST,
        ),
        port: runtime.context.serverPort,
      })}/health`,
    }))
  ) {
    return;
  }

  if (
    shouldRunNpmAppUpdateShim({
      options,
      enabled: parsedArgs.options.noInAppUpdates !== true,
      runtime,
      underShim: underAppUpdateShim,
    })
  ) {
    const launcherArgs = cliArgs.filter((arg) => arg !== "--bundled");
    Object.assign(
      process.env,
      serverServiceProgramEnv({ context: runtime.context, env: process.env }),
    );
    process.exitCode = await runNpmShim({
      bundled: {
        kind: "npm",
        packageRoot: runtime.context.packageRoot,
        version: runtime.context.appVersion,
      },
      dataDir: runtime.context.dataDir,
      output: shimOutput,
      spawnLauncher: (revision, mode) =>
        spawnNpmLauncher({ cliArgs: launcherArgs, mode, revision }),
      useBundled: parsedArgs.options.bundled === true,
    });
    return;
  }

  const context = runtime.context;
  const serverBindHost = parseServerBindHost(
    runtime.serverEnv.BB_SERVER_BIND_HOST ?? BB_LOOPBACK_HOST,
  );
  const serverListenerUrl = resolveServerListenerUrl({
    bindHost: serverBindHost,
    port: context.serverPort,
  });
  const resolveFullStackRuntime = async (
    entry: FullStackEntry,
  ): Promise<BbAppRuntimeState> => {
    if (entry === "startup") {
      return runtime;
    }
    const current = await resolveBbAppRuntimeState({
      entrypointUrl: import.meta.url,
      env: process.env,
      homeDir: homedir(),
      options: parsedArgs.options,
      serverUrlMode: "local",
      ...(options.worktreePolicy === null
        ? {}
        : { worktreePolicy: options.worktreePolicy }),
    });
    const serverEnv: NodeJS.ProcessEnv = { ...current.serverEnv };
    delete serverEnv.BB_SERVER_BIND_HOST;
    const startupBindHost = runtime.serverEnv.BB_SERVER_BIND_HOST;
    return {
      ...current,
      serverEnv:
        startupBindHost === undefined
          ? serverEnv
          : { ...serverEnv, BB_SERVER_BIND_HOST: startupBindHost },
    };
  };

  process.stdout.write(`\n  ${bold("bb")}\n\n`);

  if (existsSync(runtime.context.daemonLockDir)) {
    warnExistingDaemonLock(runtime.context.daemonLockDir);
  }

  const runtimeRecordOwned = await claimBbAppRuntimeFile({
    dataDir: context.dataDir,
    entryPath: resolveLauncherEntryPath(),
    pid: process.pid,
    serverUrl: context.serverUrl,
    startedAt: new Date().toISOString(),
    surface:
      parseAppSurface(runtime.env[APP_SURFACE_ENV_NAME]) ?? APP_SURFACE_WEB,
    version: context.appVersion,
  });
  if (!runtimeRecordOwned) {
    warnExistingRuntimeRecord(context.dataDir);
    if (await isHealthyServerAnswering(`${serverListenerUrl}/health`)) {
      log(
        red("✗"),
        `bb already serves ${serverListenerUrl} from this data directory`,
      );
      process.exitCode = 1;
      return;
    }
  }
  const cliLauncherPath =
    options.worktreePolicy === null && !runsFromSourceCheckout(import.meta.url)
      ? await writeOwnCliLauncher(context)
      : null;

  const processes: ManagedFullStackProcesses = {
    daemonRun: null,
    serverRun: null,
  };
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;

  const isShutdownRequested = (): boolean => shuttingDown;
  const shutdown = (
    signal: NodeJS.Signals,
    message = "Shutting down",
  ): Promise<void> => {
    if (shutdownPromise !== null) {
      return shutdownPromise;
    }
    shuttingDown = true;
    shutdownPromise = (async () => {
      process.stdout.write("\n");
      log(dim("●"), message);
      await terminateManagedFullStackProcesses({ processes, signal });
    })();
    return shutdownPromise;
  };
  const removeSignalForwarding = installTerminationSignalForwarding(
    (signal) => {
      void shutdown(signal);
    },
  );
  const ownAppRevision =
    appUpdateMode === null
      ? null
      : await resolveOwnAppRevision({ context, mode: appUpdateMode });
  const appUpdateController: LauncherAppUpdateController | null =
    appUpdateMode === null || ownAppRevision === null
      ? null
      : createLauncherAppUpdateController({
          current: ownAppRevision,
          dataDir: context.dataDir,
          log: (message) => log(dim("●"), message),
          mode: appUpdateMode,
          repoRoot:
            appUpdateMode === "source"
              ? resolve(context.packageRoot, "..", "..")
              : null,
          requestShutdown: (message) => {
            void shutdown("SIGTERM", message);
          },
          runner: runCommand,
        });

  try {
    const supervisionResult = await superviseBbAppStart({
      context,
      delayMilliseconds,
      findMachineService: () =>
        findMachineServiceFile({
          dataDir: context.dataDir,
          homeDir: homedir(),
          platform: process.platform,
        }),
      isShutdownRequested,
      ...(appUpdateController === null
        ? {}
        : {
            onFullStackReady: () => appUpdateController.onFullStackReady(),
          }),
      onRuntimeReady: announceDesktopRuntimeReady,
      prepareFullStack: async (entry) => {
        const fullStackRuntime = await resolveFullStackRuntime(entry);
        const serverEnv = createServerEnv({
          cliLauncherPath,
          context,
          env:
            appUpdateController === null || appUpdateMode === null
              ? fullStackRuntime.serverEnv
              : {
                  ...fullStackRuntime.serverEnv,
                  [APP_UPDATE_MODE_ENV_NAME]: appUpdateMode,
                },
          install: await resolveOwnAppInstall({
            context,
            env: fullStackRuntime.serverEnv,
          }),
        });
        const sharedEnv = createSharedEnv({
          context,
          env: stripThreadContextEnv(fullStackRuntime.env),
        });
        return {
          prepareDaemon: () =>
            createOwnedServerDaemonStarter({
              dataDir: context.dataDir,
              prepareEnv: async () =>
                createDaemonEnv({
                  context,
                  env: await maybeAddAutoJoinEnv({
                    dataDir: context.dataDir,
                    env: sharedEnv,
                    serverUrl: context.serverUrl,
                  }),
                  serverUrl: context.serverUrl,
                }),
              start: (env) =>
                startDaemonProcess({
                  context,
                  env,
                  processes,
                  serverUrl: context.serverUrl,
                }),
            }),
          startServer: () =>
            startFullStackServerProcess({
              ...(options.beforeServerStart === undefined
                ? {}
                : { beforeStart: options.beforeServerStart }),
              context,
              env: serverEnv,
              ...(parseAppSurface(serverEnv[APP_SURFACE_ENV_NAME]) ===
                APP_SURFACE_DESKTOP && process.send !== undefined
                ? { onSpawned: relayDesktopAppUpdates }
                : appUpdateController === null
                  ? {}
                  : {
                      onSpawned: (childProcess: ChildProcess) =>
                        appUpdateController.attachServer(childProcess),
                    }),
              processes,
            }),
        };
      },
      processes,
      readServerMoveMarkers: () =>
        readServerMoveMarkers({ dataDir: context.dataDir }),
      readServerMovedFile: () => readServerMovedFile(context.dataDir),
      serverBindHost,
      serverListenerUrl,
      shutdown,
      startMovedDaemon: async (movedFile) => {
        const launch = await resolveMovedDaemonLaunch({
          entrypointUrl: import.meta.url,
          env: process.env,
          homeDir: homedir(),
          movedFile,
          options: parsedArgs.options,
          worktreePolicy: options.worktreePolicy,
        });
        return startDaemonProcess({
          context: launch.context,
          env: launch.env,
          processes,
          serverUrl: launch.serverUrl,
        });
      },
      startMovedResponder,
      waitForMarkerPoll: () =>
        delayMilliseconds({ ms: MOVED_MODE_MARKER_POLL_INTERVAL_MS }),
    });
    await completeFullStackSupervision({ shutdownPromise, supervisionResult });
    const appUpdateExitCode = await appUpdateController?.finalizeExit();
    if (appUpdateExitCode !== undefined && appUpdateExitCode !== null) {
      process.exitCode = appUpdateExitCode;
    }
  } catch (error) {
    await shutdown("SIGTERM");
    throw error;
  } finally {
    await appUpdateController?.dispose();
    removeSignalForwarding();
    if (runtimeRecordOwned) {
      await clearOwnBbAppRuntimeFile({
        dataDir: context.dataDir,
        pid: process.pid,
      });
    }
  }
}

export function runLauncherEntry(entry: () => Promise<void>): void {
  void entry().catch((error) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
