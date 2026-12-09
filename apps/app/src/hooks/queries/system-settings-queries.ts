import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  SystemCliCommandStatus,
  SystemCliSkillsStatusResponse,
  SystemMobileAppReleasesResponse,
  SystemServerServiceStatus,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { useSystemRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import {
  systemAiServicesQueryKey,
  systemCliCommandQueryKey,
  systemCliSkillsQueryKey,
  systemMobileAppReleasesQueryKey,
  systemServerServiceQueryKey,
  systemThemeQueryKey,
} from "./query-keys";
import type { QueryOptions } from "./query-helpers";
import { systemProviderCatalogQueryOptions } from "./system-queries";

function systemAiServicesQueryOptions() {
  return queryOptions({
    queryKey: systemAiServicesQueryKey(),
    queryFn: ({ signal }) => sdk.system.aiServices({ signal }),
    staleTime: 10_000,
  });
}

export function useSystemAiServices(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...systemAiServicesQueryOptions(),
    enabled,
  });
}

export function systemThemeQueryOptions(themeId: string) {
  return queryOptions({
    queryKey: systemThemeQueryKey(themeId),
    queryFn: ({ signal }) => sdk.theme.resolve({ signal, themeId }),
    staleTime: 60_000,
  });
}

export function useCliSkillsStatus(options?: QueryOptions) {
  return useQuery<SystemCliSkillsStatusResponse>({
    queryKey: systemCliSkillsQueryKey(),
    queryFn: ({ signal }) => sdk.system.cliSkillsStatus({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 30_000,
  });
}

export function useCliCommandStatus(options?: QueryOptions) {
  return useQuery<SystemCliCommandStatus>({
    queryKey: systemCliCommandQueryKey(),
    queryFn: ({ signal }) => sdk.system.experimental_cliCommand({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 30_000,
  });
}

const SERVER_SERVICE_PENDING_REFETCH_MS = 5_000;

export function useServerServiceStatus(options?: QueryOptions) {
  return useQuery<SystemServerServiceStatus>({
    queryKey: systemServerServiceQueryKey(),
    queryFn: ({ signal }) => sdk.system.experimental_serverService({ signal }),
    enabled: options?.enabled ?? true,
    refetchInterval: (query) =>
      query.state.data?.serviceFile != null &&
      query.state.data.state !== "running"
        ? SERVER_SERVICE_PENDING_REFETCH_MS
        : false,
    staleTime: 30_000,
  });
}

export function useMobileAppReleases(options?: QueryOptions) {
  return useQuery<SystemMobileAppReleasesResponse>({
    queryKey: systemMobileAppReleasesQueryKey(),
    queryFn: () => sdk.system.mobileAppReleases(),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useSystemProviderCatalog() {
  useSystemRealtimeSubscription({ enabled: true });
  return useQuery(systemProviderCatalogQueryOptions());
}
