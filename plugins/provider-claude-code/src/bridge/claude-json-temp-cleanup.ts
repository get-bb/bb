import type {
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { spawnHostProcess as spawn } from "@get-bb/plugin/process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CLAUDE_JSON_TEMP_FILE_PATTERN =
  /^\.claude\.json\.tmp\.(\d+)\.[0-9a-f]+$/iu;
const DEFAULT_STALE_TEMP_FILE_AGE_MS = 5 * 60 * 1_000;

export function claudeJsonDirectory(
  env: Record<string, string | undefined>,
  cwd: string,
): string {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim();
  if (configDir) {
    return path.resolve(cwd, configDir);
  }
  const home =
    process.platform === "win32"
      ? env.USERPROFILE?.trim() || env.HOME?.trim()
      : env.HOME?.trim();
  return home ? path.resolve(cwd, home) : os.homedir();
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export async function cleanupClaudeJsonTempFiles(args: {
  directory: string;
  exitedPid?: number;
  now?: number;
  staleAgeMs?: number;
  isPidAlive?: (pid: number) => boolean;
}): Promise<number> {
  let entries: string[];
  try {
    entries = await fs.readdir(args.directory);
  } catch {
    return 0;
  }
  const now = args.now ?? Date.now();
  const staleAgeMs = args.staleAgeMs ?? DEFAULT_STALE_TEMP_FILE_AGE_MS;
  const checkAlive = args.isPidAlive ?? isProcessAlive;
  let removed = 0;
  for (const entry of entries) {
    const match = CLAUDE_JSON_TEMP_FILE_PATTERN.exec(entry);
    if (match === null) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const isExitedChild =
      args.exitedPid !== undefined && pid === args.exitedPid;
    if (checkAlive(pid)) continue;
    const filePath = path.join(args.directory, entry);
    try {
      const stats = await fs.lstat(filePath);
      if (!stats.isFile()) continue;
      if (!isExitedChild && now - stats.mtimeMs < staleAgeMs) continue;
      await fs.unlink(filePath);
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}

export function spawnClaudeProbeProcess(args: {
  spawnOptions: SpawnOptions;
  fallbackCwd: string;
  onCleanup?: (cleanup: Promise<number>) => void;
}): SpawnedProcess {
  const child = spawn(args.spawnOptions.command, args.spawnOptions.args, {
    cwd: args.spawnOptions.cwd,
    env: args.spawnOptions.env,
    signal: args.spawnOptions.signal,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pid = child.pid;
  if (pid !== undefined) {
    const directory = claudeJsonDirectory(
      args.spawnOptions.env,
      args.spawnOptions.cwd ?? args.fallbackCwd,
    );
    child.once("exit", () => {
      const cleanup = cleanupClaudeJsonTempFiles({
        directory,
        exitedPid: pid,
      });
      args.onCleanup?.(cleanup);
      void cleanup;
    });
  }
  return child as SpawnedProcess;
}
