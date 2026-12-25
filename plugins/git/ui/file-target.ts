import { getRelativeHostPath, joinHostPath } from "@bb/domain";
import type { Client, Navigate } from "@get-bb/plugin";
import { locateGitDiffRepoPath, type GitDiffRepo } from "../contract.js";
import type { GitEnvironmentDetails } from "./queries.js";

type LiveFileTarget = Parameters<
  Client<typeof Navigate, "app">["openFilePreview"]
>[0]["target"];

type GitRepoLocation = Pick<GitDiffRepo, "label" | "rootPath">;

interface GitFileTargetArgs {
  environmentId: string;
  path: string;
  repos: readonly GitRepoLocation[];
  environment: GitEnvironmentDetails | null;
}

type GitFileLocation =
  | { kind: "workspace"; path: string }
  | { kind: "host"; hostId: string; path: string };

function locateGitFile({
  path,
  repos,
  environment,
}: Omit<GitFileTargetArgs, "environmentId">): GitFileLocation {
  const located = locateGitDiffRepoPath(repos, path);
  if (located === null || environment === null) {
    return { kind: "workspace", path };
  }
  const absolutePath = joinHostPath({
    rootPath: located.repo.rootPath,
    relativePath: located.relativePath,
  });
  if (absolutePath === null) return { kind: "workspace", path };
  const workspacePath = getRelativeHostPath({
    rootPath: environment.path,
    candidatePath: absolutePath,
  });
  if (workspacePath !== null && workspacePath.length > 0) {
    return { kind: "workspace", path: workspacePath };
  }
  return { kind: "host", hostId: environment.hostId, path: absolutePath };
}

export function resolveGitFilePathRoot(args: {
  path: string;
  repos: readonly GitRepoLocation[];
  workspacePath: string | null;
}): string | null {
  const located = locateGitDiffRepoPath(args.repos, args.path);
  if (located !== null && located.repo.label.length === 0) {
    return located.repo.rootPath;
  }
  return args.workspacePath;
}

export function resolveGitFileTarget(args: GitFileTargetArgs): LiveFileTarget {
  const location = locateGitFile(args);
  return location.kind === "workspace"
    ? {
        kind: "workspace",
        environmentId: args.environmentId,
        path: location.path,
      }
    : location;
}

export function resolveGitFileTargetAtRef(
  args: GitFileTargetArgs & { ref: string },
): LiveFileTarget | null {
  const location = locateGitFile(args);
  if (location.kind === "host") return null;
  return {
    kind: "workspace",
    environmentId: args.environmentId,
    path: location.path,
    ref: args.ref,
  };
}
