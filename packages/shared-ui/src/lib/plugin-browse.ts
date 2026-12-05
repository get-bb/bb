import {
  PLUGIN_CATALOG_CATEGORIES,
  type PluginMarketplaceCategory,
} from "@bb/domain";

export const UNCATEGORIZED_PLUGIN_CATEGORY_ID = "uncategorized";

export type PluginBrowseSort = "name" | "recently-added" | "most-installed";
export type PluginBrowseSortDirection = "asc" | "desc";

interface PluginCategoryFields {
  categoryId?: string;
  category?: string;
}

export interface PluginBrowseCategoryOption {
  id: string;
  label: string;
  count: number;
}

export function orderedPluginCategories(
  categories: readonly PluginMarketplaceCategory[],
): Map<string, PluginMarketplaceCategory> {
  const ordered = new Map<string, PluginMarketplaceCategory>();
  for (const category of [...categories, ...PLUGIN_CATALOG_CATEGORIES]) {
    if (!ordered.has(category.id)) ordered.set(category.id, category);
  }
  return ordered;
}

export function pluginCategoryFilterOptions(
  entries: readonly PluginCategoryFields[],
  selected: readonly string[],
  categories: readonly PluginMarketplaceCategory[] = [],
): PluginBrowseCategoryOption[] {
  const knownCategories = orderedPluginCategories(categories);
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  const unknownIds: string[] = [];
  for (const entry of entries) {
    const id = pluginCategoryFilterId(entry);
    if (id === UNCATEGORIZED_PLUGIN_CATEGORY_ID) continue;
    if (!labels.has(id)) {
      labels.set(id, entry.category ?? id);
      if (!knownCategories.has(id)) {
        unknownIds.push(id);
      }
    }
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const id of selected) {
    if (id === UNCATEGORIZED_PLUGIN_CATEGORY_ID || labels.has(id)) continue;
    const category = knownCategories.get(id);
    labels.set(id, category?.displayName ?? id);
    if (category === undefined) {
      unknownIds.push(id);
    }
  }
  const orderedIds = [
    ...[...knownCategories.keys()].filter((id) => labels.has(id)),
    ...unknownIds,
  ];
  return orderedIds.map((id) => ({
    id,
    label: labels.get(id) ?? id,
    count: counts.get(id) ?? 0,
  }));
}

export function hasPluginCategory(
  entry: PluginCategoryFields,
): entry is { categoryId: string; category: string } {
  return entry.categoryId !== undefined && entry.category !== undefined;
}

export function pluginCategoryFilterId(entry: PluginCategoryFields): string {
  return hasPluginCategory(entry)
    ? entry.categoryId
    : UNCATEGORIZED_PLUGIN_CATEGORY_ID;
}

function compareOptionalNumbers(
  left: number | undefined,
  right: number | undefined,
  direction: PluginBrowseSortDirection,
): number {
  if (left === undefined) return right === undefined ? 0 : 1;
  if (right === undefined) return -1;
  const result = left - right;
  return direction === "asc" ? result : -result;
}

export function sortPluginEntries<
  Entry extends {
    displayName: string;
    entryId: string;
    publishedAt?: string;
    installs: number | null;
  },
>(
  entries: readonly Entry[],
  sort: PluginBrowseSort,
  direction: PluginBrowseSortDirection = "desc",
): Entry[] {
  return [...entries].sort((left, right) => {
    const sortResult =
      sort === "name"
        ? left.displayName.localeCompare(right.displayName) *
          (direction === "asc" ? 1 : -1)
        : sort === "recently-added"
          ? compareOptionalNumbers(
              left.publishedAt === undefined
                ? undefined
                : Date.parse(left.publishedAt),
              right.publishedAt === undefined
                ? undefined
                : Date.parse(right.publishedAt),
              direction,
            )
          : compareOptionalNumbers(
              left.installs ?? undefined,
              right.installs ?? undefined,
              direction,
            );
    if (sortResult !== 0) return sortResult;
    const nameResult = left.displayName.localeCompare(right.displayName);
    return nameResult || left.entryId.localeCompare(right.entryId);
  });
}

export function readPluginBrowseParams(searchParams: URLSearchParams) {
  const query = searchParams.get("query") ?? "";
  const rawSort = searchParams.get("sort");
  const requestedSort: PluginBrowseSort | null =
    rawSort === "name" ||
    rawSort === "recently-added" ||
    rawSort === "most-installed"
      ? rawSort
      : null;
  const rawDirection = searchParams.get("direction");
  const sortDirection: PluginBrowseSortDirection =
    rawDirection === "asc" || rawDirection === "desc"
      ? rawDirection
      : requestedSort === "name"
        ? "asc"
        : "desc";
  const selectedCategories = searchParams.get("shelf")?.startsWith("category:")
    ? []
    : searchParams.getAll("category");
  return { query, requestedSort, sortDirection, selectedCategories };
}
