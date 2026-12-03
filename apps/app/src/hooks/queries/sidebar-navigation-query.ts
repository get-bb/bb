import {
  queryOptions,
  replaceEqualDeep,
  useQuery,
} from "@tanstack/react-query";
import { useCallback } from "react";
import { PERSONAL_PROJECT_ID, type ThreadListEntry } from "@bb/domain";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { listSidebarNavigationThreads } from "@/hooks/cache-owners/query-cache";
import { apiClient } from "@/lib/api-server";
import { request } from "@/lib/api";
import {
  useEnvironmentListRealtimeSubscription,
  useHostListRealtimeSubscription,
  useProjectListRealtimeSubscription,
  useThreadListRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import type { QueryOptions } from "./query-helpers";
import { sidebarNavigationQueryKey } from "./query-keys";
import { REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY } from "./query-policies";
import {
  readCachedSidebarBootstrap,
  writeCachedSidebarBootstrap,
} from "@/lib/sidebar-bootstrap-cache";

let lastSidebarBootstrap: {
  etag: string;
  response: SidebarBootstrapResponse;
} | null = null;

export function resetSidebarNavigationRevalidationForTest(): void {
  lastSidebarBootstrap = null;
}

async function fetchSidebarNavigation(
  signal?: AbortSignal,
): Promise<SidebarBootstrapResponse> {
  const previous = lastSidebarBootstrap;
  const res: Response = await apiClient["sidebar-bootstrap"].$get(undefined, {
    headers: previous ? { "If-None-Match": previous.etag } : undefined,
    init: { cache: "no-cache", signal },
  });
  if (res?.status === 304 && previous !== null) {
    return previous.response;
  }

  const etag = res?.ok ? (res.headers?.get("etag") ?? null) : null;
  if (etag !== null && previous?.etag === etag) {
    void res.body?.cancel?.().catch(() => {});
    return previous.response;
  }

  const response = await request<SidebarBootstrapResponse>(
    Promise.resolve(res),
  );
  signal?.throwIfAborted();
  lastSidebarBootstrap = etag === null ? null : { etag, response };
  return response;
}

function shareSidebarNavigationData(
  previous: unknown,
  incoming: unknown,
): unknown {
  const bootstrap = lastSidebarBootstrap;
  if (bootstrap !== null && bootstrap.response === incoming) {
    bootstrap.response = replaceEqualDeep(previous, bootstrap.response);
    return bootstrap.response;
  }
  return replaceEqualDeep(previous, incoming);
}

export function useSidebarNavigation(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useEnvironmentListRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });
  useProjectListRealtimeSubscription({ enabled });
  useThreadListRealtimeSubscription({ enabled });

  return useQuery<SidebarBootstrapResponse>({
    queryKey: sidebarNavigationQueryKey(),
    queryFn: async ({ signal }) => {
      const previousResponse = lastSidebarBootstrap?.response;
      const response = await fetchSidebarNavigation(signal);
      if (response !== previousResponse) {
        writeCachedSidebarBootstrap(response);
      }
      return response;
    },
    structuralSharing: shareSidebarNavigationData,
    enabled,
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    placeholderData: () => readCachedSidebarBootstrap() ?? undefined,
  });
}

export function useProjectDisplayName(
  projectId: string | undefined,
): string | undefined {
  const { data } = useQuery<SidebarBootstrapResponse>({
    queryKey: sidebarNavigationQueryKey(),
    queryFn: ({ signal }) => fetchSidebarNavigation(signal),
    structuralSharing: shareSidebarNavigationData,
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    enabled: Boolean(projectId),
  });
  if (!data || !projectId) {
    return undefined;
  }
  if (projectId === PERSONAL_PROJECT_ID) {
    return data.personalProject.name;
  }
  return data.projects.find((project) => project.id === projectId)?.name;
}

export interface SidebarNavigationThreadSelection<T> {
  data: T | undefined;
  isBootstrapPending: boolean;
}

export function sidebarNavigationThreadSelectionQueryOptions<T>(
  selectFromNavigation: (navigation: SidebarBootstrapResponse) => T,
) {
  return queryOptions<SidebarBootstrapResponse, Error, T>({
    queryKey: sidebarNavigationQueryKey(),
    queryFn: ({ signal }) => fetchSidebarNavigation(signal),
    structuralSharing: shareSidebarNavigationData,
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    enabled: false,
    select: selectFromNavigation,
  });
}

export function toSidebarNavigationThreadSelection<T>(result: {
  data: T | undefined;
  isFetching: boolean;
}): SidebarNavigationThreadSelection<T> {
  const data = result.data;
  return {
    data,
    isBootstrapPending: data === undefined && result.isFetching,
  };
}

export function useSidebarNavigationThreadSelection<T>(
  select: (threads: ThreadListEntry[]) => T,
): SidebarNavigationThreadSelection<T> {
  const selectFromNavigation = useCallback(
    (navigation: SidebarBootstrapResponse) =>
      select(listSidebarNavigationThreads(navigation)),
    [select],
  );
  return toSidebarNavigationThreadSelection(
    useQuery(
      sidebarNavigationThreadSelectionQueryOptions(selectFromNavigation),
    ),
  );
}
