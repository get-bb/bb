import {
  pluginSourceFilterId,
  pluginSourceFilterOptions,
} from "./plugin-provenance";
import { useOpenNewThread } from "@/hooks/useOpenNewThread";
import { usePluginCollectionParams } from "./management/usePluginCollectionParams";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  ResourceInfiniteScrollSentinel,
  useResourceInfiniteItems,
  RESOURCE_GRID_PAGE_SIZE,
} from "@bb/shared-ui/resource-pagination";
import {
  TOOLS_PAGE_BAND_CLASSES,
  ResourceCollectionPage,
  ResourceCollectionViewport,
  ResourceListState,
} from "@bb/shared-ui/resource-list";
import { cn } from "@bb/shared-ui/lib/utils";
import { PluginCreateButton } from "./PluginCreateButton";
import { CREATE_PLUGIN_PROMPT } from "@bb/client-core";
import { AddPluginDialog } from "@/components/plugin/management/AddPluginDialog";
import { PluginAttentionBanner } from "@/components/plugin/management/PluginAttentionBanner";
import { InstalledPluginsTab } from "@/components/plugin/management/InstalledPluginsTab";
import {
  usePluginCatalogSearch,
  usePluginUpdateCheck,
} from "@/hooks/queries/plugin-catalog-queries";
import { installedPluginCatalogEntry } from "./management/installed-plugin-catalog";
import { PluginCollectionToolbar } from "@bb/shared-ui/plugin-browse-controls";
import {
  pluginCategoryFilterId,
  pluginCategoryFilterOptions,
  sortPluginEntries,
} from "@bb/shared-ui/lib/plugin-browse";
import { PLUGINS_INSTALLED_DESCRIPTION } from "@/components/plugin/plugins-collection-copy";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { openPluginManagement } from "@/lib/plugin-management-navigation";

export function PluginsOverview({
  onOpenPlugin,
}: {
  onOpenPlugin?: (pluginId: string, trigger: HTMLButtonElement) => void;
} = {}) {
  const navigate = useNavigate();
  const openNewThread = useOpenNewThread();
  const {
    searchParams,
    query: installedQuery,
    requestedSort,
    sortDirection: installedSortDirection,
    selectedCategories,
    changeSearchParams,
  } = usePluginCollectionParams();
  const listQuery = usePluginList({ enabled: true });
  const plugins = useMemo(
    () => listQuery.data?.plugins ?? [],
    [listQuery.data?.plugins],
  );
  usePluginUpdateCheck(null, { enabled: listQuery.isSuccess });
  const catalogQuery = usePluginCatalogSearch("", { enabled: true });
  const installedEntries = useMemo(
    () =>
      plugins.map((plugin) => {
        const entry = installedPluginCatalogEntry(
          plugin,
          catalogQuery.data?.entries ?? [],
        );
        const isLocal = plugin.source.startsWith("path:");
        return {
          plugin,
          entryId: plugin.id,
          displayName: plugin.name ?? plugin.id,
          categoryId: isLocal
            ? "local"
            : (entry?.categoryId ?? plugin.categoryId),
          category: isLocal ? "Local" : (entry?.category ?? plugin.category),
          publishedAt: entry?.publishedAt,
          installs: entry?.installs ?? null,
        };
      }),
    [plugins, catalogQuery.data?.entries],
  );
  const sourceFilterOptions = useMemo(
    () => pluginSourceFilterOptions(plugins),
    [plugins],
  );
  const sourceFilters = searchParams.getAll("source");
  const activeSourceFilters = sourceFilters.filter((value) =>
    sourceFilterOptions.some((option) => option.id === value),
  );
  const categoryOptions = useMemo(
    () => pluginCategoryFilterOptions(installedEntries, selectedCategories),
    [installedEntries, selectedCategories],
  );
  const installsKnown = installedEntries.some(
    (entry) => entry.installs !== null,
  );
  const installedSort =
    requestedSort === "most-installed" && !installsKnown ? null : requestedSort;
  const normalizedInstalledQuery = installedQuery.trim().toLowerCase();
  const installedResetKey = [
    normalizedInstalledQuery,
    [...activeSourceFilters].sort().join(","),
    installedSort,
    installedSortDirection,
    [...selectedCategories].sort().join(","),
  ].join("\u0000");
  const addOpen = searchParams.get("add") === "source";
  const setAddOpen = (open: boolean) =>
    changeSearchParams((next) => {
      if (open) next.set("add", "source");
      else next.delete("add");
    });

  const visiblePlugins = useMemo(() => {
    const filtered = installedEntries.filter((entry) => {
      if (
        activeSourceFilters.length > 0 &&
        !activeSourceFilters.includes(pluginSourceFilterId(entry.plugin))
      )
        return false;
      if (
        selectedCategories.length > 0 &&
        !selectedCategories.includes(pluginCategoryFilterId(entry))
      )
        return false;
      if (normalizedInstalledQuery.length === 0) return true;
      const plugin = entry.plugin;
      return [
        plugin.id,
        plugin.name ?? "",
        plugin.description ?? "",
        plugin.version,
        plugin.sourceDisplay,
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedInstalledQuery);
    });
    if (installedSort !== null)
      return sortPluginEntries(
        filtered,
        installedSort,
        installedSortDirection,
      ).map((entry) => entry.plugin);
    return filtered
      .map((entry) => entry.plugin)
      .sort((left, right) => {
        const publisherResult =
          Number(left.publisherLabel === null) -
          Number(right.publisherLabel === null);
        if (publisherResult !== 0) return publisherResult;
        const nameResult = (left.name ?? left.id).localeCompare(
          right.name ?? right.id,
        );
        if (nameResult !== 0) return nameResult;
        return left.id.localeCompare(right.id);
      });
  }, [
    installedEntries,
    activeSourceFilters,
    selectedCategories,
    normalizedInstalledQuery,
    installedSort,
    installedSortDirection,
  ]);
  const installedList = useResourceInfiniteItems(visiblePlugins, {
    pageSize: RESOURCE_GRID_PAGE_SIZE,
    resetKey: installedResetKey,
  });

  const startCreatePlugin = (prompt?: string) => {
    openNewThread({
      focusPrompt: true,
      initialPrompt: prompt ?? CREATE_PLUGIN_PROMPT,
      replaceInitialPrompt: prompt !== undefined,
    });
  };

  const installedActions = (
    <PluginCreateButton
      onCreate={startCreatePlugin}
      onInstallFromSource={() => setAddOpen(true)}
    />
  );

  const openPlugin =
    onOpenPlugin ??
    ((detailKey: string) => openPluginManagement(navigate, detailKey));

  return (
    <>
      <ResourceCollectionPage
        id="plugins-collection"
        description={PLUGINS_INSTALLED_DESCRIPTION}
        bandClassName={TOOLS_PAGE_BAND_CLASSES}
      >
        <ResourceCollectionViewport
          scrollId="plugins-installed-results"
          bandClassName={TOOLS_PAGE_BAND_CLASSES}
          toolbar={
            <PluginCollectionToolbar
              query={installedQuery}
              searchPlaceholder="Search installed plugins"
              selectedCategories={selectedCategories}
              categoryOptions={categoryOptions}
              sort={installedSort}
              sortDirection={installedSortDirection}
              installsKnown={installsKnown}
              changeSearchParams={changeSearchParams}
              action={installedActions}
              sourceFilter={{
                options: sourceFilterOptions,
                selectedValues: activeSourceFilters,
                onChange: (values) =>
                  changeSearchParams((next) => {
                    next.delete("source");
                    for (const value of values) next.append("source", value);
                  }),
              }}
            />
          }
        >
          <div className={cn("space-y-3", TOOLS_PAGE_BAND_CLASSES)}>
            <PluginAttentionBanner
              plugins={plugins}
              onOpenPlugin={openPlugin}
            />
            {listQuery.isError ? (
              <ResourceListState
                state="error"
                message="Couldn't load plugins."
                onRetry={() => void listQuery.refetch()}
              />
            ) : listQuery.isFetching && listQuery.data === undefined ? (
              <ResourceListState state="loading" message="Loading plugins" />
            ) : plugins.length > 0 && visiblePlugins.length === 0 ? (
              <ResourceListState
                state="empty"
                message={
                  normalizedInstalledQuery === ""
                    ? "No plugins match these filters."
                    : selectedCategories.length > 0 ||
                        activeSourceFilters.length > 0
                      ? `No plugins match "${installedQuery}" with these filters.`
                      : `No plugins match "${installedQuery}"`
                }
              />
            ) : (
              <>
                <InstalledPluginsTab
                  plugins={installedList.items}
                  onOpenPlugin={openPlugin}
                />
                <ResourceInfiniteScrollSentinel
                  itemCount={installedList.items.length}
                  hasMore={installedList.hasMore}
                  onLoadMore={installedList.loadMore}
                />
              </>
            )}
          </div>
        </ResourceCollectionViewport>
      </ResourceCollectionPage>
      <AddPluginDialog open={addOpen} onOpenChange={setAddOpen} />
    </>
  );
}
