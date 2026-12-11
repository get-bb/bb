import type { Dir, Stats } from "node:fs";
import { opendir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type {
  DiscoverReposResult,
  DiscoveredRepo,
} from "@bb/host-daemon-contract";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";

const SKIP_DIRECTORIES = new Set([
  "node_modules",
  "Library",
  "Applications",
  "target",
  "vendor",
  "dist",
  "build",
  "out",
  "venv",
  "__pycache__",
  "Pictures",
  "Music",
  "Movies",
  "Downloads",
  "AppData",
  "tmp",
  "temp",
]);
const SKIP_DIRECTORY_PREFIXES = ["tmp-", "tmp_"];

const ACTIVITY_MARKERS = ["HEAD", "index", join("logs", "HEAD")];
const WALK_BUDGET_MS = 3_000;
const MACOS_PRIVACY_PROMPT_FOLDERS = new Set(["Desktop", "Documents"]);
const WALK_CONCURRENCY = 32;
const PERMISSION_ERROR_CODES = new Set(["EACCES", "EPERM"]);
const MS_PER_DAY = 86_400_000;

const pendingAccessAnswers = new Map<string, Promise<void>>();

interface FoundRepo {
  path: string;
  lastActivityMs: number;
}

interface DiscoverReposArgs {
  maxDepth: number;
  sinceDays: number;
  limit: number;
  home?: string;
  now?: number;
  platform?: NodeJS.Platform;
  walkBudgetMs?: number;
  openDirectory?: (path: string) => Promise<Dir>;
  signal?: AbortSignal;
}

function throwIfDiscoveryCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ExpectedCommandDispatchError(
      "cancelled",
      "Repository discovery was cancelled",
    );
  }
}

async function untilAborted<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  disposeLate: (value: T) => void,
): Promise<T | null> {
  if (signal === undefined) return operation;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      operation.then((value) => {
        if (signal.aborted) disposeLate(value);
        return value;
      }),
      aborted,
    ]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

async function withDeadline<T>(
  operation: Promise<T>,
  deadline: number,
  disposeLate?: (value: T) => void,
  onTimeout?: () => void,
): Promise<T | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    onTimeout?.();
    void operation.then((value) => disposeLate?.(value)).catch(() => {});
    return null;
  }
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  try {
    const result = await Promise.race([
      operation.then((value) => {
        if (timedOut) disposeLate?.(value);
        return value;
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          onTimeout?.();
          resolve(null);
        }, remaining);
        timer.unref();
      }),
    ]);
    return timedOut ? null : result;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function openAfterAccessAnswer(
  path: string,
  openDirectory: (path: string) => Promise<Dir>,
): Promise<Dir> {
  const pending = pendingAccessAnswers.get(path);
  if (pending !== undefined) return pending.then(() => openDirectory(path));
  const opening = openDirectory(path);
  const answered = opening.then(
    () => {},
    () => {},
  );
  pendingAccessAnswers.set(path, answered);
  void answered.then(() => {
    if (pendingAccessAnswers.get(path) === answered) {
      pendingAccessAnswers.delete(path);
    }
  });
  return opening;
}

function closeLateDir(dir: Dir): void {
  void dir.close().catch(() => {});
}

async function readLastActivityMs(
  gitDir: string,
  deadline: number,
): Promise<number> {
  const stats = await Promise.all(
    ACTIVITY_MARKERS.map((marker) =>
      withDeadline<Stats>(stat(join(gitDir, marker)), deadline),
    ),
  );
  return Math.max(0, ...stats.map((entry) => entry?.mtimeMs ?? 0));
}

function createLimiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

function isPermissionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    PERMISSION_ERROR_CODES.has(error.code)
  );
}

interface WalkOptions {
  maxDepth: number;
  deadline: number;
  walkBudgetMs: number;
  privacyPromptFolders: ReadonlySet<string>;
  openDirectory: (path: string) => Promise<Dir>;
  signal: AbortSignal | undefined;
}

async function walkForRepos(
  root: string,
  options: WalkOptions,
): Promise<{
  repos: FoundRepo[];
  truncated: boolean;
  unreadableCount: number;
}> {
  const repos: FoundRepo[] = [];
  let truncated = false;
  let unreadableCount = 0;
  const countUnreadable = (error: unknown): null => {
    if (isPermissionError(error)) unreadableCount += 1;
    return null;
  };
  const limitOpenDirectories = createLimiter(WALK_CONCURRENCY);

  const readDirectory = async (
    dir: string,
    depth: number,
    deadline: number | null,
  ): Promise<{
    children: string[];
    gitMarker: "directory" | "file" | null;
  } | null> => {
    const opening = (
      deadline === null
        ? openAfterAccessAnswer(dir, options.openDirectory)
        : options.openDirectory(dir)
    ).catch(countUnreadable);
    const handle =
      deadline === null
        ? await untilAborted(opening, options.signal, (lateHandle) => {
            if (lateHandle !== null) closeLateDir(lateHandle);
          })
        : await withDeadline(
            opening,
            deadline,
            (lateHandle) => {
              if (lateHandle !== null) closeLateDir(lateHandle);
            },
            () => {
              truncated = true;
            },
          );
    if (handle === null) return null;

    const children: string[] = [];
    let gitMarker: "directory" | "file" | null = null;
    try {
      for await (const entry of handle) {
        if (entry.name === ".git") {
          if (depth > 0) {
            gitMarker = entry.isDirectory() ? "directory" : "file";
          }
          continue;
        }
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith(".")) continue;
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        if (
          SKIP_DIRECTORY_PREFIXES.some((prefix) =>
            entry.name.startsWith(prefix),
          )
        ) {
          continue;
        }
        children.push(entry.name);
      }
    } catch (error) {
      return countUnreadable(error);
    }
    return { children, gitMarker };
  };

  const walk = async (
    dir: string,
    depth: number,
    parentDeadline: number,
    waitForAccessAnswer: boolean,
  ): Promise<void> => {
    if (depth > options.maxDepth) return;
    if (options.signal?.aborted) return;
    if (!waitForAccessAnswer && Date.now() > parentDeadline) {
      truncated = true;
      return;
    }

    const listing = await limitOpenDirectories(() =>
      readDirectory(dir, depth, waitForAccessAnswer ? null : parentDeadline),
    );
    if (listing === null) return;
    const deadline = waitForAccessAnswer
      ? Math.max(parentDeadline, Date.now() + options.walkBudgetMs)
      : parentDeadline;

    if (listing.gitMarker === "file") return;
    if (listing.gitMarker === "directory") {
      const lastActivityMs = await readLastActivityMs(
        join(dir, ".git"),
        deadline,
      );
      if (lastActivityMs === 0 && Date.now() > deadline) {
        truncated = true;
        return;
      }
      repos.push({ path: dir, lastActivityMs });
      return;
    }

    await Promise.all(
      listing.children.map((child) =>
        walk(
          join(dir, child),
          depth + 1,
          deadline,
          depth === 0 && options.privacyPromptFolders.has(child),
        ),
      ),
    );
  };

  await walk(root, 0, options.deadline, false);
  return { repos, truncated, unreadableCount };
}

async function readOriginUrl(repoPath: string): Promise<string | null> {
  let config: string;
  try {
    config = await readFile(join(repoPath, ".git", "config"), "utf8");
  } catch {
    return null;
  }
  const section = config.split(/\[remote "origin"\]/u)[1];
  if (section === undefined) return null;
  const match = /^\s*url\s*=\s*(.+)$/mu.exec(section.split("[")[0] ?? "");
  const url = match?.[1]?.trim();
  return url === undefined || url === "" ? null : url;
}

export async function discoverRepos(
  args: DiscoverReposArgs,
): Promise<DiscoverReposResult> {
  throwIfDiscoveryCancelled(args.signal);
  const home = args.home ?? homedir();
  const now = args.now ?? Date.now();
  const walkBudgetMs = args.walkBudgetMs ?? WALK_BUDGET_MS;
  const { repos, truncated, unreadableCount } = await walkForRepos(home, {
    maxDepth: args.maxDepth,
    deadline: Date.now() + walkBudgetMs,
    walkBudgetMs,
    privacyPromptFolders:
      (args.platform ?? process.platform) === "darwin"
        ? MACOS_PRIVACY_PROMPT_FOLDERS
        : new Set(),
    openDirectory: args.openDirectory ?? ((path) => opendir(path)),
    signal: args.signal,
  });
  throwIfDiscoveryCancelled(args.signal);

  const cutoff = now - args.sinceDays * MS_PER_DAY;
  const recent = repos
    .filter((repo) => repo.lastActivityMs >= cutoff)
    .sort((left, right) => right.lastActivityMs - left.lastActivityMs)
    .slice(0, args.limit);

  return {
    repos: await Promise.all(
      recent.map(async (repo): Promise<DiscoveredRepo> => ({
        path: repo.path,
        name: basename(repo.path),
        lastActivityAt: new Date(repo.lastActivityMs).toISOString(),
        originUrl: await readOriginUrl(repo.path),
      })),
    ),
    truncated,
    unreadableCount,
  };
}
