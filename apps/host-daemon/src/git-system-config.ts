import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentRuntimeContributedEnvEntry } from "@bb/agent-runtime";
import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import { execHostFile } from "@bb/process-utils";

const GIT_SYSTEM_CONFIG_DIR = "git-system-config";
const GIT_CONFIG_ENV_KEY = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u;
const CONTROL_CHAR_PATTERN = /[\r\n\0]/u;
const WRITTEN_CONFIG_PATHS = new Set<string>();
let cachedSystemGitConfigPath: string | null | undefined;
let systemGitConfigProbe: Promise<string | null> | null = null;

function cleanSystemDiscoveryEnv(
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (
      key === "GIT_CONFIG_SYSTEM" ||
      key === "GIT_CONFIG_NOSYSTEM" ||
      key === "GIT_CONFIG_GLOBAL" ||
      key === "GIT_CONFIG" ||
      GIT_CONFIG_ENV_KEY.test(key)
    ) {
      continue;
    }
    env[key] = value;
  }
  return env;
}

export async function primeSystemGitConfigPath(): Promise<string | null> {
  if (cachedSystemGitConfigPath !== undefined) {
    return cachedSystemGitConfigPath;
  }
  if (systemGitConfigProbe !== null) {
    return systemGitConfigProbe;
  }
  systemGitConfigProbe = execHostFile(
    "git",
    [
      "config",
      "--system",
      "--no-includes",
      "--list",
      "--show-origin",
      "--null",
    ],
    {
      env: cleanSystemDiscoveryEnv(process.env),
      encoding: "utf8",
      timeout: 5_000,
    },
  )
    .then(({ stdout }) => {
      const first = stdout.split("\0", 1)[0] ?? "";
      cachedSystemGitConfigPath = first.startsWith("file:")
        ? first.slice("file:".length)
        : null;
      return cachedSystemGitConfigPath;
    })
    .catch(() => {
      cachedSystemGitConfigPath = null;
      return null;
    });
  return systemGitConfigProbe;
}

function isGeneratedGitSystemConfigPath(
  candidate: string,
  dataDir: string,
): boolean {
  const resolvedCandidate = path.resolve(candidate);
  const resolvedDir = path.resolve(dataDir, GIT_SYSTEM_CONFIG_DIR);
  const prefix = resolvedDir.endsWith(path.sep)
    ? resolvedDir
    : `${resolvedDir}${path.sep}`;
  if (process.platform === "win32") {
    return resolvedCandidate.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return resolvedCandidate.startsWith(prefix);
}

function resolveIncludedSystemGitConfigPath(
  baseEnv: NodeJS.ProcessEnv,
  dataDir: string,
): string | null {
  const configured = baseEnv.GIT_CONFIG_SYSTEM;
  if (configured !== undefined) {
    if (configured === "") return null;
    if (!isGeneratedGitSystemConfigPath(configured, dataDir)) {
      return path.resolve(configured);
    }
  }
  return cachedSystemGitConfigPath ?? null;
}

function formatGitConfigValue(value: string): string {
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new Error("Git config value contains control characters");
  }
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function formatIncludePath(filePath: string): string {
  const normalized =
    process.platform === "win32" ? filePath.replace(/\\/gu, "/") : filePath;
  return formatGitConfigValue(normalized);
}

export function materializeGitSystemConfig(args: {
  dataDir: string;
  baseEnv: NodeJS.ProcessEnv;
  userName: string;
  userEmail: string;
}): string {
  const included = resolveIncludedSystemGitConfigPath(
    args.baseEnv,
    args.dataDir,
  );
  const lines = [
    "[user]",
    `\tname = ${formatGitConfigValue(args.userName)}`,
    `\temail = ${formatGitConfigValue(args.userEmail)}`,
  ];
  if (included !== null) {
    lines.push("[include]", `\tpath = ${formatIncludePath(included)}`);
  }
  const content = `${lines.join("\n")}\n`;
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const dir = path.join(args.dataDir, GIT_SYSTEM_CONFIG_DIR);
  const filePath = path.join(dir, `${hash}.gitconfig`);
  if (!WRITTEN_CONFIG_PATHS.has(filePath) || !existsSync(filePath)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
    WRITTEN_CONFIG_PATHS.add(filePath);
  }
  return filePath;
}

export function resolveHostContributedEnvEntryValue(
  entry: HostDaemonContributedEnvEntry,
  options: { dataDir: string; baseEnv: NodeJS.ProcessEnv },
): string | { serverPath: string } {
  if (typeof entry.value === "object" && "gitSystemConfig" in entry.value) {
    return materializeGitSystemConfig({
      dataDir: options.dataDir,
      baseEnv: options.baseEnv,
      userName: entry.value.gitSystemConfig.userName,
      userEmail: entry.value.gitSystemConfig.userEmail,
    });
  }
  return entry.value;
}

export function resolveHostContributedEnvEntries(
  entries: readonly HostDaemonContributedEnvEntry[],
  options: { dataDir: string; baseEnv: NodeJS.ProcessEnv },
): AgentRuntimeContributedEnvEntry[] {
  return entries.map((entry) => ({
    ...entry,
    value: resolveHostContributedEnvEntryValue(entry, options),
  }));
}
