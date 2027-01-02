import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { fuzzyMatchPaths } from "@bb/fuzzy-match";
import type {
  HostPathEntry,
  HostPathEntryKind,
} from "@bb/host-daemon-contract";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { runInSerialLane } from "../serial-lane.js";
import {
  detectGitRepo,
  runGit,
} from "bb-environment-provider-host/workspace-git";

interface FinalizeListedFilesArgs {
  filePaths: string[];
  limit: number;
  query?: string;
  signal: AbortSignal;
}

interface FinalizedFileList {
  files: FileListEntry[];
  truncated: boolean;
}

interface FileListEntry {
  path: string;
  name: string;
}

export interface ListedPath {
  kind: HostPathEntryKind;
  path: string;
  name: string;
}

interface PathListInclusion {
  includeFiles: boolean;
  includeDirectories: boolean;
}

interface FinalizeListedPathsArgs<
  T extends ListedPath,
> extends PathListInclusion {
  paths: T[];
  limit: number;
  query?: string;
  signal: AbortSignal;
}

type RankedPath<T extends ListedPath> = T &
  Pick<HostPathEntry, "score" | "positions">;

interface FinalizedPathList<T extends ListedPath> {
  paths: RankedPath<T>[];
  truncated: boolean;
}

interface ListPathsRecursivelyArgs extends PathListInclusion {
  dir: string;
  relativePrefix: string;
  includeHidden: boolean;
  excludeNames: ReadonlySet<string>;
  ignoredPaths: ReadonlySet<string>;
  maxPaths: number;
  results: ListedPath[];
  signal: AbortSignal | undefined;
}

interface ListWorkspacePathsArgs extends PathListInclusion {
  root: string;
  includeHidden: boolean;
  excludeNames: readonly string[];
  respectGitIgnore: boolean;
}

interface ListWorkspacePathCandidatesArgs extends ListWorkspacePathsArgs {
  limit: number;
  query?: string;
}

interface CachedListing {
  completedAt: number;
  paths: ListedPath[];
}

interface PendingListing {
  controller: AbortController;
  promise: Promise<ListedPath[]>;
  callers: number;
}

const pendingListings = new Map<string, PendingListing>();
const cachedListings = new Map<string, CachedListing>();

const SLOW_LISTING_MS = 500;
const CACHED_LISTING_REFRESH_AFTER_MS = 2_000;
const CACHED_LISTING_MAX_AGE_MS = 30_000;

const RANKING_CHUNK_SIZE = 10_000;
const CHUNKED_RANKING_LANE = "chunked-ranking";
const chunkedRankingLanes = new Map<string, Promise<void>>();

export async function listWorkspacePathCandidates(
  args: ListWorkspacePathCandidatesArgs,
  signal: AbortSignal,
): Promise<ListedPath[]> {
  if (args.query) return listWorkspacePaths(args, signal);
  return discoverWorkspacePaths(args, args.limit + 1, signal);
}

export function listWorkspacePaths(
  args: ListWorkspacePathsArgs,
  signal?: AbortSignal,
): Promise<ListedPath[]> {
  if (signal?.aborted) return Promise.reject(pathSearchCancelledError());
  const key = JSON.stringify([
    args.root,
    args.includeHidden,
    [...new Set(args.excludeNames)].sort(),
    args.respectGitIgnore,
    args.includeFiles,
    args.includeDirectories,
  ]);
  const cached = cachedListings.get(key);
  const cachedAgeMs = cached ? Date.now() - cached.completedAt : null;
  if (
    cached === undefined ||
    cachedAgeMs === null ||
    cachedAgeMs >= CACHED_LISTING_MAX_AGE_MS
  ) {
    return waitForListing(key, refreshWorkspacePaths(key, args), signal);
  }
  if (cachedAgeMs >= CACHED_LISTING_REFRESH_AFTER_MS) {
    void waitForListing(key, refreshWorkspacePaths(key, args)).catch(
      () => undefined,
    );
  }
  return Promise.resolve(cached.paths);
}

function refreshWorkspacePaths(
  key: string,
  args: ListWorkspacePathsArgs,
): PendingListing {
  const existing = pendingListings.get(key);
  if (existing) return existing;
  const startedAt = Date.now();
  const controller = new AbortController();
  const promise = discoverWorkspacePaths(
    args,
    Number.POSITIVE_INFINITY,
    controller.signal,
  )
    .then(
      (paths) => {
        throwIfPathSearchCancelled(controller.signal);
        const completedAt = Date.now();
        if (completedAt - startedAt >= SLOW_LISTING_MS) {
          cacheListing(key, { completedAt, paths });
        } else {
          cachedListings.delete(key);
        }
        return paths;
      },
      (error: unknown) => {
        if (!controller.signal.aborted) cachedListings.delete(key);
        throw error;
      },
    )
    .finally(() => {
      if (pendingListings.get(key)?.controller === controller) {
        pendingListings.delete(key);
      }
    });
  const listing = { controller, promise, callers: 0 };
  pendingListings.set(key, listing);
  return listing;
}

function waitForListing(
  key: string,
  listing: PendingListing,
  signal?: AbortSignal,
): Promise<ListedPath[]> {
  listing.callers++;
  if (!signal) return listing.promise;

  return new Promise((resolve, reject) => {
    let active = true;
    const release = () => {
      if (!active) return false;
      active = false;
      signal.removeEventListener("abort", onAbort);
      listing.callers--;
      return true;
    };
    const onAbort = () => {
      if (!release()) return;
      if (listing.callers === 0 && pendingListings.get(key) === listing) {
        pendingListings.delete(key);
        listing.controller.abort();
      }
      reject(pathSearchCancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void listing.promise.then(
      (paths) => {
        if (release()) resolve(paths);
      },
      (error: unknown) => {
        if (release()) reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

function cacheListing(key: string, listing: CachedListing): void {
  cachedListings.set(key, listing);
  setTimeout(() => {
    if (cachedListings.get(key) === listing) {
      cachedListings.delete(key);
    }
  }, CACHED_LISTING_MAX_AGE_MS).unref();
}

async function discoverWorkspacePaths(
  args: ListWorkspacePathsArgs,
  maxPaths: number,
  signal?: AbortSignal,
): Promise<ListedPath[]> {
  const ignoredPaths = new Set<string>();
  throwIfPathSearchCancelled(signal);
  const gitOptions = { timeoutMs: 5_000, ...(signal ? { signal } : {}) };
  try {
    if (args.respectGitIgnore && (await detectGitRepo(args.root, gitOptions))) {
      const result = await runGit(
        [
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard",
          "--directory",
          "-z",
        ],
        { cwd: args.root, ...gitOptions },
      );
      throwIfPathSearchCancelled(signal);
      for (const entry of result.stdout.split("\0")) {
        if (entry.length > 0) ignoredPaths.add(entry.replace(/\/$/, ""));
      }
    }
  } catch (error) {
    throwIfPathSearchCancelled(signal);
    throw error;
  }
  const results: ListedPath[] = [];
  await listPathsRecursively({
    dir: args.root,
    relativePrefix: "",
    includeHidden: args.includeHidden,
    excludeNames: new Set(args.excludeNames),
    ignoredPaths,
    includeFiles: args.includeFiles,
    includeDirectories: args.includeDirectories,
    maxPaths,
    results,
    signal,
  });
  return results;
}

const ALWAYS_EXCLUDED_NAMES: ReadonlySet<string> = new Set([".git"]);

function shouldIncludePath(
  pathKind: HostPathEntryKind,
  inclusion: PathListInclusion,
): boolean {
  return pathKind === "directory"
    ? inclusion.includeDirectories
    : inclusion.includeFiles;
}

function toFileListEntry(pathEntry: ListedPath): FileListEntry {
  return {
    path: pathEntry.path,
    name: pathEntry.name,
  };
}

function toListedFile(filePath: string): ListedPath {
  return {
    kind: "file",
    path: filePath,
    name: path.basename(filePath),
  };
}

export function normalizeListedPath(relativePath: string): string {
  return relativePath.replace(/\\/g, "/");
}

export async function finalizeListedFiles(
  args: FinalizeListedFilesArgs,
): Promise<FinalizedFileList> {
  const result = await finalizeListedPaths({
    paths: args.filePaths.map(toListedFile),
    limit: args.limit,
    includeFiles: true,
    includeDirectories: false,
    signal: args.signal,
    ...(args.query ? { query: args.query } : {}),
  });

  return {
    files: result.paths.map(toFileListEntry),
    truncated: result.truncated,
  };
}

function matchListedPaths<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
) {
  return fuzzyMatchPaths({
    items,
    query,
    getPath: (pathEntry) => pathEntry.path,
    limit,
  });
}

function pathSearchCancelledError(): ExpectedCommandDispatchError {
  return new ExpectedCommandDispatchError(
    "cancelled",
    "Path search was cancelled",
  );
}

export function throwIfPathSearchCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw pathSearchCancelledError();
}

async function rankListedPathsInChunks<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
  signal: AbortSignal,
) {
  const candidates: T[] = [];
  for (let start = 0; start < items.length; start += RANKING_CHUNK_SIZE) {
    await yieldToEventLoop();
    throwIfPathSearchCancelled(signal);
    const chunk = items.slice(start, start + RANKING_CHUNK_SIZE);
    for (const match of matchListedPaths(chunk, query, limit)) {
      candidates.push(match.item);
    }
  }
  await yieldToEventLoop();
  throwIfPathSearchCancelled(signal);
  return matchListedPaths(candidates, query, limit);
}

async function rankListedPaths<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
  signal: AbortSignal,
) {
  if (items.length <= RANKING_CHUNK_SIZE) {
    return matchListedPaths(items, query, limit);
  }
  return runInSerialLane(chunkedRankingLanes, CHUNKED_RANKING_LANE, () =>
    rankListedPathsInChunks(items, query, limit, signal),
  );
}

export async function finalizeListedPaths<T extends ListedPath>(
  args: FinalizeListedPathsArgs<T>,
): Promise<FinalizedPathList<T>> {
  throwIfPathSearchCancelled(args.signal);
  const pathEntries = args.paths.filter((pathEntry) =>
    shouldIncludePath(pathEntry.kind, args),
  );
  let rankedEntries: RankedPath<T>[];

  if (args.query) {
    const matches = await rankListedPaths(
      pathEntries,
      args.query,
      args.limit + 1,
      args.signal,
    );
    rankedEntries = matches.map((match) => ({
      ...match.item,
      score: match.score,
      positions: match.positions,
    }));
  } else {
    rankedEntries = pathEntries.slice(0, args.limit + 1).map((pathEntry) => ({
      ...pathEntry,
      score: 0,
      positions: [],
    }));
  }

  let truncated = false;
  if (rankedEntries.length > args.limit) {
    rankedEntries = rankedEntries.slice(0, args.limit);
    truncated = true;
  }

  return {
    paths: rankedEntries,
    truncated,
  };
}

async function listPathsRecursively(
  args: ListPathsRecursivelyArgs,
): Promise<void> {
  throwIfPathSearchCancelled(args.signal);
  if (args.results.length >= args.maxPaths) return;
  let entries;
  try {
    entries = await fs.readdir(args.dir, { withFileTypes: true });
  } catch (error) {
    throwIfPathSearchCancelled(args.signal);
    if (
      args.relativePrefix &&
      (isFsErrorWithCode(error, "EACCES") || isFsErrorWithCode(error, "EPERM"))
    ) {
      return;
    }
    throw error;
  }
  throwIfPathSearchCancelled(args.signal);
  const results = args.results;
  for (const entry of entries) {
    if (results.length >= args.maxPaths) return;
    if (ALWAYS_EXCLUDED_NAMES.has(entry.name)) continue;
    if (args.excludeNames.has(entry.name)) continue;
    if (!args.includeHidden && entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;

    const relativePath = args.relativePrefix + normalizeListedPath(entry.name);
    if (
      args.excludeNames.has(relativePath) ||
      args.ignoredPaths.has(relativePath)
    )
      continue;
    if (entry.isDirectory()) {
      if (args.includeDirectories) {
        results.push({
          kind: "directory",
          path: relativePath,
          name: entry.name,
        });
      }
      await listPathsRecursively({
        ...args,
        dir: path.join(args.dir, entry.name),
        relativePrefix: `${relativePath}/`,
      });
      continue;
    }

    if (args.includeFiles) {
      results.push({
        kind: "file",
        path: relativePath,
        name: entry.name,
      });
    }
  }
}
