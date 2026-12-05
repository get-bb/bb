import { UrlLink } from "@get-bb/plugin-sdk/app";
import { useState, useRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { ResourceListState } from "@bb/shared-ui/resource-list";
import { BrowsePluginsTab } from "./BrowsePluginsTab";
import { PluginAuthorPage } from "./PluginAuthorPage";
import {
  CatalogPluginDetail,
  CatalogPluginDetailBanner,
  selectedListingEntry,
} from "./CatalogPluginDetail";
import {
  CatalogInstallDialog,
  type CatalogInstallTarget,
} from "./CatalogInstallDialog";
import {
  marketplaceEntryForRoute,
  installedPluginCatalogEntry,
} from "./installed-plugin-catalog";
import { parsePluginDetailKey } from "./detail-key";
import { PanelLocation, parseMarketplaceRoute } from "./navigation";
import {
  usePluginCatalogSearch,
  usePluginList,
  type PluginCatalogSearchEntry,
} from "./data";
import { useInstallJobMonitor } from "./install-jobs";
import { PluginRemovalDialog, usePluginRemoval } from "./usePluginRemoval";

export function MarketplacePanel(props: PluginNavPanelProps) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <PanelLocation.Provider value={props}>
        <MarketplacePage {...props} />
      </PanelLocation.Provider>
    </QueryClientProvider>
  );
}

function MarketplacePage({
  subPath,
  experimental_search = "",
}: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const route = parseMarketplaceRoute(subPath);
  const catalog = usePluginCatalogSearch("", {
    enabled: route.kind === "entry",
  });
  const plugins = usePluginList({ enabled: true });
  useInstallJobMonitor();
  const removal = usePluginRemoval();
  const sourceLink = useRef<HTMLSpanElement>(null);
  const [install, setInstall] = useState<CatalogInstallTarget | null>(null);
  const uninstall = (entry: PluginCatalogSearchEntry) => {
    const match = plugins.data?.find(
      (p) => installedPluginCatalogEntry(p, [entry]) !== undefined,
    );
    if (match) removal.open(match);
  };
  const openEntry = (key: string) => {
    const { pluginId, listing } = parsePluginDetailKey(key);
    const search = new URLSearchParams(experimental_search);
    if (listing === null) search.delete("listing");
    else search.set("listing", listing);
    navigate.toPluginPanel("browse", {
      subPath: "entry/" + pluginId,
      experimental_search: search.toString(),
    });
  };
  const actions = {
    onInstall: setInstall,
    onUninstall: uninstall,
    onOpenPlugin: openEntry,
  };
  const manage = (id: string) => navigate.experimental_toPluginManagement(id);
  let page;
  if (route.kind === "browse")
    page = (
      <BrowsePluginsTab
        {...actions}
        onInstallFromSource={() => sourceLink.current?.click()}
      />
    );
  else if (route.kind === "author")
    page = <PluginAuthorPage authorKey={route.id} {...actions} />;
  else if (route.kind === "entry" && catalog.isPending)
    page = <ResourceListState state="loading" message="Loading plugin" />;
  else if (route.kind === "entry" && catalog.isError && !catalog.data)
    page = (
      <ResourceListState
        state="error"
        message="The plugin catalog is not available."
        onRetry={() => void catalog.refetch()}
      />
    );
  else {
    const entries = catalog.data?.entries ?? [];
    const listing = new URLSearchParams(experimental_search).get("listing");
    const entry =
      route.kind === "entry"
        ? marketplaceEntryForRoute(route.id, listing, entries)
        : undefined;
    if (!entry)
      page = (
        <ResourceListState
          state="empty"
          message="Marketplace page not found."
        />
      );
    else {
      const selected = listing ? selectedListingEntry(entry, listing) : entry;
      page = (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <CatalogPluginDetailBanner entry={selected} onOpenPlugin={manage} />
          <div className="pt-3 md:pt-4">
            <CatalogPluginDetail
              key={subPath + ":" + selected.marketplace}
              entry={selected}
              {...actions}
              catalogEntries={entries}
              onManage={manage}
            />
          </div>
        </div>
      );
    }
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {page}
      <UrlLink href="/plugins?view=installed&add=source" hidden>
        <span ref={sourceLink}>Install from source</span>
      </UrlLink>
      <PluginRemovalDialog removal={removal} />
      <CatalogInstallDialog
        open={install !== null}
        initial={install}
        onOpenChange={(open) => {
          if (!open) setInstall(null);
        }}
      />
    </div>
  );
}
