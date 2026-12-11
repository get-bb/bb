import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryObserverResult,
} from "@tanstack/react-query";
import type { ThreadTimelineResponse, TimelineRow } from "@bb/server-contract";
import {
  appendPendingSteerRows,
  areTimelinePaginationCursorsEqual,
  buildLoadedTimelineState,
  mergeLoadedTimelineWithLatest,
  prependOlderTimelineRows,
  recoverLoadedTimelineAfterStaleCursor,
  releaseLoadedRowsAboveLatestWindow,
  resolveLoadedTimelineSurfaceKey,
  type LoadedTimelineState,
} from "@bb/client-core";
import {
  hasThreadTimelineUnseenEvents,
  subscribeThreadTimelineUnseenEvents,
} from "@/hooks/cache-owners/thread-timeline-unseen-events";
import { useConnectionAwareQueryState } from "@/hooks/queries/connection-aware-query-state";
import { threadTimelineQueryKey } from "@/hooks/queries/query-keys";
import { isTransientReadError } from "@/hooks/queries/query-helpers";
import { useThreadTimeline } from "@/hooks/queries/thread-detail-queries";
import { BbHttpError, sdk } from "@/lib/sdk";

type TimelineQueryResultProp =
  keyof QueryObserverResult<ThreadTimelineResponse>;

const TIMELINE_CONTROLLER_PROPS_WITH_ROWS: TimelineQueryResultProp[] = [
  "data",
  "error",
  "isLoading",
  "isLoadingError",
];

export const TIMELINE_CONTROLLER_PROPS_WITHOUT_ROWS: TimelineQueryResultProp[] =
  [...TIMELINE_CONTROLLER_PROPS_WITH_ROWS, "isFetching"];

interface UseThreadTimelineControllerArgs {
  enabled?: boolean;
  surfaceKey?: string;
  threadId: string;
}

export interface UseThreadTimelineControllerResult {
  activePromptMode: ThreadTimelineResponse["activePromptMode"];
  activeThinking: ThreadTimelineResponse["activeThinking"];
  activeWorkflows: ThreadTimelineResponse["activeWorkflows"];
  activeBackgroundCommands: ThreadTimelineResponse["activeBackgroundCommands"];
  contextBoundarySeq: ThreadTimelineResponse["contextBoundarySeq"];
  contextWindowUsage: ThreadTimelineResponse["contextWindowUsage"];
  providerCommands: ThreadTimelineResponse["providerCommands"];
  sessionOptions: ThreadTimelineResponse["sessionOptions"];
  modelFallback: ThreadTimelineResponse["modelFallback"];
  hasOlderTimelineRows: boolean;
  isCatchingUpTimeline: boolean;
  isLoadingOlderTimelineRows: boolean;
  loadOlderTimelineRows: () => Promise<void>;
  releaseRowsAboveLatestWindow: () => void;
  pendingTodos: ThreadTimelineResponse["pendingTodos"];
  timelineError: Error | null;
  timelineLoading: boolean;
  timelineRows: TimelineRow[];
}

interface LoadedTimelineTracker {
  latestTimeline: ThreadTimelineResponse | undefined;
  loaded: LoadedTimelineState;
}

interface ReconcileLoadedTimelineArgs {
  current: LoadedTimelineState;
  latestTimeline: ThreadTimelineResponse | undefined;
  surfaceKey: string;
}

const MAX_RETAINED_LOADED_TIMELINES = 8;
const retainedLoadedTimelines = new WeakMap<
  QueryClient,
  Map<string, LoadedTimelineState>
>();

function retainedLoadedTimeline(
  queryClient: QueryClient,
  surfaceKey: string,
): LoadedTimelineState | undefined {
  return retainedLoadedTimelines.get(queryClient)?.get(surfaceKey);
}

function retainLoadedTimeline(
  queryClient: QueryClient,
  loaded: LoadedTimelineState,
): void {
  let retained = retainedLoadedTimelines.get(queryClient);
  if (retained === undefined) {
    retained = new Map();
    retainedLoadedTimelines.set(queryClient, retained);
  }
  retained.delete(loaded.surfaceKey);
  retained.set(loaded.surfaceKey, loaded);
  while (retained.size > MAX_RETAINED_LOADED_TIMELINES) {
    const oldest = retained.keys().next().value;
    if (oldest === undefined) break;
    retained.delete(oldest);
  }
}

function isStaleTimelinePaginationCursorError(error: Error): boolean {
  return (
    error instanceof BbHttpError &&
    error.status === 400 &&
    error.code === "invalid_request"
  );
}

function buildEmptyLoadedTimelineState(
  surfaceKey: string,
): LoadedTimelineState {
  return buildLoadedTimelineState({
    historySnapshot: null,
    latestWindowEndSequence: null,
    latestRows: [],
    olderCursor: null,
    surfaceKey,
  });
}

function reconcileLoadedTimeline({
  current,
  latestTimeline,
  surfaceKey,
}: ReconcileLoadedTimelineArgs): LoadedTimelineState {
  if (!latestTimeline) {
    return current.surfaceKey === surfaceKey
      ? current
      : buildEmptyLoadedTimelineState(surfaceKey);
  }

  return mergeLoadedTimelineWithLatest({
    current,
    latestTimeline,
    surfaceKey,
  });
}

async function loadOlderTimelinePage({
  latestTimeline,
  nextOlderCursor,
  refetchLatestTimeline,
  setIsLoadingOlderTimelineRows,
  surfaceKey,
  threadId,
  updateLoadedTimeline,
}: {
  latestTimeline: ThreadTimelineResponse | undefined;
  nextOlderCursor: NonNullable<LoadedTimelineState["olderCursor"]>;
  refetchLatestTimeline: () => Promise<{
    data: ThreadTimelineResponse | undefined;
  }>;
  setIsLoadingOlderTimelineRows: (isLoading: boolean) => void;
  surfaceKey: string;
  threadId: string;
  updateLoadedTimeline: (
    update: (current: LoadedTimelineState) => LoadedTimelineState,
  ) => void;
}): Promise<void> {
  setIsLoadingOlderTimelineRows(true);
  try {
    const response = await sdk.threads.timeline({
      beforeAnchorId: nextOlderCursor.anchorId,
      beforeAnchorSeq: String(nextOlderCursor.anchorSeq),
      deferContent: "true",
      threadId,
    });
    const olderRows = [...response.rows];
    updateLoadedTimeline((current) => {
      if (
        current.surfaceKey !== surfaceKey ||
        !areTimelinePaginationCursorsEqual({
          left: current.olderCursor,
          right: nextOlderCursor,
        })
      ) {
        return current;
      }
      return {
        ...current,
        olderCursor: response.timelinePage.olderCursor,
        rows: prependOlderTimelineRows({
          loadedRows: current.rows,
          olderRows,
        }),
        scrollbackBoundarySeq: Math.max(
          current.scrollbackBoundarySeq ?? 0,
          nextOlderCursor.anchorSeq,
        ),
      };
    });
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !isStaleTimelinePaginationCursorError(error)
    ) {
      throw error;
    }

    const latestTimelineResult = await refetchLatestTimeline();
    const recoveredLatestTimeline = latestTimelineResult.data ?? latestTimeline;
    updateLoadedTimeline((current) => {
      if (current.surfaceKey !== surfaceKey) {
        return current;
      }
      if (!recoveredLatestTimeline) {
        return {
          ...current,
          olderCursor: null,
        };
      }
      return recoverLoadedTimelineAfterStaleCursor({
        current,
        latestTimeline: recoveredLatestTimeline,
        surfaceKey,
      });
    });
  } finally {
    setIsLoadingOlderTimelineRows(false);
  }
}

export function useThreadTimelineController({
  enabled = true,
  surfaceKey: explicitSurfaceKey,
  threadId,
}: UseThreadTimelineControllerArgs): UseThreadTimelineControllerResult {
  const queryClient = useQueryClient();
  const notifyOnChangeProps = useCallback((): TimelineQueryResultProp[] => {
    if (hasThreadTimelineUnseenEvents(queryClient, threadId)) {
      return TIMELINE_CONTROLLER_PROPS_WITHOUT_ROWS;
    }
    const cachedTimeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey(threadId),
    );
    return cachedTimeline !== undefined && cachedTimeline.rows.length > 0
      ? TIMELINE_CONTROLLER_PROPS_WITH_ROWS
      : TIMELINE_CONTROLLER_PROPS_WITHOUT_ROWS;
  }, [queryClient, threadId]);
  const latestTimelineQuery = useThreadTimeline(threadId, {
    enabled,
    notifyOnChangeProps,
    refetchOnMount: true,
  });
  const latestTimeline = latestTimelineQuery.data;
  const surfaceKey = resolveLoadedTimelineSurfaceKey(
    explicitSurfaceKey ?? threadId,
    latestTimeline,
  );
  const [loadedTimelineTracker, setLoadedTimelineTracker] =
    useState<LoadedTimelineTracker>(() => ({
      latestTimeline,
      loaded: reconcileLoadedTimeline({
        current:
          retainedLoadedTimeline(queryClient, surfaceKey) ??
          buildEmptyLoadedTimelineState(surfaceKey),
        latestTimeline,
        surfaceKey,
      }),
    }));
  let loadedTimeline = loadedTimelineTracker.loaded;
  if (
    loadedTimelineTracker.latestTimeline !== latestTimeline ||
    loadedTimeline.surfaceKey !== surfaceKey
  ) {
    loadedTimeline = reconcileLoadedTimeline({
      current:
        loadedTimeline.surfaceKey === surfaceKey
          ? loadedTimeline
          : (retainedLoadedTimeline(queryClient, surfaceKey) ?? loadedTimeline),
      latestTimeline,
      surfaceKey,
    });
    setLoadedTimelineTracker({ latestTimeline, loaded: loadedTimeline });
  }
  useEffect(() => {
    retainLoadedTimeline(queryClient, loadedTimeline);
  }, [loadedTimeline, queryClient]);
  const updateLoadedTimeline = useCallback(
    (update: (current: LoadedTimelineState) => LoadedTimelineState) => {
      setLoadedTimelineTracker((current) => {
        const loaded = update(current.loaded);
        return loaded === current.loaded ? current : { ...current, loaded };
      });
    },
    [],
  );
  const [isLoadingOlderTimelineRows, setIsLoadingOlderTimelineRows] =
    useState(false);
  const refetchLatestTimeline = latestTimelineQuery.refetch;

  const nextOlderCursor =
    loadedTimeline.surfaceKey === surfaceKey
      ? loadedTimeline.olderCursor
      : null;
  const hasOlderTimelineRows = nextOlderCursor !== null;
  const loadOlderTimelineRows = useCallback((): Promise<void> => {
    if (
      !enabled ||
      !nextOlderCursor ||
      !threadId ||
      isLoadingOlderTimelineRows
    ) {
      return Promise.resolve();
    }

    return loadOlderTimelinePage({
      latestTimeline,
      nextOlderCursor,
      refetchLatestTimeline,
      setIsLoadingOlderTimelineRows,
      surfaceKey,
      threadId,
      updateLoadedTimeline,
    });
  }, [
    enabled,
    isLoadingOlderTimelineRows,
    latestTimeline,
    nextOlderCursor,
    refetchLatestTimeline,
    surfaceKey,
    threadId,
    updateLoadedTimeline,
  ]);
  const releaseRowsAboveLatestWindow = useCallback(() => {
    if (latestTimeline === undefined) return;
    updateLoadedTimeline((current) =>
      releaseLoadedRowsAboveLatestWindow({
        current,
        latestTimeline,
        surfaceKey,
      }),
    );
  }, [latestTimeline, surfaceKey, updateLoadedTimeline]);
  const loadedRows =
    loadedTimeline.surfaceKey === surfaceKey && loadedTimeline.rows.length > 0
      ? loadedTimeline.rows
      : (latestTimeline?.rows ?? []);
  const timelineRows = appendPendingSteerRows(
    loadedRows,
    latestTimeline?.pendingSteers ?? [],
  );
  const hasResolvedTimeline =
    latestTimelineQuery.data !== undefined || timelineRows.length > 0;
  const timelineQueryState = useConnectionAwareQueryState({
    hasResolvedData: hasResolvedTimeline,
    isFetching: latestTimelineQuery.isFetching,
    isLoadingError: latestTimelineQuery.isLoadingError,
    isRecoverableLoadingError: isTransientReadError(latestTimelineQuery.error),
  });
  const timelineLoading =
    latestTimelineQuery.isLoading ||
    (!hasResolvedTimeline &&
      (timelineQueryState.status === "loading" ||
        latestTimelineQuery.isFetching));
  const hasUnseenTimelineEvents = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        subscribeThreadTimelineUnseenEvents(queryClient, threadId, listener),
      [queryClient, threadId],
    ),
    () => hasThreadTimelineUnseenEvents(queryClient, threadId),
  );
  const isCatchingUpTimeline =
    enabled && hasUnseenTimelineEvents && timelineRows.length > 0;
  const timelineError =
    timelineLoading || timelineQueryState.status !== "unavailable"
      ? null
      : latestTimelineQuery.error;

  return {
    activePromptMode: latestTimeline?.activePromptMode ?? null,
    activeThinking: latestTimeline?.activeThinking ?? null,
    activeWorkflows: latestTimeline?.activeWorkflows ?? [],
    activeBackgroundCommands: latestTimeline?.activeBackgroundCommands ?? [],
    contextBoundarySeq: latestTimeline?.contextBoundarySeq ?? null,
    contextWindowUsage: latestTimeline?.contextWindowUsage,
    providerCommands: latestTimeline?.providerCommands ?? null,
    sessionOptions: latestTimeline?.sessionOptions ?? null,
    modelFallback: latestTimeline?.modelFallback ?? null,
    hasOlderTimelineRows,
    isCatchingUpTimeline,
    isLoadingOlderTimelineRows,
    loadOlderTimelineRows,
    releaseRowsAboveLatestWindow,
    pendingTodos: latestTimeline?.pendingTodos ?? null,
    timelineError,
    timelineLoading,
    timelineRows,
  };
}
