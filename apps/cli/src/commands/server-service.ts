import {
  readBbAppRuntimeFile,
  type BbAppRuntimeFile,
} from "@bb/config/app-runtime-file";
import {
  detectLocalServerServicePlatform,
  findServerServiceUnit,
  inspectServerService,
  installServerService as installServerServiceUnitForDataDir,
  readServerServiceProgram,
  removeServerServiceUnit,
  serverServiceLogPath,
  SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
  type ServerServicePlatform,
  type ServerServiceState,
  type ServerServiceUnit,
} from "@bb/config/server-service";
import { readServerMovedFile } from "@bb/server-archive";
import { stopLocalBb } from "./server-machine-service.js";

const SERVICE_START_TIMEOUT_MS = 120_000;
const SERVICE_POLL_INTERVAL_MS = 1_000;
const HEALTH_TIMEOUT_MS = 2_000;

export interface InstallServerServiceArgs {
  confirm(message: string): Promise<boolean>;
  dataDir: string;
  detectHost?: () => Promise<ServerServicePlatform>;
  env: NodeJS.ProcessEnv;
  hostDaemonPort: number | null;
  report(line: string): void;
  serverBindHost: string | null;
  serverPort: number | null;
  startTimeoutMs?: number;
}

export interface InstallServerServiceResult {
  dataDir: string;
  lingerEnabled: boolean | null;
  logFile: string;
  serverUrl: string | null;
  serviceFile: string;
  started: boolean;
}

export interface UninstallServerServiceArgs {
  confirm(message: string): Promise<boolean>;
  dataDir: string;
  detectHost?: () => Promise<ServerServicePlatform>;
  env: NodeJS.ProcessEnv;
  report(line: string): void;
}

export interface UninstallServerServiceResult {
  dataDir: string;
  removed: boolean;
  serviceFile: string | null;
}

export interface ServerServiceStatusResult {
  dataDir: string;
  installed: boolean;
  logFile: string;
  serverAnswering: boolean;
  serverUrl: string | null;
  serviceFile: string | null;
  state: ServerServiceState | null;
  unsupportedReason: string | null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function serverAnswers(serverUrl: string): Promise<boolean> {
  try {
    const response = await fetch(new URL("/health", serverUrl), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function runtimePort(runtime: BbAppRuntimeFile | null): number | null {
  if (runtime === null) return null;
  try {
    const port = Number(new URL(runtime.serverUrl).port);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

async function waitForServiceServer(args: {
  dataDir: string;
  previousPid: number | null;
  timeoutMs: number;
}): Promise<string | null> {
  const deadline = Date.now() + args.timeoutMs;
  while (Date.now() < deadline) {
    const runtime = await readBbAppRuntimeFile(args.dataDir);
    if (
      runtime !== null &&
      runtime.pid !== args.previousPid &&
      (await serverAnswers(runtime.serverUrl))
    ) {
      return runtime.serverUrl;
    }
    await delay(SERVICE_POLL_INTERVAL_MS);
  }
  return null;
}

function describeUnit(unit: ServerServiceUnit): string {
  if (unit.kind === "launchd") return `launchd agent ${unit.label}`;
  if (unit.kind === "systemd")
    return `systemd ${unit.scope} service ${unit.name}`;
  return `scheduled task "${unit.name}"`;
}

export async function installServerService(
  args: InstallServerServiceArgs,
): Promise<InstallServerServiceResult | null> {
  const { dataDir } = args;
  const moved = await readServerMovedFile(dataDir);
  if (moved !== null) {
    throw new Error(
      `The bb server in ${dataDir} moved to ${moved.toHostName}. Use bb server install-machine-service to keep this computer connected as a machine instead.`,
    );
  }
  if (readServerServiceProgram(args.env) === null) {
    throw new Error(SERVER_SERVICE_PROGRAM_MISSING_MESSAGE);
  }
  const runtime = await readBbAppRuntimeFile(dataDir);
  const message =
    runtime === null
      ? `Install a background service that starts bb for ${dataDir} when you log in (or when this machine boots) and restarts it if it stops?`
      : `Install a background service that runs bb for ${dataDir} and restarts it if it stops? bb restarts now, which stops agents that are working on this computer.`;
  if (!(await args.confirm(message))) {
    return null;
  }
  const host = await (args.detectHost ?? detectLocalServerServicePlatform)();
  const installed = await installServerServiceUnitForDataDir({
    dataDir,
    env: args.env,
    host,
    hostDaemonPort: args.hostDaemonPort,
    serverBindHost: args.serverBindHost,
    serverPort: args.serverPort ?? runtimePort(runtime),
  });
  args.report(`Installed the ${describeUnit(installed.unit)}.`);
  if (runtime !== null) {
    await stopLocalBb(dataDir, args.report);
  }
  const serverUrl = await waitForServiceServer({
    dataDir,
    previousPid: runtime?.pid ?? null,
    timeoutMs: args.startTimeoutMs ?? SERVICE_START_TIMEOUT_MS,
  });
  return {
    dataDir,
    lingerEnabled: installed.lingerEnabled,
    logFile: serverServiceLogPath(dataDir),
    serverUrl,
    serviceFile: installed.unit.file,
    started: serverUrl !== null,
  };
}

export async function uninstallServerService(
  args: UninstallServerServiceArgs,
): Promise<UninstallServerServiceResult | null> {
  const host = await (args.detectHost ?? detectLocalServerServicePlatform)();
  const unit = await findServerServiceUnit(args.dataDir, host);
  if (unit === null) {
    return { dataDir: args.dataDir, removed: false, serviceFile: null };
  }
  if (
    !(await args.confirm(
      `Stop and remove the background service for ${args.dataDir}? bb stops until you open the desktop app or run bb-app again.`,
    ))
  ) {
    return null;
  }
  const runtime = await readBbAppRuntimeFile(args.dataDir);
  await removeServerServiceUnit({ host, unit });
  const program = readServerServiceProgram(args.env);
  if (
    unit.kind === "task" &&
    runtime !== null &&
    program !== null &&
    runtime.entryPath === program.entryPath
  ) {
    await stopLocalBb(args.dataDir, args.report);
  }
  return { dataDir: args.dataDir, removed: true, serviceFile: unit.file };
}

export async function readServerServiceStatus(args: {
  dataDir: string;
  detectHost?: () => Promise<ServerServicePlatform>;
  env: NodeJS.ProcessEnv;
}): Promise<ServerServiceStatusResult> {
  const host = await (args.detectHost ?? detectLocalServerServicePlatform)();
  const inspection = await inspectServerService({
    dataDir: args.dataDir,
    env: args.env,
    host,
  });
  const runtime = await readBbAppRuntimeFile(args.dataDir);
  const serverUrl = runtime?.serverUrl ?? null;
  return {
    dataDir: args.dataDir,
    installed: inspection.unit !== null,
    logFile: serverServiceLogPath(args.dataDir),
    serverAnswering:
      serverUrl === null ? false : await serverAnswers(serverUrl),
    serverUrl,
    serviceFile: inspection.unit?.file ?? null,
    state: inspection.state,
    unsupportedReason: inspection.unsupportedReason,
  };
}
