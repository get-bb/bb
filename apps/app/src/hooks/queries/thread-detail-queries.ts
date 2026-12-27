import { prependOlderTimelineRows } from "@bb/client-core";
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type NotifyOnChangeProps,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import { useMediaQuery } from "@bb/shared-ui/hooks/use-media-query";
import type {
  PromptHistoryResponse,
  TimelineRow,
  TimelineTurnSummaryDetailsResponse,
} from "@bb/server-contract";
import { sdk } from "@bb/app-kit/sdk";
import {
  useThreadDetailRealtimeSubscription,
  useThreadTimelineRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import { PROMPT_HISTORY_STALE_TIME_MS, requireThreadId } from "./query-helpers";
import { HEAVY_PAYLOAD_QUERY_POLICY } from "./query-policies";
import {
  threadPromptHistoryQueryKey,
  threadTimelineTurnSummaryDetailsQueryKey,
  type ThreadTimelineTurnSummaryDetailsQueryIdentity,
} from "./query-keys";
import { COMPACT_THREAD_TIMELINE_SEGMENT_LIMIT } from "../cache-owners/thread-timeline-push-owner";
import { touchThreadOpenCache } from "../cache-owners/thread-open-cache-owner";
import {
  threadTimelineQueryOptions,
  type ThreadTimelineQueryOptions,
} from "./thread-panel-queries";
import type { QueryOptions } from "./thread-queries";

type ThreadTimelineTurnSummaryDetailsQueryOptions = QueryOptions;

type ThreadPromptHistoryQueryOptions = QueryOptions;

export function useThreadPromptHistory(
  id: string,
  options?: ThreadPromptHistoryQueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });

  return useQuery<PromptHistoryResponse>({
    queryKey: threadPromptHistoryQueryKey(id),
    queryFn: ({ signal }) =>
      sdk.threads.promptHistory({
        threadId: requireThreadId(id, "useThreadPromptHistory"),
        signal,
      }),
    enabled,
    refetchOnMount: options?.refetchOnMount ?? true,
    staleTime: options?.staleTime ?? PROMPT_HISTORY_STALE_TIME_MS,
  });
}

export function useThreadTimeline(
  id: string,
  options?: ThreadTimelineQueryOptions,
) {
  const queryClient = useQueryClient();
  const enabled = (options?.enabled ?? true) && Boolean(id);
  const compactViewport = useMediaQuery(COMPACT_VIEWPORT_QUERY);
  useThreadDetailRealtimeSubscription(id, { enabled });
  useThreadTimelineRealtimeSubscription(id, {
    deferContent: true,
    enabled,
    segmentLimit: compactViewport
      ? COMPACT_THREAD_TIMELINE_SEGMENT_LIMIT
      : null,
  });
  useEffect(() => {
    if (enabled) {
      touchThreadOpenCache(queryClient, id);
    }
  }, [enabled, id, queryClient]);
  return useQuery(threadTimelineQueryOptions(queryClient, id, options));
}

const NO_TIMELINE_RESULT_PROPS: NotifyOnChangeProps = [];

export function useThreadTimelineSubscription(
  id: string,
  options: { enabled: boolean },
): void {
  useThreadTimeline(id, {
    enabled: options.enabled,
    notifyOnChangeProps: NO_TIMELINE_RESULT_PROPS,
  });
}

function mergeTimelineTurnSummaryDetailsPages(
  data: InfiniteData<TimelineTurnSummaryDetailsResponse, string | undefined>,
): TimelineRow[] {
  const [latest, ...olderPages] = data.pages;
  let rows = latest?.rows ?? [];
  for (const older of olderPages) {
    rows = prependOlderTimelineRows({
      olderRows: older.rows,
      loadedRows: rows,
    });
  }
  return rows;
}

function threadTimelineTurnSummaryDetailsQueryOptions(
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
) {
  return infiniteQueryOptions<
    TimelineTurnSummaryDetailsResponse,
    Error,
    TimelineRow[],
    ReturnType<typeof threadTimelineTurnSummaryDetailsQueryKey>,
    string | undefined
  >({
    queryKey: threadTimelineTurnSummaryDetailsQueryKey(identity),
    queryFn: ({ pageParam, signal }) =>
      sdk.threads.timelineTurnSummaryDetails({
        threadId: requireThreadId(
          identity.threadId,
          "useThreadTimelineTurnSummaryDetails",
        ),
        sourceSeqEnd: String(identity.sourceSeqEnd),
        sourceSeqStart: String(identity.sourceSeqStart),
        turnId: identity.turnId,
        deferContent: "true",
        ...(identity.itemId === null ? {} : { itemId: identity.itemId }),
        ...(pageParam === undefined ? {} : { beforeCursor: pageParam }),
        signal,
      }),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.olderCursor ?? undefined,
    select: mergeTimelineTurnSummaryDetailsPages,
    meta: {
      errorMessage: "Failed to load turn summary details.",
      showErrorToast: false,
    },
    staleTime: Infinity,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}

export function prefetchThreadTimelineTurnSummaryDetails(
  queryClient: QueryClient,
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
): void {
  if (!identity.threadId || !identity.turnId) {
    return;
  }
  void queryClient.prefetchInfiniteQuery(
    threadTimelineTurnSummaryDetailsQueryOptions(identity),
  );
}

export function useThreadTimelineTurnSummaryDetails(
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
  options?: ThreadTimelineTurnSummaryDetailsQueryOptions,
) {
  return useInfiniteQuery({
    ...threadTimelineTurnSummaryDetailsQueryOptions(identity),
    enabled:
      (options?.enabled ?? true) &&
      Boolean(identity.threadId) &&
      Boolean(identity.turnId),
    refetchOnMount: options?.refetchOnMount ?? true,
    staleTime: options?.staleTime ?? Infinity,
    placeholderData: (previous, previousQuery) => {
      const previousKey = previousQuery?.queryKey;
      return previousKey?.[1] === identity.threadId &&
        previousKey[2] === identity.turnId &&
        previousKey[5] === identity.itemId
        ? previous
        : undefined;
    },
  });
}
