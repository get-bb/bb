import { getMarketplaceRoutePath } from "@bb/client-core";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { useSdk, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { usePluginCatalogSearch } from "./data";
import { marketplaceEntryForRoute } from "./installed-plugin-catalog";
import { pluginMarketplaceAuthorKey } from "./plugin-marketplace-author";
import { isOfficialMarketplace } from "./presentation";
import { marketplaceQueryClient } from "./query-client";
import { parseMarketplaceRoute } from "./routes";

export function useMarketplacePageTitle({
  subPath,
  experimental_search,
}: PluginNavPanelProps) {
  const sdk = useSdk();
  const route = parseMarketplaceRoute(subPath);
  const catalog = usePluginCatalogSearch(
    "",
    { enabled: route.kind === "entry" || route.kind === "author" },
    marketplaceQueryClient(sdk),
  );
  if (route.kind === "missing") return null;
  if (route.kind === "browse")
    return { title: "Browse", windowTitle: "Browse · Marketplace" };
  const entries = catalog.data?.entries ?? [];
  const entry =
    route.kind === "entry"
      ? marketplaceEntryForRoute(
          route.id,
          new URLSearchParams(experimental_search).get("listing"),
          entries,
        )
      : entries.find(
          (candidate) => pluginMarketplaceAuthorKey(candidate) === route.id,
        );
  const label =
    route.kind === "entry"
      ? splitPluginDisplayName(entry?.displayName ?? route.id).name
      : entry && isOfficialMarketplace(entry.marketplace)
        ? "BB Official"
        : (entry?.author?.name ?? "Author");
  return {
    breadcrumbs: [
      { label: "Browse", to: getMarketplaceRoutePath() },
      { label },
    ],
    windowTitle: label + " · Marketplace",
  };
}
