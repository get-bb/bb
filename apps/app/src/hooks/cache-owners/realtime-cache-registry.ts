import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  EnvironmentChangeKind,
  HostChangeKind,
  ProjectChangeKind,
  SystemChangeKind,
  ThreadChangeKind,
  ThreadEventType,
  ThreadStatusChangeMetadata,
  ThreadWithRuntime,
} from "@bb/domain";
import {
  getCachedGlobalThreadListInvalidationQueryKeys,
  getCachedProjectThreadListInvalidationQueryKeys,
  getCachedSidebarNavigationThreads,
  getCachedThreadListPlaceholder,
  getCachedThreadListQueryKeys,
  getEnvironmentRecordInvalidationQueryKeys,
  getEnvironmentWorkspaceStateInvalidationQueryKeys,
  getFetchingThreadListQueryKeys,
  isArchivedThreadListQueryKey,
  updateCachedThreadListPendingInteractionState,
  updateCachedThreadListStatusState,
  updateCachedThreadStatusState,
} from "./query-cache";
import { markPluginShellSummaryChanged } from "./plugin-shell-summary-order";
import { invalidateSystemExecutionOptions } from "./system-cache-effects";
import { markThreadTimelineUnseenEvents } from "./thread-timeline-unseen-events";
import {
  getCachedThreadLists,
  iterateThreadListCacheEntries,
} from "./thread-list-cache-data";
import {
  allHostQueryKeyPrefix,
  allMachineEnvironmentQueryKeyPrefix,
  allPluginCatalogSearchQueryKeyPrefix,
  allPluginContributionsQueryKeyPrefix,
  allPluginListQueryKeyPrefix,
  allPluginSettingsQueryKeyPrefix,
  allPluginSettingsViewQueryKeyPrefix,
  allPluginSourceQueryKeyPrefix,
  pluginMarketplacesQueryKey,
  pluginSafeModeQueryKey,
  allProjectCommandsQueryKeyPrefix,
  allThreadStorageFilePreviewQueryKeyPrefix,
  allThreadStorageFilesQueryKeyPrefix,
  allThreadStorageLocationsQueryKeyPrefix,
  allThreadStoragePathsQueryKeyPrefix,
  allSystemExecutionOptionsQueryKeyPrefix,
  allSystemThemesQueryKeyPrefix,
  allTerminalsQueryKeyPrefix,
  environmentFilePreviewQueryKeyPrefix,
  hostsQueryKey,
  serverMoveStatusQueryKey,
  systemAppUpdateQueryKey,
  pluginInstallJobsQueryKey,
  pluginUpdateJobsQueryKey,
  sidebarNavigationQueryKey,
  systemAiServicesQueryKey,
  systemConfigQueryKey,
  uiPreferencesQueryKey,
  allSystemProvidersQueryKeyPrefix,
  threadDefaultExecutionOptionsQueryKey,
  threadTimelineTurnSummaryDetailsQueryKeyPrefix,
  threadQueryKey,
  threadTabsQueryKey,
  threadSearchQueryKeyPrefix,
  terminalsQueryKey,
  threadsQueryKey,
  threadStorageFilePreviewQueryKeyPrefix,
  threadStorageFilesForThreadQueryKeyPrefix,
  threadStorageLocationQueryKey,
  threadStoragePathsForThreadQueryKeyPrefix,
  threadTimelineQueryKeyPrefix,
  allHostProviderCliInstallJobsQueryKeyPrefix,
  allHostProviderCliStatusQueryKeyPrefix,
  hostProviderCliInstallJobsQueryKey,
  hostProviderCliStatusQueryKey,
} from "../queries/query-keys";
import { systemEnvironmentProvidersQueryKey } from "../queries/environment-provider-queries";
import { schedulePluginFrontendReconcile } from "../../lib/plugin-frontend-lazy";
import {
  getProjectListInvalidationQueryKeys,
  getProjectPromptHistoryInvalidationQueryKeys,
  getProjectSourceDependentInvalidationQueryKeys,
  getThreadConversationOutlineInvalidationQueryKeys,
  getThreadDetailInvalidationQueryKeys,
  getThreadPendingInteractionInvalidationQueryKeys,
  getThreadPromptHistoryInvalidationQueryKeys,
  getThreadQueueContentInvalidationQueryKeys,
  getThreadTimelineInvalidationQueryKeys,
  getThreadCompactedHistoryInvalidationQueryKeys,
  getThreadTimelineWindowInvalidationQueryKeys,
} from "./cache-invalidation-groups";

interface TimelineInvalidationQueryKeysArgs {
  queryClient: QueryClient;
  queryKeys: readonly QueryKey[];
}

interface ScheduleTrailingActiveRefetchArgs {
  exact: boolean;
  queryClient: QueryClient;
  queryKey: QueryKey;
}

interface CancelTrailingActiveRefetchArgs {
  queryClient: QueryClient;
  queryKey: QueryKey;
}

const trailingActiveRefetchUnsubscribers = new WeakMap<
  QueryClient,
  Map<string, () => void>
>();

interface ThrottledActiveRefetchEntry {
  lastRunAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const throttledActiveRefetchEntries = new WeakMap<
  QueryClient,
  Map<string, ThrottledActiveRefetchEntry>
>();

interface ThrottledActiveRefetchArgs {
  exact: boolean;
  minIntervalMs: number;
  queryClient: QueryClient;
  queryKey: QueryKey;
}

const THREAD_LIST_REFETCH_MIN_INTERVAL_MS = 1_000;

const TRAILING_REFETCH_MIN_INTERVAL_MS = 50;
const TRAILING_REFETCH_MAX_INTERVAL_MS = 1_000;

export function resolveTrailingRefetchDelayMs(
  observedFetchDurationMs: number,
): number {
  return Math.min(
    TRAILING_REFETCH_MAX_INTERVAL_MS,
    Math.max(TRAILING_REFETCH_MIN_INTERVAL_MS, observedFetchDurationMs),
  );
}

function timelineInvalidationKey(queryKey: QueryKey): string {
  return JSON.stringify(queryKey);
}

function hasActiveFetchingQueries(
  queryClient: QueryClient,
  queryKey: QueryKey,
  exact: boolean,
): boolean {
  return queryClient
    .getQueryCache()
    .findAll({ exact, queryKey, type: "active" })
    .some((query) => query.state.fetchStatus !== "idle");
}

function hasActiveQueries(
  queryClient: QueryClient,
  queryKey: QueryKey,
): boolean {
  return (
    queryClient.getQueryCache().findAll({ queryKey, type: "active" }).length > 0
  );
}

function refetchActiveQueriesWithoutCanceling({
  exact,
  queryClient,
  queryKey,
}: ScheduleTrailingActiveRefetchArgs): void {
  const hadActiveFetch = hasActiveFetchingQueries(queryClient, queryKey, exact);
  void queryClient
    .refetchQueries(
      { exact, queryKey, type: "active" },
      { cancelRefetch: false },
    )
    .catch(() => {});
  if (hadActiveFetch) {
    scheduleTrailingActiveRefetch({ exact, queryClient, queryKey });
  }
}

function invalidateQueryKeyWithThrottledActiveRefetch({
  exact,
  minIntervalMs,
  queryClient,
  queryKey,
}: ThrottledActiveRefetchArgs): void {
  void queryClient.invalidateQueries({ exact, queryKey, refetchType: "none" });

  const scheduleKey = timelineInvalidationKey(queryKey);
  let entries = throttledActiveRefetchEntries.get(queryClient);
  if (!entries) {
    entries = new Map();
    throttledActiveRefetchEntries.set(queryClient, entries);
  }
  const entry = entries.get(scheduleKey);
  if (entry?.timer) {
    return;
  }
  const run = () => {
    entries.set(scheduleKey, { lastRunAt: Date.now(), timer: null });
    refetchActiveQueriesWithoutCanceling({ exact, queryClient, queryKey });
  };
  const lastRunAt = entry?.lastRunAt ?? Number.NEGATIVE_INFINITY;
  const delayMs = Math.max(0, lastRunAt + minIntervalMs - Date.now());
  if (delayMs === 0) {
    run();
    return;
  }
  entries.set(scheduleKey, { lastRunAt, timer: setTimeout(run, delayMs) });
}

function scheduleTrailingActiveRefetch({
  exact,
  queryClient,
  queryKey,
}: ScheduleTrailingActiveRefetchArgs): void {
  const scheduleKey = timelineInvalidationKey(queryKey);
  let unsubscribers = trailingActiveRefetchUnsubscribers.get(queryClient);
  if (!unsubscribers) {
    unsubscribers = new Map();
    trailingActiveRefetchUnsubscribers.set(queryClient, unsubscribers);
  }
  if (unsubscribers.has(scheduleKey)) {
    return;
  }

  const waitingSince = Date.now();

  const unsubscribe = queryClient.getQueryCache().subscribe(() => {
    if (hasActiveFetchingQueries(queryClient, queryKey, exact)) {
      return;
    }

    unsubscribe();
    unsubscribers.delete(scheduleKey);
    const delayMs = resolveTrailingRefetchDelayMs(Date.now() - waitingSince);
    const timer = setTimeout(() => {
      unsubscribers.delete(scheduleKey);
      void queryClient
        .refetchQueries(
          { exact, queryKey, type: "active" },
          { cancelRefetch: false },
        )
        .catch(() => {});
    }, delayMs);
    unsubscribers.set(scheduleKey, () => {
      clearTimeout(timer);
    });
  });
  unsubscribers.set(scheduleKey, unsubscribe);
}

function cancelTrailingActiveRefetch({
  queryClient,
  queryKey,
}: CancelTrailingActiveRefetchArgs): void {
  const unsubscribers = trailingActiveRefetchUnsubscribers.get(queryClient);
  if (!unsubscribers) {
    return;
  }
  const scheduleKey = timelineInvalidationKey(queryKey);
  unsubscribers.get(scheduleKey)?.();
  unsubscribers.delete(scheduleKey);
  if (unsubscribers.size === 0) {
    trailingActiveRefetchUnsubscribers.delete(queryClient);
  }
}

function invalidateQueryKeyWithoutCancelingActiveFetch({
  exact,
  queryClient,
  queryKey,
}: ScheduleTrailingActiveRefetchArgs): void {
  const hadActiveFetch = hasActiveFetchingQueries(queryClient, queryKey, exact);
  void queryClient.invalidateQueries(
    { exact, queryKey },
    { cancelRefetch: false },
  );
  if (hadActiveFetch) {
    scheduleTrailingActiveRefetch({ exact, queryClient, queryKey });
  }
}

function invalidateQueryKeysWithoutCancelingActiveFetches({
  queryClient,
  queryKeys,
}: TimelineInvalidationQueryKeysArgs): void {
  for (const queryKey of queryKeys) {
    invalidateQueryKeyWithoutCancelingActiveFetch({
      exact: false,
      queryClient,
      queryKey,
    });
  }
}

function invalidateTerminalTimelineQueryKeys({
  queryClient,
  queryKeys,
}: TimelineInvalidationQueryKeysArgs): void {
  for (const queryKey of queryKeys) {
    cancelTrailingActiveRefetch({ queryClient, queryKey });
    void queryClient.cancelQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey });
  }
}

export function invalidateSidebarNavigation(queryClient: QueryClient): void {
  void queryClient.invalidateQueries(
    { queryKey: sidebarNavigationQueryKey() },
    { cancelRefetch: false },
  );
}

export function disposeTrailingActiveRefetches(queryClient: QueryClient): void {
  const throttled = throttledActiveRefetchEntries.get(queryClient);
  if (throttled) {
    for (const entry of throttled.values()) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
    }
    throttledActiveRefetchEntries.delete(queryClient);
  }
  const unsubscribers = trailingActiveRefetchUnsubscribers.get(queryClient);
  if (!unsubscribers) {
    return;
  }
  for (const unsubscribe of unsubscribers.values()) {
    unsubscribe();
  }
  trailingActiveRefetchUnsubscribers.delete(queryClient);
}

export const REALTIME_THREAD_CHANGE_REGISTRY = {
  "thread-created": {
    flush: "debounced",
    dirty: [
      dirtyThreadListQueries,
      dirtyThreadDetailQueries,
      dirtyThreadTimelineQueries,
      dirtyProjectPromptHistoryQueries,
    ],
  },
  "thread-deleted": {
    flush: "debounced",
    dirty: [
      dirtyThreadListQueries,
      dirtyThreadDetailQueries,
      dirtyThreadTimelineQueries,
      dirtyProjectPromptHistoryQueries,
    ],
  },
  "events-appended": {
    flush: "debounced",
    dirty: [
      dirtyThreadListQueriesForBackgroundActivity,
      dirtyThreadDetailQueriesForBackgroundActivity,
      dirtyThreadSearchQueriesForCompletedTurn,
      dirtyThreadTimelineQueriesForAppendedEvents,
      dirtyThreadTurnDetailsForSettledBackgroundTask,
      dirtyThreadTurnRequestQueries,
    ],
  },
  "history-rewritten": {
    flush: "immediate",
    dirty: [
      dirtyThreadListQueries,
      dirtyThreadDetailQueries,
      dirtyThreadSearchQueries,
      getThreadTimelineInvalidationQueryKeys,
      getThreadQueueContentInvalidationQueryKeys,
      dirtyProjectPromptHistoryQueries,
      getThreadPendingInteractionInvalidationQueryKeys,
    ],
  },
  "history-compacted": {
    flush: "debounced",
    dirty: [getThreadCompactedHistoryInvalidationQueryKeys],
  },
  "interactions-changed": {
    flush: "debounced",
    patch: [patchThreadListPendingInteractionState],
    dirty: [
      dirtyThreadSearchQueries,
      getThreadPendingInteractionInvalidationQueryKeys,
    ],
  },
  "status-changed": {
    flush: "immediate",
    patch: [patchThreadStatusState],
    dirty: [refreshThreadListStatusState, dirtyThreadDetailQueries],
  },
  "title-changed": {
    flush: "debounced",
    dirty: [dirtyActiveThreadListQueries, dirtyThreadDetailQueries],
  },
  "queue-changed": {
    flush: "debounced",
    dirty: [
      getThreadQueueContentInvalidationQueryKeys,
      dirtyActiveThreadListQueries,
      dirtyFailedThreadDetailQueries,
    ],
  },
  "archived-changed": {
    flush: "debounced",
    dirty: [
      dirtyThreadListQueries,
      dirtyThreadDetailQueries,
      dirtyProjectPromptHistoryQueries,
    ],
  },
  "pin-state-changed": {
    flush: "debounced",
    dirty: [dirtyThreadListQueries, dirtyThreadDetailQueries],
  },
  "parent-changed": {
    flush: "debounced",
    dirty: [dirtyThreadListQueries, dirtyThreadDetailQueries],
  },
  "environment-changed": {
    flush: "immediate",
    dirty: [
      dirtyActiveThreadListQueries,
      dirtyThreadDetailQueries,
      dirtyThreadDefaultExecutionOptionsQueries,
      dirtyThreadStorageQueriesForThread,
    ],
  },
  "read-state-changed": {
    flush: "debounced",
    dirty: [markThreadDetailQueryStale, dirtyActiveThreadListQueries],
  },
  "tabs-changed": {
    flush: "immediate",
    dirty: [dirtyThreadTabsQueries],
  },
  "terminals-changed": {
    flush: "debounced",
    dirty: [dirtyThreadTerminalQueries],
  },
  "storage-changed": {
    flush: "debounced",
    dirty: [dirtyThreadStorageContentQueries],
  },
} satisfies ThreadChangeRegistry;

export const REALTIME_ENVIRONMENT_CHANGE_REGISTRY = {
  "environment-created": {
    dirty: [
      dirtyEnvironmentRecordQueries,
      dirtyEnvironmentWorkspaceStateQueries,
    ],
  },
  "environment-deleted": {
    dirty: [
      dirtyEnvironmentRecordQueries,
      dirtyEnvironmentWorkspaceStateQueries,
    ],
  },
  "metadata-changed": {
    dirty: [
      dirtyEnvironmentRecordQueries,
      dirtyEnvironmentWorkspaceStateQueries,
      dirtyEnvironmentThreadListQueries,
      dirtyThreadSearchQueries,
    ],
  },
  "status-changed": {
    dirty: [
      dirtyEnvironmentRecordQueries,
      dirtyEnvironmentWorkspaceStateQueries,
      dirtyEnvironmentThreadListQueries,
    ],
  },
  "work-status-changed": {
    dirty: [dirtyEnvironmentLiveWorkspaceStateQueries],
  },
  "git-refs-changed": {
    dirty: [],
  },
  "git-branches-changed": {
    dirty: [],
  },
} satisfies EnvironmentChangeRegistry;

export const REALTIME_PROJECT_CHANGE_REGISTRY = {
  "project-created": {
    dirty: [getProjectListInvalidationQueryKeys],
  },
  "project-updated": {
    dirty: [getProjectListInvalidationQueryKeys],
  },
  "project-deleted": {
    dirty: [getProjectListInvalidationQueryKeys],
  },
  "project-sources-changed": {
    dirty: [getProjectSourceDependentInvalidationQueryKeys],
  },
  "threads-changed": {
    dirty: [
      getProjectListInvalidationQueryKeys,
      dirtyProjectPromptHistoryQueries,
    ],
  },
  "project-order-changed": {
    dirty: [getProjectListInvalidationQueryKeys],
  },
} satisfies ProjectChangeRegistry;

const HOST_CONNECTION_DIRTY_HANDLERS = [
  dirtyHostAvailabilityQueries,
  getProjectListInvalidationQueryKeys,
  dirtySystemProviderQueries,
] satisfies readonly RealtimeDirtyHandler<HostRealtimeDirtyContext>[];

export const REALTIME_HOST_CHANGE_REGISTRY = {
  "host-connected": {
    dirty: [
      ...HOST_CONNECTION_DIRTY_HANDLERS,
      dirtyHostSystemExecutionOptionQueries,
      dirtyAllThreadStorageQueries,
    ],
  },
  "host-disconnected": {
    dirty: HOST_CONNECTION_DIRTY_HANDLERS,
  },
  "provider-model-catalog-changed": {
    dirty: [dirtyHostSystemExecutionOptionQueries],
  },
  "provider-commands-changed": {
    dirty: [dirtyProjectCommandCatalogQueries],
  },
  "provider-cli-status-changed": {
    dirty: [
      dirtyHostProviderCliStatusQueries,
      dirtySystemProviderQueries,
      dirtyHostSystemExecutionOptionQueries,
    ],
  },
  "provider-cli-install-jobs-changed": {
    dirty: [dirtyHostProviderCliInstallJobQueries],
  },
} satisfies HostChangeRegistry;

export const REALTIME_SYSTEM_CHANGE_REGISTRY = {
  "config-changed": {
    dirty: [
      dirtySystemConfigQueries,
      dirtyMachineEnvironmentQueries,
      dirtyAllThreadTimelineQueries,
      dirtySystemProviderQueries,
      dirtySystemExecutionOptionQueries,
      dirtyEnvironmentProviderQueries,
    ],
  },
  "plugins-changed": {
    dirty: [
      dirtySystemConfigQueries,
      dirtyPluginContributionQueries,
      dirtyProjectCommandCatalogQueries,
      dirtyPluginManagementQueries,
      dirtyEnvironmentProviderQueries,
      reconcilePluginFrontendBundles,
    ],
  },
  "plugin-update-jobs-changed": {
    dirty: [() => [pluginUpdateJobsQueryKey()]],
  },
  "plugin-install-jobs-changed": {
    dirty: [dirtyPluginInstallJobQueries],
  },
  "provider-registrations-changed": {
    dirty: [dirtySystemProviderQueries, dirtySystemExecutionOptionQueries],
  },
  "environment-availability-changed": {
    dirty: [dirtyEnvironmentProviderQueries],
  },
  "ui-preferences-changed": {
    dirty: [() => [uiPreferencesQueryKey()]],
  },
  "server-move-changed": {
    dirty: [dirtyServerMoveStatusQueries],
  },
  "app-update-changed": {
    dirty: [dirtyAppUpdateStatusQueries],
  },
} satisfies SystemChangeRegistry;

type ThreadChangeFlushPriority = "debounced" | "immediate";

interface RealtimeDirtyContext {
  queryClient: QueryClient;
}

interface ThreadRealtimeDirtyContext extends RealtimeDirtyContext {
  backgroundActivityChanged: boolean | undefined;
  eventTypes: readonly ThreadEventType[] | undefined;
  timelineSequence: number | undefined;
  flushOnce: (key: string) => boolean;
  hasPendingInteraction: boolean | undefined;
  projectId: string | undefined;
  statusChange: ThreadStatusChangeMetadata | undefined;
  threadId: string | undefined;
}

export function createFlushOncePredicate(): (key: string) => boolean {
  const seen = new Set<string>();
  return (key) => {
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  };
}

interface EnvironmentRealtimeDirtyContext extends RealtimeDirtyContext {
  environmentId: string;
}

interface ProjectRealtimeDirtyContext extends RealtimeDirtyContext {
  projectId: string | undefined;
}

interface HostRealtimeDirtyContext extends RealtimeDirtyContext {
  hostId: string | undefined;
}

type RealtimeDirtyHandler<Context extends RealtimeDirtyContext> = (
  context: Context,
) => readonly QueryKey[] | void;

interface ExecuteRealtimeDirtyHandlersArgs<
  Context extends RealtimeDirtyContext,
> {
  context: Context;
  handlers: readonly RealtimeDirtyHandler<Context>[];
}

interface ThreadRealtimePatchContext {
  hasPendingInteraction: boolean | undefined;
  queryClient: QueryClient;
  statusChange: ThreadStatusChangeMetadata | undefined;
  threadId: string;
}

interface ThreadChangeRule {
  patch?: readonly ((context: ThreadRealtimePatchContext) => void)[];
  dirty: readonly RealtimeDirtyHandler<ThreadRealtimeDirtyContext>[];
  flush: ThreadChangeFlushPriority;
}

type ThreadChangeRegistry = Record<ThreadChangeKind, ThreadChangeRule>;

interface EnvironmentChangeRule {
  dirty: readonly RealtimeDirtyHandler<EnvironmentRealtimeDirtyContext>[];
}

type EnvironmentChangeRegistry = Record<
  EnvironmentChangeKind,
  EnvironmentChangeRule
>;

interface ProjectChangeRule {
  dirty: readonly RealtimeDirtyHandler<ProjectRealtimeDirtyContext>[];
}

type ProjectChangeRegistry = Record<ProjectChangeKind, ProjectChangeRule>;

interface HostChangeRule {
  dirty: readonly RealtimeDirtyHandler<HostRealtimeDirtyContext>[];
}

type HostChangeRegistry = Record<HostChangeKind, HostChangeRule>;

interface SystemChangeRule {
  dirty: readonly RealtimeDirtyHandler<RealtimeDirtyContext>[];
}

type SystemChangeRegistry = Partial<Record<SystemChangeKind, SystemChangeRule>>;

export function executeRealtimeDirtyHandlers<
  Context extends RealtimeDirtyContext,
>({ context, handlers }: ExecuteRealtimeDirtyHandlersArgs<Context>): void {
  for (const handler of handlers) {
    const queryKeys = handler(context);
    if (!queryKeys) {
      continue;
    }
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient: context.queryClient,
      queryKeys,
    });
  }
}

export function applyRealtimeThreadPatches(
  changes: readonly ThreadChangeKind[],
  context: ThreadRealtimePatchContext,
): void {
  for (const changeKind of changes) {
    const rule: ThreadChangeRule = REALTIME_THREAD_CHANGE_REGISTRY[changeKind];
    for (const patch of rule.patch ?? []) {
      patch(context);
    }
  }
}

export interface ThreadChangesByFlushPriority {
  debounced: ThreadChangeKind[] | null;
  immediate: ThreadChangeKind[] | null;
}

export function partitionThreadChangesByFlushPriority(
  changes: readonly ThreadChangeKind[],
): ThreadChangesByFlushPriority {
  let debounced: ThreadChangeKind[] | null = null;
  let immediate: ThreadChangeKind[] | null = null;
  for (const change of changes) {
    if (REALTIME_THREAD_CHANGE_REGISTRY[change].flush === "immediate") {
      (immediate ??= []).push(change);
    } else {
      (debounced ??= []).push(change);
    }
  }
  return { debounced, immediate };
}

function dirtyThreadListQueries(context: ThreadRealtimeDirtyContext): void {
  invalidateThreadListQueries(context, true);
}

function dirtyActiveThreadListQueries(
  context: ThreadRealtimeDirtyContext,
): void {
  invalidateThreadListQueries(context, false);
}

function invalidateThreadListQueries(
  { projectId, queryClient }: ThreadRealtimeDirtyContext,
  includeArchived: boolean,
): void {
  const listQueryKeys = projectId
    ? [
        ...getCachedProjectThreadListInvalidationQueryKeys({
          projectId,
          queryClient,
        }),
        ...getCachedGlobalThreadListInvalidationQueryKeys({ queryClient }),
      ]
    : getCachedThreadListQueryKeys(queryClient);
  for (const queryKey of listQueryKeys) {
    if (!includeArchived && isArchivedThreadListQueryKey(queryKey)) {
      void queryClient.invalidateQueries({
        exact: true,
        queryKey,
        refetchType: "none",
      });
      continue;
    }
    invalidateQueryKeyWithThrottledActiveRefetch({
      exact: true,
      minIntervalMs: THREAD_LIST_REFETCH_MIN_INTERVAL_MS,
      queryClient,
      queryKey,
    });
  }
  for (const queryKey of [
    sidebarNavigationQueryKey(),
    threadSearchQueryKeyPrefix(),
  ]) {
    invalidateQueryKeyWithThrottledActiveRefetch({
      exact: false,
      minIntervalMs: THREAD_LIST_REFETCH_MIN_INTERVAL_MS,
      queryClient,
      queryKey,
    });
  }
}

function dirtyThreadListQueriesForBackgroundActivity(
  context: ThreadRealtimeDirtyContext,
): void {
  if (context.backgroundActivityChanged !== true) {
    return;
  }
  dirtyActiveThreadListQueries(context);
}

function dirtyThreadDetailQueriesForBackgroundActivity(
  context: ThreadRealtimeDirtyContext,
): QueryKey[] {
  if (context.backgroundActivityChanged !== true) {
    return [];
  }
  return dirtyThreadDetailQueries(context);
}

function dirtyThreadDetailQueries({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  return getThreadDetailInvalidationQueryKeys({ threadId });
}

function dirtyFailedThreadDetailQueries({
  queryClient,
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  if (!threadId) {
    return [];
  }
  const cached = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );
  return cached?.status === "error"
    ? getThreadDetailInvalidationQueryKeys({ threadId })
    : [];
}

function dirtyThreadDefaultExecutionOptionsQueries({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  return threadId ? [threadDefaultExecutionOptionsQueryKey(threadId)] : [];
}

function dirtyThreadTabsQueries({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  return threadId ? [threadTabsQueryKey(threadId)] : [];
}

function dirtyThreadSearchQueries(): QueryKey[] {
  return [threadSearchQueryKeyPrefix()];
}

function dirtyThreadSearchQueriesForCompletedTurn({
  eventTypes,
  flushOnce,
  queryClient,
}: ThreadRealtimeDirtyContext): void {
  if (!eventTypes?.includes("turn/completed")) {
    return;
  }
  if (!flushOnce("thread-search:turn-completed")) {
    return;
  }
  invalidateQueryKeysWithoutCancelingActiveFetches({
    queryClient,
    queryKeys: [threadSearchQueryKeyPrefix()],
  });
}

function dirtyThreadTimelineQueries({
  eventTypes,
  timelineSequence,
  queryClient,
  threadId,
}: ThreadRealtimeDirtyContext): void {
  const timelineQueryKeys = getThreadTimelineWindowInvalidationQueryKeys({
    threadId,
  });
  const outlineQueryKeys = getThreadConversationOutlineInvalidationQueryKeys({
    threadId,
  });
  const outlineMayHaveChanged =
    eventTypes === undefined || eventTypes.includes("turn/completed");
  if (threadId !== undefined && timelineSequence !== undefined) {
    markThreadTimelineUnseenEvents(queryClient, threadId, timelineSequence);
  }
  if (
    threadId !== undefined &&
    !hasActiveQueries(queryClient, threadTimelineQueryKeyPrefix(threadId))
  ) {
    for (const queryKey of [...timelineQueryKeys, ...outlineQueryKeys]) {
      void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    }
    return;
  }
  if (eventTypes?.includes("turn/completed")) {
    invalidateTerminalTimelineQueryKeys({
      queryClient,
      queryKeys: [...timelineQueryKeys, ...outlineQueryKeys],
    });
    return;
  }
  invalidateQueryKeysWithoutCancelingActiveFetches({
    queryClient,
    queryKeys: timelineQueryKeys,
  });
  if (outlineMayHaveChanged) {
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys: outlineQueryKeys,
    });
  }
}

function dirtyThreadTimelineQueriesForAppendedEvents(
  context: ThreadRealtimeDirtyContext,
): void {
  const { eventTypes, queryClient, threadId, timelineSequence } = context;
  if (
    threadId === undefined ||
    !hasActiveQueries(queryClient, threadTimelineQueryKeyPrefix(threadId))
  ) {
    dirtyThreadTimelineQueries(context);
    return;
  }
  if (timelineSequence !== undefined) {
    markThreadTimelineUnseenEvents(queryClient, threadId, timelineSequence);
  }
  const outlineQueryKeys = getThreadConversationOutlineInvalidationQueryKeys({
    threadId,
  });
  if (eventTypes === undefined) {
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys: outlineQueryKeys,
    });
  } else if (eventTypes.includes("turn/completed")) {
    invalidateTerminalTimelineQueryKeys({
      queryClient,
      queryKeys: outlineQueryKeys,
    });
  }
}

function dirtyThreadTurnDetailsForSettledBackgroundTask({
  eventTypes,
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  if (!threadId || !eventTypes?.includes("item/backgroundTask/completed")) {
    return [];
  }
  return [threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId)];
}

function dirtyThreadTurnRequestQueries({
  eventTypes,
  queryClient,
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  if (!threadId || !eventTypes?.includes("client/turn/requested")) return [];
  const queryKey = threadDefaultExecutionOptionsQueryKey(threadId);
  void queryClient.cancelQueries({ queryKey });
  return [
    queryKey,
    ...getThreadPromptHistoryInvalidationQueryKeys({ threadId }),
  ];
}

export function getCachedThreadEnvironmentId({
  queryClient,
  threadId,
}: {
  queryClient: QueryClient;
  threadId: string;
}): string | null {
  const cachedThread =
    queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey(threadId)) ??
    getCachedThreadListPlaceholder(queryClient, threadId) ??
    getCachedSidebarNavigationThreads(queryClient).find(
      (thread) => thread.id === threadId,
    );
  return cachedThread?.environmentId ?? null;
}

function dirtyThreadTerminalQueries({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  return threadId
    ? [terminalsQueryKey({ kind: "thread", threadId })]
    : [allTerminalsQueryKeyPrefix()];
}

function dirtyThreadStorageQueriesForThread({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  if (!threadId) {
    return dirtyAllThreadStorageQueries();
  }
  return [
    threadStorageFilesForThreadQueryKeyPrefix(threadId),
    threadStorageLocationQueryKey(threadId),
    threadStoragePathsForThreadQueryKeyPrefix(threadId),
    threadStorageFilePreviewQueryKeyPrefix(threadId),
  ];
}

function dirtyProjectPromptHistoryQueries({
  projectId,
}: ProjectRealtimeDirtyContext | ThreadRealtimeDirtyContext): QueryKey[] {
  return getProjectPromptHistoryInvalidationQueryKeys({ projectId });
}

function markThreadDetailQueryStale({
  queryClient,
  threadId,
}: ThreadRealtimeDirtyContext): void {
  if (!threadId) {
    return;
  }
  void queryClient.invalidateQueries({
    queryKey: threadQueryKey(threadId),
    refetchType: "none",
  });
}

function patchThreadListPendingInteractionState({
  hasPendingInteraction,
  queryClient,
  threadId,
}: ThreadRealtimePatchContext): void {
  if (hasPendingInteraction === undefined) {
    return;
  }
  updateCachedThreadListPendingInteractionState(
    queryClient,
    threadId,
    hasPendingInteraction,
  );
}

function patchThreadStatusState({
  queryClient,
  statusChange,
  threadId,
}: ThreadRealtimePatchContext): void {
  if (!statusChange) return;
  updateCachedThreadListStatusState(queryClient, threadId, statusChange);
  updateCachedThreadStatusState(queryClient, threadId, statusChange);
}

function refreshThreadListStatusState(
  context: ThreadRealtimeDirtyContext,
): void {
  const { flushOnce, queryClient, statusChange, threadId } = context;
  if (!threadId || !statusChange) {
    dirtyActiveThreadListQueries(context);
    return;
  }
  for (const queryKey of getFetchingThreadListQueryKeys(queryClient)) {
    invalidateQueryKeyWithoutCancelingActiveFetch({
      exact: true,
      queryClient,
      queryKey,
    });
  }
  if (flushOnce("thread-search:status-changed")) {
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys: [threadSearchQueryKeyPrefix()],
    });
  }
}

function dirtyEnvironmentRecordQueries(
  context: EnvironmentRealtimeDirtyContext,
): QueryKey[] {
  return getEnvironmentRecordInvalidationQueryKeys(context);
}

function dirtyEnvironmentWorkspaceStateQueries(
  context: EnvironmentRealtimeDirtyContext,
): void {
  void context.queryClient.invalidateQueries({
    queryKey: allProjectCommandsQueryKeyPrefix(),
    predicate: ({ queryKey }) => queryKey[3] === context.environmentId,
  });
  for (const queryKey of getEnvironmentWorkspaceStateInvalidationQueryKeys(
    context,
  )) {
    void context.queryClient.invalidateQueries({ queryKey });
  }
}

function dirtyEnvironmentLiveWorkspaceStateQueries({
  environmentId,
  queryClient,
}: EnvironmentRealtimeDirtyContext): void {
  void queryClient.invalidateQueries({
    queryKey: environmentFilePreviewQueryKeyPrefix(environmentId),
  });
}

function dirtyEnvironmentThreadListQueries({
  environmentId,
  queryClient,
}: EnvironmentRealtimeDirtyContext): QueryKey[] {
  const queryKeys: QueryKey[] = [];
  for (const { data, queryKey } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    for (const thread of iterateThreadListCacheEntries(data)) {
      if (thread.environmentId !== environmentId) {
        continue;
      }
      queryKeys.push(queryKey);
      break;
    }
  }

  const sidebarContainsEnvironment = getCachedSidebarNavigationThreads(
    queryClient,
  ).some((thread) => thread.environmentId === environmentId);
  if (sidebarContainsEnvironment) {
    queryKeys.push(sidebarNavigationQueryKey());
  }

  return queryKeys;
}

function dirtyThreadStorageContentQueries({
  threadId,
}: ThreadRealtimeDirtyContext): QueryKey[] {
  if (!threadId) {
    return [
      allThreadStorageFilesQueryKeyPrefix(),
      allThreadStoragePathsQueryKeyPrefix(),
      allThreadStorageFilePreviewQueryKeyPrefix(),
    ];
  }
  return [
    threadStorageFilesForThreadQueryKeyPrefix(threadId),
    threadStoragePathsForThreadQueryKeyPrefix(threadId),
    threadStorageFilePreviewQueryKeyPrefix(threadId),
  ];
}

function dirtyAllThreadStorageQueries(): QueryKey[] {
  return [
    allThreadStorageFilesQueryKeyPrefix(),
    allThreadStorageLocationsQueryKeyPrefix(),
    allThreadStoragePathsQueryKeyPrefix(),
    allThreadStorageFilePreviewQueryKeyPrefix(),
  ];
}

function dirtyHostAvailabilityQueries(): QueryKey[] {
  return [hostsQueryKey(), allHostQueryKeyPrefix()];
}

function dirtySystemConfigQueries({ queryClient }: RealtimeDirtyContext): void {
  invalidateQueryKeysWithoutCancelingActiveFetches({
    queryClient,
    queryKeys: [
      systemConfigQueryKey(),
      systemAiServicesQueryKey(),
      allSystemThemesQueryKeyPrefix(),
    ],
  });
}

function dirtyMachineEnvironmentQueries({
  queryClient,
}: RealtimeDirtyContext): void {
  invalidateQueryKeysWithoutCancelingActiveFetches({
    queryClient,
    queryKeys: [allMachineEnvironmentQueryKeyPrefix()],
  });
}

function dirtyServerMoveStatusQueries(): QueryKey[] {
  return [serverMoveStatusQueryKey()];
}

function dirtyAppUpdateStatusQueries(): QueryKey[] {
  return [systemAppUpdateQueryKey()];
}

function dirtyPluginInstallJobQueries(): QueryKey[] {
  return [pluginInstallJobsQueryKey()];
}

function dirtyAllThreadTimelineQueries(): QueryKey[] {
  return getThreadTimelineInvalidationQueryKeys({ threadId: undefined });
}

function dirtySystemProviderQueries(): QueryKey[] {
  return [allSystemProvidersQueryKeyPrefix()];
}

function dirtySystemExecutionOptionQueries(): QueryKey[] {
  return [allSystemExecutionOptionsQueryKeyPrefix()];
}

function dirtyHostSystemExecutionOptionQueries({
  hostId,
  queryClient,
}: HostRealtimeDirtyContext): QueryKey[] | void {
  if (hostId === undefined) return [allSystemExecutionOptionsQueryKeyPrefix()];
  void invalidateSystemExecutionOptions({ hostId, queryClient });
}

function dirtyHostProviderCliInstallJobQueries({
  hostId,
}: HostRealtimeDirtyContext): QueryKey[] {
  return [
    hostId === undefined
      ? allHostProviderCliInstallJobsQueryKeyPrefix()
      : hostProviderCliInstallJobsQueryKey(hostId),
  ];
}

function dirtyHostProviderCliStatusQueries({
  hostId,
}: HostRealtimeDirtyContext): QueryKey[] {
  return [
    hostId === undefined
      ? allHostProviderCliStatusQueryKeyPrefix()
      : hostProviderCliStatusQueryKey(hostId),
  ];
}

function dirtyPluginContributionQueries(): QueryKey[] {
  return [allPluginContributionsQueryKeyPrefix()];
}

function dirtyProjectCommandCatalogQueries(): QueryKey[] {
  return [allProjectCommandsQueryKeyPrefix()];
}

function dirtyPluginManagementQueries({
  queryClient,
}: RealtimeDirtyContext): QueryKey[] {
  markPluginShellSummaryChanged(queryClient);
  return [
    allPluginListQueryKeyPrefix(),
    allPluginSettingsViewQueryKeyPrefix(),
    allPluginSettingsQueryKeyPrefix(),
    allPluginSourceQueryKeyPrefix(),
    allPluginCatalogSearchQueryKeyPrefix(),
    pluginMarketplacesQueryKey(),
    pluginSafeModeQueryKey(),
  ];
}

function dirtyEnvironmentProviderQueries(): QueryKey[] {
  return [systemEnvironmentProvidersQueryKey()];
}

function reconcilePluginFrontendBundles(): void {
  schedulePluginFrontendReconcile();
}
