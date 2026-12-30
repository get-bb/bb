import { operationComplete } from "../../services/lib/operation-response.js";
import { countUnarchivedThreadDescendants } from "../../services/threads/thread-archive.js";
import { listThreadCascades } from "../../services/threads/thread-cascade.js";
import { readSidebarThreadPage } from "../../services/threads/sidebar-thread-page.js";
import { cancelAbandonedProviderCreations } from "../../services/threads/thread-environment-providers.js";
import {
  THREAD_SEARCH_LIMIT_PER_GROUP_DEFAULT,
  THREAD_SEARCH_LIMIT_PER_GROUP_MAX,
  countNonDeletedAssignedChildThreads,
  countThreads,
  getEnvironment,
  getHost,
  getThread,
  getThreadSectionById,
  listThreadMentionRowsByIds,
  listThreadsWithPendingInteractionState,
  markThreadDeleted,
  pinMemberThread,
  setMemberThreadState,
  listThreadDeletionTree,
  listPluginThreadMetadata,
  listThreadAncestors,
  listThreadDescendants,
  searchThreadsWithPendingInteractionState,
  updateThread,
  type ThreadSearchResultGroup as DbThreadSearchResultGroup,
  type UpdateThreadInput,
} from "@bb/db";
import type { Environment, Thread, ThreadListEntry } from "@bb/domain";
import { toEnvironmentResponse } from "../../services/environments/environment-response.js";
import {
  threadIncludeOptionSchema,
  THREAD_COUNT_ROOT_PARENT,
  publicApiRoutes,
  typedRoutes,
  type ThreadGetQuery,
  type ThreadIncludeOption,
  type ThreadChildSummaryResponse,
  type ThreadCountResponse,
  type PluginThreadMetadataListResponse,
  type ThreadAncestorsListResponse,
  type ThreadDescendantsListResponse,
  type ThreadCascadeListResponse,
  type ThreadRunningResponse,
  type ThreadSearchResponse,
  type ThreadWithIncludesResponse,
  type PublicApiSchema,
  type ResolveThreadMentionsResponse,
  parseThreadListThreadIds,
} from "@bb/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { memberOf, viewDeps } from "../../services/access/access-check.js";
import { toOwnThreadResponse } from "../../services/threads/own-thread-response.js";
import {
  parseInteger,
  parsePaginationQuery,
} from "../../services/lib/validation.js";
import {
  getNonDestroyedHostWithStatus,
  requirePublicProject,
  requirePublicThread,
} from "../../services/lib/entity-lookup.js";
import { listRunningThreadsWithIntendedHosts } from "../../services/threads/dispatch-attempt.js";
import { syncThreadTitleToProvider } from "../../services/threads/thread-commands.js";
import { requestThreadStorageDeletion } from "../../services/threads/thread-lifecycle.js";
import { createThreadFromRequest } from "../../services/threads/thread-create.js";
import { createThreadForkFromRequest } from "../../services/threads/thread-fork.js";
import {
  attributeToVerifiedCaller,
  getRequestSource,
  getRequestUser,
} from "../../request-context.js";
import { requireChildThreadsConfirmation } from "../../services/threads/child-thread-confirmation.js";
import {
  toThreadListEntryResponses,
  toThreadResponseFromThread,
} from "../../services/threads/thread-runtime-display.js";
import { assertValidParentThread } from "../../services/threads/thread-parent.js";
import { handleThreadOwnershipChange } from "../../services/threads/thread-ownership.js";
import { applyThreadExecutionOverride } from "../../services/threads/thread-execution-override.js";
import { applyThreadSessionOptionPatch } from "../../services/threads/thread-session-options.js";
import { emitPluginThreadDeleted } from "../../services/plugins/plugin-thread-events.js";

function parseThreadIncludes(query: ThreadGetQuery): Set<ThreadIncludeOption> {
  const includes = new Set<ThreadIncludeOption>();
  if (!query.include) {
    return includes;
  }
  for (const value of query.include.split(",")) {
    includes.add(threadIncludeOptionSchema.parse(value));
  }
  return includes;
}

interface BuildThreadResponseArgs {
  includes: Set<ThreadIncludeOption>;
  thread: Thread;
}

type ThreadSearchResultGroupResponse = ThreadSearchResponse["active"];

interface BuildThreadSearchGroupResponseArgs {
  group: DbThreadSearchResultGroup;
}

interface BuildThreadSearchResponseArgs {
  active: DbThreadSearchResultGroup;
  archived: DbThreadSearchResultGroup;
}

function resolveIncludedThreadEnvironment(
  deps: Pick<AppDeps, "db">,
  thread: Thread,
): Environment | null {
  if (thread.environmentId === null) {
    return null;
  }
  const environment = getEnvironment(deps.db, thread.environmentId);
  return environment === null
    ? null
    : toEnvironmentResponse(deps.db, environment);
}

function buildThreadResponse(
  deps: AppDeps,
  args: BuildThreadResponseArgs,
): ThreadWithIncludesResponse {
  const response: ThreadWithIncludesResponse = toThreadResponseFromThread(
    deps,
    {
      thread: args.thread,
    },
  );
  const shouldResolveEnvironment =
    args.includes.has("environment") || args.includes.has("host");
  const environment = shouldResolveEnvironment
    ? resolveIncludedThreadEnvironment(deps, args.thread)
    : null;

  if (args.includes.has("environment")) {
    response.environment = environment;
  }
  if (args.includes.has("host")) {
    response.host = environment
      ? getNonDestroyedHostWithStatus(deps, environment.hostId)
      : null;
    response.environmentHostName = environment
      ? (getHost(deps.db, environment.hostId)?.name ?? null)
      : null;
  }
  return response;
}

function countNonWhitespaceChars(value: string): number {
  return value.replaceAll(/\s/gu, "").length;
}

function threadMentionLabel(thread: {
  id: string;
  title: string | null;
  titleFallback: string | null;
}): string {
  if (thread.title && thread.title.trim().length > 0) {
    return thread.title;
  }
  if (thread.titleFallback && thread.titleFallback.trim().length > 0) {
    return thread.titleFallback;
  }
  return `Thread ${thread.id.slice(0, 8)}`;
}

function parseSearchLimitPerGroup(value: string | undefined): number {
  const limit =
    value === undefined
      ? THREAD_SEARCH_LIMIT_PER_GROUP_DEFAULT
      : parseInteger(value, "limitPerGroup");
  if (limit <= 0) {
    throw new ApiError(
      400,
      "invalid_request",
      "limitPerGroup must be positive",
    );
  }
  if (limit > THREAD_SEARCH_LIMIT_PER_GROUP_MAX) {
    throw new ApiError(
      400,
      "invalid_request",
      `limitPerGroup must be at most ${THREAD_SEARCH_LIMIT_PER_GROUP_MAX}`,
    );
  }
  return limit;
}

function requireThreadSection(
  deps: Pick<AppDeps, "db">,
  sectionId: string,
): void {
  if (!getThreadSectionById(deps.db, sectionId)) {
    throw new ApiError(404, "section_not_found", "Section not found");
  }
}

function buildThreadSearchGroupResponse(
  deps: AppDeps,
  args: BuildThreadSearchGroupResponseArgs,
): ThreadSearchResultGroupResponse {
  const threadEntries = toThreadListEntryResponses(deps, {
    threads: args.group.results.map((result) => result.thread),
  });
  const threadEntriesById = new Map(
    threadEntries.map((thread) => [thread.id, thread]),
  );

  return {
    total: args.group.total,
    totalCapped: args.group.totalCapped,
    results: args.group.results.flatMap((result) => {
      const thread = threadEntriesById.get(result.thread.id);
      if (thread === undefined) {
        return [];
      }
      return [{ thread, matches: result.matches }];
    }),
  };
}

function buildThreadSearchResponse(
  deps: AppDeps,
  args: BuildThreadSearchResponseArgs,
): ThreadSearchResponse {
  return {
    active: buildThreadSearchGroupResponse(deps, { group: args.active }),
    archived: buildThreadSearchGroupResponse(deps, { group: args.archived }),
  };
}

export function registerThreadBaseRoutes(app: Hono, deps: AppDeps): void {
  const { get, post, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threads;

  get(routes.count, (context, query) => {
    if (query.projectId) {
      requirePublicProject(deps.db, query.projectId);
    }
    const result = countThreads(viewDeps(context, deps).db, {
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.hostId !== undefined ? { hostId: query.hostId } : {}),
      ...(query.providerId !== undefined
        ? { providerId: query.providerId }
        : {}),
      ...(query.projectId !== undefined ? { projectId: query.projectId } : {}),
      ...(query.parentThreadId === undefined
        ? {}
        : {
            parent:
              query.parentThreadId === THREAD_COUNT_ROOT_PARENT
                ? { kind: "root" as const }
                : {
                    kind: "id" as const,
                    parentThreadId: query.parentThreadId,
                  },
          }),
      ...(query.groupBy !== undefined ? { groupBy: query.groupBy } : {}),
      includeArchived: query.includeArchived === "true",
      includeHidden: query.includeHidden === "true",
    });
    const response: ThreadCountResponse = {
      total: result.total,
      ...(result.groups !== undefined ? { groups: result.groups } : {}),
    };
    return context.json(response);
  });

  post(routes.ancestors, (context, payload) => {
    return context.json({
      threads: listThreadAncestors(
        viewDeps(context, deps).db,
        payload.threadIds,
      ),
    } satisfies ThreadAncestorsListResponse);
  });

  post(routes.descendants, (context, payload) => {
    return context.json({
      threads: listThreadDescendants(
        viewDeps(context, deps).db,
        payload.threadIds,
        {
          includeArchived: payload.includeArchived ?? false,
          includeHidden: payload.includeHidden ?? false,
        },
      ),
    } satisfies ThreadDescendantsListResponse);
  });

  post(routes.cascade, (context, payload) => {
    return context.json({
      threads: listThreadCascades(
        viewDeps(context, deps).db,
        payload.threadIds,
        payload.action,
      ),
    } satisfies ThreadCascadeListResponse);
  });

  post(routes.pluginMetadata.list, (context, payload) => {
    const { threads, corruptThreadIds } = listPluginThreadMetadata(
      viewDeps(context, deps).db,
      payload.pluginId,
      payload.threadIds,
    );
    for (const threadId of corruptThreadIds) {
      deps.logger.warn(
        `Ignoring corrupt plugin metadata for thread ${threadId}, plugin ${payload.pluginId}`,
      );
    }
    return context.json({ threads } satisfies PluginThreadMetadataListResponse);
  });

  get(routes.running, (context) => {
    return context.json(
      listRunningThreadsWithIntendedHosts(
        viewDeps(context, deps),
      ) satisfies ThreadRunningResponse,
    );
  });

  get(routes.sidebarPage, (context, query) => {
    const view = viewDeps(context, deps);
    if (query.sectionId) requireThreadSection(view, query.sectionId);
    const { rows, nextCursor } = readSidebarThreadPage(view, query);
    return context.json({
      threads: toThreadListEntryResponses(view, { threads: rows }),
      nextCursor,
    });
  });

  get(routes.list, (context, query) => {
    const { limit, offset } = parsePaginationQuery({
      limit: query.limit,
      offset: query.offset,
    });
    if (query.projectId) {
      requirePublicProject(deps.db, query.projectId);
    }
    if (query.sectionId && query.unsectioned === "true") {
      throw new ApiError(
        400,
        "invalid_request",
        "sectionId and unsectioned cannot be used together",
      );
    }
    const view = viewDeps(context, deps);
    if (query.sectionId) {
      requireThreadSection(view, query.sectionId);
    }
    const threads = listThreadsWithPendingInteractionState(view.db, {
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.environmentId ? { environmentId: query.environmentId } : {}),
      ...(query.hostId ? { hostId: query.hostId } : {}),
      ...(query.parentThreadId ? { parentThreadId: query.parentThreadId } : {}),
      ...(query.sourceThreadId ? { sourceThreadId: query.sourceThreadId } : {}),
      ...(query.sectionId ? { sectionId: query.sectionId } : {}),
      ...(query.unsectioned === "true" ? { unsectioned: true } : {}),
      ...(query.originKind ? { originKind: query.originKind } : {}),
      ...(query.originPluginId ? { originPluginId: query.originPluginId } : {}),
      ...(query.threadIds === undefined
        ? {}
        : { threadIds: parseThreadListThreadIds(query.threadIds) }),
      includeHidden: query.includeHidden === "true",
      archived:
        query.archived === undefined ? undefined : query.archived === "true",
      hasParent:
        query.hasParent === undefined ? undefined : query.hasParent === "true",
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
    return context.json(
      toThreadListEntryResponses(view, { threads }) satisfies ThreadListEntry[],
    );
  });

  get(routes.search, (context, query) => {
    const searchQuery = query.query.trim();
    if (countNonWhitespaceChars(searchQuery) < 2) {
      throw new ApiError(
        400,
        "invalid_request",
        "query must contain at least two non-whitespace characters",
      );
    }
    const limitPerGroup = parseSearchLimitPerGroup(query.limitPerGroup);
    const view = viewDeps(context, deps);
    return context.json(
      buildThreadSearchResponse(view, {
        ...searchThreadsWithPendingInteractionState(view.db, {
          query: searchQuery,
          limitPerGroup,
        }),
      }) satisfies ThreadSearchResponse,
    );
  });

  post(routes.resolveMentions, (context, payload) => {
    const uniqueThreadIds = [...new Set(payload.threadIds)];
    const rowsById = new Map(
      listThreadMentionRowsByIds(
        viewDeps(context, deps).db,
        uniqueThreadIds,
      ).map((thread) => [thread.id, thread]),
    );
    const resolved = uniqueThreadIds.flatMap((threadId) => {
      const thread = rowsById.get(threadId);
      if (thread === undefined) {
        return [];
      }
      return [
        {
          threadId: thread.id,
          projectId: thread.projectId,
          label: threadMentionLabel(thread),
        },
      ];
    });
    return context.json(resolved satisfies ResolveThreadMentionsResponse);
  });

  post(routes.create, async (context, payload) => {
    const view = viewDeps(context, deps);
    const userId = memberOf(context, deps.db);
    if (payload.sectionId) {
      requireThreadSection(view, payload.sectionId);
    }
    const source = getRequestSource(context);
    const thread = await createThreadFromRequest(
      deps,
      {
        ...payload,
        // The columns on the thread are the owner's own pins and sections.
        ...(userId === null ? {} : { sectionId: undefined, pinned: undefined }),
        ...attributeToVerifiedCaller(deps.logger, source, {
          senderThreadId: payload.senderThreadId,
          originPluginId: payload.originPluginId,
        }),
        createdByUserId: getRequestUser(context),
        origin: payload.origin,
      },
      {
        verifiedAgentThreadId: source.kind === "agent" ? source.threadId : null,
      },
    );
    if (userId !== null) {
      setMemberThreadState(deps.db, {
        userId,
        threadId: thread.id,
        set: {
          lastReadAt: Date.now(),
          ...(payload.sectionId ? { sectionId: payload.sectionId } : {}),
        },
      });
      if (payload.pinned === true)
        pinMemberThread(deps.db, viewDeps(context, deps).db, {
          userId,
          threadId: thread.id,
        });
    }
    return context.json(toOwnThreadResponse(context, deps, thread), 201);
  });

  post(routes.fork, async (context, payload) => {
    const thread = await createThreadForkFromRequest(deps, payload, {
      createdByUserId: getRequestUser(context),
    });
    return context.json(toOwnThreadResponse(context, deps, thread), 201);
  });

  get(routes.get, (context, query) => {
    const view = viewDeps(context, deps);
    const thread = requirePublicThread(view.db, context.req.param("id"));
    return context.json(
      buildThreadResponse(view, {
        includes: parseThreadIncludes(query),
        thread,
      }),
    );
  });

  function getThreadChildSummary(thread: Thread): ThreadChildSummaryResponse {
    const nonDeletedChildCount = countNonDeletedAssignedChildThreads(deps.db, {
      parentThreadId: thread.id,
    });
    return {
      nonDeletedChildCount,
      unarchivedDescendantCount: countUnarchivedThreadDescendants(
        deps.db,
        thread,
      ),
    };
  }

  get(routes.childSummary, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(getThreadChildSummary(thread));
  });

  patch(routes.update, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    if (payload.parentThreadId) {
      assertValidParentThread(deps, {
        childThreadId: thread.id,
        parentThreadId: payload.parentThreadId,
      });
    }

    if ("model" in payload || "reasoningLevel" in payload) {
      await applyThreadExecutionOverride(deps, {
        thread,
        patch: {
          ...("model" in payload ? { model: payload.model } : {}),
          ...("reasoningLevel" in payload
            ? { reasoningLevel: payload.reasoningLevel }
            : {}),
        },
      });
    }

    if (payload.sessionOptions !== undefined) {
      applyThreadSessionOptionPatch(deps, {
        thread,
        patch: payload.sessionOptions,
      });
    }

    const metadataUpdate: UpdateThreadInput = {};
    if ("title" in payload) {
      metadataUpdate.title = payload.title;
    }
    const sectionId = payload.sectionId;
    const userId = memberOf(context, deps.db);
    if (userId !== null) {
      if (sectionId !== undefined) {
        if (sectionId !== null)
          requireThreadSection(viewDeps(context, deps), sectionId);
        setMemberThreadState(deps.db, {
          userId,
          threadId: thread.id,
          set: { sectionId },
        });
        deps.hub.notifyPersonOfThread(userId, thread.id, ["title-changed"]);
      }
    } else if (sectionId !== undefined) {
      if (sectionId !== null) {
        requireThreadSection(deps, sectionId);
      }
      metadataUpdate.sectionId = sectionId;
    } else if (
      payload.parentThreadId === null &&
      thread.parentThreadId !== null
    ) {
      metadataUpdate.sectionId =
        getThread(deps.db, thread.parentThreadId)?.sectionId ?? null;
    }
    if ("parentThreadId" in payload) {
      metadataUpdate.parentThreadId = payload.parentThreadId;
    }
    if ("visibility" in payload) {
      metadataUpdate.visibility = payload.visibility;
    }
    if ("parentNotifications" in payload) {
      metadataUpdate.parentNotifications = payload.parentNotifications;
    }
    const updated =
      Object.keys(metadataUpdate).length > 0
        ? updateThread(deps.db, deps.hub, thread.id, metadataUpdate)
        : requirePublicThread(deps.db, thread.id);
    if (!updated) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }

    if (payload.title && payload.title !== thread.title) {
      syncThreadTitleToProvider(deps, updated);
    }

    if (
      "parentThreadId" in payload &&
      payload.parentThreadId !== thread.parentThreadId
    ) {
      await handleThreadOwnershipChange(deps, {
        previousThread: thread,
        updatedThread: updated,
      });
    }

    return context.json(toOwnThreadResponse(context, deps, updated));
  });

  del(routes.delete, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    requireChildThreadsConfirmation({
      action: "delete",
      confirmed: payload.childThreadsConfirmed,
      deps,
      thread,
    });
    const dependents = listThreadDeletionTree(deps.db, thread.id);
    markThreadDeleted(deps.db, deps.hub, { threadId: thread.id });
    for (const dependent of dependents) {
      const deleted = getThread(deps.db, dependent.id);
      if (!deleted) continue;
      if (dependent.deletedAt === null) emitPluginThreadDeleted(deleted);
      cancelAbandonedProviderCreations(deps, deleted.id);
      deps.terminalSessions.closeDeletedThreadTerminals({
        threadId: deleted.id,
      });
      requestThreadStorageDeletion(
        deps,
        deleted,
        deleted.environmentId === null
          ? null
          : getEnvironment(deps.db, deleted.environmentId),
      );
    }
    return context.json(operationComplete());
  });
}
