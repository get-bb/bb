import type { PluginListItem } from "./data";
import { catalogEntryListings, type PluginCatalogSearchEntry } from "./data";
import { pluginDetailKey } from "./detail-key";
import { isOfficialMarketplace } from "./presentation";

function catalogEntryListedBy(
  entry: Pick<PluginCatalogSearchEntry, "entryId" | "marketplace" | "listings">,
  marketplace: string,
  entryId: string | null,
): boolean {
  return catalogEntryListings(entry).some(
    (listing) =>
      listing.marketplace === marketplace &&
      (entryId === null || listing.entryId === entryId),
  );
}

export function installedPluginCatalogEntry<
  Entry extends Pick<
    PluginCatalogSearchEntry,
    "pluginId" | "entryId" | "marketplace" | "listings" | "source" | "installed"
  >,
>(
  plugin: Pick<
    PluginListItem,
    "id" | "source" | "catalogEntryId" | "catalogMarketplaceName"
  >,
  entries: readonly Entry[],
  { allowSourceFallback = true }: { allowSourceFallback?: boolean } = {},
): Entry | undefined {
  if (plugin.source.startsWith("path:")) return undefined;
  if (
    plugin.source.startsWith("builtin:") &&
    plugin.catalogMarketplaceName === null
  ) {
    return entries.find(
      (entry) =>
        entry.pluginId === plugin.id &&
        isOfficialMarketplace(entry.marketplace) &&
        entry.source === plugin.source &&
        (plugin.catalogEntryId === null ||
          entry.entryId === plugin.catalogEntryId),
    );
  }
  if (
    plugin.catalogEntryId === null &&
    plugin.catalogMarketplaceName === null
  ) {
    const listings = entries.filter(
      (entry) => entry.pluginId === plugin.id && entry.installed,
    );
    if (listings.length === 1) return listings[0];
  }
  if (
    !allowSourceFallback &&
    (plugin.catalogEntryId === null || plugin.catalogMarketplaceName === null)
  ) {
    return undefined;
  }
  const marketplace = plugin.catalogMarketplaceName;
  return entries.find(
    (entry) =>
      entry.pluginId === plugin.id &&
      (marketplace === null
        ? (plugin.catalogEntryId === null ||
            entry.entryId === plugin.catalogEntryId) &&
          entry.source === plugin.source
        : catalogEntryListedBy(entry, marketplace, plugin.catalogEntryId)),
  );
}

export function catalogEntryDetailKey(
  entry: Pick<
    PluginCatalogSearchEntry,
    "pluginId" | "marketplace" | "conflictingInstallSource"
  >,
): string {
  return pluginDetailKey({
    pluginId: entry.pluginId,
    listing: entry.conflictingInstallSource === null ? null : entry.marketplace,
  });
}

export function marketplaceEntryForRoute<
  Entry extends Pick<
    PluginCatalogSearchEntry,
    "pluginId" | "marketplace" | "entryId" | "listings" | "installed"
  >,
>(
  pluginId: string,
  listing: string | null,
  entries: readonly Entry[],
): Entry | undefined {
  const matches = entries.filter((e) => e.pluginId === pluginId);
  return listing === null
    ? (matches.find((e) => e.installed) ?? matches[0])
    : matches.find((e) => catalogEntryListedBy(e, listing, null));
}
export function catalogEntryInstallBlocker(
  entry: Pick<
    PluginCatalogSearchEntry,
    "pluginId" | "incompatibleReason" | "conflictingInstallSource"
  >,
): string | null {
  if (entry.incompatibleReason !== null) return entry.incompatibleReason;
  if (entry.conflictingInstallSource === null) return null;
  return `Another plugin with the ID “${entry.pluginId}” is installed from ${conflictingInstallLocation(entry.conflictingInstallSource)}. Remove it to install this one.`;
}

function conflictingInstallLocation(source: string): string {
  return source.startsWith("path:") ? source.slice("path:".length) : source;
}
