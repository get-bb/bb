import {
  areHostPathsEqual,
  canonicalizeHostPath,
  getHostPathComparisonKey,
  isAbsoluteHostPath,
  isHostPathWithin,
} from "@bb/domain";

export const MAX_WORKSPACE_FOLDERS = 64;

interface WorkspaceFolderPathProblemArgs {
  existingPaths: readonly string[];
  mainPath: string;
  path: string;
}

interface WorkspaceFolderPathProblem {
  kind: "invalid" | "duplicate";
  message: string;
}

export function workspaceFolderPathProblem(
  args: WorkspaceFolderPathProblemArgs,
): WorkspaceFolderPathProblem | null {
  const invalid = (message: string): WorkspaceFolderPathProblem => ({
    kind: "invalid",
    message,
  });
  if (!isAbsoluteHostPath(args.path) || args.path.includes("\0")) {
    return invalid(`Folder ${args.path} must be an absolute path`);
  }
  if (areHostPathsEqual(args.path, args.mainPath)) {
    return invalid(`Folder ${args.path} is the main folder`);
  }
  if (isHostPathWithin({ rootPath: args.mainPath, candidatePath: args.path })) {
    return invalid(
      `Folder ${args.path} is inside the main folder ${args.mainPath}`,
    );
  }
  if (isHostPathWithin({ rootPath: args.path, candidatePath: args.mainPath })) {
    return invalid(
      `Folder ${args.path} contains the main folder ${args.mainPath}`,
    );
  }
  if (
    args.existingPaths.some((existing) =>
      areHostPathsEqual(existing, args.path),
    )
  ) {
    return {
      kind: "duplicate",
      message: `Folder ${args.path} is already listed`,
    };
  }
  return null;
}

export interface EnvironmentAdditionalPath {
  path: string;
  replaces: string | null;
}

export function validateEnvironmentAdditionalPaths(args: {
  mainPath: string;
  entries: readonly EnvironmentAdditionalPath[];
}): EnvironmentAdditionalPath[] {
  const accepted: EnvironmentAdditionalPath[] = [];
  for (const entry of args.entries) {
    const path = canonicalizeHostPath(entry.path);
    const problem = workspaceFolderPathProblem({
      existingPaths: accepted.map((existing) => existing.path),
      mainPath: args.mainPath,
      path,
    });
    if (problem !== null) {
      throw new Error(problem.message);
    }
    const replaces =
      entry.replaces === null ? null : canonicalizeHostPath(entry.replaces);
    if (
      replaces !== null &&
      (!isAbsoluteHostPath(replaces) || replaces.includes("\0"))
    ) {
      throw new Error(
        `Folder ${path} replaces ${replaces}, which must be an absolute path`,
      );
    }
    accepted.push({ path, replaces });
  }
  return accepted;
}

export function validateSetupFolderPaths(args: {
  mainPath: string;
  paths: readonly string[];
}): string[] {
  const accepted: string[] = [];
  for (const raw of args.paths) {
    const path = canonicalizeHostPath(raw);
    const problem = workspaceFolderPathProblem({
      existingPaths: accepted,
      mainPath: args.mainPath,
      path,
    });
    if (problem !== null) {
      throw new Error(problem.message);
    }
    accepted.push(path);
  }
  return accepted;
}

export function mergeWorkspaceFolderPaths(args: {
  mainPath: string;
  projectFolderPaths: readonly string[];
  additionalPaths: readonly EnvironmentAdditionalPath[];
}): string[] {
  const replaced = new Set<string>();
  for (const { replaces } of args.additionalPaths) {
    if (replaces === null) continue;
    const key = getHostPathComparisonKey(replaces);
    if (key !== null) replaced.add(key);
  }

  const seen = new Set([getHostPathComparisonKey(args.mainPath)]);
  const merged: string[] = [];
  const add = (path: string, projectFolder: boolean) => {
    const key = getHostPathComparisonKey(path);
    if (key !== null) {
      if (seen.has(key) || (projectFolder && replaced.has(key))) return;
      seen.add(key);
    }
    merged.push(path);
  };
  for (const path of args.projectFolderPaths) add(path, true);
  for (const { path } of args.additionalPaths) add(path, false);
  return merged;
}
