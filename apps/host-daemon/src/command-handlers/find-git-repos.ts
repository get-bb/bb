import fs from "node:fs/promises";
import path from "node:path";
import type { HostDaemonOnlineRpcResult } from "@bb/host-daemon-contract";
import { runGit } from "bb-environment-provider-host/workspace-git";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
  type CommandOf,
} from "../command-dispatch-support.js";
import { isFsErrorWithCode } from "../fs-errors.js";

const SKIPPED_DIRECTORY_NAMES = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "target",
  "__pycache__",
  "venv",
]);
const GIT_TOP_LEVEL_TIMEOUT_MS = 5_000;
const WALK_CONCURRENCY = 16;
const LISTING_CONCURRENCY = 8;
const STUCK_READ_MS = 2_000;
const SCAN_BUDGET_MS = 10_000;

type FoundFolder =
  HostDaemonOnlineRpcResult<"host.find_git_repos">["folders"][number];
type FoundRepo = FoundFolder["repos"][number];

interface FolderScan {
  folderPath: string;
  maxDepth: number;
  maxRepos: number;
  deadline: number;
  signal: AbortSignal;
  truncated: boolean;
}

function isUnreadableError(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].some((code) =>
    isFsErrorWithCode(error, code),
  );
}

async function readInTime<T>(
  scan: FolderScan,
  read: () => Promise<T>,
): Promise<T | null> {
  if (scan.signal.aborted) {
    throw new ExpectedCommandDispatchError(
      "cancelled",
      "Repository search was cancelled",
    );
  }
  const waitMs = Math.min(STUCK_READ_MS, scan.deadline - Date.now());
  if (waitMs <= 0) {
    scan.truncated = true;
    return null;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          scan.truncated = true;
          resolve(null);
        }, waitMs);
      }),
    ]);
  } catch (error) {
    if (isUnreadableError(error)) return null;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function isDirectory(
  scan: FolderScan,
  directoryPath: string,
): Promise<boolean> {
  const stats = await readInTime(scan, () => fs.stat(directoryPath));
  return stats?.isDirectory() ?? false;
}

async function hasGitMarker(
  scan: FolderScan,
  directoryPath: string,
): Promise<boolean> {
  const marker = path.join(directoryPath, ".git");
  return (await readInTime(scan, () => fs.lstat(marker))) !== null;
}

async function readGitTopLevel(
  folderPath: string,
  signal: AbortSignal,
): Promise<string | null> {
  const result = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: folderPath,
    allowFailure: true,
    signal,
    timeoutMs: GIT_TOP_LEVEL_TIMEOUT_MS,
  });
  const topLevel = result.stdout.trim();
  return result.exitCode === 0 && topLevel.length > 0
    ? path.resolve(topLevel)
    : null;
}

async function selectDirectories(
  scan: FolderScan,
  candidates: readonly string[],
): Promise<string[]> {
  const directories: string[] = [];
  for (let index = 0; index < candidates.length; index += WALK_CONCURRENCY) {
    const batch = candidates.slice(index, index + WALK_CONCURRENCY);
    const checks = await Promise.all(
      batch.map((candidate) => isDirectory(scan, candidate)),
    );
    batch.forEach((candidate, batchIndex) => {
      if (checks[batchIndex]) directories.push(candidate);
    });
  }
  return directories;
}

async function listChildDirectories(
  scan: FolderScan,
  level: readonly string[],
): Promise<string[]> {
  const listings = await Promise.all(
    level.map((directory) => readInTime(scan, () => fs.readdir(directory))),
  );
  return selectDirectories(
    scan,
    level.flatMap((directory, index) =>
      (listings[index] ?? [])
        .filter(
          (name) => !name.startsWith(".") && !SKIPPED_DIRECTORY_NAMES.has(name),
        )
        .sort()
        .map((name) => path.join(directory, name)),
    ),
  );
}

async function findReposInside(scan: FolderScan): Promise<FoundRepo[]> {
  const repos: FoundRepo[] = [];
  const rootPath = await readInTime(scan, () => fs.realpath(scan.folderPath));
  const visited = new Set([rootPath]);
  let level = [scan.folderPath];
  for (let depth = 1; depth <= scan.maxDepth && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (let index = 0; index < level.length; index += LISTING_CONCURRENCY) {
      const batch = level.slice(index, index + LISTING_CONCURRENCY);
      for (const child of await listChildDirectories(scan, batch)) {
        const realPath = await readInTime(scan, () => fs.realpath(child));
        if (realPath === null || visited.has(realPath)) continue;
        visited.add(realPath);
        if (await hasGitMarker(scan, child)) {
          if (repos.length === scan.maxRepos) {
            scan.truncated = true;
            return repos;
          }
          repos.push({ path: child, gitRoot: realPath });
        } else {
          next.push(child);
        }
      }
    }
    level = next;
  }
  return repos;
}

async function inspectFolder(scan: FolderScan): Promise<FoundFolder> {
  const folder = { path: scan.folderPath, gitRoot: null, repos: [] };
  if (!path.isAbsolute(scan.folderPath)) {
    throw new CommandDispatchError(
      "invalid_path",
      "folderPaths entries must be absolute",
    );
  }
  if (!(await isDirectory(scan, scan.folderPath))) {
    return { ...folder, exists: false, truncated: scan.truncated };
  }
  const gitRoot = await readGitTopLevel(scan.folderPath, scan.signal);
  if (gitRoot !== null) {
    return { ...folder, exists: true, gitRoot, truncated: false };
  }
  const repos = await findReposInside(scan);
  return { ...folder, exists: true, repos, truncated: scan.truncated };
}

export async function findGitRepos(
  command: CommandOf<"host.find_git_repos">,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.find_git_repos">> {
  const deadline = Date.now() + SCAN_BUDGET_MS;
  const folders = await Promise.all(
    command.folderPaths.map((folderPath) =>
      inspectFolder({
        folderPath,
        maxDepth: command.maxDepth,
        maxRepos: command.maxRepos,
        deadline,
        signal,
        truncated: false,
      }),
    ),
  );
  return { folders };
}
