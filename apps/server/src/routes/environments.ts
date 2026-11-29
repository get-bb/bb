import {
  cleanupEnvironment,
  readEnvironmentRecoveryOutcome,
  readEnvironmentRemovalProgress,
  recoverEnvironmentCleanup,
  requestEnvironmentRemoval,
} from "../services/environments/environment-engine.js";
import {
  parseUnreadableAcknowledgements,
  type RecoveryUnreadableOptions,
} from "../services/environments/recovery-unreadable.js";
import { resolveEnvironmentRepos } from "../services/environments/environment-repos.js";
import { searchWorkspaceFolderPaths } from "../services/projects/workspace-path-search.js";
import { listEnvironmentExtraFolderPaths } from "../services/environments/environment-workspace-folders.js";
import { parsePaginationQuery } from "../services/lib/validation.js";
import { createEnvironmentBeforeThread } from "../services/environments/environment-creation.js";
import {
  environmentHasLiveThreads,
  listEnvironments,
  updateEnvironmentMetadata,
} from "@bb/db";
import { environmentStatusValues, type EnvironmentStatus } from "@bb/domain";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import {
  readCommitInputs,
  refreshGitState,
  type GitPluginRpc,
} from "../services/environments/git-plugin-reads.js";
import { ApiError } from "../errors.js";
import {
  resolveRequestSource,
  type ResolvePluginRpcCaller,
} from "../request-context.js";
import {
  toEnvironmentResponse,
  toEnvironmentResponses,
} from "../services/environments/environment-response.js";
import {
  requireEnvironment,
  requireReadyEnvironment,
} from "../services/lib/entity-lookup.js";
import { ensureHostSessionReadyForWork } from "../services/hosts/host-lifecycle.js";
import { runLiveCommandAndWait } from "../services/hosts/live-command-wait.js";
import { generateCommitMessage } from "../services/ai/commit-message.js";
import { archiveEnvironmentThreads } from "../services/threads/thread-archive.js";
import { parseFileListLimit } from "./file-list-query.js";
import { parsePathKindInclusion } from "./path-list-inclusion.js";
import { requireWorkspaceCommandTarget } from "../services/environments/workspace-command-target.js";

const LISTED_ENVIRONMENT_STATUSES: readonly EnvironmentStatus[] =
  environmentStatusValues.filter((status) => status !== "destroyed");

const COMMIT_FALLBACK_MESSAGE = "bb: automated commit";

const AI_MAX_DIFF_BYTES = 32_000;
const AI_MAX_FILE_LIST_BYTES = 4_000;

async function mapNoChangesTo409<TResult>(
  conflictMessage: string,
  run: () => Promise<TResult>,
): Promise<TResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "no_changes") {
      throw new ApiError(409, "no_changes", conflictMessage);
    }
    throw error;
  }
}

export function registerEnvironmentRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: GitPluginRpc & { resolveRpcCaller: ResolvePluginRpcCaller },
): void {
  const { del, get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.environments;
  post(routes.cleanup, async (context, query) => {
    const recover = query?.recover === "true";
    const unreadable: RecoveryUnreadableOptions = {
      acknowledged: parseUnreadableAcknowledgements(query?.ignoreUnreadable),
      outsideDaemonCgroup: query?.unreadableOutsideDaemonCgroup === "true",
    };
    if (
      !recover &&
      (unreadable.acknowledged.length > 0 || unreadable.outsideDaemonCgroup)
    )
      throw new ApiError(
        400,
        "invalid_request",
        "ignoreUnreadable and unreadableOutsideDaemonCgroup require recover=true",
      );
    const environment = requireEnvironment(deps.db, context.req.param("id"));
    if (environmentHasLiveThreads(deps.db, environment.id))
      throw new ApiError(
        409,
        "invalid_request",
        "Environment still has live threads",
      );
    if (recover) {
      await recoverEnvironmentCleanup(deps, environment.id, unreadable);
      return context.json(readEnvironmentRecoveryOutcome(deps, environment.id));
    }
    if (!cleanupEnvironment(deps, environment.id))
      throw new ApiError(
        409,
        "invalid_request",
        "Environment is not provider-managed",
      );
    return context.json(readEnvironmentRemovalProgress(deps, environment.id));
  });

  get(routes.list, async (context, query) => {
    const { limit, offset } = parsePaginationQuery({
      limit: query?.limit,
      offset: query?.offset,
    });
    return context.json(
      toEnvironmentResponses(
        deps.db,
        listEnvironments(deps.db, {
          ...(query?.projectId ? { projectId: query.projectId } : {}),
          ...(query?.hostId ? { hostId: query.hostId } : {}),
          ...(query?.environmentProviderId
            ? { environmentProviderId: query.environmentProviderId }
            : {}),
          ...(query?.heldBy ? { heldBy: query.heldBy } : {}),
          ...(query?.instanceKey ? { instanceKey: query.instanceKey } : {}),
          ...(query?.path === undefined ? {} : { path: query.path }),
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
          statuses: query?.status
            ? [query.status]
            : LISTED_ENVIRONMENT_STATUSES,
        }),
      ),
    );
  });

  post(routes.create, async (context, payload) => {
    const environment = await createEnvironmentBeforeThread(deps, {
      projectId: payload.projectId,
      hostId: payload.hostId ?? null,
      provider:
        payload.provider === undefined
          ? null
          : {
              id: payload.provider.id,
              inputs: payload.provider.inputs ?? null,
            },
      name: payload.name ?? null,
      heldBy: payload.heldBy,
    });
    return context.json(toEnvironmentResponse(deps.db, environment), 201);
  });

  del(routes.delete, (context) => {
    const environment = requireEnvironment(deps.db, context.req.param("id"));
    if (environmentHasLiveThreads(deps.db, environment.id)) {
      throw new ApiError(
        409,
        "invalid_request",
        "Environment still has live threads",
      );
    }
    if (environment.status !== "destroyed") {
      if (!requestEnvironmentRemoval(deps, environment.id)) {
        throw new ApiError(
          409,
          "invalid_request",
          `Environment cannot be deleted while ${environment.status}`,
        );
      }
      deps.terminalSessions.closeDestroyedEnvironmentTerminals({
        environmentId: environment.id,
      });
    }
    return context.json(readEnvironmentRemovalProgress(deps, environment.id));
  });

  get(routes.get, (context) =>
    context.json(
      toEnvironmentResponse(
        deps.db,
        requireEnvironment(deps.db, context.req.param("id")),
      ),
    ),
  );

  patch(routes.update, (context, payload) => {
    const environment = requireEnvironment(deps.db, context.req.param("id"));
    const updated = updateEnvironmentMetadata(
      deps.db,
      deps.hub,
      environment.id,
      payload,
    );
    if (!updated) {
      throw new ApiError(404, "environment_not_found", "Environment not found");
    }
    return context.json(toEnvironmentResponse(deps.db, updated));
  });

  post(routes.archiveThreads, (context) => {
    const environment = requireEnvironment(deps.db, context.req.param("id"));
    const archivedThreadIds = archiveEnvironmentThreads(deps, { environment });
    deps.logger.info(
      {
        environmentId: environment.id,
        archivedThreadIds,
        source: resolveRequestSource(context, plugins.resolveRpcCaller),
      },
      "Environment threads archived",
    );
    return context.json({
      ok: true,
      archivedThreadIds,
    });
  });

  get(routes.repos, async (context) => {
    const environment = requireReadyEnvironment(
      deps.db,
      context.req.param("id"),
    );
    return context.json(await resolveEnvironmentRepos(deps, environment));
  });

  get(routes.paths, async (context, query) => {
    const environment = requireReadyEnvironment(
      deps.db,
      context.req.param("id"),
    );
    const inclusion = parsePathKindInclusion({
      includeFiles: query.includeFiles,
      includeDirectories: query.includeDirectories,
    });
    return context.json(
      await searchWorkspaceFolderPaths(deps, {
        folders: query.folders ?? "all",
        extraFolders: listEnvironmentExtraFolderPaths(deps.db, {
          additionalPaths: environment.additionalPaths,
          hostId: environment.hostId,
          mainPath: environment.path,
          projectId: environment.projectId,
        }),
        hostId: environment.hostId,
        includeDirectories: inclusion.includeDirectories,
        includeFiles: inclusion.includeFiles,
        limit: parseFileListLimit(query.limit),
        mainPath: environment.path,
        query: query.query,
        signal: context.req.raw.signal,
      }),
    );
  });

  post(routes.actions, async (context) => {
    const environment = requireReadyEnvironment(
      deps.db,
      context.req.param("id"),
    );

    const target = requireWorkspaceCommandTarget(environment);
    const { workspaceContext } = target;

    await ensureHostSessionReadyForWork(deps, { hostId: target.hostId });
    const { status: workspaceStatus, diff: workspaceDiff } =
      await readCommitInputs(plugins, {
        environmentId: environment.id,
        workspacePath: environment.path,
        maxDiffBytes: AI_MAX_DIFF_BYTES,
        maxFileListBytes: AI_MAX_FILE_LIST_BYTES,
      });
    if (!workspaceStatus.workingTree.hasUncommittedChanges) {
      throw new ApiError(409, "no_changes", "No uncommitted changes to commit");
    }

    const aiMessage = await generateCommitMessage(deps, {
      diffDescription: "uncommitted changes",
      shortstat: workspaceDiff.shortstat,
      files: workspaceDiff.files,
      patch: workspaceDiff.diff,
    });
    const commitMessage = aiMessage ?? COMMIT_FALLBACK_MESSAGE;

    const result = await mapNoChangesTo409(
      "No uncommitted changes to commit",
      () =>
        runLiveCommandAndWait(deps, {
          hostId: target.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "workspace.commit",
            environmentId: target.environmentId,
            workspaceContext,
            message: commitMessage,
          },
        }),
    );
    await refreshGitState(plugins, target.environmentId);
    return context.json({
      ok: true,
      action: "commit",
      message: `Created commit ${result.commitSha}`,
      commitSha: result.commitSha,
      commitSubject: result.commitSubject,
    });
  });
}
