import {
  queryOptions,
  useQuery,
  type NotifyOnChangeProps,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  ThreadQueuedMessageListResponse,
  ThreadConversationOutlineResponse,
  ThreadStorageFileListResponse,
  ThreadStorageLocationResponse,
  ThreadStoragePathListResponse,
  ThreadTimelineResponse,
} from "@bb/server-contract";
import type { PathListOptions } from "@/lib/path-list-options";
import type { ThreadStorageFileListOptions } from "@/lib/thread-storage-files";
import { sdk } from "@bb/app-kit/sdk";
import { useThreadDetailRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { resolveThreadTimelinePlaceholder } from "./query-placeholders";
import {
  requireThreadId,
  shouldRetryTransientReadQuery,
  TRANSIENT_READ_RETRY_DELAY_MS,
} from "./query-helpers";
import { REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY } from "./query-policies";
import {
  threadQueuedMessagesQueryKey,
  threadStorageFilesQueryKey,
  threadStorageLocationQueryKey,
  threadStoragePathsQueryKey,
  threadConversationOutlineQueryKey,
  threadTimelineQueryKey,
  type ThreadConversationOutlineRole,
} from "./query-keys";
import { THREAD_OPEN_CACHE_GC_MS } from "../cache-owners/thread-open-cache-owner";

import { fetchThreadTimeline, type QueryOptions } from "./thread-queries";
export interface ThreadTimelineQueryOptions extends QueryOptions {
  notifyOnChangeProps?: NotifyOnChangeProps;
}

type ThreadConversationOutlineQueryOptions = QueryOptions;

type ThreadQueuedMessagesQueryOptions = QueryOptions;

export function threadQueuedMessagesQueryOptions(
  id: string,
  options?: ThreadQueuedMessagesQueryOptions,
) {
  return queryOptions<ThreadQueuedMessageListResponse>({
    queryKey: threadQueuedMessagesQueryKey(id),
    queryFn: ({ signal }) =>
      sdk.threads.queuedMessages.list({
        threadId: requireThreadId(id, "useThreadQueuedMessages"),
        signal,
      }),
    enabled: (options?.enabled ?? true) && Boolean(id),
    refetchOnMount:
      options?.refetchOnMount ?? ((query) => query.getObserversCount() === 1),
    refetchOnWindowFocus: true,
    staleTime: options?.staleTime,
  });
}

export function useThreadQueuedMessages(
  id: string,
  options?: ThreadQueuedMessagesQueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });
  return useQuery(threadQueuedMessagesQueryOptions(id, options));
}

export function useThreadStorageFiles(
  id: string,
  listOptions: ThreadStorageFileListOptions,
  options?: QueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });

  return useQuery<ThreadStorageFileListResponse>({
    queryKey: threadStorageFilesQueryKey(id, listOptions),
    queryFn: ({ signal }) => {
      const query = listOptions.query?.trim() ?? "";
      return sdk.threads.storageFiles({
        limit: String(listOptions.limit),
        ...(query.length > 0 ? { query } : {}),
        threadId: requireThreadId(id, "useThreadStorageFiles"),
        signal,
      });
    },
    enabled,
    ...REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY,
  });
}

export function threadStorageLocationQueryOptions(
  id: string,
  options?: QueryOptions,
) {
  return queryOptions<ThreadStorageLocationResponse>({
    queryKey: threadStorageLocationQueryKey(id),
    queryFn: ({ signal }) =>
      sdk.threads.storageLocation({
        threadId: requireThreadId(id, "useThreadStorageLocation"),
        signal,
      }),
    enabled: (options?.enabled ?? true) && Boolean(id),
    ...REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY,
  });
}

export function useThreadStorageLocation(id: string, options?: QueryOptions) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });
  return useQuery(threadStorageLocationQueryOptions(id, options));
}

export function useThreadStoragePaths(
  id: string,
  listOptions: PathListOptions,
  options?: QueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });

  return useQuery<ThreadStoragePathListResponse>({
    queryKey: threadStoragePathsQueryKey(id, listOptions),
    queryFn: ({ signal }) => {
      const query = listOptions.query?.trim() ?? "";
      return sdk.threads.storagePaths({
        includeDirectories: listOptions.includeDirectories ? "true" : "false",
        includeFiles: listOptions.includeFiles ? "true" : "false",
        limit: String(listOptions.limit),
        ...(query.length > 0 ? { query } : {}),
        threadId: requireThreadId(id, "useThreadStoragePaths"),
        signal,
      });
    },
    enabled,
    ...REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY,
    placeholderData: (previousData) => previousData,
  });
}

export function threadTimelineQueryOptions(
  queryClient: QueryClient,
  id: string,
  options?: ThreadTimelineQueryOptions,
) {
  return queryOptions<ThreadTimelineResponse>({
    queryKey: threadTimelineQueryKey(id),
    queryFn: async ({ signal }) => {
      const threadId = requireThreadId(id, "useThreadTimeline");
      return fetchThreadTimeline({
        queryClient,
        signal,
        threadId,
      });
    },
    enabled: (options?.enabled ?? true) && Boolean(id),
    gcTime: THREAD_OPEN_CACHE_GC_MS,
    ...(options?.notifyOnChangeProps === undefined
      ? {}
      : { notifyOnChangeProps: options.notifyOnChangeProps }),
    refetchOnMount: options?.refetchOnMount ?? true,
    ...(options?.staleTime === undefined
      ? {}
      : { staleTime: options.staleTime }),
    retry: shouldRetryTransientReadQuery,
    retryDelay: TRANSIENT_READ_RETRY_DELAY_MS,
    placeholderData: (previousData, previousQuery) =>
      resolveThreadTimelinePlaceholder(
        previousData,
        previousQuery?.queryKey,
        id,
      ),
  });
}

export function useThreadConversationOutline(
  id: string,
  role: ThreadConversationOutlineRole,
  options?: ThreadConversationOutlineQueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id);
  useThreadDetailRealtimeSubscription(id, { enabled });

  return useQuery<ThreadConversationOutlineResponse>({
    queryKey: threadConversationOutlineQueryKey(id, role),
    queryFn: async ({ signal }) => {
      const threadId = requireThreadId(id, "useThreadConversationOutline");
      return sdk.threads.conversationOutline({ threadId, role, signal });
    },
    enabled,
    refetchOnMount: options?.refetchOnMount ?? true,
    ...(options?.staleTime === undefined
      ? {}
      : { staleTime: options.staleTime }),
  });
}
