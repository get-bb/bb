import { execHostFile } from "@bb/process-utils";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { z } from "zod";

export const SERVER_SERVICE_PROGRAM_ENV_NAME = "BB_APP_SERVICE_PROGRAM";
export const SERVER_SERVICE_LAUNCHER_FLAG = "--service";

const LAUNCHD_LABEL_PREFIX = "app.getbb.server.";
const SYSTEMD_NAME_PREFIX = "bb-server-";
const WINDOWS_TASK_PREFIX = "bb server ";
const WINDOWS_SCRIPT_FILE_NAME = "server-service.ps1";
const WINDOWS_TASK_FILE_NAME = "server-service.xml";
const SERVICE_LOG_FILE_NAME = "server-service.log";
const SLUG_LENGTH = 12;
const COMMAND_TIMEOUT_MS = 30_000;

const serverServiceProgramSchema = z.object({
  electron: z.boolean(),
  entryPath: z.string().min(1),
  runtimePath: z.string().min(1),
});

export type ServerServiceProgram = z.infer<typeof serverServiceProgramSchema>;

export type ServerServiceUnit =
  | { file: string; kind: "launchd"; label: string }
  | { file: string; kind: "systemd"; name: string; scope: "system" | "user" }
  | { file: string; kind: "task"; name: string; script: string };

export interface ServerServiceLaunch {
  dataDir: string;
  hostDaemonPort: number | null;
  path: string;
  program: ServerServiceProgram;
  serverBindHost: string | null;
  serverPort: number | null;
}

export type ServerServiceState = "running" | "stopped";

export type ServerServiceCommandRunner = (
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) => Promise<{ stdout: string; stderr: string }>;

export interface ServerServicePlatform {
  homeDir: string;
  isRoot: boolean;
  platform: NodeJS.Platform;
  systemdBooted: boolean;
  uid: number;
  userName: string;
}

export interface ServerServiceInstallResult {
  lingerEnabled: boolean | null;
  unit: ServerServiceUnit;
}

export class ServerServiceUnsupportedError extends Error {}

export const runServerServiceCommand: ServerServiceCommandRunner = async (
  command,
  args,
  env,
) => {
  const { stdout, stderr } = await execHostFile(command, args, {
    encoding: "utf8",
    env: env ?? process.env,
    timeout: COMMAND_TIMEOUT_MS,
    windowsHide: true,
  });
  return { stderr, stdout };
};

export function formatServerServiceProgram(
  program: ServerServiceProgram,
): string {
  return JSON.stringify(program);
}

export function readServerServiceProgram(
  env: NodeJS.ProcessEnv,
): ServerServiceProgram | null {
  const raw = env[SERVER_SERVICE_PROGRAM_ENV_NAME]?.trim();
  if (raw === undefined || raw.length === 0) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = serverServiceProgramSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function serverServiceSlug(canonicalDataDir: string): string {
  return createHash("sha256")
    .update(canonicalDataDir)
    .digest("hex")
    .slice(0, SLUG_LENGTH);
}

export async function canonicalServerDataDir(dataDir: string): Promise<string> {
  try {
    return await realpath(dataDir);
  } catch {
    return resolve(dataDir);
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function detectServerServicePlatform(args: {
  homeDir: string;
  platform: NodeJS.Platform;
  uid: number;
  userName: string;
}): Promise<ServerServicePlatform> {
  return {
    ...args,
    isRoot: args.platform !== "win32" && args.uid === 0,
    systemdBooted:
      args.platform === "linux" && (await pathExists("/run/systemd/system")),
  };
}

function systemdUnit(
  canonicalDataDir: string,
  host: ServerServicePlatform,
  scope: "system" | "user",
): Extract<ServerServiceUnit, { kind: "systemd" }> {
  const name = `${SYSTEMD_NAME_PREFIX}${serverServiceSlug(canonicalDataDir)}`;
  return {
    file:
      scope === "system"
        ? posix.join(canonicalDataDir, "systemd", `${name}.service`)
        : posix.join(
            host.homeDir,
            ".config",
            "systemd",
            "user",
            `${name}.service`,
          ),
    kind: "systemd",
    name,
    scope,
  };
}

export function resolveServerServiceUnit(
  canonicalDataDir: string,
  host: ServerServicePlatform,
): ServerServiceUnit {
  const slug = serverServiceSlug(canonicalDataDir);
  if (host.platform === "darwin") {
    const label = `${LAUNCHD_LABEL_PREFIX}${slug}`;
    return {
      file: posix.join(
        host.homeDir,
        "Library",
        "LaunchAgents",
        `${label}.plist`,
      ),
      kind: "launchd",
      label,
    };
  }
  if (host.platform === "linux") {
    if (!host.systemdBooted) {
      throw new ServerServiceUnsupportedError(
        "This Linux system does not run systemd, so bb cannot install a background service here. In a container, run the ghcr.io/get-bb/bb image with a restart policy instead.",
      );
    }
    return systemdUnit(canonicalDataDir, host, host.isRoot ? "system" : "user");
  }
  if (host.platform === "win32") {
    return {
      file: win32.join(canonicalDataDir, WINDOWS_TASK_FILE_NAME),
      kind: "task",
      name: `${WINDOWS_TASK_PREFIX}${slug}`,
      script: win32.join(canonicalDataDir, WINDOWS_SCRIPT_FILE_NAME),
    };
  }
  throw new ServerServiceUnsupportedError(
    `bb cannot run as a background service on ${host.platform}. It supports macOS, Linux with systemd, and Windows.`,
  );
}

export async function findServerServiceUnit(
  dataDir: string,
  host: ServerServicePlatform,
): Promise<ServerServiceUnit | null> {
  const canonicalDataDir = await canonicalServerDataDir(dataDir);
  const candidates: ServerServiceUnit[] =
    host.platform === "linux"
      ? [
          systemdUnit(canonicalDataDir, host, "user"),
          systemdUnit(canonicalDataDir, host, "system"),
        ]
      : host.platform === "darwin" || host.platform === "win32"
        ? [resolveServerServiceUnit(canonicalDataDir, host)]
        : [];
  for (const candidate of candidates) {
    if (await pathExists(candidate.file)) {
      return candidate;
    }
  }
  return null;
}

export function serverServiceLogPath(dataDir: string): string {
  return join(dataDir, "logs", SERVICE_LOG_FILE_NAME);
}

export function serverServiceArguments(launch: ServerServiceLaunch): string[] {
  return [
    launch.program.entryPath,
    SERVER_SERVICE_LAUNCHER_FLAG,
    "--data-dir",
    launch.dataDir,
    ...(launch.serverPort === null
      ? []
      : ["--server-port", String(launch.serverPort)]),
    ...(launch.serverBindHost === null
      ? []
      : ["--server-bind-host", launch.serverBindHost]),
    ...(launch.hostDaemonPort === null
      ? []
      : ["--host-daemon-port", String(launch.hostDaemonPort)]),
  ];
}

export function serverServiceEnvironment(
  launch: ServerServiceLaunch,
): Record<string, string> {
  return {
    BB_DATA_DIR: launch.dataDir,
    PATH: launch.path,
    ...(launch.program.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
}

export function serverServicePath(args: {
  inheritedPath: string | undefined;
  platform: NodeJS.Platform;
  runtimePath: string;
}): string {
  const separator = args.platform === "win32" ? ";" : ":";
  const runtimeDir =
    args.platform === "win32"
      ? win32.dirname(args.runtimePath)
      : posix.dirname(args.runtimePath);
  const entries = [
    runtimeDir,
    ...(args.inheritedPath ?? "").split(separator),
    ...(args.platform === "win32"
      ? []
      : ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]),
  ].filter((entry) => entry.length > 0);
  return [...new Set(entries)].join(separator);
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function systemdQuote(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
}

function systemdEnvironmentLine(name: string, value: string): string {
  return `Environment=${systemdQuote(`${name}=${value}`)}`;
}

function powerShellQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function renderLaunchdPlist(
  unit: Extract<ServerServiceUnit, { kind: "launchd" }>,
  launch: ServerServiceLaunch,
): string {
  const programArguments = [
    launch.program.runtimePath,
    ...serverServiceArguments(launch),
  ]
    .map((argument) => `    <string>${xmlEscape(argument)}</string>`)
    .join("\n");
  const environment = Object.entries(serverServiceEnvironment(launch))
    .map(
      ([name, value]) =>
        `    <key>${xmlEscape(name)}</key><string>${xmlEscape(value)}</string>`,
    )
    .join("\n");
  const logPath = xmlEscape(serverServiceLogPath(launch.dataDir));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xmlEscape(unit.label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArguments}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment}
  </dict>
  <key>WorkingDirectory</key><string>${xmlEscape(launch.dataDir)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict>
</plist>
`;
}

export function renderSystemdUnit(
  unit: Extract<ServerServiceUnit, { kind: "systemd" }>,
  launch: ServerServiceLaunch,
): string {
  const execStart = [
    launch.program.runtimePath,
    ...serverServiceArguments(launch),
  ]
    .map(systemdQuote)
    .join(" ");
  const environment = Object.entries(serverServiceEnvironment(launch)).map(
    ([name, value]) => systemdEnvironmentLine(name, value),
  );
  return [
    "[Unit]",
    `Description=bb server (${launch.dataDir.replaceAll("%", "%%")})`,
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    `ExecStart=${execStart}`,
    ...environment,
    `WorkingDirectory=${launch.dataDir.replaceAll("%", "%%")}`,
    "Restart=always",
    "RestartSec=2",
    "TimeoutStopSec=30",
    "OOMPolicy=continue",
    "",
    "[Install]",
    `WantedBy=${unit.scope === "system" ? "multi-user.target" : "default.target"}`,
    "",
  ].join("\n");
}

export function renderWindowsServiceScript(
  launch: ServerServiceLaunch,
): string {
  const environment = Object.entries(serverServiceEnvironment(launch)).map(
    ([name, value]) => `$env:${name} = ${powerShellQuote(value)}`,
  );
  const command = [
    launch.program.runtimePath,
    ...serverServiceArguments(launch),
  ]
    .map(powerShellQuote)
    .join(" ");
  return [
    "$ErrorActionPreference = 'Continue'",
    ...environment,
    `Set-Location -LiteralPath ${powerShellQuote(launch.dataDir)}`,
    `$log = ${powerShellQuote(win32.join(launch.dataDir, "logs", SERVICE_LOG_FILE_NAME))}`,
    "New-Item -ItemType Directory -Force -Path (Split-Path -Parent $log) | Out-Null",
    "while ($true) {",
    `  & ${command} *>> $log`,
    "  Start-Sleep -Seconds 5",
    "}",
    "",
  ].join("\r\n");
}

export function renderWindowsTask(
  unit: Extract<ServerServiceUnit, { kind: "task" }>,
  launch: ServerServiceLaunch,
  userName: string,
): string {
  const user = xmlEscape(userName);
  const argumentsText = xmlEscape(
    `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${unit.script}"`,
  );
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlEscape(`bb server (${launch.dataDir})`)}</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Hidden>true</Hidden>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>${argumentsText}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

async function systemctl(
  run: ServerServiceCommandRunner,
  unit: Extract<ServerServiceUnit, { kind: "systemd" }>,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  return run("systemctl", [`--${unit.scope}`, ...args], env);
}

async function userBusEnvironment(
  run: ServerServiceCommandRunner,
  host: ServerServicePlatform,
): Promise<NodeJS.ProcessEnv> {
  try {
    await run("systemctl", ["--user", "show-environment"]);
    return process.env;
  } catch {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_RUNTIME_DIR: `/run/user/${String(host.uid)}`,
    };
    delete env.DBUS_SESSION_BUS_ADDRESS;
    try {
      await run("systemctl", ["--user", "show-environment"], env);
      return env;
    } catch {
      throw new ServerServiceUnsupportedError(
        "The systemd user bus is unavailable, so bb cannot install its user service. Run this command from a login session (for example over SSH), or as root to install a system service.",
      );
    }
  }
}

async function systemdEnvironment(
  run: ServerServiceCommandRunner,
  unit: Extract<ServerServiceUnit, { kind: "systemd" }>,
  host: ServerServicePlatform,
): Promise<NodeJS.ProcessEnv> {
  return unit.scope === "user" ? userBusEnvironment(run, host) : process.env;
}

async function enableLinger(
  run: ServerServiceCommandRunner,
  host: ServerServicePlatform,
): Promise<boolean> {
  try {
    const { stdout } = await run("loginctl", [
      "show-user",
      host.userName,
      "--property=Linger",
      "--value",
    ]);
    if (stdout.trim() === "yes") {
      return true;
    }
  } catch {
    return false;
  }
  try {
    await run("loginctl", ["enable-linger", host.userName]);
    return true;
  } catch {
    return false;
  }
}

async function writeUnitFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  await writeFile(temporary, content, { encoding: "utf8", mode: 0o644 });
  await rename(temporary, path);
}

function powerShell(
  run: ServerServiceCommandRunner,
  script: string,
): Promise<{ stdout: string; stderr: string }> {
  return run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
}

export async function installServerServiceUnit(args: {
  host: ServerServicePlatform;
  launch: ServerServiceLaunch;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<ServerServiceInstallResult> {
  try {
    return await registerServerServiceUnit(args);
  } catch (error) {
    await removeServerServiceUnit(args).catch(() => undefined);
    throw error;
  }
}

async function registerServerServiceUnit(args: {
  host: ServerServicePlatform;
  launch: ServerServiceLaunch;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<ServerServiceInstallResult> {
  const run = args.run ?? runServerServiceCommand;
  const { host, launch, unit } = args;
  await mkdir(join(launch.dataDir, "logs"), { recursive: true });
  if (unit.kind === "launchd") {
    const domain = `gui/${String(host.uid)}`;
    await run("launchctl", ["bootout", domain, unit.file]).catch(
      () => undefined,
    );
    await writeUnitFile(unit.file, renderLaunchdPlist(unit, launch));
    await run("launchctl", ["bootstrap", domain, unit.file]);
    return { lingerEnabled: null, unit };
  }
  if (unit.kind === "systemd") {
    const env = await systemdEnvironment(run, unit, host);
    await writeUnitFile(unit.file, renderSystemdUnit(unit, launch));
    await systemctl(run, unit, ["daemon-reload"], env);
    await systemctl(
      run,
      unit,
      ["enable", unit.scope === "system" ? unit.file : `${unit.name}.service`],
      env,
    );
    await systemctl(run, unit, ["restart", `${unit.name}.service`], env);
    return {
      lingerEnabled:
        unit.scope === "user" ? await enableLinger(run, host) : null,
      unit,
    };
  }
  await writeUnitFile(unit.script, renderWindowsServiceScript(launch));
  await writeUnitFile(
    unit.file,
    renderWindowsTask(unit, launch, host.userName),
  );
  await powerShell(
    run,
    `Register-ScheduledTask -TaskName ${powerShellQuote(unit.name)} -Xml (Get-Content -Raw -LiteralPath ${powerShellQuote(unit.file)}) -Force | Out-Null; Start-ScheduledTask -TaskName ${powerShellQuote(unit.name)}`,
  );
  return { lingerEnabled: null, unit };
}

export async function stopServerServiceUnit(args: {
  host: ServerServicePlatform;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<void> {
  const run = args.run ?? runServerServiceCommand;
  const { host, unit } = args;
  if (unit.kind === "launchd") {
    await run("launchctl", [
      "bootout",
      `gui/${String(host.uid)}`,
      unit.file,
    ]).catch(() => undefined);
    return;
  }
  if (unit.kind === "systemd") {
    const env = await systemdEnvironment(run, unit, host);
    await systemctl(run, unit, ["stop", `${unit.name}.service`], env).catch(
      () => undefined,
    );
    return;
  }
  await powerShell(
    run,
    `Stop-ScheduledTask -TaskName ${powerShellQuote(unit.name)} -ErrorAction SilentlyContinue`,
  ).catch(() => undefined);
}

export async function startServerServiceUnit(args: {
  host: ServerServicePlatform;
  restart: boolean;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<void> {
  const run = args.run ?? runServerServiceCommand;
  const { host, unit } = args;
  if (unit.kind === "launchd") {
    const domain = `gui/${String(host.uid)}`;
    try {
      await run("launchctl", [
        "kickstart",
        ...(args.restart ? ["-k"] : []),
        `${domain}/${unit.label}`,
      ]);
    } catch {
      await run("launchctl", ["bootstrap", domain, unit.file]);
    }
    return;
  }
  if (unit.kind === "systemd") {
    const env = await systemdEnvironment(run, unit, host);
    await systemctl(
      run,
      unit,
      [args.restart ? "restart" : "start", `${unit.name}.service`],
      env,
    );
    return;
  }
  if (args.restart) {
    await powerShell(
      run,
      `Stop-ScheduledTask -TaskName ${powerShellQuote(unit.name)} -ErrorAction SilentlyContinue`,
    );
  }
  await powerShell(
    run,
    `Start-ScheduledTask -TaskName ${powerShellQuote(unit.name)}`,
  );
}

export async function removeServerServiceUnit(args: {
  host: ServerServicePlatform;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<void> {
  const run = args.run ?? runServerServiceCommand;
  const { host, unit } = args;
  if (unit.kind === "launchd") {
    await stopServerServiceUnit(args);
    await rm(unit.file, { force: true });
    return;
  }
  if (unit.kind === "systemd") {
    const env = await systemdEnvironment(run, unit, host);
    await systemctl(
      run,
      unit,
      ["disable", "--now", `${unit.name}.service`],
      env,
    ).catch(() => undefined);
    await rm(unit.file, { force: true });
    await systemctl(run, unit, ["daemon-reload"], env).catch(() => undefined);
    return;
  }
  await powerShell(
    run,
    `Stop-ScheduledTask -TaskName ${powerShellQuote(unit.name)} -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName ${powerShellQuote(unit.name)} -Confirm:$false -ErrorAction SilentlyContinue`,
  ).catch(() => undefined);
  await rm(unit.file, { force: true });
  await rm(unit.script, { force: true });
}

export function parseLaunchdState(output: string): ServerServiceState {
  return /^\s*state = running\s*$/mu.test(output) ? "running" : "stopped";
}

export async function readServerServiceState(args: {
  host: ServerServicePlatform;
  run?: ServerServiceCommandRunner;
  unit: ServerServiceUnit;
}): Promise<ServerServiceState> {
  const run = args.run ?? runServerServiceCommand;
  const { host, unit } = args;
  try {
    if (unit.kind === "launchd") {
      const { stdout } = await run("launchctl", [
        "print",
        `gui/${String(host.uid)}/${unit.label}`,
      ]);
      return parseLaunchdState(stdout);
    }
    if (unit.kind === "systemd") {
      const env = await systemdEnvironment(run, unit, host);
      const { stdout } = await systemctl(
        run,
        unit,
        ["is-active", `${unit.name}.service`],
        env,
      );
      return stdout.trim() === "active" ? "running" : "stopped";
    }
    const { stdout } = await powerShell(
      run,
      `(Get-ScheduledTask -TaskName ${powerShellQuote(unit.name)}).State`,
    );
    return stdout.trim() === "Running" ? "running" : "stopped";
  } catch {
    return "stopped";
  }
}

export function formatServerServiceRemoval(unit: ServerServiceUnit): string {
  if (unit.kind === "launchd") {
    return `launchctl bootout gui/$(id -u) '${unit.file}' && rm '${unit.file}'`;
  }
  if (unit.kind === "systemd") {
    return `systemctl --${unit.scope} disable --now ${unit.name}.service && rm '${unit.file}'`;
  }
  return `Unregister-ScheduledTask -TaskName '${unit.name}' -Confirm:$false`;
}

export const SERVER_SERVICE_PROGRAM_MISSING_MESSAGE =
  "This bb can't run itself as a background service: it was not started from an installed bb (the desktop app or bb-app from npm). Install bb-app with npm, then run bb server install-service.";

export interface ServerServiceInspection {
  state: ServerServiceState | null;
  unit: ServerServiceUnit | null;
  unsupportedReason: string | null;
}

export async function inspectServerService(args: {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  host: ServerServicePlatform;
  run?: ServerServiceCommandRunner;
}): Promise<ServerServiceInspection> {
  const unit = await findServerServiceUnit(args.dataDir, args.host);
  let unsupportedReason: string | null = null;
  try {
    resolveServerServiceUnit(
      await canonicalServerDataDir(args.dataDir),
      args.host,
    );
    if (readServerServiceProgram(args.env) === null) {
      unsupportedReason = SERVER_SERVICE_PROGRAM_MISSING_MESSAGE;
    }
  } catch (error) {
    if (!(error instanceof ServerServiceUnsupportedError)) {
      throw error;
    }
    unsupportedReason = error.message;
  }
  return {
    state:
      unit === null
        ? null
        : await readServerServiceState({
            host: args.host,
            ...(args.run === undefined ? {} : { run: args.run }),
            unit,
          }),
    unit,
    unsupportedReason,
  };
}

export async function installServerService(args: {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  host: ServerServicePlatform;
  hostDaemonPort: number | null;
  run?: ServerServiceCommandRunner;
  serverBindHost: string | null;
  serverPort: number | null;
}): Promise<ServerServiceInstallResult> {
  const program = readServerServiceProgram(args.env);
  if (program === null) {
    throw new ServerServiceUnsupportedError(
      SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
    );
  }
  const dataDir = await canonicalServerDataDir(args.dataDir);
  const unit = resolveServerServiceUnit(dataDir, args.host);
  return installServerServiceUnit({
    host: args.host,
    launch: {
      dataDir,
      hostDaemonPort: args.hostDaemonPort,
      path: serverServicePath({
        inheritedPath: args.env.PATH ?? args.env.Path,
        platform: args.host.platform,
        runtimePath: program.runtimePath,
      }),
      program,
      serverBindHost: args.serverBindHost,
      serverPort: args.serverPort,
    },
    ...(args.run === undefined ? {} : { run: args.run }),
    unit,
  });
}

export async function detectLocalServerServicePlatform(): Promise<ServerServicePlatform> {
  const user = userInfo();
  const domain = process.env.USERDOMAIN?.trim();
  return detectServerServicePlatform({
    homeDir: homedir(),
    platform: process.platform,
    uid: typeof process.getuid === "function" ? process.getuid() : -1,
    userName:
      process.platform === "win32" && domain !== undefined && domain.length > 0
        ? `${domain}\\${user.username}`
        : user.username,
  });
}
