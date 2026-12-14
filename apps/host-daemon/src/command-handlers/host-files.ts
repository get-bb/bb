import { realpath as resolveSymlinksPreservingDrive } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  DirectoryEntry,
  HostDaemonOnlineRpcResult,
  HostPathEntryKind,
} from "@bb/host-daemon-contract";
import {
  CommandDispatchError,
  type CommandDispatchOptions,
  type CommandOf,
} from "../command-dispatch-support.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { userExecutableProcessOptions } from "../user-executable-env.js";
import {
  finalizeListedFiles,
  finalizeListedPaths,
  listWorkspacePathCandidates,
  throwIfPathSearchCancelled,
  type ListedPath,
} from "./file-list.js";
import {
  readFileForTransport,
  readFileChunkForTransport,
  readFileFromGitRef,
  type ReadFileContentForTransportResult,
} from "./file-read.js";
import { listFilesystemRoots } from "./filesystem-roots.js";
import { resolveNonSymlinkDirectoryPath } from "./root-path.js";

const SAFE_GIT_REF_REGEX = /^[A-Za-z0-9_./~^@-]+$/;

interface HostDiskPathCommand {
  path: string;
  rootPath?: string;
}

function assertSafeGitRef(ref: string): void {
  if (
    ref.length === 0 ||
    ref.startsWith("-") ||
    ref.includes("..") ||
    !SAFE_GIT_REF_REGEX.test(ref)
  ) {
    throw new CommandDispatchError("invalid_ref", `Invalid git ref: ${ref}`);
  }
}

function assertAbsoluteHostDiskPathCommand(command: HostDiskPathCommand): void {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  const rootPath = command.rootPath;
  if (rootPath !== undefined && !path.isAbsolute(rootPath)) {
    throw new CommandDispatchError("invalid_path", "rootPath must be absolute");
  }
}

export async function listHostFiles(
  command: CommandOf<"host.list_files">,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.list_files">> {
  throwIfPathSearchCancelled(signal);
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  try {
    const realRootPath = await resolveNonSymlinkDirectoryPath({
      description: "Path",
      path: command.followRootSymlink
        ? await fs.realpath(command.path)
        : command.path,
    });

    return await finalizeListedFiles({
      filePaths: (
        await listWorkspacePathCandidates(
          {
            root: realRootPath,
            includeHidden: command.includeHidden,
            excludeNames: command.excludeNames,
            respectGitIgnore: command.respectGitIgnore,
            includeFiles: true,
            includeDirectories: false,
            limit: command.limit,
            ...(command.query ? { query: command.query } : {}),
          },
          signal,
        )
      ).map((entry) => entry.path),
      limit: command.limit,
      signal,
      ...(command.query ? { query: command.query } : {}),
    });
  } catch (error) {
    throwIfPathSearchCancelled(signal);
    if (isFsErrorWithCode(error, "ENOENT")) {
      return { files: [], truncated: false };
    }
    throw error;
  }
}

interface RootedListedPath extends ListedPath {
  rootPath: string;
}

async function listHostRootPathCandidates(
  command: CommandOf<"host.list_paths">,
  rootPath: string,
  signal: AbortSignal,
): Promise<RootedListedPath[]> {
  try {
    const realRootPath = await resolveNonSymlinkDirectoryPath({
      description: "Path",
      path: command.followRootSymlink ? await fs.realpath(rootPath) : rootPath,
    });
    const candidates = await listWorkspacePathCandidates(
      {
        root: realRootPath,
        includeFiles: command.includeFiles,
        includeDirectories: command.includeDirectories,
        includeHidden: command.includeHidden,
        excludeNames: command.excludeNames,
        respectGitIgnore: command.respectGitIgnore,
        limit: command.limit,
        ...(command.query ? { query: command.query } : {}),
      },
      signal,
    );
    return candidates.map((candidate) => ({ ...candidate, rootPath }));
  } catch (error) {
    throwIfPathSearchCancelled(signal);
    if (isFsErrorWithCode(error, "ENOENT")) return [];
    throw error;
  }
}

export async function listHostPaths(
  command: CommandOf<"host.list_paths">,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.list_paths">> {
  throwIfPathSearchCancelled(signal);
  if (!command.rootPaths.every((rootPath) => path.isAbsolute(rootPath))) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }
  const candidatesByRoot = await Promise.all(
    command.rootPaths.map((rootPath) =>
      listHostRootPathCandidates(command, rootPath, signal),
    ),
  );
  return finalizeListedPaths({
    paths: candidatesByRoot.flat(),
    limit: command.limit,
    includeFiles: command.includeFiles,
    includeDirectories: command.includeDirectories,
    signal,
    ...(command.query ? { query: command.query } : {}),
  });
}

const DIRECTORY_NAME_COLLATOR = new Intl.Collator(undefined, {
  sensitivity: "base",
});
const DIRECTORY_BROWSE_SKIP_NAMES = new Set(["node_modules"]);
const resolveBrowsedDirectory = promisify(resolveSymlinksPreservingDrive);

function compareDirectoryEntries(a: DirectoryEntry, b: DirectoryEntry): number {
  if (a.kind !== b.kind) {
    return a.kind === "directory" ? -1 : 1;
  }
  return DIRECTORY_NAME_COLLATOR.compare(a.name, b.name);
}

export async function browseHostDirectory(
  command: CommandOf<"host.browse_directory">,
): Promise<HostDaemonOnlineRpcResult<"host.browse_directory">> {
  const requestedPath = command.path ?? os.homedir();
  if (!path.isAbsolute(requestedPath)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  const stat = await fs.stat(requestedPath);
  if (!stat.isDirectory()) {
    throw new CommandDispatchError(
      "invalid_path",
      `Path "${requestedPath}" is not a directory`,
    );
  }
  const directory = await resolveBrowsedDirectory(requestedPath);

  const dirents = await fs.readdir(directory, { withFileTypes: true });
  const entries: DirectoryEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.name.startsWith(".")) continue;
    if (DIRECTORY_BROWSE_SKIP_NAMES.has(dirent.name)) continue;

    const fullPath = path.join(directory, dirent.name);
    let kind: HostPathEntryKind;
    if (dirent.isSymbolicLink()) {
      try {
        kind = (await fs.stat(fullPath)).isDirectory() ? "directory" : "file";
      } catch {
        continue;
      }
    } else if (dirent.isDirectory()) {
      kind = "directory";
    } else if (dirent.isFile()) {
      kind = "file";
    } else {
      continue;
    }

    entries.push({ kind, name: dirent.name, path: fullPath });
  }

  entries.sort(compareDirectoryEntries);

  const parent = path.dirname(directory);
  return {
    directory,
    parent: parent === directory ? null : parent,
    entries,
    roots: await listFilesystemRoots(),
  };
}

export async function checkHostPathsExist(
  command: CommandOf<"host.paths_exist">,
): Promise<HostDaemonOnlineRpcResult<"host.paths_exist">> {
  const entries = await Promise.all(
    command.paths.map(async (path) => [path, await pathExists(path)] as const),
  );
  return { existence: Object.fromEntries(entries) };
}

export function readHostFile(
  command: CommandOf<"host.read_file"> & { ifNoneMatch?: undefined },
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
): Promise<ReadFileContentForTransportResult>;
export function readHostFile(
  command: CommandOf<"host.read_file">,
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
): Promise<HostDaemonOnlineRpcResult<"host.read_file">>;
export async function readHostFile(
  command: CommandOf<"host.read_file">,
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
): Promise<HostDaemonOnlineRpcResult<"host.read_file">> {
  assertAbsoluteHostDiskPathCommand(command);

  if (command.ref !== undefined) {
    if (command.rootPath === undefined) {
      throw new CommandDispatchError(
        "invalid_path",
        "rootPath is required when ref is set",
      );
    }
    assertSafeGitRef(command.ref);
    return readFileFromGitRef({
      ...(command.ifNoneMatch !== undefined
        ? { ifNoneMatch: command.ifNoneMatch }
        : {}),
      rootPath: command.rootPath,
      resolvedPath: command.path,
      resultPath: command.path,
      ref: command.ref,
      ...userExecutableProcessOptions(
        options?.runtimeManager.getShellEnv() ?? {},
      ),
    });
  }

  return readFileForTransport({
    ...(command.ifNoneMatch !== undefined
      ? { ifNoneMatch: command.ifNoneMatch }
      : {}),
    followRootSymlink: command.followRootSymlink,
    resolvedPath: command.path,
    resultPath: command.path,
    ...(command.rootPath !== undefined ? { rootPath: command.rootPath } : {}),
  });
}

export async function readHostFileChunk(
  command: CommandOf<"host.read_file_chunk">,
): Promise<HostDaemonOnlineRpcResult<"host.read_file_chunk">> {
  assertAbsoluteHostDiskPathCommand(command);
  return readFileChunkForTransport({
    followRootSymlink: false,
    resolvedPath: command.path,
    resultPath: command.path,
    rootPath: command.rootPath,
    offset: command.offset,
    length: command.length,
    revision: command.revision,
    knownRevisions: command.knownRevisions,
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch (error) {
    if (
      isFsErrorWithCode(error, "ENOENT") ||
      isFsErrorWithCode(error, "ENOTDIR")
    ) {
      return false;
    }
    return true;
  }
}
