import { useQuery } from "@tanstack/react-query";
import { streamPluginMentionSearchIntoCache } from "../cache-owners/plugin-cache-owner";
import {
  fetchPluginContributions,
  type PluginMentionSearchArgs,
} from "./plugin-contribution-requests";
import {
  pluginContributionsQueryKey,
  pluginMentionSearchQueryKey,
} from "./query-keys";

export function usePluginContributions() {
  return useQuery({
    queryKey: pluginContributionsQueryKey(),
    queryFn: ({ signal }) => fetchPluginContributions(signal),
    staleTime: 30_000,
  });
}

export function usePluginMentionSearch(
  args: PluginMentionSearchArgs,
  options: { enabled: boolean },
) {
  return useQuery({
    queryKey: pluginMentionSearchQueryKey(args),
    queryFn: ({ client, signal }) =>
      streamPluginMentionSearchIntoCache({
        queryClient: client,
        search: args,
        signal,
      }),
    enabled: options.enabled,
    staleTime: 15_000,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === args.trigger ? previous : undefined,
  });
}
