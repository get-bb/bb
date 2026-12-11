import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ProviderInfo } from "@bb/domain";
import type { SystemExecutionOptionsResponse } from "@bb/server-contract";
import { SYSTEM_EXECUTION_OPTIONS_QUERY_KEY } from "./query-keys";
import {
  useSystemProviders,
  type UseSystemProvidersArgs,
} from "./system-queries";

type UseSystemProviderInfoArgs = UseSystemProvidersArgs & {
  providerId?: string;
};

function findCachedProviderInfo(
  queryClient: QueryClient,
  providerId: string,
): ProviderInfo | null {
  const entries = queryClient.getQueriesData<SystemExecutionOptionsResponse>({
    queryKey: [SYSTEM_EXECUTION_OPTIONS_QUERY_KEY],
  });
  for (const [, data] of entries) {
    const match = data?.providers.find((info) => info.id === providerId);
    if (match !== undefined) {
      return match;
    }
  }
  return null;
}

export function resolveSystemProviderInfo({
  providers,
  providerId,
  queryClient,
}: {
  providers: readonly ProviderInfo[] | undefined;
  providerId: string | undefined;
  queryClient: QueryClient;
}): ProviderInfo | null {
  return (
    providers?.find((provider) => provider.id === providerId) ??
    (providerId === undefined
      ? null
      : findCachedProviderInfo(queryClient, providerId))
  );
}

export function useSystemProviderInfo({
  providerId,
  ...args
}: UseSystemProviderInfoArgs): ProviderInfo | null {
  const queryClient = useQueryClient();
  const providersQuery = useSystemProviders({
    ...args,
    enabled: (args.enabled ?? true) && providerId !== undefined,
  });
  return resolveSystemProviderInfo({
    providers: providersQuery.data,
    providerId,
    queryClient,
  });
}
