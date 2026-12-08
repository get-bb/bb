import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchPluginContributions,
  fetchPluginMentionSearch,
  type PluginMentionSearchArgs,
  type PluginMentionSearchGroup,
} from "./plugin-contribution-requests";
import { pluginContributionsQueryKey } from "./query-keys";

export function usePluginContributions() {
  return useQuery({
    queryKey: pluginContributionsQueryKey(),
    queryFn: ({ signal }) => fetchPluginContributions(signal),
    staleTime: 30_000,
  });
}

export interface PluginMentionProviderTarget {
  pluginId: string;
  id: string;
}

export function usePluginMentionSearches(
  args: Omit<PluginMentionSearchArgs, "pluginId" | "providerId">,
  providers: readonly PluginMentionProviderTarget[],
  options: { enabled: boolean },
) {
  const queryClient = useQueryClient();
  return useQueries({
    queries: providers.map((provider) => ({
      queryKey: [
        "plugin-mention-search",
        args.trigger,
        provider.pluginId,
        provider.id,
        args.query,
        args.projectId,
        args.threadId,
      ] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchPluginMentionSearch(
          {
            ...args,
            pluginId: provider.pluginId,
            providerId: provider.id,
          },
          signal,
        ),
      enabled: options.enabled,
      staleTime: 15_000,
      placeholderData: () => {
        const cached = queryClient.getQueryCache().findAll({
          queryKey: [
            "plugin-mention-search",
            args.trigger,
            provider.pluginId,
            provider.id,
          ],
        });
        let latestData: PluginMentionSearchGroup[] | undefined;
        let latestUpdatedAt = -1;
        for (const query of cached) {
          if (
            query.queryKey[5] !== args.projectId ||
            query.queryKey[6] !== args.threadId
          ) {
            continue;
          }
          if (
            query.state.data !== undefined &&
            query.state.dataUpdatedAt > latestUpdatedAt
          ) {
            latestUpdatedAt = query.state.dataUpdatedAt;
            latestData = query.state.data as PluginMentionSearchGroup[];
          }
        }
        return latestData;
      },
    })),
    combine: (results) => ({
      data: results.flatMap((result) => result.data ?? []),
      isLoading: results.some((result) => result.isLoading),
      isFetching: results.some((result) => result.isFetching),
      isError: results.length > 0 && results.every((result) => result.isError),
    }),
  });
}
