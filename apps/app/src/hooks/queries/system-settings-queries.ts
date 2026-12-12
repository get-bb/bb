import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  SystemCliCommandStatus,
  SystemCliSkillsStatusResponse,
  SystemMobileAppReleasesResponse,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import {
  readCachedAiServicesView,
  writeCachedAiServicesView,
} from "@/lib/ai-services-cache";
import { useSystemRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import {
  systemAiServicesQueryKey,
  systemCliCommandQueryKey,
  systemCliSkillsQueryKey,
  systemMobileAppReleasesQueryKey,
  systemThemeQueryKey,
} from "./query-keys";
import type { QueryOptions } from "./query-helpers";
import { systemProviderCatalogQueryOptions } from "./system-queries";

function systemAiServicesQueryOptions() {
  return queryOptions({
    queryKey: systemAiServicesQueryKey(),
    queryFn: async ({ signal }) => {
      const view = await sdk.system.aiServices({ signal });
      writeCachedAiServicesView(view);
      return view;
    },
    placeholderData: () => readCachedAiServicesView() ?? undefined,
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
