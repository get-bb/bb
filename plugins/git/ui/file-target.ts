import { getRelativeHostPath, joinHostPath } from "@bb/domain";
import type { ExperimentalLiveFileTarget } from "@get-bb/plugin-sdk/app";
import { locateGitDiffRepoPath, type GitDiffRepo } from "../contract.js";

type GitRepoLocation = Pick<GitDiffRepo, "label" | "rootPath">;

export function resolveGitFilePathRoot(args: {
  path: string;
  repos: readonly GitRepoLocation[];
  workspacePath: string | null;
}): string | null {
  if (args.repos.length > 0) {
    const located = locateGitDiffRepoPath(args.repos, args.path);
    if (located !== null && located.repo.label.length === 0) {
      return located.repo.rootPath;
    }
  }
  return args.workspacePath;
}

export function resolveGitFileTarget(args: {
  environmentId: string;
  path: string;
  repos: readonly GitRepoLocation[];
  workspacePath: string | null;
  hostId: string | null;
  experimental_ref?: string;
}): ExperimentalLiveFileTarget {
  const {
    environmentId,
    path,
    repos,
    workspacePath,
    hostId,
    experimental_ref,
  } = args;
  const refFields = experimental_ref === undefined ? {} : { experimental_ref };

  if (repos.length > 0) {
    const located = locateGitDiffRepoPath(repos, path);
    if (located !== null) {
      const absolutePath = joinHostPath({
        rootPath: located.repo.rootPath,
        relativePath: located.relativePath,
      });
      if (absolutePath !== null) {
        const relativeToWorkspace =
          workspacePath === null
            ? null
            : getRelativeHostPath({
                rootPath: workspacePath,
                candidatePath: absolutePath,
              });
        if (relativeToWorkspace !== null && relativeToWorkspace.length > 0) {
          return {
            kind: "workspace",
            environmentId,
            path: relativeToWorkspace,
            ...refFields,
          };
        }
        if (
          hostId !== null &&
          hostId.length > 0 &&
          experimental_ref === undefined
        ) {
          return {
            kind: "host",
            hostId,
            path: absolutePath,
          };
        }
      }
    }
  }

  return {
    kind: "workspace",
    environmentId,
    path,
    ...refFields,
  };
}
