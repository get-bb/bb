import { queryOptions, useQuery } from "@tanstack/react-query";
import type { SystemMobileAppReleasesResponse } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { useSystemRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import {
  systemMobileAppReleasesQueryKey,
  systemThemeQueryKey,
} from "./query-keys";
import type { QueryOptions } from "./query-helpers";
import { systemProviderCatalogQueryOptions } from "./system-queries";

export function systemThemeQueryOptions(themeId: string) {
  return queryOptions({
    queryKey: systemThemeQueryKey(themeId),
    queryFn: ({ signal }) => sdk.theme.resolve({ signal, themeId }),
    staleTime: 60_000,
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
