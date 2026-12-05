interface WorkspaceTagInput {
  branchName: string | null;
  id: string;
  machineName: string | null;
  name: string | null;
  path: string | null;
}

function lastPathSegment(path: string): string | null {
  const segments = path.split(/[\\/]+/u).filter((segment) => segment !== "");
  return segments.at(-1) ?? null;
}

export function formatWorkspaceTag(input: WorkspaceTagInput): string {
  const folder =
    (input.path === null ? null : lastPathSegment(input.path)) ??
    input.name ??
    input.id;
  const workspace =
    input.branchName === null ? folder : `${folder}/${input.branchName}`;
  return input.machineName === null
    ? workspace
    : `${input.machineName}:${workspace}`;
}
