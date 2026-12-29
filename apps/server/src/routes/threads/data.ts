import type { PromptHistoryEntry } from "@bb/domain";
import {
  getAppSettings,
  getDatabaseDataVersion,
  getThreadPluginMetadata,
  patchThreadPluginMetadata,
  getLatestThreadSequence,
  getLatestStoredConversationOutlineSequence,
  listQueuedThreadMessages,
} from "@bb/db";
import type { Hono } from "hono";
import {
  PROMPT_HISTORY_ENTRY_LIMIT,
  threadEventTypeSchema,
  type Thread,
  type ThreadChangeKind,
  type ThreadEventType,
} from "@bb/domain";
import {
  publicApiRoutes,
  THREAD_EVENT_LIST_PAGE_SIZE,
  THREAD_TIMELINE_ANCHOR_PAIR_MESSAGE,
  typedRoutes,
  type PublicApiSchema,
  type ThreadConversationOutlineResponse,
  type ThreadTimelineQuery,
} from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import { callHostRetryableOnlineRpc } from "../../services/hosts/online-rpc.js";
import { requireThreadStorageTarget } from "../../services/threads/thread-storage.js";
import { toThreadQueuedMessage } from "../../services/threads/thread-queued-messages.js";
import { isCompactionOfferEnabled } from "../../services/threads/compaction-offer.js";
import {
  readThreadContextWindowUsage,
  readThreadHeadState,
  resolveThreadHeadStateOptions,
} from "../../services/threads/thread-head-state.js";
import {
  buildThreadConversationOutlineProjectionKey,
  getThreadMessage,
  buildTimelineTurnSummaryDetails,
  loadThreadConversationOutline,
  THREAD_TIMELINE_DEFAULT_SEGMENT_LIMIT,
  THREAD_TIMELINE_SEGMENT_LIMIT_MAX,
} from "../../services/threads/timeline.js";
import {
  listStoredConversationOutline,
  readStoredThreadMessage,
} from "../../services/threads/stored-timeline-messages.js";
import { readKeptTurnDetails } from "../../services/threads/stored-timeline-turn-details.js";
import type { TimelineRowSource } from "../../services/threads/timeline-row-source.js";
import type {
  ThreadTimelinePageKind,
  ThreadTimelinePageRequest,
} from "../../services/threads/timeline-pagination.js";
import {
  createThreadTimelineWindows,
  readsKeptRows,
  resolveThreadCompletedTurnDisplay,
  resolveThreadProviderDisplayName,
} from "../../services/threads/thread-timeline-windows.js";
import {
  findThreadEvent,
  getLatestTurnFinalOutput,
  listThreadEventRows,
} from "../../services/threads/thread-data.js";
import { tryResolveExistingThreadExecutionPlan } from "../../services/threads/thread-execution-plan.js";
import {
  parseBoundedPositiveOptionalInteger,
  parseInteger,
  parseOptionalInteger,
} from "../../services/lib/validation.js";
import { parsePathKindInclusion } from "../path-list-inclusion.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
} from "../path-list-policy.js";
import { parseFileListLimit } from "../file-list-query.js";
import { runForCaller } from "../../services/plugins/plugin-actor.js";
import { createThreadDerivedCache } from "../../services/threads/thread-derived-cache.js";
import { toThreadResponseFromThread } from "../../services/threads/thread-runtime-display.js";

const THREAD_WAIT_MAX_MS = 60_000;

function parseThreadEventTypes(
  value: string | undefined,
): ThreadEventType[] | undefined {
  if (value === undefined) return undefined;
  return value.split(",").map((type) => {
    const parsed = threadEventTypeSchema.safeParse(type);
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "Invalid event type");
    }
    return parsed.data;
  });
}

function parseThreadTimelineSegmentLimit(
  defaultLimit: number,
  rawLimit: string | undefined,
): number {
  const limit = parseOptionalInteger(rawLimit, "segmentLimit") ?? defaultLimit;
  if (limit <= 0) {
    throw new ApiError(
      400,
      "invalid_request",
      "segmentLimit must be a positive integer",
    );
  }
  if (limit > THREAD_TIMELINE_SEGMENT_LIMIT_MAX) {
    throw new ApiError(
      400,
      "invalid_request",
      `segmentLimit must be less than or equal to ${THREAD_TIMELINE_SEGMENT_LIMIT_MAX}`,
    );
  }
  return limit;
}

function parseThreadTimelinePage(
  query: ThreadTimelineQuery,
): ThreadTimelinePageRequest {
  const hasBeforeAnchorSeq = query.beforeAnchorSeq !== undefined;
  const kind: ThreadTimelinePageKind = hasBeforeAnchorSeq ? "older" : "latest";
  const segmentLimit = parseThreadTimelineSegmentLimit(
    THREAD_TIMELINE_DEFAULT_SEGMENT_LIMIT,
    query.segmentLimit,
  );

  if (kind === "latest") {
    return {
      kind,
      segmentLimit,
    };
  }

  if (
    query.beforeAnchorSeq === undefined ||
    query.beforeAnchorId === undefined
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      THREAD_TIMELINE_ANCHOR_PAIR_MESSAGE,
    );
  }

  return {
    beforeCursor: {
      anchorSeq: parseInteger(query.beforeAnchorSeq, "beforeAnchorSeq"),
      anchorId: query.beforeAnchorId,
    },
    kind,
    segmentLimit,
  };
}

export function registerThreadDataRoutes(app: Hono, deps: AppDeps): void {
  const { get, patch } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threads;
  const timelineWindows = createThreadTimelineWindows(deps);
  const conversationOutlineCache = createThreadDerivedCache<
    ThreadConversationOutlineResponse["items"]
  >({ maxEntries: 128, bytes: null });
  const resolveConversationRowsOptions = (thread: Thread) => {
    const providerDisplayName = resolveThreadProviderDisplayName(
      deps,
      thread.providerId,
    );
    const settings = getAppSettings(deps.db);
    return {
      completedTurnDisplay: resolveThreadCompletedTurnDisplay(
        deps,
        settings,
        thread.providerId,
      ),
      includeClearedContextHistory: settings.keepHistoryAfterContextClear,
      maxSeq: getLatestThreadSequence(deps.db, { threadId: thread.id }),
      ...(providerDisplayName === undefined ? {} : { providerDisplayName }),
    };
  };

  const requireCaughtUpThread = async (
    threadId: string,
    usesKeptRows: boolean,
  ): Promise<Thread> => {
    const thread = requirePublicThread(deps.db, threadId);
    const catchingUp = usesKeptRows
      ? deps.storedTimelines.catchUp(threadId)
      : null;
    if (catchingUp === null) return thread;
    await catchingUp;
    return requirePublicThread(deps.db, threadId);
  };

  const conversationUsesKeptRows = () =>
    !getAppSettings(deps.db).showDiagnosticEvents;

  const answerFromKeptRows = <T>(
    thread: Thread,
    answerFrom: (rows: TimelineRowSource) => T,
  ): T | null =>
    conversationUsesKeptRows()
      ? deps.storedTimelines.answer(thread, answerFrom)
      : null;

  get(routes.pluginMetadata.get, (context, query) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const { metadata, corrupt } = getThreadPluginMetadata(
      deps.db,
      thread.id,
      query.pluginId,
    );
    if (corrupt) {
      deps.logger.warn(
        `Ignoring corrupt plugin metadata for thread ${thread.id}, plugin ${query.pluginId}`,
      );
    }
    return context.json(metadata);
  });

  patch(routes.pluginMetadata.update, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const result = patchThreadPluginMetadata(deps.db, {
      threadId: thread.id,
      pluginId: payload.pluginId,
      set: payload.set ?? {},
      remove: payload.remove ?? [],
    });
    if (!result.ok) {
      throw new ApiError(
        413,
        "invalid_request",
        "pluginMetadata exceeds 256 KiB",
      );
    }
    if (result.replacedCorrupt) {
      deps.logger.warn(
        `Replaced corrupt plugin metadata for thread ${thread.id}, plugin ${payload.pluginId}`,
      );
    }
    return context.json(result.metadata);
  });

  get(routes.context, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json({
      usage: readThreadContextWindowUsage(deps.db, {
        compactionOfferEnabled: isCompactionOfferEnabled(
          deps,
          thread.providerId,
        ),
        threadId: thread.id,
      }),
    });
  });

  get(routes.headState, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      readThreadHeadState(
        deps.db,
        thread,
        resolveThreadHeadStateOptions(deps, thread.providerId),
      ),
    );
  });

  get(routes.timeline, async (context, query) => {
    const shape = {
      deferContent: query.deferContent === "true",
      includeNestedRows: query.includeNestedRows === "true",
    };
    const thread = await requireCaughtUpThread(
      context.req.param("id"),
      readsKeptRows(shape),
    );
    return context.json(
      timelineWindows.read(
        thread,
        { ...shape, page: parseThreadTimelinePage(query) },
        query.afterTag,
      ),
    );
  });

  get(routes.conversationOutline, async (context, query) => {
    const thread = await requireCaughtUpThread(
      context.req.param("id"),
      conversationUsesKeptRows(),
    );
    const selectItems = (items: ThreadConversationOutlineResponse["items"]) =>
      query.role === undefined
        ? items
        : items.filter((item) => item.role === query.role);

    const outlineOptions = resolveConversationRowsOptions(thread);
    const { maxSeq } = outlineOptions;
    const readOutline = (
      from: "events" | "kept-rows",
      sequence: number,
      build: () => ThreadConversationOutlineResponse["items"],
    ) =>
      conversationOutlineCache.getOrBuild({
        slot: thread.id,
        threadId: thread.id,
        revision: JSON.stringify([
          getDatabaseDataVersion(deps.db),
          from,
          buildThreadConversationOutlineProjectionKey(
            thread,
            sequence,
            outlineOptions,
          ),
        ]),
        build: () => ({ expiresAt: null, value: build() }),
      });
    const readOutlineFromEvents = () => {
      const outlineSequence = getLatestStoredConversationOutlineSequence(
        deps.db,
        { threadId: thread.id },
      );
      return readOutline(
        "events",
        outlineSequence,
        () =>
          loadThreadConversationOutline(deps.db, thread, {
            ...outlineOptions,
            outlineSequence,
          }).items,
      );
    };
    const items =
      answerFromKeptRows(thread, (rows) =>
        readOutline("kept-rows", rows.maxSequence, () =>
          listStoredConversationOutline(rows),
        ),
      ) ?? readOutlineFromEvents();
    return context.json({ items: selectItems(items), maxSeq });
  });

  get(routes.message, async (context, query) => {
    const thread = await requireCaughtUpThread(
      context.req.param("id"),
      conversationUsesKeptRows(),
    );
    const seq = context.req.param("seq");
    if (!/^\d+$/.test(seq)) {
      throw new ApiError(
        400,
        "invalid_request",
        "Message seq must be a non-negative integer",
      );
    }
    const selection = {
      seq: parseInteger(seq, "seq"),
      before: parseOptionalInteger(query.before, "before") ?? 0,
      after: parseOptionalInteger(query.after, "after") ?? 0,
    };
    return context.json(
      answerFromKeptRows(thread, (rows) =>
        readStoredThreadMessage(rows, thread.id, selection),
      ) ??
        getThreadMessage(deps.db, thread, {
          ...resolveConversationRowsOptions(thread),
          ...selection,
        }),
    );
  });

  get(routes.timelineTurnSummaryDetails, async (context, query) => {
    const deferContent = query.deferContent === "true";
    const thread = await requireCaughtUpThread(
      context.req.param("id"),
      deferContent,
    );
    const settings = getAppSettings(deps.db);
    const selection = {
      itemId: query.itemId ?? null,
      sourceSeqEnd: parseInteger(query.sourceSeqEnd, "sourceSeqEnd"),
      sourceSeqStart: parseInteger(query.sourceSeqStart, "sourceSeqStart"),
      turnId: query.turnId,
    };
    return context.json(
      buildTimelineTurnSummaryDetails(deps.db, thread, {
        ...selection,
        beforeCursor: query.beforeCursor,
        deferContent,
        readKeptRows: () =>
          deferContent
            ? deps.storedTimelines.answer(thread, (rows) =>
                readKeptTurnDetails(deps.db, thread, selection, rows),
              )
            : null,
        completedTurnDisplay: resolveThreadCompletedTurnDisplay(
          deps,
          settings,
          thread.providerId,
        ),
        includeDiagnosticOperations: settings.showDiagnosticEvents,
        summarizeShellCommands: settings.summarizeShellCommands,
        providerDisplayName: resolveThreadProviderDisplayName(
          deps,
          thread.providerId,
        ),
      }),
    );
  });

  get(routes.output, (context) => {
    requirePublicThread(deps.db, context.req.param("id"));
    return context.json({
      output: getLatestTurnFinalOutput(deps.db, context.req.param("id")),
    });
  });

  get(routes.queuedMessages, (context) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId);
    return context.json(
      listQueuedThreadMessages(deps.db, threadId).map(toThreadQueuedMessage),
    );
  });

  get(routes.promptHistory, async (context, query) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId);
    const limit = parseBoundedPositiveOptionalInteger({
      defaultValue: PROMPT_HISTORY_ENTRY_LIMIT,
      max: PROMPT_HISTORY_ENTRY_LIMIT,
      name: "limit",
      value: query.limit,
    });

    return context.json(
      await runForCaller(context, () =>
        deps.promptHistory.use<PromptHistoryEntry[]>(
          (history) => history.ofThread(threadId, { limit }),
          () => [],
        ),
      ),
    );
  });

  get(routes.events, (context, query) => {
    requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      listThreadEventRows(deps.db, {
        threadId: context.req.param("id"),
        afterSeq: parseOptionalInteger(query.afterSeq, "afterSeq"),
        beforeSeq: parseOptionalInteger(query.beforeSeq, "beforeSeq"),
        limit: parseBoundedPositiveOptionalInteger({
          defaultValue: THREAD_EVENT_LIST_PAGE_SIZE,
          max: THREAD_EVENT_LIST_PAGE_SIZE,
          name: "limit",
          value: query.limit,
        }),
        order: query.order,
        types: parseThreadEventTypes(query.types),
      }),
    );
  });

  get(routes.eventWait, async (context, query) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId);

    const afterSeq = parseOptionalInteger(query.afterSeq, "afterSeq");
    const waitMs = Math.min(
      parseOptionalInteger(query.waitMs, "waitMs") ?? 30_000,
      THREAD_WAIT_MAX_MS,
    );
    const parsedEventType = threadEventTypeSchema.safeParse(query.type);
    if (!parsedEventType.success) {
      throw new ApiError(400, "invalid_request", "Invalid event type");
    }
    const eventType = parsedEventType.data;

    const findMatch = () =>
      findThreadEvent(deps.db, { threadId, type: eventType, afterSeq });

    const deadline = Date.now() + waitMs;
    let match = findMatch();
    while (!match) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const waiter = deps.hub.registerThreadEventWaiter(threadId, remaining);
      match = findMatch();
      if (match) {
        waiter.cancel();
        break;
      }
      await waiter.promise;
      match = findMatch();
    }

    if (!match) {
      return new Response(null, { status: 204 });
    }

    return context.json(match);
  });

  get(routes.statusWait, async (context, query) => {
    const threadId = context.req.param("id");
    const deadline =
      Date.now() +
      Math.min(parseInteger(query.waitMs, "waitMs"), THREAD_WAIT_MAX_MS);
    let changes: readonly ThreadChangeKind[] | null = null;
    while (true) {
      const remaining = Math.max(0, deadline - Date.now());
      const waiter = deps.hub.registerThreadEventWaiter(threadId, remaining);
      try {
        const thread = requirePublicThread(deps.db, threadId);
        if (
          thread.status !== query.notStatus ||
          changes?.includes("queue-changed")
        ) {
          return context.json(toThreadResponseFromThread(deps, { thread }));
        }
        if (remaining === 0) {
          return new Response(null, { status: 204 });
        }
        changes = await waiter.promise;
      } finally {
        waiter.cancel();
      }
    }
  });

  get(routes.defaultExecutionOptions, async (context) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId);
    return context.json(
      (
        await tryResolveExistingThreadExecutionPlan(deps, {
          executionSource: "client/turn/requested",
          input: {},
          threadId,
        })
      )?.resolvedExecution ?? null,
    );
  });

  get(routes.storageFiles, async (context, query) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
    );
    const limit = parseFileListLimit(query.limit);

    try {
      const result = await callHostRetryableOnlineRpc(deps, {
        hostId: target.hostId,
        signal: context.req.raw.signal,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.list_files",
          followRootSymlink: false,
          path: target.storagePath,
          ...(query.query ? { query: query.query } : {}),
          limit,
          includeHidden: THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
          respectGitIgnore: false,
          excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
        },
      });
      return context.json({
        files: result.files,
        truncated: result.truncated,
        storageRootPath: target.storagePath,
      });
    } catch (error) {
      if (error instanceof ApiError && error.body.code === "ENOENT") {
        return context.json({
          files: [],
          truncated: false,
          storageRootPath: target.storagePath,
        });
      }
      throw error;
    }
  });

  get(routes.storageLocation, async (context) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
    );
    return context.json({
      hostId: target.hostId,
      storageRootPath: target.storagePath,
    });
  });

  get(routes.storagePaths, async (context, query) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
    );
    const limit = parseFileListLimit(query.limit);
    const inclusion = parsePathKindInclusion({
      includeFiles: query.includeFiles,
      includeDirectories: query.includeDirectories,
    });

    try {
      const result = await callHostRetryableOnlineRpc(deps, {
        hostId: target.hostId,
        signal: context.req.raw.signal,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.list_paths",
          rootPaths: [target.storagePath],
          followRootSymlink: false,
          ...(query.query ? { query: query.query } : {}),
          limit,
          includeFiles: inclusion.includeFiles,
          includeDirectories: inclusion.includeDirectories,
          includeHidden: THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
          respectGitIgnore: false,
          excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
        },
      });
      return context.json({
        paths: result.paths.map(({ rootPath: _rootPath, ...entry }) => entry),
        truncated: result.truncated,
        storageRootPath: target.storagePath,
      });
    } catch (error) {
      if (error instanceof ApiError && error.body.code === "ENOENT") {
        return context.json({
          paths: [],
          truncated: false,
          storageRootPath: target.storagePath,
        });
      }
      throw error;
    }
  });
}
