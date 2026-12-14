import {
  execHostFileCallback as execFile,
  runVcsProcess,
  type VcsProcessPriority,
} from "@bb/process-utils";
import fs from "node:fs/promises";
import path from "node:path";
import {
  resolveGitCommonDirectory,
  resolveGitDirectory,
} from "./git-directory.js";
import { pathExists } from "./path-exists.js";
import { toWatchErrorMessage } from "./watch-error.js";

const WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS = [
  "*/**/.git/**",
  "**/node_modules/**",
  "**/.cache/**",
  "**/__pycache__/**",
];
const NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES = new Set([
  ".git",
  "node_modules",
  ".cache",
  "__pycache__",
]);
const NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES = 5_000;
const REPOSITORY_STATUS_CONCURRENCY = 4;
const REPOSITORY_STATUS_TIMEOUT_MS = 5_000;
const REPOSITORY_STATUS_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

interface RepositoryStatusDirectories {
  folderOutsideIndex: boolean;
  ignored: string[];
  untracked: string[];
}

interface DirectorySearchBudget {
  remaining: number;
}

export interface IgnoredPathFilter {
  dropIgnoredPaths: (changedPaths: string[]) => Promise<string[]>;
  forgetLateClassifications: () => void;
}

interface WorkspaceRootIgnores {
  failures: string[];
  ignore: string[];
  ignoredPathFilter: IgnoredPathFilter;
}

export function runGit(args: {
  cwd: string;
  gitArgs: string[];
  input?: string;
  priority: VcsProcessPriority;
}): Promise<string> {
  return runVcsProcess(
    "git",
    args.gitArgs,
    () =>
      new Promise<string>((resolve, reject) => {
        const child = execFile(
          "git",
          args.gitArgs,
          {
            cwd: args.cwd,
            encoding: "utf8",
            maxBuffer: REPOSITORY_STATUS_MAX_BUFFER_BYTES,
            timeout: REPOSITORY_STATUS_TIMEOUT_MS,
          },
          (error, stdout) => {
            if (error) {
              reject(error);
              return;
            }
            resolve(stdout);
          },
        );
        if (args.input !== undefined) {
          child.stdin?.end(args.input);
        }
      }),
    { priority: args.priority },
  );
}

function runGitIgnoredMatchingStatus(cwd: string): Promise<string> {
  return runGit({
    cwd,
    gitArgs: [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "-z",
      "--ignored=matching",
      "--untracked-files=normal",
      "--",
      ".",
    ],
    priority: "background",
  });
}

async function runGitCheckIgnore(
  cwd: string,
  relativePaths: string[],
): Promise<string[]> {
  let stdout: string;
  try {
    stdout = await runGit({
      cwd,
      gitArgs: ["--no-optional-locks", "check-ignore", "--stdin", "-z"],
      input: `${relativePaths.join("\0")}\0`,
      priority: "status",
    });
  } catch (error) {
    if (isExecExitCode(error, 1)) {
      return [];
    }
    throw error;
  }
  return stdout.split("\0").filter((record) => record.length > 0);
}

export function isExecExitCode(error: unknown, code: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function collectStatusDirectories(
  statusOutput: string,
  prefix: string,
): RepositoryStatusDirectories {
  const ignored = new Set<string>();
  const untracked = new Set<string>();
  const directoryPrefix = prefix.length === 0 ? "" : `${prefix}/`;
  for (const record of statusOutput.split("\0")) {
    if (!record.endsWith("/")) {
      continue;
    }
    const repositoryDirectory = record.slice(3).replace(/\/+$/u, "");
    if (
      directoryPrefix.length > 0 &&
      directoryPrefix.startsWith(`${repositoryDirectory}/`)
    ) {
      return { folderOutsideIndex: true, ignored: [], untracked: [] };
    }
    if (!repositoryDirectory.startsWith(directoryPrefix)) {
      continue;
    }
    const directory = repositoryDirectory.slice(directoryPrefix.length);
    if (record.startsWith("!! ")) {
      ignored.add(directory);
    } else if (record.startsWith("?? ")) {
      untracked.add(directory);
    }
  }
  return {
    folderOutsideIndex: false,
    ignored: Array.from(ignored).sort(),
    untracked: Array.from(untracked).sort(),
  };
}

function joinRelativePath(parent: string, child: string): string {
  return parent.length === 0 ? child : `${parent}/${child}`;
}

async function hasRepositoryLayout(directory: string): Promise<boolean> {
  const gitDir = await resolveGitDirectory(directory);
  if (!gitDir) return false;
  const commonDir = await resolveGitCommonDirectory(gitDir);
  try {
    const [head, objects, refs] = await Promise.all([
      fs.stat(path.join(gitDir, "HEAD")),
      fs.stat(path.join(commonDir, "objects")),
      fs.stat(path.join(commonDir, "refs")),
    ]);
    return head.isFile() && objects.isDirectory() && refs.isDirectory();
  } catch {
    return false;
  }
}

async function findRepositories(args: {
  budget: DirectorySearchBudget;
  rootPath: string;
  startDirectories: string[];
}): Promise<string[]> {
  const repositories: string[] = [];
  const queue = [...args.startDirectories];
  while (queue.length > 0 && args.budget.remaining > 0) {
    const relativeDirectory = queue.shift() ?? "";
    args.budget.remaining -= 1;
    const directory = path.join(args.rootPath, relativeDirectory);
    let entries;
    try {
      entries = await fs.readdir(directory, {
        withFileTypes: true,
      });
    } catch {
      continue;
    }
    const marker = entries.find((entry) => entry.name === ".git");
    const workspacePointer = relativeDirectory === "" && marker?.isFile();
    if (
      workspacePointer ||
      (marker && (await hasRepositoryLayout(directory)))
    ) {
      repositories.push(relativeDirectory);
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES.has(entry.name)
      ) {
        queue.push(joinRelativePath(relativeDirectory, entry.name));
      }
    }
  }
  return repositories;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const pending = items.entries();
  async function worker(): Promise<void> {
    for (const [index, item] of pending) {
      results[index] = await map(item);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results;
}

function isWithinRepository(
  repository: string,
  relativeDirectory: string,
): boolean {
  return (
    repository.length === 0 || relativeDirectory.startsWith(`${repository}/`)
  );
}

function findDeepestRepository(
  repositories: readonly string[],
  relativeDirectory: string,
): string | undefined {
  let deepest: string | undefined;
  for (const repository of repositories) {
    if (
      isWithinRepository(repository, relativeDirectory) &&
      (deepest === undefined || repository.length > deepest.length)
    ) {
      deepest = repository;
    }
  }
  return deepest;
}

function listAncestorDirectories(relativePath: string): string[] {
  const segments = relativePath.split("/");
  return segments
    .slice(0, -1)
    .map((_segment, index) => segments.slice(0, index + 1).join("/"));
}

function createIgnoredPathFilter(args: {
  cwd: string;
  repositories: readonly string[];
  rootPath: string;
  startIgnoredDirectories: ReadonlySet<string>;
}): IgnoredPathFilter {
  const classifications = new Map<string, Promise<void>>();
  const lateIgnoredDirectories = new Set<string>();
  let generation = 0;

  function isIgnoredDirectory(directory: string): boolean {
    return (
      args.startIgnoredDirectories.has(directory) ||
      lateIgnoredDirectories.has(directory)
    );
  }

  function classifyDirectories(
    repository: string,
    relativeDirectories: string[],
  ): Promise<void> {
    const classificationGeneration = generation;
    const classification = runGitCheckIgnore(
      path.join(args.cwd, repository),
      relativeDirectories.map((relativeDirectory) =>
        repository.length === 0
          ? relativeDirectory
          : relativeDirectory.slice(repository.length + 1),
      ),
    ).then(
      (ignored) => {
        if (classificationGeneration !== generation) {
          return;
        }
        for (const ignoredDirectory of ignored) {
          lateIgnoredDirectories.add(
            joinRelativePath(repository, ignoredDirectory),
          );
        }
      },
      () => {
        if (classificationGeneration !== generation) {
          return;
        }
        for (const relativeDirectory of relativeDirectories) {
          classifications.delete(relativeDirectory);
        }
      },
    );
    for (const relativeDirectory of relativeDirectories) {
      classifications.set(relativeDirectory, classification);
    }
    return classification;
  }

  function hasIgnoredAncestor(relativePath: string): boolean {
    return [...listAncestorDirectories(relativePath), relativePath].some(
      isIgnoredDirectory,
    );
  }

  async function dropIgnoredPaths(changedPaths: string[]): Promise<string[]> {
    const relativePaths = changedPaths.map((changedPath) =>
      path.relative(args.rootPath, changedPath).split(path.sep).join("/"),
    );
    const pending = new Set<Promise<void>>();
    const unclassifiedByRepository = new Map<string, Set<string>>();
    for (const relativePath of relativePaths) {
      for (const directory of listAncestorDirectories(relativePath)) {
        if (isIgnoredDirectory(directory)) {
          break;
        }
        const classification = classifications.get(directory);
        if (classification) {
          pending.add(classification);
          continue;
        }
        const repository = findDeepestRepository(args.repositories, directory);
        if (repository === undefined) {
          classifications.set(directory, Promise.resolve());
          continue;
        }
        const unclassified =
          unclassifiedByRepository.get(repository) ?? new Set<string>();
        unclassified.add(directory);
        unclassifiedByRepository.set(repository, unclassified);
      }
    }
    for (const [repository, directories] of unclassifiedByRepository) {
      pending.add(classifyDirectories(repository, Array.from(directories)));
    }
    await Promise.all(pending);
    return changedPaths.filter(
      (_changedPath, index) => !hasIgnoredAncestor(relativePaths[index] ?? ""),
    );
  }

  function forgetLateClassifications(): void {
    generation += 1;
    classifications.clear();
    lateIgnoredDirectories.clear();
  }

  return { dropIgnoredPaths, forgetLateClassifications };
}

function createWorkspaceRootBaseIgnores(dotGitInFolder: boolean): string[] {
  return dotGitInFolder
    ? [".git", ...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS]
    : [...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS];
}

export async function resolveWorkspaceRootIgnores(args: {
  cwd: string;
  gitWorkTreePrefix: string | null;
  rootPath: string;
}): Promise<WorkspaceRootIgnores> {
  const ignore = new Set(
    createWorkspaceRootBaseIgnores(
      await pathExists(path.join(args.cwd, ".git")),
    ),
  );
  const startIgnoredDirectories = new Set<string>();
  const statusRepositories: string[] = [];
  const failures: string[] = [];
  const budget: DirectorySearchBudget = {
    remaining: NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES,
  };
  let repositories =
    args.gitWorkTreePrefix !== null
      ? [""]
      : await findRepositories({
          budget,
          rootPath: args.cwd,
          startDirectories: [""],
        });
  while (repositories.length > 0) {
    const discovered = await mapWithConcurrency(
      repositories,
      REPOSITORY_STATUS_CONCURRENCY,
      async (repository) => {
        let directories: RepositoryStatusDirectories;
        try {
          directories = collectStatusDirectories(
            await runGitIgnoredMatchingStatus(path.join(args.cwd, repository)),
            repository.length === 0 ? (args.gitWorkTreePrefix ?? "") : "",
          );
        } catch (error) {
          failures.push(
            repository.length === 0
              ? toWatchErrorMessage(error)
              : `${repository}: ${toWatchErrorMessage(error)}`,
          );
          return [];
        }
        if (directories.folderOutsideIndex) {
          return findRepositories({
            budget,
            rootPath: args.cwd,
            startDirectories: [""],
          });
        }
        statusRepositories.push(repository);
        for (const ignoredDirectory of directories.ignored) {
          const relativeDirectory = joinRelativePath(
            repository,
            ignoredDirectory,
          );
          ignore.add(relativeDirectory);
          startIgnoredDirectories.add(relativeDirectory);
        }
        return findRepositories({
          budget,
          rootPath: args.cwd,
          startDirectories: directories.untracked.map((directory) =>
            joinRelativePath(repository, directory),
          ),
        });
      },
    );
    repositories = discovered.flat();
  }
  return {
    failures,
    ignore: Array.from(ignore),
    ignoredPathFilter: createIgnoredPathFilter({
      cwd: args.cwd,
      repositories: statusRepositories,
      rootPath: args.rootPath,
      startIgnoredDirectories,
    }),
  };
}
