import type { PluginShellSummary } from "@bb/server-contract";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  beginPluginShellSummaryRead,
  isPluginShellSummaryReadCurrent,
  keepNewerPluginShellSummary,
  stampPluginShellSummary,
} from "../cache-owners/plugin-shell-summary-order";
import { fetchPluginShellSummary } from "./plugin-list-requests";
import { pluginShellSummaryQueryKey } from "./query-keys";

export const PLUGIN_LIST_STALE_TIME_MS = 30_000;

export function pluginShellSummaryQueryOptions() {
  return queryOptions({
    queryKey: pluginShellSummaryQueryKey(),
    queryFn: async ({ client, signal }) => {
      for (;;) {
        const ticket = beginPluginShellSummaryRead(client);
        const plugins = await fetchPluginShellSummary(fetch, signal);
        if (!isPluginShellSummaryReadCurrent(client, ticket)) continue;
        return keepNewerPluginShellSummary(
          client.getQueryData<PluginShellSummary[]>(
            pluginShellSummaryQueryKey(),
          ),
          stampPluginShellSummary(plugins, ticket),
        );
      }
    },
    structuralSharing: keepNewerPluginShellSummary,
    staleTime: PLUGIN_LIST_STALE_TIME_MS,
  });
}

export function usePluginShellSummary(options: { enabled?: boolean } = {}) {
  return useQuery({
    ...pluginShellSummaryQueryOptions(),
    enabled: options.enabled ?? true,
  });
}
