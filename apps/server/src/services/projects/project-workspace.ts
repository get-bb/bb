import {
  getProjectSourceByHost,
  getProjectSourceOnPersistentHost,
} from "@bb/db";
import type { AdditionalSkillRoot } from "@bb/host-daemon-contract";
import type { ProjectWorkspaceRoutingQuery } from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { listEnvironmentExtraFolderPaths } from "../environments/environment-workspace-folders.js";
import { resolvePluginWorkspaceSources } from "../plugins/plugin-agent-contributions.js";
import {
  assertUsableHostId,
  requirePrimaryHostId,
  resolvePrimaryHostId,
} from "../hosts/primary-host.js";
import {
  requireEnvironment,
  requireReadyEnvironment,
} from "../lib/entity-lookup.js";

interface ProjectWorkspaceTarget {
  hostId: string;
  path: string;
}

interface ResolveProjectWorkspaceArgs extends ProjectWorkspaceRoutingQuery {
  projectId: string;
}

function requireProjectEnvironment(
  deps: Pick<AppDeps, "db">,
  args: { environmentId: string; projectId: string; ready: boolean },
) {
  const environment = args.ready
    ? requireReadyEnvironment(deps.db, args.environmentId)
    : requireEnvironment(deps.db, args.environmentId);
  if (environment.projectId !== args.projectId) {
    throw new ApiError(404, "environment_not_found", "Environment not found");
  }
  return environment;
}

function resolveProjectSourceOnHost(
  deps: Pick<AppDeps, "db">,
  args: { hostId: string; projectId: string },
): ProjectWorkspaceTarget | null {
  const source = getProjectSourceByHost(deps.db, args.projectId, args.hostId);
  if (!source || source.type !== "local_path") {
    return null;
  }
  return { hostId: source.hostId, path: source.path };
}

export function projectCheckoutPathOnHost(
  deps: Pick<AppDeps, "db">,
  projectId: string,
  hostId: string,
): string | undefined {
  return resolveProjectSourceOnHost(deps, { hostId, projectId })?.path;
}

export function findProjectDefaultSourceHostId(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  projectId: string,
): string | null {
  const primaryHostId = resolvePrimaryHostId(deps);
  if (
    primaryHostId !== null &&
    projectCheckoutPathOnHost(deps, projectId, primaryHostId) !== undefined
  ) {
    return null;
  }
  return getProjectSourceOnPersistentHost(deps.db, projectId)?.hostId ?? null;
}

export function resolveProjectWorkspaceTarget(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveProjectWorkspaceArgs,
): ProjectWorkspaceTarget {
  if (args.environmentId !== undefined) {
    const environment = requireProjectEnvironment(deps, {
      environmentId: args.environmentId,
      projectId: args.projectId,
      ready: true,
    });
    assertUsableHostId(deps, { hostId: environment.hostId });
    if (environment.path === null) {
      throw new ApiError(
        409,
        "environment_not_ready",
        "Environment folder is not ready",
      );
    }
    return { hostId: environment.hostId, path: environment.path };
  }

  const hostId = args.hostId ?? requirePrimaryHostId(deps);
  assertUsableHostId(deps, { hostId });
  const source = resolveProjectSourceOnHost(deps, {
    hostId,
    projectId: args.projectId,
  });
  if (source) {
    return source;
  }
  throw new ApiError(
    args.hostId !== undefined ? 404 : 409,
    "invalid_request",
    args.hostId !== undefined
      ? "Project has no local-path source for host"
      : "Project has no local-path source for the primary host",
  );
}

export interface ProjectSkillWorkspace {
  hostId: string | null;
  cwd: string | null;
  additionalSkillRoots: AdditionalSkillRoot[];
}

export async function resolveProjectCommandWorkspace(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveProjectWorkspaceArgs,
): Promise<ProjectSkillWorkspace & { hostId: string }> {
  const { projectId } = args;
  const environment =
    args.environmentId === undefined
      ? null
      : requireProjectEnvironment(deps, {
          environmentId: args.environmentId,
          projectId,
          ready: false,
        });
  const hostId =
    environment?.hostId ?? args.hostId ?? requirePrimaryHostId(deps);
  assertUsableHostId(deps, { hostId });
  const ready = environment?.status === "ready" && environment.path !== null;
  const cwd = ready
    ? environment.path
    : (projectCheckoutPathOnHost(deps, projectId, hostId) ?? null);
  if (cwd === null) return { hostId, cwd, additionalSkillRoots: [] };
  const { skillRoots } = await resolvePluginWorkspaceSources({
    projectId,
    hostId,
    workspacePath: cwd,
    environmentId: ready ? environment.id : null,
    additionalWorkspaceFolders: listEnvironmentExtraFolderPaths(deps.db, {
      additionalPaths: ready ? environment.additionalPaths : [],
      hostId,
      mainPath: cwd,
      projectId,
    }),
    session: null,
  });
  return { hostId, cwd, additionalSkillRoots: skillRoots };
}

export async function resolveProjectSkillWorkspace(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveProjectWorkspaceArgs,
): Promise<ProjectSkillWorkspace> {
  if (
    args.environmentId === undefined &&
    args.hostId === undefined &&
    resolvePrimaryHostId(deps) === null
  ) {
    return { hostId: null, cwd: null, additionalSkillRoots: [] };
  }
  return resolveProjectCommandWorkspace(deps, args);
}
