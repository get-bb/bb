import type { PromptHistoryEntry } from "@bb/domain";
import {
  operationComplete,
  operationInProgress,
} from "../services/lib/operation-response.js";
import { searchWorkspaceFolderPaths } from "../services/projects/workspace-path-search.js";
import { listEnvironmentExtraFolderPaths } from "../services/environments/environment-workspace-folders.js";
import {
  projectMachineEnvironmentView,
  replaceMachineEnvironment,
} from "../services/machines/environment-settings.js";
import {
  setMachineEnvironmentVariable,
  deleteMachineEnvironmentVariable,
} from "../services/machines/environment-storage.js";
import { isMachineRequest } from "../request-access.js";
import {
  getCaller,
  requireRole,
  requireSourceRole,
  viewDeps,
} from "../services/access/access-check.js";
import { runForCaller } from "../services/plugins/plugin-actor.js";
import {
  countProjectSources,
  findOrCreateProjectByLocalPathSource,
  getPersonalProject,
  getProjectExecutionDefaults,
  getPublicProjectByLocalPathSource,
  deleteProjectSource,
  deleteProjectSourceFolder,
  getProjectSourceByHost,
  getProjectSourceForProject,
  listProjectExecutionDefaultsByProjectIds,
  listPublicProjects,
  listPinnedSidebarThreads,
  getSidebarAttentionSummary,
  listSidebarAttentionThreadIds,
  type ThreadWithPendingInteractionState,
  listProjectSourceFolders,
  listProjectSourcesByProjectIds,
  listThreadSections,
  listThreadsWithPendingInteractionStateForProjects,
  reorderProject,
  updateProject,
  updateProjectSource,
  setProjectGitRemoteUrlIfMissing,
  type ReorderProjectResult,
  getEnvironment,
} from "@bb/db";
import {
  projectListIncludeOptionSchema,
  publicApiRoutes,
  typedRoutes,
  type ProjectListIncludeOption,
  type ProjectBranchesQuery,
  type ProjectListQuery,
  type ProjectResponse,
  type SidebarBootstrapQuery,
  type ProjectWithThreadsResponse,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import { ApiError } from "../errors.js";
import { readMultipartFormData } from "./multipart-form-data.js";
import {
  copyProjectAttachments,
  createAttachmentContentResponse,
  storeAttachment,
} from "../services/projects/attachments.js";
import {
  requireNonDestroyedHostWithStatus,
  requireProject,
  requirePublicProject,
  requirePublicStandardProject,
  requirePublicThread,
} from "../services/lib/entity-lookup.js";
import { resolveNewThreadExecution } from "../services/threads/project-execution-defaults.js";
import { isWindowsHostPath, PROMPT_HISTORY_ENTRY_LIMIT } from "@bb/domain";
import { toThreadListEntryResponses } from "../services/threads/thread-runtime-display.js";
import { readSidebarThreadPage } from "../services/threads/sidebar-thread-page.js";
import { callHostRetryableOnlineRpc } from "../services/hosts/online-rpc.js";
import {
  cloneProjectSourceOnHost,
  registerProjectSourceOnHost,
  projectSourceHostConflict,
} from "../services/projects/project-source-setup.js";
import {
  addProjectSourceFolder,
  updateProjectSourceFolder,
} from "../services/projects/project-source-folders.js";
import {
  deleteProjectSkill,
  listProjectSkillFiles,
  listProjectSkills,
  readProjectSkill,
  writeProjectSkill,
} from "../services/skills/skill-listing.js";
import { parseBoundedPositiveOptionalInteger } from "../services/lib/validation.js";
import {
  buildCommandListResponse,
  providerHasCommandSurface,
} from "../services/threads/provider-command-typeahead.js";
import {
  beginProjectDeletion,
  requestProjectDeletionAdvance,
} from "../services/projects/project-deletion.js";
import { parsePathKindInclusion } from "./path-list-inclusion.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
} from "./path-list-policy.js";
import {
  normalizeBranchQuery,
  parseBranchListLimit,
} from "./branch-list-query.js";
import { parseFileListLimit } from "./file-list-query.js";
import { resolveSkillCatalog } from "../services/skills/skill-catalog.js";
import {
  readWorkspaceAgentContext,
  type WorkspaceAgentContext,
} from "../services/threads/workspace-agent-context.js";
import { resolveSharedSkills } from "../services/skills/shared-skills.js";
import {
  providerHasNativeRootSurface,
  listProviderNativeCommands,
} from "../services/providers/native-roots.js";
import { assertUsableHostId } from "../services/hosts/primary-host.js";
import { listProviderLiveCommands } from "../services/providers/provider-live-commands.js";
import {
  resolveProjectCommandWorkspace,
  resolveProjectSkillWorkspace,
  resolveProjectWorkspaceTarget,
} from "../services/projects/project-workspace.js";

type ProjectResponseProjectFields = Omit<ProjectResponse, "sources">;

function toProjectResponseProjectFields(
  project: ProjectResponseProjectFields,
): ProjectResponseProjectFields {
  return {
    id: project.id,
    kind: project.kind,
    name: project.name,
    gitRemoteUrl: project.gitRemoteUrl,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function buildProjectResponsesFromRows(
  deps: AppDeps,
  projects: ProjectResponseProjectFields[],
): ProjectResponse[] {
  if (projects.length === 0) {
    return [];
  }
  const sourcesByProjectId = new Map<string, ProjectResponse["sources"]>();
  for (const source of listProjectSourcesByProjectIds(
    deps.db,
    projects.map((project) => project.id),
  )) {
    const projectSources = sourcesByProjectId.get(source.projectId);
    if (projectSources) {
      projectSources.push(source);
      continue;
    }
    sourcesByProjectId.set(source.projectId, [source]);
  }

  return projects.map((project) => ({
    ...toProjectResponseProjectFields(project),
    sources: sourcesByProjectId.get(project.id) ?? [],
  }));
}

function buildProjectResponses(
  deps: AppDeps,
  projectId?: string,
): ProjectResponse[] {
  const projects = projectId
    ? [requirePublicStandardProject(deps.db, projectId)]
    : listPublicProjects(deps.db);
  return buildProjectResponsesFromRows(deps, projects);
}

interface ProjectListOptions {
  includePersonal: boolean;
}

function listDiscoverableProjects(
  deps: AppDeps,
  options: ProjectListOptions,
): ProjectResponseProjectFields[] {
  const projects = listPublicProjects(deps.db);
  if (!options.includePersonal) {
    return projects;
  }
  const personalProject = getPersonalProject(deps.db);
  if (!personalProject) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project is not initialized",
    );
  }
  return [personalProject, ...projects];
}

function toProjectOrderResponse(
  deps: AppDeps,
  result: ReorderProjectResult,
): ProjectResponse[] {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return buildProjectResponsesFromRows(deps, result.projects);
    case "not_found":
      throw new ApiError(404, "project_not_found", "Project not found");
    case "stale_neighbor":
      throw new ApiError(409, "invalid_request", "Project order changed");
    case "invalid_neighbor_order":
      throw new ApiError(409, "invalid_request", "Project order is invalid");
  }
}

function parseProjectListIncludes(
  query: ProjectListQuery,
): Set<ProjectListIncludeOption> {
  const includes = new Set<ProjectListIncludeOption>();
  if (!query.include) {
    return includes;
  }
  for (const value of query.include.split(",")) {
    includes.add(projectListIncludeOptionSchema.parse(value));
  }
  return includes;
}

function buildProjectsWithThreadsResponse(
  deps: AppDeps,
  options: ProjectListOptions,
): ProjectWithThreadsResponse[] {
  return buildProjectsWithThreadsResponseFromRows(
    deps,
    listDiscoverableProjects(deps, options),
  );
}

function buildProjectsWithThreadsResponseFromRows(
  deps: AppDeps,
  projectRows: ProjectResponseProjectFields[],
  pageThreads?: ThreadWithPendingInteractionState[],
): ProjectWithThreadsResponse[] {
  const projects = buildProjectResponsesFromRows(deps, projectRows);
  const projectIds = projects.map((project) => project.id);
  const threadRows =
    pageThreads ??
    listThreadsWithPendingInteractionStateForProjects(deps.db, {
      archived: false,
      projectIds,
    });
  const threadResponses = toThreadListEntryResponses(deps, {
    threads: threadRows,
  });
  const threadsByProjectId = new Map<
    string,
    ProjectWithThreadsResponse["threads"]
  >();
  for (const thread of threadResponses) {
    const projectThreads = threadsByProjectId.get(thread.projectId);
    if (projectThreads) {
      projectThreads.push(thread);
      continue;
    }
    threadsByProjectId.set(thread.projectId, [thread]);
  }
  const defaultsByProjectId = listProjectExecutionDefaultsByProjectIds(
    deps.db,
    { projectIds },
  );

  return projects.map((project) => ({
    ...project,
    threads: threadsByProjectId.get(project.id) ?? [],
    defaultExecutionOptions: defaultsByProjectId.get(project.id) ?? null,
  }));
}

function buildSidebarBootstrapResponse(
  deps: AppDeps,
  query: SidebarBootstrapQuery,
) {
  const personalProject = getPersonalProject(deps.db);
  if (!personalProject) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project is not initialized",
    );
  }
  const publicProjects = listPublicProjects(deps.db);
  if (query.view === "compact") {
    const { rows, nextCursor } = readSidebarThreadPage(deps, {
      limit: query.limit,
    });
    const [personal, ...projects] = buildProjectsWithThreadsResponseFromRows(
      deps,
      [personalProject, ...publicProjects],
      [...listPinnedSidebarThreads(deps.db), ...rows],
    );
    if (!personal) throw new Error("Personal project response was not built");
    const attention =
      query.attention === "ids"
        ? listSidebarAttentionThreadIds(deps.db)
        : undefined;
    const summary =
      attention === undefined ? getSidebarAttentionSummary(deps.db) : undefined;
    return {
      sections: listThreadSections(deps.db),
      projects,
      personalProject: personal,
      page: {
        nextCursor,
        hasUnread:
          attention === undefined
            ? summary?.hasUnread === 1
            : attention.unreadThreadIds.length > 0,
        pendingCount:
          attention?.pendingThreadIds.length ?? summary?.pendingCount ?? 0,
        ...(attention === undefined ? {} : { attention }),
      },
    };
  }
  const personalProjectResponse = buildProjectsWithThreadsResponseFromRows(
    deps,
    [personalProject],
  )[0];
  if (!personalProjectResponse) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project response was not built",
    );
  }
  return {
    sections: listThreadSections(deps.db),
    projects: buildProjectsWithThreadsResponseFromRows(deps, publicProjects),
    personalProject: personalProjectResponse,
  };
}

interface RequireProjectSourceArgs {
  projectId: string;
  sourceId: string;
}

function requireProjectSource(
  deps: Pick<AppDeps, "db">,
  args: RequireProjectSourceArgs,
) {
  const source = getProjectSourceForProject(deps.db, args);
  if (!source) {
    throw new ApiError(404, "invalid_request", "Project source not found");
  }
  return source;
}

function assertPathMatchesHostPlatform(
  deps: Pick<AppDeps, "hub">,
  args: { hostId: string; path: string },
): void {
  const platform = deps.hub.getDaemonPlatformForHost(args.hostId);
  if (platform === null || platform === "unknown") {
    return;
  }
  const isWindowsPath = isWindowsHostPath(args.path);
  if (platform === "win32" && !isWindowsPath) {
    throw new ApiError(
      400,
      "invalid_request",
      "This machine uses Windows paths. Use an absolute path like C:\\Users\\me\\repo.",
    );
  }
  if (platform !== "win32" && isWindowsPath) {
    throw new ApiError(
      400,
      "invalid_request",
      "This machine uses POSIX paths. Use an absolute path like /home/me/repo.",
    );
  }
}

async function inspectProjectGitRemoteBestEffort(
  deps: AppDeps,
  args: { hostId: string; path: string },
): Promise<string | null> {
  try {
    const inspection = await callHostRetryableOnlineRpc(deps, {
      hostId: args.hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "project.inspect", path: args.path },
    });
    return inspection.gitRemoteUrl;
  } catch (error) {
    deps.logger.warn(
      { err: error, hostId: args.hostId, path: args.path },
      "Unable to inspect project source; continuing without a Git remote anchor",
    );
    return null;
  }
}

export function registerProjectRoutes(app: Hono, deps: AppDeps): void {
  const { get, post, put, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.projects;
  del(routes.deleteMachineEnvironmentVariable, async (context, payload) => {
    if (isMachineRequest(context))
      throw new ApiError(
        403,
        "forbidden",
        "Machine credentials cannot change project environment settings",
      );
    const project = requirePublicProject(deps.db, context.req.param("id"));
    await deleteMachineEnvironmentVariable(deps.db, payload.name, project.id);
    deps.hub.notifySystem(["config-changed"]);
    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  post(routes.setMachineEnvironmentVariable, async (context, payload) => {
    if (isMachineRequest(context))
      throw new ApiError(
        403,
        "forbidden",
        "Machine credentials cannot change project environment settings",
      );
    const project = requirePublicProject(deps.db, context.req.param("id"));
    await setMachineEnvironmentVariable(
      deps.db,
      deps.config.dataDir,
      payload,
      project.id,
    );
    deps.hub.notifySystem(["config-changed"]);
    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  put(routes.replaceMachineEnvironment, async (context, payload) => {
    if (isMachineRequest(context))
      throw new ApiError(
        403,
        "forbidden",
        "Machine credentials cannot change project environment settings",
      );
    const project = requirePublicProject(deps.db, context.req.param("id"));
    await replaceMachineEnvironment(
      deps.db,
      deps.config.dataDir,
      payload,
      project.id,
    );
    deps.hub.notifySystem(["config-changed"]);
    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  get(routes.machineEnvironment, async (context) => {
    const project = requirePublicProject(deps.db, context.req.param("id"));
    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  get(routes.list, (context, query) => {
    const includes = parseProjectListIncludes(query);
    const options: ProjectListOptions = {
      includePersonal: query.includePersonal === "true",
    };
    const view = viewDeps(context, deps);
    if (includes.has("threads")) {
      return context.json(buildProjectsWithThreadsResponse(view, options));
    }
    return context.json(
      buildProjectResponsesFromRows(
        view,
        listDiscoverableProjects(view, options),
      ),
    );
  });

  get(routes.sidebarBootstrap, (context, query) =>
    context.json(buildSidebarBootstrapResponse(viewDeps(context, deps), query)),
  );

  post(routes.create, async (context, payload) => {
    const { source } = payload;
    if (source.type === "local_path") {
      requireNonDestroyedHostWithStatus(deps, source.hostId);
      assertUsableHostId(deps, { hostId: source.hostId });
      assertPathMatchesHostPlatform(deps, source);
    }
    const existingProject = getPublicProjectByLocalPathSource(deps.db, source);
    if (existingProject) {
      return context.json(
        buildProjectResponses(deps, existingProject.id)[0],
        201,
      );
    }
    const gitRemoteUrl = await inspectProjectGitRemoteBestEffort(deps, source);
    const { project } = findOrCreateProjectByLocalPathSource(
      deps.db,
      deps.hub,
      {
        name: payload.name,
        source,
      },
    );
    if (gitRemoteUrl !== null) {
      setProjectGitRemoteUrlIfMissing(
        deps.db,
        deps.hub,
        project.id,
        gitRemoteUrl,
      );
    }
    return context.json(buildProjectResponses(deps, project.id)[0], 201);
  });

  get(routes.get, (context) =>
    context.json(
      buildProjectResponsesFromRows(viewDeps(context, deps), [
        requirePublicProject(deps.db, context.req.param("id")),
      ])[0],
    ),
  );

  get(routes.defaultExecutionOptions, (context) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);
    return context.json(getProjectExecutionDefaults(deps.db, { projectId }));
  });

  get(routes.newThreadExecution, async (context, query) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);
    const { parentThreadId, ...rest } = query;
    return context.json(
      await resolveNewThreadExecution(deps, {
        ...rest,
        parentThread:
          parentThreadId === undefined
            ? null
            : requirePublicThread(deps.db, parentThreadId),
        projectId,
      }),
    );
  });

  get(routes.promptHistory, async (context, query) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);
    const limit = parseBoundedPositiveOptionalInteger({
      defaultValue: PROMPT_HISTORY_ENTRY_LIMIT,
      max: PROMPT_HISTORY_ENTRY_LIMIT,
      name: "limit",
      value: query.limit,
    });

    return context.json(
      await runForCaller(context, () =>
        deps.promptHistory.use<PromptHistoryEntry[]>(
          (history) => history.ofProject(projectId, { limit }),
          () => [],
        ),
      ),
    );
  });

  patch(routes.update, async (context, payload) => {
    requirePublicStandardProject(deps.db, context.req.param("id"));
    const project = updateProject(
      deps.db,
      deps.hub,
      context.req.param("id"),
      payload,
    );
    if (!project) {
      throw new ApiError(404, "project_not_found", "Project not found");
    }
    return context.json(buildProjectResponses(deps, project.id)[0]);
  });

  patch(routes.reorder, async (context, payload) => {
    const projectId = context.req.param("id");
    requirePublicStandardProject(deps.db, projectId);
    return context.json(
      toProjectOrderResponse(
        deps,
        reorderProject({
          db: deps.db,
          notifier: deps.hub,
          projectId,
          previousProjectId: payload.previousProjectId,
          nextProjectId: payload.nextProjectId,
        }),
      ),
    );
  });

  del(routes.delete, async (context) => {
    const id = context.req.param("id");
    const project = requireProject(deps.db, id);
    if (project.kind === "personal") {
      throw new ApiError(
        409,
        "invalid_request",
        "The personal project cannot be deleted",
      );
    }
    beginProjectDeletion(deps, { projectId: id });
    requestProjectDeletionAdvance(deps, { projectId: id });
    return context.json(operationInProgress());
  });

  post(routes.createSource, async (context, payload) => {
    const projectId = context.req.param("id");
    const project = requirePublicStandardProject(deps.db, projectId);
    requireSourceRole(deps.db, getCaller(context), {
      projectId,
      hostId: payload.hostId,
    });
    requireNonDestroyedHostWithStatus(deps, payload.hostId);
    assertUsableHostId(deps, { hostId: payload.hostId });
    if (getProjectSourceByHost(deps.db, projectId, payload.hostId)) {
      throw projectSourceHostConflict();
    }
    const requestedPath =
      payload.type === "clone" ? payload.targetPath : payload.path;
    if (requestedPath !== undefined) {
      assertPathMatchesHostPlatform(deps, {
        hostId: payload.hostId,
        path: requestedPath,
      });
    }
    const source =
      payload.type === "clone"
        ? await cloneProjectSourceOnHost(deps, {
            projectId,
            projectName: project.name,
            hostId: payload.hostId,
            remoteUrl: payload.remoteUrl ?? project.gitRemoteUrl,
            ...(payload.targetPath !== undefined
              ? { targetPath: payload.targetPath }
              : {}),
          })
        : registerProjectSourceOnHost(deps, {
            projectId,
            hostId: payload.hostId,
            path: payload.path,
            gitRemoteUrl: await inspectProjectGitRemoteBestEffort(
              deps,
              payload,
            ),
          });
    return context.json(source, 201);
  });

  patch(routes.updateSource, async (context, payload) => {
    const projectId = context.req.param("id");
    const project = requirePublicStandardProject(deps.db, projectId);
    const existing = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    requireSourceRole(deps.db, getCaller(context), existing);
    if (payload.isDefault)
      requireRole(deps.db, getCaller(context), "admin", "project", projectId);
    if (existing.type === "local_path") {
      assertUsableHostId(deps, { hostId: existing.hostId });
      if (payload.path) {
        assertPathMatchesHostPlatform(deps, {
          hostId: existing.hostId,
          path: payload.path,
        });
      }
    }
    if (payload.type !== existing.type) {
      throw new ApiError(
        400,
        "invalid_request",
        `Source type mismatch: source is ${existing.type} but request specifies ${payload.type}`,
      );
    }
    const source = updateProjectSource(
      deps.db,
      deps.hub,
      context.req.param("sourceId"),
      {
        ...(payload.path ? { path: payload.path } : {}),
        ...(payload.isDefault ? { isDefault: payload.isDefault } : {}),
      },
    );
    if (!source) {
      throw new ApiError(404, "invalid_request", "Project source not found");
    }
    if (project.gitRemoteUrl === null && source.type === "local_path") {
      const gitRemoteUrl = await inspectProjectGitRemoteBestEffort(
        deps,
        source,
      );
      if (gitRemoteUrl !== null) {
        setProjectGitRemoteUrlIfMissing(
          deps.db,
          deps.hub,
          projectId,
          gitRemoteUrl,
        );
      }
    }
    return context.json(source);
  });

  del(routes.deleteSource, (context) => {
    const projectId = context.req.param("id");
    const project = requireProject(deps.db, projectId);
    if (project.kind !== "standard") {
      throw new ApiError(404, "project_not_found", "Project not found");
    }
    const source = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    requireSourceRole(deps.db, getCaller(context), source);
    const sourceCount = countProjectSources(deps.db, { projectId });
    if (sourceCount <= 1 && project.deletedAt === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "Cannot delete the last source of a project",
      );
    }
    const deleted = deleteProjectSource(
      deps.db,
      deps.hub,
      context.req.param("sourceId"),
    );
    if (!deleted) {
      throw new ApiError(404, "invalid_request", "Project source not found");
    }
    return context.json(operationComplete());
  });

  get(routes.listSourceFolders, (context) => {
    const projectId = context.req.param("id");
    requirePublicStandardProject(deps.db, projectId);
    const source = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    return context.json(listProjectSourceFolders(deps.db, source.id));
  });

  post(routes.addSourceFolder, async (context, payload) => {
    const projectId = context.req.param("id");
    requirePublicStandardProject(deps.db, projectId);
    const source = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    requireSourceRole(deps.db, getCaller(context), source);
    assertUsableHostId(deps, { hostId: source.hostId });
    assertPathMatchesHostPlatform(deps, {
      hostId: source.hostId,
      path: payload.path,
    });
    return context.json(
      await addProjectSourceFolder(deps, { path: payload.path, source }),
      201,
    );
  });

  patch(routes.updateSourceFolder, async (context, payload) => {
    const projectId = context.req.param("id");
    requirePublicStandardProject(deps.db, projectId);
    const source = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    requireSourceRole(deps.db, getCaller(context), source);
    assertUsableHostId(deps, { hostId: source.hostId });
    assertPathMatchesHostPlatform(deps, {
      hostId: source.hostId,
      path: payload.path,
    });
    return context.json(
      await updateProjectSourceFolder(deps, {
        folderId: context.req.param("folderId"),
        path: payload.path,
        source,
      }),
    );
  });

  del(routes.removeSourceFolder, (context) => {
    const projectId = context.req.param("id");
    requirePublicStandardProject(deps.db, projectId);
    const source = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    requireSourceRole(deps.db, getCaller(context), source);
    const deleted = deleteProjectSourceFolder(deps.db, deps.hub, {
      projectId,
      projectSourceId: source.id,
      folderId: context.req.param("folderId"),
    });
    if (!deleted) {
      throw new ApiError(
        404,
        "invalid_request",
        "Project source folder not found",
      );
    }
    return context.json(operationComplete());
  });

  get(routes.files, async (context, query) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);

    const limit = parseFileListLimit(query.limit);

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      environmentId: query.environmentId,
      hostId: query.hostId,
    });
    const result = await callHostRetryableOnlineRpc(deps, {
      hostId: target.hostId,
      signal: context.req.raw.signal,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.list_files",
        followRootSymlink: false,
        path: target.path,
        ...(query.query ? { query: query.query } : {}),
        limit,
        includeHidden: WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
        respectGitIgnore: true,
        excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
      },
    });
    return context.json({ files: result.files, truncated: result.truncated });
  });

  get(routes.paths, async (context, query) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      environmentId: query.environmentId,
      hostId: query.hostId,
    });
    const inclusion = parsePathKindInclusion({
      includeFiles: query.includeFiles,
      includeDirectories: query.includeDirectories,
    });
    const environment =
      query.environmentId === undefined
        ? null
        : getEnvironment(deps.db, query.environmentId);
    return context.json(
      await searchWorkspaceFolderPaths(deps, {
        folders: query.folders ?? "all",
        extraFolders: listEnvironmentExtraFolderPaths(deps.db, {
          additionalPaths: environment?.additionalPaths ?? [],
          hostId: target.hostId,
          mainPath: target.path,
          projectId,
        }),
        hostId: target.hostId,
        includeDirectories: inclusion.includeDirectories,
        includeFiles: inclusion.includeFiles,
        limit: parseFileListLimit(query.limit),
        mainPath: target.path,
        query: query.query,
        signal: context.req.raw.signal,
      }),
    );
  });

  get(routes.commands, async (context, query) => {
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId);

    const registration = deps.providerRegistry.get(query.provider);
    if (registration === null || !providerHasCommandSurface(registration)) {
      return context.json({ commands: [] });
    }

    const workspace = resolveProjectCommandWorkspace(deps, {
      projectId,
      environmentId: query.environmentId,
      hostId: query.hostId,
    });
    if (
      query.threadId !== undefined &&
      requirePublicThread(deps.db, query.threadId).projectId !== projectId
    ) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    const scope = {
      hostId: workspace.hostId,
      projectId,
      threadId: query.threadId ?? null,
    };
    const readWorkspaceSkills = async (): Promise<
      Pick<WorkspaceAgentContext, "projectSkillSources" | "sharedSkills">
    > =>
      workspace.cwd === null
        ? {
            projectSkillSources: [],
            sharedSkills: await resolveSharedSkills(deps, {
              hostId: workspace.hostId,
              cwd: null,
            }),
          }
        : readWorkspaceAgentContext(deps, {
            hostId: workspace.hostId,
            workspacePath: workspace.cwd,
            includeAgentInstructions: false,
            folderPaths: [],
          });
    const [result, liveCommands, workspaceSkills] = await Promise.all([
      providerHasNativeRootSurface(registration)
        ? listProviderNativeCommands(deps, {
            registration,
            scope,
            cwd: workspace.cwd,
          })
        : { commands: [] },
      listProviderLiveCommands(deps, {
        providerId: query.provider,
        scope,
        cwd: workspace.cwd,
      }),
      readWorkspaceSkills(),
    ]);
    const skillCatalog = await resolveSkillCatalog(deps, {
      projectId,
      providerId: query.provider,
      projectSkillSources: workspaceSkills.projectSkillSources,
      sharedSkillSources: workspaceSkills.sharedSkills.runtimeSources,
    });
    return context.json(
      buildCommandListResponse({
        commands: result.commands,
        liveCommands,
        includeBuiltinCompact: deps.providerRegistry.supportsManualCompaction(
          query.provider,
        ),
        skillCatalog,
      }),
    );
  });

  const requireProjectSkillWorkspace = (
    projectId: string,
    environmentId: string | null,
  ) => {
    requirePublicProject(deps.db, projectId);
    return resolveProjectSkillWorkspace(deps, {
      projectId,
      environmentId: environmentId ?? undefined,
    });
  };

  get(routes.skills, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
    );
    const skills = await listProjectSkills(deps, { workspace });
    return context.json({ skills });
  });

  del(routes.deleteSkill, async (context, payload) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      payload.environmentId,
    );
    const deletedPath = await deleteProjectSkill(deps, {
      skillId: payload.skillId,
      workspace,
    });
    return context.json({ deletedPath });
  });

  get(routes.skillContent, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
    );
    const content = await readProjectSkill(deps, {
      skillId: query.skillId,
      path: query.path,
      workspace,
    });
    return context.json(content);
  });

  get(routes.skillFiles, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
    );
    return context.json(
      await listProjectSkillFiles(deps, {
        skillId: query.skillId,
        workspace,
      }),
    );
  });

  patch(routes.updateSkill, async (context, payload) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      payload.environmentId,
    );
    const result = await writeProjectSkill(deps, {
      skillId: payload.skillId,
      content: payload.content,
      revision: payload.revision,
      workspace,
    });
    return context.json(result);
  });

  const readProjectBranches = async (
    projectId: string,
    query: ProjectBranchesQuery,
    remoteRefresh: "background" | "blocking",
  ) => {
    requirePublicStandardProject(deps.db, projectId);

    const source = resolveProjectWorkspaceTarget(deps, {
      projectId,
      hostId: query.hostId,
    });
    const branchQuery = normalizeBranchQuery(query.query);
    const selectedBranch = normalizeBranchQuery(query.selectedBranch);
    const [inspection, branchOptions] = await Promise.all([
      callHostRetryableOnlineRpc(deps, {
        hostId: source.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.inspect_git_source",
          path: source.path,
          remoteRefresh,
        },
      }),
      callHostRetryableOnlineRpc(deps, {
        hostId: source.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.list_branch_options",
          path: source.path,
          ...(branchQuery ? { query: branchQuery } : {}),
          ...(selectedBranch ? { selectedBranch } : {}),
          limit: parseBranchListLimit(query.limit),
          remoteRefresh,
        },
      }),
    ]);
    return { ...inspection, ...branchOptions };
  };

  get(routes.branches, async (context, query) =>
    context.json(
      await readProjectBranches(context.req.param("id"), query, "blocking"),
    ),
  );
  get(routes.branchOptions, async (context, query) =>
    context.json(
      await readProjectBranches(context.req.param("id"), query, "background"),
    ),
  );

  post(routes.uploadAttachment, async (context) => {
    requirePublicProject(deps.db, context.req.param("id"));
    const formData = await readMultipartFormData(context.req);
    const fields = [...formData.keys()];
    if (fields.length === 0) {
      throw new ApiError(400, "invalid_request", "Attachment file is required");
    }
    if (fields.length !== 1 || fields[0] !== "file") {
      throw new ApiError(
        400,
        "invalid_request",
        'Attachment upload accepts exactly one multipart field named "file"',
      );
    }
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ApiError(400, "invalid_request", "Attachment file is required");
    }
    if (file.name.trim().length === 0) {
      throw new ApiError(
        400,
        "invalid_request",
        "Attachment filename is required",
      );
    }
    return context.json(
      await storeAttachment(
        deps.db,
        deps.config.dataDir,
        context.req.param("id"),
        file,
      ),
      201,
    );
  });

  post(routes.copyAttachments, async (context, payload) => {
    const targetProjectId = context.req.param("id");
    requirePublicProject(deps.db, targetProjectId);
    requirePublicProject(deps.db, payload.sourceProjectId);
    await copyProjectAttachments(
      deps.db,
      deps.config.dataDir,
      payload.sourceProjectId,
      targetProjectId,
      payload.paths,
    );
    return context.json(operationComplete());
  });

  get(routes.attachmentContent, async (context, query) => {
    requirePublicProject(deps.db, context.req.param("id"));
    return createAttachmentContentResponse({
      dataDir: deps.config.dataDir,
      projectId: context.req.param("id"),
      path: query.path,
      request: context.req.raw,
    });
  });
}
