import type { PluginMarketplaceCategory } from "@bb/domain";
import type {
  PluginCatalogAuthor,
  PluginCatalogCollection,
  PluginCatalogCollectionMembership,
  PluginCatalogListing,
  PluginCatalogSearchResult as SdkPluginCatalogSearchResult,
} from "@bb/server-contract";
import { useQuery } from "@tanstack/react-query";
import { createPluginsClient } from "./plugin-client";
import { pluginCatalogSearchQueryKey } from "./query-keys";

type FetchLike = typeof fetch;

export interface PluginCatalogSearchEntry {
  entryId: string;
  pluginId: string;
  displayName: string;
  description: string;
  icon: string | null;
  iconUrl: string | null;
  iconTinted: boolean;
  categoryId?: string;
  category?: string;
  screenshots: string[];
  overview?: string;
  collections: PluginCatalogCollectionMembership[];
  publishedAt?: string;
  source: string;
  repositoryUrl: string | null;
  marketplace: string;
  marketplaceDisplayName: string;
  publisherKey: string;
  publisherLabel: string;
  official: boolean;
  listings: PluginCatalogListing[];
  author: PluginCatalogAuthor | null;
  installed: boolean;
  installedByDefault: boolean;
  conflictingInstallSource: string | null;
  installs: number | null;
  compatible: boolean;
  incompatibleReason: string | null;
}

export function catalogEntryListings(
  entry: Pick<PluginCatalogSearchEntry, "entryId" | "marketplace" | "listings">,
): Pick<PluginCatalogListing, "marketplace" | "entryId">[] {
  return entry.listings.length === 0
    ? [{ marketplace: entry.marketplace, entryId: entry.entryId }]
    : entry.listings;
}

function toPluginCatalogSearchEntry(
  data: SdkPluginCatalogSearchResult,
): PluginCatalogSearchEntry {
  return {
    entryId: data.entryId,
    pluginId: data.pluginId,
    displayName: data.displayName,
    description: data.description,
    icon: data.icon,
    iconUrl: data.iconUrl,
    iconTinted: data.iconTinted,
    ...(data.categoryId === undefined ? {} : { categoryId: data.categoryId }),
    ...(data.category === undefined ? {} : { category: data.category }),
    screenshots: data.screenshots,
    ...(data.overview === undefined ? {} : { overview: data.overview }),
    collections: data.collections,
    ...(data.publishedAt === undefined
      ? {}
      : { publishedAt: data.publishedAt }),
    source: data.source,
    repositoryUrl: data.repositoryUrl,
    marketplace: data.marketplace,
    marketplaceDisplayName: data.marketplaceDisplayName,
    publisherKey: data.publisherKey,
    publisherLabel: data.publisherLabel,
    official: data.official,
    listings: data.listings,
    author: data.author,
    installed: data.installed,
    installedByDefault: data.installedByDefault,
    conflictingInstallSource: data.conflictingInstallSource,
    installs: data.installs,
    compatible: data.compatible,
    incompatibleReason: data.incompatibleReason ?? null,
  };
}

export interface PluginCatalogSearchData {
  entries: PluginCatalogSearchEntry[];
  collections: PluginCatalogCollection[];
  categories: PluginMarketplaceCategory[];
}

export async function searchPluginCatalog(
  fetchImpl: FetchLike,
  query: string,
): Promise<PluginCatalogSearchData> {
  const { results, collections, categories } = await createPluginsClient(
    fetchImpl,
  ).catalog.search({
    query,
  });
  return {
    entries: results.map(toPluginCatalogSearchEntry),
    collections,
    categories,
  };
}

const PLUGIN_CATALOG_STALE_TIME_MS = 30 * 60_000;

export function pluginCatalogSearchQueryOptions(query: string) {
  return {
    queryKey: pluginCatalogSearchQueryKey(query),
    queryFn: () => searchPluginCatalog(fetch, query),
    staleTime: PLUGIN_CATALOG_STALE_TIME_MS,
  };
}

export function usePluginCatalogSearch(
  query: string,
  options: { enabled: boolean },
) {
  return useQuery({
    ...pluginCatalogSearchQueryOptions(query),
    enabled: options.enabled,
    refetchOnWindowFocus: false,
  });
}
