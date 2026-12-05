import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSdk } from "@get-bb/plugin-sdk/app";
import type {
  InstalledPlugin,
  PluginCatalogListing,
  PluginCatalogSearchResult,
  PluginCatalogSearchResponse,
} from "@bb/server-contract";
import { toast } from "sonner";

export type PluginCatalogSearchEntry = PluginCatalogSearchResult;
export type PluginCatalogSearchData = Omit<
  PluginCatalogSearchResponse,
  "results"
> & { entries: PluginCatalogSearchEntry[] };
export type PluginListItem = Pick<
  InstalledPlugin,
  "id" | "source" | "enabled" | "provenance"
> & { catalogEntryId: string | null; catalogMarketplaceName: string | null };
type Plugins = ReturnType<typeof useSdk>["plugins"];
export const pluginCatalogSearchQueryKey = (query: string) =>
  ["marketplace", "catalog", query] as const;
export const pluginInstallJobsQueryKey = () => ["marketplace", "jobs"] as const;
const listKey = ["marketplace", "installed"] as const;
export function invalidatePluginList({
  queryClient,
}: {
  queryClient: QueryClient;
}) {
  return queryClient.invalidateQueries({ queryKey: listKey });
}
export function invalidatePluginCatalogSearch({
  queryClient,
}: {
  queryClient: QueryClient;
}) {
  return queryClient.invalidateQueries({
    queryKey: ["marketplace", "catalog"],
  });
}

export function catalogEntryListings(
  entry: Pick<PluginCatalogSearchEntry, "listings" | "entryId" | "marketplace">,
): Pick<PluginCatalogListing, "marketplace" | "entryId">[] {
  return entry.listings.length ? entry.listings : [entry];
}
export async function searchPluginCatalog(
  plugins: Plugins,
  query: string,
  signal?: AbortSignal,
): Promise<PluginCatalogSearchData> {
  const { results, collections, categories } = await plugins.catalog.search({
    query,
    signal,
  });
  return { entries: results, collections, categories };
}
export function usePluginCatalogSearch(
  query: string,
  { enabled }: { enabled: boolean },
  queryClient?: QueryClient,
) {
  const { plugins } = useSdk();
  return useQuery(
    {
      queryKey: pluginCatalogSearchQueryKey(query),
      queryFn: ({ signal }) => searchPluginCatalog(plugins, query, signal),
      enabled,
      staleTime: 30 * 60_000,
      refetchOnWindowFocus: false,
    },
    queryClient,
  );
}
export function useCatalogInstallPlan(
  args: { entryId: string; marketplace?: string } | null,
) {
  const { plugins } = useSdk();
  return useQuery({
    queryKey: ["marketplace", "plan", args],
    queryFn: ({ signal }) => plugins.catalog.installPlan({ ...args!, signal }),
    enabled: args !== null,
    retry: false,
    gcTime: 0,
  });
}
export function pluginListQueryOptions(plugins: Plugins) {
  return {
    queryKey: listKey,
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (await plugins.list({ signal })).plugins.map((p): PluginListItem => ({
        ...p,
        catalogEntryId: p.catalogEntryId ?? null,
        catalogMarketplaceName: p.catalogMarketplaceName ?? null,
      })),
  };
}
export function usePluginList({ enabled }: { enabled: boolean }) {
  const { plugins } = useSdk();
  return useQuery({
    ...pluginListQueryOptions(plugins),
    enabled,
    staleTime: 30_000,
  });
}
export function usePluginEnabledMutation(plugin: PluginListItem) {
  const { plugins } = useSdk(),
    queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      enabled
        ? plugins.enable({ pluginId: plugin.id })
        : plugins.disable({ pluginId: plugin.id }),
    onError: (error, enabled) =>
      toast.error(`${enabled ? "Enabling" : "Disabling"} ${plugin.id} failed`, {
        description: error.message,
      }),
    onSettled: () => invalidatePluginList({ queryClient }),
  });
  return {
    toggle,
    enabled: toggle.isPending ? toggle.variables : plugin.enabled,
  };
}
