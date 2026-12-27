import { queryOptions, useQuery } from "@tanstack/react-query";
import type { ThreadListResponse } from "@bb/server-contract";
import { useThreadListRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { sdk } from "@bb/app-kit/sdk";
import { threadListQueryKey } from "./query-keys";
import { THREAD_LIST_STALE_TIME_MS } from "./thread-queries";
import { THREAD_SEARCH_LIMIT_PER_GROUP } from "./thread-search-queries";

export function paletteRecentArchivedThreadsQueryOptions({
  enabled,
}: {
  enabled: boolean;
}) {
  const filters = {
    archived: true,
    limit: THREAD_SEARCH_LIMIT_PER_GROUP,
  };
  return queryOptions<ThreadListResponse>({
    queryKey: threadListQueryKey(filters),
    queryFn: ({ signal }) => sdk.threads.list({ ...filters, signal }),
    enabled,
    staleTime: THREAD_LIST_STALE_TIME_MS,
  });
}

export function usePaletteRecentArchivedThreads({
  enabled,
}: {
  enabled: boolean;
}) {
  useThreadListRealtimeSubscription({ enabled });
  return useQuery(paletteRecentArchivedThreadsQueryOptions({ enabled }));
}
