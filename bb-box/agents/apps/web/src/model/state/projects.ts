import {
  isExplicitRelativePath,
  normalizeProjectPathForComparison,
  normalizeProjectPathForDispatch,
} from "@bb-box/agents-shared/path";

export { normalizeProjectPathForComparison, normalizeProjectPathForDispatch };

export { isExplicitRelativePath as isExplicitRelativeProjectPath };

export function findProjectByPath<
  T extends { workspaceRoot?: string; cwd?: string },
>(projects: ReadonlyArray<T>, candidatePath: string): T | undefined {
  const normalizedCandidate = normalizeProjectPathForComparison(candidatePath);
  if (normalizedCandidate.length === 0) {
    return undefined;
  }
  return projects.find((project) => {
    const cwd = project.workspaceRoot ?? project.cwd;
    return cwd
      ? normalizeProjectPathForComparison(cwd) === normalizedCandidate
      : false;
  });
}

export function isScratchProject(
  project: { readonly workspaceRoot: string },
  scratchWorkspaceRoot: string | null | undefined,
): boolean {
  return (
    scratchWorkspaceRoot != null &&
    findProjectByPath([project], scratchWorkspaceRoot) !== undefined
  );
}

export * from "./projectEntities.ts";
