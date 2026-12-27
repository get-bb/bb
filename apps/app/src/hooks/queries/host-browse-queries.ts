import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import type {
  HostDirectoryListing,
  HostDiscoveredReposResponse,
} from "@bb/server-contract";
import { sdk } from "@bb/app-kit/sdk";
import {
  hostDirectoryQueryKey,
  hostDiscoveredReposQueryKey,
} from "./query-keys";
import type { QueryOptions } from "./query-helpers";

export function useHostDiscoveredRepos(
  hostId: string | null,
  options?: QueryOptions,
) {
  return useQuery<HostDiscoveredReposResponse>({
    queryKey: hostDiscoveredReposQueryKey(hostId),
    queryFn:
      hostId === null
        ? skipToken
        : ({ signal }) =>
            sdk.hosts.experimental_discoverRepos({ hostId, signal }),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useHostDirectory(hostId: string | null, path: string | null) {
  return useQuery<HostDirectoryListing>({
    queryKey: hostDirectoryQueryKey(hostId, path),
    queryFn: ({ signal }) =>
      sdk.hosts.directory({
        hostId: hostId as string,
        ...(path ? { path } : {}),
        signal,
      }),
    enabled: hostId != null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
