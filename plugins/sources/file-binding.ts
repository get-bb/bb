import {
  getRelativeHostPath,
  normalizeHostPath,
  resolveHostPath,
} from "@bb/domain";
import type { SourceFileTarget } from "./contract.js";

export interface FileBindingContext {
  environment: { id: string; hostId: string; path: string | null } | null;
  primaryHostId: string | null;
}

export interface FileBinding {
  hostId: string;
  path: string;
  workspace: { environmentId: string; path: string } | null;
}

export function bindFile(
  written: string,
  hostId: string | null,
  context: FileBindingContext,
): FileBinding | null {
  const { environment } = context;
  const machine = hostId ?? environment?.hostId ?? context.primaryHostId;
  if (machine === null) return null;
  const root =
    environment !== null && environment.hostId === machine
      ? environment.path
      : null;
  const path =
    root === null
      ? normalizeHostPath(written)
      : resolveHostPath({ rootPath: root, path: written });
  if (path === null) return null;
  const relative =
    root === null || environment === null
      ? null
      : getRelativeHostPath({ rootPath: root, candidatePath: path });
  return {
    hostId: machine,
    path,
    workspace:
      relative === null || relative.length === 0 || environment === null
        ? null
        : { environmentId: environment.id, path: relative },
  };
}

export function fileTargetOf(binding: FileBinding): SourceFileTarget {
  return binding.workspace === null
    ? { kind: "host", hostId: binding.hostId, path: binding.path }
    : {
        kind: "workspace",
        environmentId: binding.workspace.environmentId,
        path: binding.workspace.path,
      };
}
