import fs from "node:fs/promises";
import path from "node:path";
import { isPathWithinDirectory } from "@bb/process-utils";
import { isExecExitCode, runGit } from "./workspace-root-ignores.js";
import type {
  ParcelWatcherEventBatch,
  ParcelWatcherSubscribeOptions,
} from "./parcel-watcher-backend.js";
import type { WorkspaceStatusChangeEvent } from "./watch-status-types.js";

export interface WatchSubscriptionSpec {
  includeSharedGitRefs?: boolean;
  kind: "common-dir" | "git-dir" | "workspace-root";
  options?: ParcelWatcherSubscribeOptions;
  rootPath: string;
}

interface GitMetadataLayout {
  commonDirPath: string;
  gitDirPath: string;
}

export interface GitWorkTree {
  prefix: string;
  workTreePath: string;
}

export async function canonicalizePath(inputPath: string): Promise<string> {
  try {
    return await fs.realpath(inputPath);
  } catch {
    return inputPath;
  }
}

function trimOutput(value: string): string {
  return value.trim().replace(/\n+$/u, "");
}

async function resolveGitDirectory(cwd: string): Promise<string | undefined> {
  const dotGitPath = path.join(cwd, ".git");
  try {
    const dotGitStat = await fs.lstat(dotGitPath);
    if (dotGitStat.isDirectory()) {
      return await canonicalizePath(dotGitPath);
    }
    if (!dotGitStat.isFile()) {
      return undefined;
    }
    const dotGitContents = await fs.readFile(dotGitPath, "utf8");
    const firstLine = dotGitContents.split("\n")[0]?.trim() ?? "";
    if (!firstLine.startsWith("gitdir:")) {
      return undefined;
    }
    const relativeGitDir = firstLine.slice("gitdir:".length).trim();
    if (relativeGitDir.length === 0) {
      return undefined;
    }
    return await canonicalizePath(path.resolve(cwd, relativeGitDir));
  } catch {
    return undefined;
  }
}

async function resolveGitCommonDirectory(gitDirPath: string): Promise<string> {
  try {
    const relativeCommonDirPath = trimOutput(
      await fs.readFile(path.join(gitDirPath, "commondir"), "utf8"),
    );
    if (relativeCommonDirPath.length === 0) {
      return gitDirPath;
    }
    return await canonicalizePath(
      path.resolve(gitDirPath, relativeCommonDirPath),
    );
  } catch {
    return gitDirPath;
  }
}

export async function findGitWorkTree(
  cwd: string,
): Promise<GitWorkTree | null> {
  let output: string;
  try {
    output = await runGit({
      cwd: await canonicalizePath(cwd),
      gitArgs: ["rev-parse", "--show-toplevel", "--show-prefix"],
      priority: "background",
    });
  } catch (error) {
    if (isExecExitCode(error, 128)) {
      return null;
    }
    throw error;
  }
  const [topLevel = "", prefix = ""] = output.split("\n");
  if (topLevel.length === 0) {
    return null;
  }
  return {
    prefix: prefix.replace(/\/+$/u, ""),
    workTreePath: await canonicalizePath(topLevel),
  };
}

async function resolveGitMetadataLayout(
  cwd: string,
): Promise<GitMetadataLayout | null> {
  const workTree = await findGitWorkTree(cwd);
  if (!workTree) {
    return null;
  }
  const gitDirPath = await resolveGitDirectory(workTree.workTreePath);
  if (!gitDirPath) {
    return null;
  }
  return {
    commonDirPath: await resolveGitCommonDirectory(gitDirPath),
    gitDirPath,
  };
}

function createCommonDirWatchOptions(): ParcelWatcherSubscribeOptions {
  return {
    ignore: ["hooks", "logs", "modules", "objects", "worktrees"],
  };
}

export function resolveEventPath(rootPath: string, eventPath: string): string {
  return path.isAbsolute(eventPath)
    ? path.normalize(eventPath)
    : path.resolve(rootPath, eventPath);
}

function normalizeRelativePath(
  rootPath: string,
  candidatePath: string,
): string {
  return path.relative(rootPath, candidatePath).split(path.sep).join("/");
}

function isSharedGitRefPath(relativePath: string): boolean {
  if (relativePath.length === 0 || relativePath.endsWith(".lock")) {
    return false;
  }
  if (relativePath === "packed-refs") {
    return true;
  }
  return (
    relativePath.startsWith("refs/heads/") ||
    relativePath.startsWith("refs/remotes/")
  );
}

function classifyGitDirPath(
  relativePath: string,
): WorkspaceStatusChangeEvent["changeKinds"][number] | null {
  if (
    relativePath.length === 0 ||
    relativePath === "commondir" ||
    relativePath === "gitdir" ||
    relativePath.endsWith(".lock")
  ) {
    return null;
  }
  return "workspace-git-changed";
}

function classifyCommonDirPath(
  relativePath: string,
): WorkspaceStatusChangeEvent["changeKinds"][number] | null {
  return isSharedGitRefPath(relativePath) ? "shared-git-refs-changed" : null;
}

function isIgnoreRulesPath(
  kind: WatchSubscriptionSpec["kind"],
  relativePath: string,
): boolean {
  if (kind === "workspace-root") {
    return path.posix.basename(relativePath) === ".gitignore";
  }
  if (relativePath === "info/exclude") {
    return true;
  }
  return kind === "git-dir" && relativePath === "index";
}

export function changesIgnoreRules(args: {
  events: ParcelWatcherEventBatch;
  spec: WatchSubscriptionSpec;
}): boolean {
  return args.events.some((event) => {
    const candidatePath = resolveEventPath(args.spec.rootPath, event.path);
    return (
      isPathWithinDirectory(args.spec.rootPath, candidatePath) &&
      isIgnoreRulesPath(
        args.spec.kind,
        normalizeRelativePath(args.spec.rootPath, candidatePath),
      )
    );
  });
}

export function collectWorkspaceStatusChanges(args: {
  events: ParcelWatcherEventBatch;
  spec: WatchSubscriptionSpec;
}): WorkspaceStatusChangeEvent | null {
  const changedPaths = new Set<string>();
  const changeKinds = new Set<
    WorkspaceStatusChangeEvent["changeKinds"][number]
  >();

  for (const event of args.events) {
    const candidatePath = resolveEventPath(args.spec.rootPath, event.path);
    if (!isPathWithinDirectory(args.spec.rootPath, candidatePath)) {
      continue;
    }

    const relativePath = normalizeRelativePath(
      args.spec.rootPath,
      candidatePath,
    );
    const eventChangeKinds: WorkspaceStatusChangeEvent["changeKinds"][number][] =
      [];
    if (args.spec.kind === "workspace-root") {
      eventChangeKinds.push("workspace-content-changed");
    } else if (args.spec.kind === "git-dir") {
      const gitDirChangeKind = classifyGitDirPath(relativePath);
      if (gitDirChangeKind) {
        eventChangeKinds.push(gitDirChangeKind);
      }
      if (
        args.spec.includeSharedGitRefs === true &&
        isSharedGitRefPath(relativePath)
      ) {
        eventChangeKinds.push("shared-git-refs-changed");
      }
    } else {
      const commonDirChangeKind = classifyCommonDirPath(relativePath);
      if (commonDirChangeKind) {
        eventChangeKinds.push(commonDirChangeKind);
      }
    }
    if (eventChangeKinds.length === 0) {
      continue;
    }
    changedPaths.add(candidatePath);
    for (const changeKind of eventChangeKinds) {
      changeKinds.add(changeKind);
    }
  }

  if (changedPaths.size === 0 || changeKinds.size === 0) {
    return null;
  }

  return {
    changedPaths: Array.from(changedPaths).sort(),
    changeKinds: Array.from(changeKinds),
  };
}

export async function resolveMetadataWatchSpecs(
  cwd: string,
): Promise<WatchSubscriptionSpec[] | null> {
  const layout = await resolveGitMetadataLayout(cwd);
  if (!layout) {
    return null;
  }
  const commonDirSpec: WatchSubscriptionSpec = {
    includeSharedGitRefs: true,
    kind: layout.gitDirPath === layout.commonDirPath ? "git-dir" : "common-dir",
    options: createCommonDirWatchOptions(),
    rootPath: layout.commonDirPath,
  };
  if (layout.gitDirPath === layout.commonDirPath) {
    return [commonDirSpec];
  }
  return [
    {
      kind: "git-dir",
      rootPath: layout.gitDirPath,
    },
    commonDirSpec,
  ];
}
