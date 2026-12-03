import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import type { QueryClient } from "@tanstack/react-query";
import { assertNever } from "@bb/core-ui";
import {
  createDebouncedCallbackScheduler,
  type ChangedMessage,
  type EnvironmentChangeKind,
  type HostChangeKind,
  type ProjectChangeKind,
  type SystemChangeKind,
  type ThreadEventType,
  type ThreadChangeMetadata,
  type ThreadChangeKind,
} from "@bb/domain";
import type {
  InstalledPlugin,
  RealtimeSubscriptionTarget,
} from "@bb/server-contract";
import { pluginListQueryKey } from "./queries/query-keys";
import {
  createResumeRealtimeQueryRefetch,
  invalidateRealtimeQueriesAfterServerReconnect,
  invalidateRealtimeQueriesFetchedBeforeInitialConnect,
  refetchErroredRealtimeQueriesOnInitialConnect,
} from "./cache-owners/system-cache-effects";
import { createBufferedEnvironmentInvalidator } from "./buffered-environment-invalidator";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  applyRealtimeThreadPatches,
  createFlushOncePredicate,
  disposeTrailingActiveRefetches,
  executeRealtimeDirtyHandlers,
  getCachedThreadEnvironmentId,
  invalidateSidebarNavigation,
  REALTIME_ENVIRONMENT_CHANGE_REGISTRY,
  REALTIME_HOST_CHANGE_REGISTRY,
  REALTIME_PROJECT_CHANGE_REGISTRY,
  REALTIME_SYSTEM_CHANGE_REGISTRY,
  REALTIME_THREAD_CHANGE_REGISTRY,
  partitionThreadChangesByFlushPriority,
} from "./cache-owners/realtime-cache-registry";

function detectCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

const ENVIRONMENT_INVALIDATION_DEBOUNCE_MS = 250;
const HIDDEN_SIDEBAR_REFRESH_DEBOUNCE_MS = 1_000;
const HIDDEN_SIDEBAR_REFRESH_MAX_WAIT_MS = 5_000;
const ENVIRONMENT_INVALIDATION_MAX_WAIT_MS = 500;
const WATCHED_ENVIRONMENT_CHANGE_KINDS: EnvironmentChangeKind[] = [
  "work-status-changed",
];

type RealtimeConnectedEvent =
  | { reconnected: false }
  | { reconnected: true; disconnectedAt: number };

interface RealtimeResumedEvent {
  releasedTargets: readonly RealtimeSubscriptionTarget[];
  wakeEpisode: number;
}

interface RealtimeCacheEffects {
  dispose: () => void;
  handleChanged: (message: ChangedMessage) => void;
  handleConnected: (event: RealtimeConnectedEvent) => void;
  handleResumed: (event: RealtimeResumedEvent) => void;
}

export interface RealtimeCacheEffectsVisibility {
  isDocumentVisible: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

interface RealtimeCacheEffectsOptions {
  queryClient: QueryClient;
  refreshSidebarWhileHidden?: boolean;
  visibility?: RealtimeCacheEffectsVisibility;
}

type TagsByScope = Map<string, Set<string> | null>;

interface DeferredNonThreadChanges {
  environmentKindsById: Map<string, Set<EnvironmentChangeKind>>;
  hostKinds: Set<HostChangeKind>;
  projectKindsById: Map<string | undefined, Set<ProjectChangeKind>>;
  systemKinds: Set<SystemChangeKind>;
}

interface ThreadChangeState {
  changedThreadKinds: Map<string, Set<ThreadChangeKind>>;
  globalChangeKinds: Set<ThreadChangeKind>;
  metadataByThreadId: Map<string, ThreadChangeMetadata>;
}

interface MergeThreadChangesArg {
  changes: readonly ThreadChangeKind[];
  state: ThreadChangeState;
  threadId: string;
}

interface EnvironmentArg {
  environmentId: string;
  queryClient: QueryClient;
}

interface RealtimeEnvironmentChangedArg extends EnvironmentArg {
  changeKinds: readonly EnvironmentChangeKind[];
}

function mergeEventTypes(
  current: readonly ThreadEventType[] | undefined,
  next: readonly ThreadEventType[] | undefined,
): readonly ThreadEventType[] | undefined {
  if (!current) {
    return next;
  }
  if (!next) {
    return current;
  }
  return Array.from(new Set([...current, ...next]));
}

interface MergeThreadChangeMetadataArgs {
  current: ThreadChangeMetadata | undefined;
  next: ThreadChangeMetadata;
  statusChanged: boolean;
}

function mergeThreadChangeMetadata({
  current,
  next,
  statusChanged,
}: MergeThreadChangeMetadataArgs): ThreadChangeMetadata {
  const eventTypes = mergeEventTypes(current?.eventTypes, next.eventTypes);
  const backgroundActivityChanged =
    next.backgroundActivityChanged ?? current?.backgroundActivityChanged;
  const hasPendingInteraction =
    next.hasPendingInteraction ?? current?.hasPendingInteraction;
  const projectId = next.projectId ?? current?.projectId;
  const statusChange = statusChanged
    ? next.statusChange
    : (next.statusChange ?? current?.statusChange);
  const metadata: ThreadChangeMetadata = {};
  const sequences = [current?.timelineSequence, next.timelineSequence].filter(
    (sequence): sequence is number => sequence !== undefined,
  );
  if (sequences.length > 0) {
    metadata.timelineSequence = Math.max(...sequences);
  }
  if (eventTypes) {
    metadata.eventTypes = eventTypes;
  }
  if (backgroundActivityChanged !== undefined) {
    metadata.backgroundActivityChanged = backgroundActivityChanged;
  }
  if (hasPendingInteraction !== undefined) {
    metadata.hasPendingInteraction = hasPendingInteraction;
  }
  if (projectId !== undefined) {
    metadata.projectId = projectId;
  }
  if (statusChange !== undefined) {
    metadata.statusChange = statusChange;
  }
  return metadata;
}

function createThreadChangeState(): ThreadChangeState {
  return {
    changedThreadKinds: new Map<string, Set<ThreadChangeKind>>(),
    globalChangeKinds: new Set<ThreadChangeKind>(),
    metadataByThreadId: new Map<string, ThreadChangeMetadata>(),
  };
}

function resetThreadChangeState(state: ThreadChangeState): void {
  state.changedThreadKinds.clear();
  state.globalChangeKinds.clear();
  state.metadataByThreadId.clear();
}

function mergeThreadChanges({
  changes,
  state,
  threadId,
}: MergeThreadChangesArg): void {
  let entry = state.changedThreadKinds.get(threadId);
  if (!entry) {
    entry = new Set<ThreadChangeKind>();
    state.changedThreadKinds.set(threadId, entry);
  }
  for (const change of changes) {
    entry.add(change);
  }
}

function flushThreadInvalidations(
  queryClient: QueryClient,
  state: ThreadChangeState,
): void {
  const flushOnce = createFlushOncePredicate();
  for (const changeKind of state.globalChangeKinds) {
    executeRealtimeDirtyHandlers({
      context: {
        backgroundActivityChanged: undefined,
        eventTypes: undefined,
        timelineSequence: undefined,
        flushOnce,
        hasPendingInteraction: undefined,
        projectId: undefined,
        queryClient,
        statusChange: undefined,
        threadId: undefined,
      },
      handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
    });
  }

  for (const [threadId, changeKinds] of state.changedThreadKinds) {
    const metadata = state.metadataByThreadId.get(threadId);
    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: {
          backgroundActivityChanged: metadata?.backgroundActivityChanged,
          eventTypes: metadata?.eventTypes,
          timelineSequence: metadata?.timelineSequence,
          flushOnce,
          hasPendingInteraction: metadata?.hasPendingInteraction,
          projectId: metadata?.projectId,
          queryClient,
          statusChange: metadata?.statusChange,
          threadId,
        },
        handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  }

  resetThreadChangeState(state);
}

interface ApplyImmediateThreadChangesArgs {
  changes: readonly ThreadChangeKind[];
  id: string | undefined;
  metadata: ThreadChangeMetadata | undefined;
  queryClient: QueryClient;
}

function applyImmediateThreadChanges({
  changes,
  id,
  metadata,
  queryClient,
}: ApplyImmediateThreadChangesArgs): void {
  const merged = metadata
    ? mergeThreadChangeMetadata({
        current: undefined,
        next: metadata,
        statusChanged: changes.includes("status-changed"),
      })
    : undefined;
  const flushOnce = createFlushOncePredicate();
  for (const changeKind of changes) {
    executeRealtimeDirtyHandlers({
      context: {
        backgroundActivityChanged: merged?.backgroundActivityChanged,
        eventTypes: merged?.eventTypes,
        timelineSequence: merged?.timelineSequence,
        flushOnce,
        hasPendingInteraction: merged?.hasPendingInteraction,
        projectId: merged?.projectId,
        queryClient,
        statusChange: merged?.statusChange,
        threadId: id,
      },
      handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
    });
  }
}

function recordThreadChange(
  state: ThreadChangeState,
  message: ChangedMessage,
): void {
  if (message.entity !== "thread") {
    return;
  }

  if (message.id) {
    mergeThreadChanges({
      changes: message.changes,
      state,
      threadId: message.id,
    });
    const statusChanged = message.changes.includes("status-changed");
    if (message.metadata || statusChanged) {
      state.metadataByThreadId.set(
        message.id,
        mergeThreadChangeMetadata({
          current: state.metadataByThreadId.get(message.id),
          next: message.metadata ?? {},
          statusChanged,
        }),
      );
    }
    return;
  }

  for (const change of message.changes) {
    state.globalChangeKinds.add(change);
  }
}

function invalidateRealtimeEnvironmentChange({
  changeKinds,
  environmentId,
  queryClient,
}: RealtimeEnvironmentChangedArg): void {
  for (const changeKind of changeKinds) {
    executeRealtimeDirtyHandlers({
      context: {
        environmentId,
        queryClient,
      },
      handlers: REALTIME_ENVIRONMENT_CHANGE_REGISTRY[changeKind].dirty,
    });
  }
}

function createDeferredNonThreadChanges(): DeferredNonThreadChanges {
  return {
    environmentKindsById: new Map(),
    hostKinds: new Set(),
    projectKindsById: new Map(),
    systemKinds: new Set(),
  };
}

function addAll<T>(target: Set<T>, values: readonly T[]): void {
  for (const value of values) {
    target.add(value);
  }
}

function mergeInto<K, V>(
  target: Map<K, Set<V>>,
  key: K,
  values: readonly V[],
): void {
  let entry = target.get(key);
  if (!entry) {
    entry = new Set<V>();
    target.set(key, entry);
  }
  addAll(entry, values);
}

function mergeTags(
  target: TagsByScope,
  scope: string,
  tags: Iterable<string> | null,
): void {
  const previous = target.get(scope);
  target.set(
    scope,
    previous === null || tags === null
      ? null
      : new Set([...(previous ?? []), ...tags]),
  );
}

function hasDeferredNonThreadChanges(
  deferred: DeferredNonThreadChanges,
): boolean {
  return (
    deferred.environmentKindsById.size > 0 ||
    deferred.hostKinds.size > 0 ||
    deferred.projectKindsById.size > 0 ||
    deferred.systemKinds.size > 0
  );
}

const DEFAULT_VISIBILITY: RealtimeCacheEffectsVisibility = {
  isDocumentVisible,
  subscribe: subscribeToDocumentVisibility,
};

export function createRealtimeCacheEffects({
  queryClient,
  refreshSidebarWhileHidden = false,
  visibility = DEFAULT_VISIBILITY,
}: RealtimeCacheEffectsOptions): RealtimeCacheEffects {
  const threadChangeState = createThreadChangeState();
  let hasDeferredThreadChanges = false;
  let initialPluginListFetch: Promise<InstalledPlugin[]> | undefined;
  const deferredNonThreadChanges = createDeferredNonThreadChanges();
  const invalidationScheduler = createDebouncedCallbackScheduler({
    ...(detectCoarsePointer()
      ? { debounceMs: 150, maxWaitMs: 400 }
      : { debounceMs: 50, maxWaitMs: 200 }),
    onFlush: () => {
      if (!visibility.isDocumentVisible()) {
        hasDeferredThreadChanges = true;
        return;
      }
      hasDeferredThreadChanges = false;
      flushThreadInvalidations(queryClient, threadChangeState);
    },
  });
  const hiddenSidebarRefreshScheduler = createDebouncedCallbackScheduler({
    debounceMs: HIDDEN_SIDEBAR_REFRESH_DEBOUNCE_MS,
    maxWaitMs: HIDDEN_SIDEBAR_REFRESH_MAX_WAIT_MS,
    onFlush: () => {
      if (visibility.isDocumentVisible()) {
        return;
      }
      invalidateSidebarNavigation(queryClient);
    },
  });
  const environmentInvalidator = createBufferedEnvironmentInvalidator({
    debounceMs: ENVIRONMENT_INVALIDATION_DEBOUNCE_MS,
    flushChangedEnvironmentIds: (changedEnvironments) => {
      if (!visibility.isDocumentVisible()) {
        for (const { changeKinds, environmentId } of changedEnvironments) {
          mergeInto(
            deferredNonThreadChanges.environmentKindsById,
            environmentId,
            changeKinds,
          );
        }
        return;
      }
      for (const { changeKinds, environmentId } of changedEnvironments) {
        invalidateRealtimeEnvironmentChange({
          changeKinds,
          environmentId,
          queryClient,
        });
      }
    },
    maxWaitMs: ENVIRONMENT_INVALIDATION_MAX_WAIT_MS,
  });

  const applyHostChanges = (
    hostId: string | undefined,
    changeKinds: Iterable<HostChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: { hostId, queryClient },
        handlers: REALTIME_HOST_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  };
  const applyProjectChanges = (
    projectId: string | undefined,
    changeKinds: Iterable<ProjectChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: { projectId, queryClient },
        handlers: REALTIME_PROJECT_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  };
  const applySystemChanges = (
    changeKinds: Iterable<SystemChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      const rule = REALTIME_SYSTEM_CHANGE_REGISTRY[changeKind];
      if (!rule) {
        continue;
      }
      if (changeKind === "plugins-changed") {
        initialPluginListFetch = undefined;
      }
      executeRealtimeDirtyHandlers({
        context: { queryClient },
        handlers: rule.dirty,
      });
    }
  };
  const recoverInitialPluginList = (): void => {
    const state = queryClient.getQueryState<InstalledPlugin[]>(
      pluginListQueryKey(true),
    );
    if (
      state?.status === "error" ||
      state?.data?.some(
        (plugin) => plugin.enabled && plugin.status === "starting",
      )
    ) {
      applySystemChanges(["plugins-changed"]);
    }
  };
  const applyOrDeferSystemChanges = (
    changeKinds: readonly SystemChangeKind[],
  ): void => {
    if (!visibility.isDocumentVisible()) {
      addAll(deferredNonThreadChanges.systemKinds, changeKinds);
      return;
    }
    applySystemChanges(changeKinds);
  };

  const deferredTags: TagsByScope = new Map();
  const wakeTags: TagsByScope = new Map();
  let wakeTagsQueued = false;
  const applyTags = (scope: string, tags: readonly string[] | null): void => {
    if (visibility.isDocumentVisible()) {
      void invalidateTags(queryClient, scope, tags);
      return;
    }
    mergeTags(deferredTags, scope, tags);
  };
  const catchUpTags = (scope: string, tags: Iterable<string> | null): void => {
    mergeTags(wakeTags, scope, tags);
    if (wakeTagsQueued) {
      return;
    }
    wakeTagsQueued = true;
    queueMicrotask(() => {
      wakeTagsQueued = false;
      for (const [wakeScope, scopeTags] of wakeTags) {
        void invalidateTags(
          queryClient,
          wakeScope,
          scopeTags === null ? null : [...scopeTags],
        );
      }
      wakeTags.clear();
    });
  };
  const refetchActiveRealtimeQueriesOnResume = createResumeRealtimeQueryRefetch(
    { queryClient },
  );
  const catchUpReleasedWatch = (target: RealtimeSubscriptionTarget): void => {
    switch (target.kind) {
      case "environment-detail":
        environmentInvalidator.markChanged(
          target.environmentId,
          WATCHED_ENVIRONMENT_CHANGE_KINDS,
        );
        return;
      case "thread-detail": {
        mergeThreadChanges({
          changes: ["storage-changed"],
          state: threadChangeState,
          threadId: target.threadId,
        });
        invalidationScheduler.schedule();
        const environmentId = getCachedThreadEnvironmentId({
          queryClient,
          threadId: target.threadId,
        });
        if (environmentId) {
          environmentInvalidator.markChanged(
            environmentId,
            WATCHED_ENVIRONMENT_CHANGE_KINDS,
          );
        }
        return;
      }
      case "plugin-read":
        catchUpTags(pluginTagScope(target.pluginId), null);
        return;
      case "thread-timeline":
      case "thread-list":
      case "project-list":
      case "project-detail":
      case "environment-list":
      case "host-list":
      case "host-detail":
      case "system":
      case "plugin":
        return;
      default:
        assertNever(target);
    }
  };
  const flushDeferredChanges = (): void => {
    for (const [scope, tags] of deferredTags) {
      catchUpTags(scope, tags);
    }
    deferredTags.clear();
    if (hasDeferredNonThreadChanges(deferredNonThreadChanges)) {
      const { environmentKindsById, hostKinds, projectKindsById, systemKinds } =
        deferredNonThreadChanges;
      for (const [environmentId, changeKinds] of environmentKindsById) {
        environmentInvalidator.markChanged(
          environmentId,
          Array.from(changeKinds),
        );
      }
      applyHostChanges(undefined, hostKinds);
      for (const [projectId, changeKinds] of projectKindsById) {
        applyProjectChanges(projectId, changeKinds);
      }
      applySystemChanges(systemKinds);
      environmentKindsById.clear();
      hostKinds.clear();
      projectKindsById.clear();
      systemKinds.clear();
    }
    if (hasDeferredThreadChanges) {
      invalidationScheduler.flush();
    }
  };

  const unsubscribeVisibility = visibility.subscribe(() => {
    if (visibility.isDocumentVisible()) {
      flushDeferredChanges();
    }
  });

  return {
    dispose: () => {
      initialPluginListFetch = undefined;
      unsubscribeVisibility();
      wakeTags.clear();
      invalidationScheduler.dispose();
      hiddenSidebarRefreshScheduler.dispose();
      environmentInvalidator.dispose();
      disposeTrailingActiveRefetches(queryClient);
      resetThreadChangeState(threadChangeState);
    },
    handleChanged: (message) => {
      const documentVisible = visibility.isDocumentVisible();
      switch (message.entity) {
        case "thread": {
          if (message.id) {
            applyRealtimeThreadPatches(message.changes, {
              hasPendingInteraction: message.metadata?.hasPendingInteraction,
              queryClient,
              statusChange: message.metadata?.statusChange,
              threadId: message.id,
            });
          }
          if (!documentVisible) {
            recordThreadChange(threadChangeState, message);
            hasDeferredThreadChanges = true;
            if (refreshSidebarWhileHidden) {
              hiddenSidebarRefreshScheduler.schedule();
            }
            break;
          }
          if (message.metadata?.eventTypes?.includes("turn/completed")) {
            recordThreadChange(threadChangeState, message);
            invalidationScheduler.flush();
            break;
          }
          const { debounced, immediate } =
            partitionThreadChangesByFlushPriority(message.changes);
          if (debounced) {
            recordThreadChange(threadChangeState, {
              ...message,
              changes: debounced,
            });
            invalidationScheduler.schedule();
          }
          if (immediate) {
            applyImmediateThreadChanges({
              changes: immediate,
              id: message.id,
              metadata: message.id ? message.metadata : undefined,
              queryClient,
            });
          }
          break;
        }
        case "environment":
          if (!message.id) {
            break;
          }
          if (!documentVisible) {
            mergeInto(
              deferredNonThreadChanges.environmentKindsById,
              message.id,
              message.changes,
            );
            break;
          }
          environmentInvalidator.markChanged(message.id, message.changes);
          break;
        case "host":
          if (!documentVisible) {
            addAll(deferredNonThreadChanges.hostKinds, message.changes);
            break;
          }
          applyHostChanges(message.id, message.changes);
          break;
        case "project":
          if (!documentVisible) {
            mergeInto(
              deferredNonThreadChanges.projectKindsById,
              message.id,
              message.changes,
            );
            break;
          }
          applyProjectChanges(message.id, message.changes);
          break;
        case "plugin":
          applyTags(pluginTagScope(message.pluginId), message.tags);
          break;
        case "system":
          applyOrDeferSystemChanges(message.changes);
          break;
        default:
          assertNever(message);
      }
    },
    handleConnected: (event) => {
      if (event.reconnected) {
        applySystemChanges(["plugins-changed"]);
        const pluginIds = new Set(
          queryClient
            .getQueryCache()
            .findAll({ queryKey: ["plugin-rpc"] })
            .map((query) => query.queryKey[1]),
        );
        for (const pluginId of pluginIds)
          if (typeof pluginId === "string")
            applyTags(pluginTagScope(pluginId), null);
        applyOrDeferSystemChanges(["ui-preferences-changed"]);
        invalidateRealtimeQueriesAfterServerReconnect({
          disconnectedAt: event.disconnectedAt,
          queryClient,
        });
        return;
      }
      const pluginListQuery = queryClient
        .getQueryCache()
        .find<InstalledPlugin[]>({ queryKey: pluginListQueryKey(true) });
      const pendingPluginList =
        pluginListQuery?.state.fetchStatus === "fetching"
          ? pluginListQuery.promise
          : undefined;
      if (pendingPluginList) {
        initialPluginListFetch = pendingPluginList;
        const recoverAfterFetch = () => {
          if (initialPluginListFetch !== pendingPluginList) return;
          initialPluginListFetch = undefined;
          recoverInitialPluginList();
        };
        void pendingPluginList.then(recoverAfterFetch, recoverAfterFetch);
      } else {
        recoverInitialPluginList();
      }
      refetchErroredRealtimeQueriesOnInitialConnect({ queryClient });
      invalidateRealtimeQueriesFetchedBeforeInitialConnect({
        connectedAt: Date.now(),
        queryClient,
      });
    },
    handleResumed: ({ releasedTargets, wakeEpisode }) => {
      if (!visibility.isDocumentVisible()) {
        return;
      }
      refetchActiveRealtimeQueriesOnResume(wakeEpisode);
      for (const target of releasedTargets) {
        catchUpReleasedWatch(target);
      }
    },
  };
}
