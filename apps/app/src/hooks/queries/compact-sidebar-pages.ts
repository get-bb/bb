import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { ThreadListEntry } from "@bb/domain";
import {
  DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
  type SidebarBootstrapResponse,
  type SidebarThreadPageResponse,
} from "@bb/server-contract";
import { useCallback, useEffect, useMemo } from "react";
import { sdk } from "@bb/app-kit/sdk";
import {
  compactSidebarNavigationQueryKey,
  compactSidebarPagesQueryKey,
} from "./query-keys";
import { readCachedCompactSidebarBootstrap } from "@/lib/sidebar-bootstrap-cache";

type SidebarExtraPage = SidebarThreadPageResponse & {
  startCursor: string | null;
};
type SidebarExtraPages = InfiniteData<SidebarExtraPage>;

function readCompactSidebarBootstrap(
  queryClient: QueryClient,
  limit = DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
) {
  return (
    queryClient.getQueryData<SidebarBootstrapResponse>(
      compactSidebarNavigationQueryKey(limit),
    ) ??
    (limit === DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT
      ? readCachedCompactSidebarBootstrap()
      : null) ??
    undefined
  );
}

function compactSidebarPageOptions(cursor: string | null, limit: number) {
  return infiniteQueryOptions({
    queryKey: compactSidebarPagesQueryKey(limit),
    initialPageParam: null as string | null,
    queryFn: async ({
      client,
      signal,
      pageParam,
    }): Promise<SidebarExtraPage> => {
      const startCursor =
        pageParam === null
          ? (readCompactSidebarBootstrap(client, limit)?.page?.nextCursor ??
            null)
          : null;
      const next = pageParam ?? startCursor;
      if (next === null) return { startCursor, nextCursor: null, threads: [] };
      return {
        ...(await sdk.threads.sidebarPage({ cursor: next, limit, signal })),
        startCursor,
      };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (query) => cursor !== null && query.state.data !== undefined,
    staleTime: Infinity,
  });
}

const mergedByNavigation = new WeakMap<
  SidebarBootstrapResponse,
  WeakMap<SidebarExtraPages, SidebarBootstrapResponse>
>();

export function mergeSidebarThreadPages(
  navigation: SidebarBootstrapResponse,
  extra: SidebarExtraPages | undefined,
): SidebarBootstrapResponse {
  if (extra === undefined) return navigation;
  let cache = mergedByNavigation.get(navigation);
  if (cache === undefined) {
    cache = new WeakMap();
    mergedByNavigation.set(navigation, cache);
  }
  const cached = cache.get(extra);
  if (cached !== undefined) return cached;
  const byProject = new Map<string, ThreadListEntry[]>();
  const seen = new Set<string>();
  for (const project of [...navigation.projects, navigation.personalProject]) {
    for (const thread of project.threads) seen.add(thread.id);
  }
  for (const page of extra.pages) {
    for (const thread of page.threads) {
      if (seen.has(thread.id)) continue;
      seen.add(thread.id);
      const bucket = byProject.get(thread.projectId);
      if (bucket === undefined) byProject.set(thread.projectId, [thread]);
      else bucket.push(thread);
    }
  }
  const mergeProject = (
    project: SidebarBootstrapResponse["personalProject"],
  ) => {
    const threads = byProject.get(project.id);
    return threads
      ? { ...project, threads: [...project.threads, ...threads] }
      : project;
  };
  const merged = {
    ...navigation,
    projects: navigation.projects.map(mergeProject),
    personalProject: mergeProject(navigation.personalProject),
  };
  cache.set(extra, merged);
  return merged;
}

export function readCompactSidebarNavigation(
  queryClient: QueryClient,
): SidebarBootstrapResponse | undefined {
  const navigation = readCompactSidebarBootstrap(queryClient);
  if (navigation === undefined) return undefined;
  const cursor = navigation.page?.nextCursor;
  return cursor == null
    ? navigation
    : mergeSidebarThreadPages(
        navigation,
        queryClient.getQueryData<SidebarExtraPages>(
          compactSidebarPagesQueryKey(),
        ),
      );
}

export function useCompactSidebarPages(
  navigation: SidebarBootstrapResponse | undefined,
  limit = DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
) {
  const cursor = navigation?.page?.nextCursor ?? null;
  const query = useInfiniteQuery(compactSidebarPageOptions(cursor, limit));
  const fetch = query.fetchNextPage;
  const refetch = query.refetch;
  const hasMoved =
    cursor !== null &&
    query.data !== undefined &&
    query.data.pages[0]?.startCursor !== cursor;
  useEffect(() => {
    if (hasMoved && !query.isFetching && !query.isError) {
      void refetch({ cancelRefetch: false });
    }
  }, [hasMoved, query.isFetching, query.isError, refetch]);
  const fetchNextPage = useCallback(async () => {
    if (cursor === null) return;
    if (hasMoved) await refetch({ cancelRefetch: false });
    else await fetch({ cancelRefetch: false });
  }, [cursor, fetch, hasMoved, refetch]);
  const data = useMemo(
    () =>
      navigation === undefined || cursor === null
        ? navigation
        : mergeSidebarThreadPages(navigation, query.data),
    [cursor, navigation, query.data],
  );
  return {
    data,
    fetchNextPage,
    hasNextPage:
      cursor !== null &&
      (query.data === undefined || hasMoved || query.hasNextPage),
    isFetchingNextPage: query.isFetching,
    isFetchNextPageError: query.isError,
  };
}
