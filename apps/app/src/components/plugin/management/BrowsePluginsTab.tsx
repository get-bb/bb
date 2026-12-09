import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { usePluginCollectionParams } from "./usePluginCollectionParams";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@bb/shared-ui/icon";
import { appToast } from "@/components/ui/app-toast";
import bbLogoUrl from "../../../../../../assets/bb-logo.svg";
import { OpenPluginGuideButton } from "./OpenPluginGuideButton";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResourceCollectionViewport,
  ResourceListState,
  ResourceShelfAction,
  ResourceSourceShelf,
  ResourceTabDescription,
} from "@bb/shared-ui/resource-list";
import { BrowseArchetypeCards } from "@/components/plugin/browse-hero/BrowseArchetypeCards";
import { BrowseHeroCarousel } from "@/components/plugin/browse-hero/BrowseHeroCarousel";
import { nextComposerRequestNonce } from "@/components/plugin/browse-hero/composer-request-nonce";
import { TOOLS_PAGE_BAND_CLASSES } from "@bb/shared-ui/resource-list";
import { getPluginsRoutePath } from "@/lib/route-paths";
import { usePluginCatalogSearch } from "@/hooks/queries/plugin-catalog-queries";
import type { AddPluginInitial } from "./AddPluginDialog";
import { PluginCatalogCard, PluginCatalogGrid } from "./PluginCatalogCard";
import { PluginCardGrid, PluginCardSkeleton } from "./PluginCard";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { PluginCollectionToolbar } from "@bb/shared-ui/plugin-browse-controls";
import { PluginCreateButton } from "../PluginCreateButton";
import { PLUGINS_BROWSE_DESCRIPTION } from "../plugins-collection-copy";
import {
  pluginBrowseShelves,
  pluginCategoryFilterId,
  pluginCategoryFilterOptions,
  sortPluginEntries,
  type PluginBrowseShelf,
} from "./plugin-browse-discovery";
import { PluginCategoryIcon } from "./plugin-ui";

const SHELF_ENTRY_LIMIT = 6;

export function BrowsePluginsTab({
  onInstall,
  onUninstall,
  onOpenPlugin,
  onInstallFromSource,
}: {
  onInstall: (initial: AddPluginInitial) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
  onInstallFromSource: () => void;
}) {
  const isCompact = useIsCompactViewport();
  const {
    searchParams,
    query,
    requestedSort,
    sortDirection,
    selectedCategories,
    changeSearchParams,
  } = usePluginCollectionParams();
  const shelfKey = searchParams.get("shelf");
  const isCategoryShelf = shelfKey?.startsWith("category:") ?? false;
  const creationViewActive = searchParams.get("view") === "create";
  const [heroRequest, setHeroRequest] = useState<{
    nonce: number;
    seed?: string;
    close?: boolean;
  } | null>(() =>
    creationViewActive ? { nonce: nextComposerRequestNonce() } : null,
  );
  const [requestedCreationView, setRequestedCreationView] =
    useState(creationViewActive);
  const [composing, setComposing] = useState(false);
  const trimmedQuery = query.trim();
  const searchQuery = usePluginCatalogSearch(trimmedQuery, { enabled: true });
  const catalogQuery = usePluginCatalogSearch("", { enabled: true });
  const activeQuery = shelfKey === null ? searchQuery : catalogQuery;
  const catalog = activeQuery.data ?? {
    entries: [],
    collections: [],
    categories: [],
  };
  const entries = useMemo(
    () => catalog.entries.filter((entry) => entry.compatible),
    [catalog.entries],
  );
  const savedResultsError =
    entries.length > 0 &&
    (activeQuery.isRefetchError || searchQuery.isRefetchError);
  const notifiedSavedResultsError = useRef(false);
  useEffect(() => {
    if (savedResultsError && !notifiedSavedResultsError.current) {
      appToast.warning("Couldn’t refresh plugins.");
    }
    notifiedSavedResultsError.current = savedResultsError;
  }, [savedResultsError]);
  const selectedShelf = useMemo(
    () =>
      shelfKey === null
        ? undefined
        : pluginBrowseShelves({
            entries,
            collections: catalog.collections,
            categories: catalog.categories,
          }).find((shelf) => shelf.key === shelfKey),
    [catalog.categories, catalog.collections, entries, shelfKey],
  );
  const shelfEntries = useMemo(
    () => (shelfKey === null ? entries : (selectedShelf?.entries ?? [])),
    [entries, selectedShelf, shelfKey],
  );
  const installsKnown = shelfEntries.some((entry) => entry.installs !== null);
  const sort =
    requestedSort === "most-installed" && !installsKnown ? null : requestedSort;
  const categoryOptions = useMemo(
    () =>
      pluginCategoryFilterOptions(
        shelfEntries,
        selectedCategories,
        catalog.categories,
      ),
    [catalog.categories, shelfEntries, selectedCategories],
  );
  const searchEntries = searchQuery.data?.entries;
  const filteredEntries = useMemo(() => {
    const selected = new Set(selectedCategories);
    const matchingSearch =
      shelfKey !== null && trimmedQuery !== ""
        ? new Set(
            searchEntries?.map(
              (entry) => `${entry.marketplace}/${entry.entryId}`,
            ),
          )
        : null;
    return shelfEntries.filter(
      (entry) =>
        (selected.size === 0 || selected.has(pluginCategoryFilterId(entry))) &&
        (matchingSearch === null ||
          matchingSearch.has(`${entry.marketplace}/${entry.entryId}`)),
    );
  }, [trimmedQuery, searchEntries, selectedCategories, shelfEntries, shelfKey]);
  const shelvesMode =
    sort === null && shelfKey === null && selectedCategories.length === 0;
  const shelves = useMemo(
    () =>
      shelvesMode
        ? pluginBrowseShelves({
            entries: (catalogQuery.data?.entries ?? []).filter(
              (entry) => entry.compatible,
            ),
            collections: catalogQuery.data?.collections ?? [],
            categories: catalogQuery.data?.categories ?? [],
          })
        : [],
    [catalogQuery.data, shelvesMode],
  );
  const flatEntries = useMemo(
    () =>
      sort === null
        ? filteredEntries
        : sortPluginEntries(filteredEntries, sort, sortDirection),
    [filteredEntries, sort, sortDirection],
  );
  const browseParams = new URLSearchParams(searchParams);
  browseParams.delete("shelf");
  const browseSearch = browseParams.toString();

  const openComposer = (seed?: string) =>
    setHeroRequest({
      nonce: nextComposerRequestNonce(),
      ...(seed === undefined ? {} : { seed }),
    });
  const createAction = (
    <PluginCreateButton
      onCreate={(seed) => {
        if (seed !== undefined) {
          openComposer(seed);
        } else if (!creationViewActive) {
          changeSearchParams((next) => next.set("view", "create"), false);
        }
      }}
      onInstallFromSource={onInstallFromSource}
    />
  );
  if (requestedCreationView !== creationViewActive) {
    setRequestedCreationView(creationViewActive);
    setHeroRequest({
      nonce: nextComposerRequestNonce(),
      ...(creationViewActive ? {} : { close: true }),
    });
  }
  useEffect(() => {
    if (heroRequest === null) return;
    const viewport = document.getElementById("plugins-browse-results");
    viewport?.scrollTo?.({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }, [heroRequest]);

  return (
    <ResourceCollectionViewport
      key={shelfKey ?? "browse"}
      scrollId="plugins-browse-results"
      contentClassName="[&>div]:block!"
    >
      <div className={cn("space-y-7 pb-8", TOOLS_PAGE_BAND_CLASSES)}>
        {shelfKey !== null ? (
          <div className="w-full space-y-2">
            <Link
              to={{ pathname: getPluginsRoutePath(), search: browseSearch }}
              className="-ml-1 inline-flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name="ChevronLeft" className="size-3" aria-hidden />
              Browse plugins
            </Link>
            {selectedShelf === undefined ? null : (
              <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-foreground">
                <span className="inline-flex min-w-0 items-center gap-2">
                  {selectedShelf.key.startsWith("category:") ? (
                    <PluginCategoryIcon
                      categoryId={selectedShelf.categoryId}
                      className="size-5"
                    />
                  ) : null}
                  {selectedShelf.label}
                </span>{" "}
                <span className="rounded-md bg-muted px-2 py-1 text-2xs font-medium tabular-nums text-subtle-foreground">
                  {selectedShelf.entries.length.toLocaleString()}{" "}
                  {selectedShelf.entries.length === 1 ? "plugin" : "plugins"}
                </span>
              </h1>
            )}
          </div>
        ) : (
          <>
            {isCompact ? (
              <ResourceTabDescription>
                {PLUGINS_BROWSE_DESCRIPTION}
              </ResourceTabDescription>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <OpenPluginGuideButton />
                {createAction}
              </div>
            )}

            <div className={cn(!composing && isCompact && "hidden")}>
              <BrowseHeroCarousel
                openRequest={heroRequest}
                onComposingChange={setComposing}
              />
            </div>
          </>
        )}

        {composing && shelfKey === null ? (
          <BrowseArchetypeCards onCreate={openComposer} />
        ) : (
          <section className="space-y-6 [--resource-source-shelf-header-inset:calc(var(--spacing)*3)] [--resource-source-shelf-inset:0px]">
            <PluginCollectionToolbar
              query={query}
              selectedCategories={selectedCategories}
              categoryOptions={categoryOptions}
              showCategoryFilter={!isCategoryShelf}
              sort={sort}
              sortDirection={sortDirection}
              installsKnown={installsKnown}
              changeSearchParams={changeSearchParams}
              action={isCompact && shelfKey === null ? createAction : undefined}
            />

            {activeQuery.isPending ||
            (shelfKey !== null &&
              trimmedQuery !== "" &&
              searchQuery.isPending) ? (
              <PluginCatalogLoading
                shelves={shelvesMode && trimmedQuery === ""}
              />
            ) : activeQuery.isError && entries.length === 0 ? (
              <ResourceListState
                state="error"
                message="The plugin catalog is not available."
                onRetry={() => void activeQuery.refetch()}
              />
            ) : shelfKey !== null && selectedShelf === undefined ? (
              <ResourceListState state="empty" message="Shelf not found." />
            ) : entries.length === 0 ? (
              <ResourceListState
                state="empty"
                message="No plugins match this search."
              />
            ) : searchQuery.isError && searchQuery.data === undefined ? (
              <ResourceListState
                state="error"
                message="The plugin search is not available."
                onRetry={() => void searchQuery.refetch()}
              />
            ) : filteredEntries.length === 0 ? (
              <ResourceListState
                state="empty"
                message="No plugins match these category filters."
              />
            ) : shelvesMode && trimmedQuery === "" ? null : (
              <PluginCatalogGrid
                resetKey={searchParams.toString()}
                entries={flatEntries}
                onInstall={onInstall}
                onUninstall={onUninstall}
                onOpenPlugin={onOpenPlugin}
              />
            )}
            {shelves.length > 0 ? (
              <div
                className="space-y-8"
                data-testid="plugin-browse-shelves"
                hidden={trimmedQuery !== ""}
              >
                {shelves.map((shelf) => (
                  <BrowseShelf
                    key={shelf.key}
                    shelf={shelf}
                    onInstall={onInstall}
                    onUninstall={onUninstall}
                    onOpenPlugin={onOpenPlugin}
                  />
                ))}
              </div>
            ) : null}
          </section>
        )}
      </div>
    </ResourceCollectionViewport>
  );
}

const LOADING_SHELF_COUNT = 2;

function PluginCatalogLoading({ shelves }: { shelves: boolean }) {
  const cards = Array.from({ length: SHELF_ENTRY_LIMIT }, (_, index) => (
    <PluginCardSkeleton key={index} />
  ));
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading plugins</span>
      {shelves ? (
        <div className="space-y-8">
          {Array.from({ length: LOADING_SHELF_COUNT }, (_, index) => (
            <ResourceSourceShelf
              key={index}
              label={<Skeleton className="h-3.5 w-28" />}
            >
              <div data-plugin-shelf>
                <div
                  data-plugin-shelf-grid
                  className="grid gap-2 @max-[40rem]/resource-shelf:[&>*:nth-child(n+3)]:hidden"
                >
                  {cards}
                </div>
              </div>
            </ResourceSourceShelf>
          ))}
        </div>
      ) : (
        <PluginCardGrid>{cards}</PluginCardGrid>
      )}
    </div>
  );
}

function BrowseShelf({
  shelf,
  onInstall,
  onUninstall,
  onOpenPlugin,
}: {
  shelf: PluginBrowseShelf;
  onInstall: (initial: AddPluginInitial) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const [searchParams] = useSearchParams();
  const shelfParams = new URLSearchParams(searchParams);
  shelfParams.set("shelf", shelf.key);
  const visible = shelf.entries.slice(0, SHELF_ENTRY_LIMIT);
  return (
    <ResourceSourceShelf
      label={shelf.label}
      description={shelf.description}
      hideDescriptionWhenNarrow
      leading={
        shelf.key === "collection:bb-official" ? (
          <span
            className="size-4 shrink-0 bg-current text-foreground"
            style={{ mask: `url(${bbLogoUrl}) center / contain no-repeat` }}
            aria-hidden
          />
        ) : shelf.key === "collection:new-and-notable" ? (
          <Icon name="News01" className="size-4 text-foreground" aria-hidden />
        ) : (
          <PluginCategoryIcon
            categoryId={shelf.categoryId}
            className="size-4"
          />
        )
      }
      browseAction={
        shelf.entries.length > 2 ? (
          <ResourceShelfAction
            asChild
            className={cn(
              "underline underline-offset-4",
              shelf.entries.length <= SHELF_ENTRY_LIMIT &&
                "@min-[40rem]/resource-shelf:hidden",
            )}
          >
            <Link
              to={{
                pathname: getPluginsRoutePath(),
                search: shelfParams.toString(),
              }}
              aria-label={`View all ${shelf.label}`}
            >
              View all
            </Link>
          </ResourceShelfAction>
        ) : undefined
      }
    >
      <div data-plugin-shelf>
        <div
          data-plugin-shelf-grid
          className="grid gap-2 @max-[40rem]/resource-shelf:[&>*:nth-child(n+3)]:hidden"
        >
          {visible.map((entry) => (
            <PluginCatalogCard
              key={`${entry.marketplace}/${entry.entryId}`}
              entry={entry}
              onInstall={onInstall}
              onUninstall={onUninstall}
              onOpenPlugin={onOpenPlugin}
            />
          ))}
        </div>
      </div>
    </ResourceSourceShelf>
  );
}
