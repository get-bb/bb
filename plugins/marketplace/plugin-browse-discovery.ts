import {
  hasPluginCategory,
  orderedPluginCategories,
  UNCATEGORIZED_PLUGIN_CATEGORY_ID,
} from "@bb/shared-ui/lib/plugin-browse";
import type { PluginCatalogCollection } from "@bb/server-contract";
import type { PluginCatalogSearchEntry, PluginCatalogSearchData } from "./data";

export interface PluginBrowseShelf {
  key: string;
  categoryId?: string;
  label: string;
  description?: string;
  entries: PluginCatalogSearchEntry[];
  kind: "collection" | "category" | "uncategorized";
}

function collectionEntries(
  entries: readonly PluginCatalogSearchEntry[],
  collection: PluginCatalogCollection,
): PluginCatalogSearchEntry[] {
  const rankByEntryId = new Map(
    collection.pluginIds.map((entryId, rank) => [entryId, rank]),
  );
  return entries
    .filter(
      (entry) =>
        rankByEntryId.has(entry.entryId) &&
        entry.collections.some((membership) => membership.id === collection.id),
    )
    .sort(
      (left, right) =>
        (rankByEntryId.get(left.entryId) ?? Number.MAX_SAFE_INTEGER) -
        (rankByEntryId.get(right.entryId) ?? Number.MAX_SAFE_INTEGER),
    );
}

export function pluginBrowseShelves({
  entries,
  collections,
  categories,
}: PluginCatalogSearchData): PluginBrowseShelf[] {
  const knownCategories = orderedPluginCategories(categories);
  const shelves: PluginBrowseShelf[] = collections.flatMap((collection) => {
    const shelfEntries = collectionEntries(entries, collection);
    return shelfEntries.length === 0
      ? []
      : [
          {
            key: `collection:${collection.id}`,
            label: collection.displayName,
            entries: shelfEntries,
            kind: "collection" as const,
          },
        ];
  });
  const entriesByCategory = new Map<string, PluginCatalogSearchEntry[]>();
  const categoryLabels = new Map<string, string>();
  const unknownCategoryOrder: string[] = [];
  for (const entry of entries) {
    if (!hasPluginCategory(entry)) continue;
    const categoryId = entry.categoryId;
    const categoryLabel = entry.category;
    const categoryEntries = entriesByCategory.get(categoryId);
    if (categoryEntries === undefined) {
      entriesByCategory.set(categoryId, [entry]);
      categoryLabels.set(categoryId, categoryLabel);
      if (!knownCategories.has(categoryId)) {
        unknownCategoryOrder.push(categoryId);
      }
    } else {
      categoryEntries.push(entry);
    }
  }
  const categoryOrder = [...knownCategories.keys(), ...unknownCategoryOrder];
  for (const categoryId of categoryOrder) {
    const shelfEntries = entriesByCategory.get(categoryId);
    if (shelfEntries === undefined || shelfEntries.length === 0) continue;
    const knownCategory = knownCategories.get(categoryId);
    shelves.push({
      key: `category:${categoryId}`,
      categoryId,
      label:
        knownCategory?.displayName ??
        categoryLabels.get(categoryId) ??
        categoryId,
      ...(knownCategory === undefined
        ? {}
        : { description: knownCategory.description }),
      entries: shelfEntries,
      kind: "category",
    });
  }
  const uncategorizedEntries = entries.filter(
    (entry) => !hasPluginCategory(entry),
  );
  if (uncategorizedEntries.length > 0) {
    shelves.push({
      key: "category:uncategorized",
      categoryId: UNCATEGORIZED_PLUGIN_CATEGORY_ID,
      label: "More plugins",
      entries: uncategorizedEntries,
      kind: "uncategorized",
    });
  }
  return shelves;
}
