import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

import { useMarketplacePageTitle } from "./page-title";

const MarketplacePanel = experimental_lazy(() =>
  import("./MarketplacePanel").then(({ MarketplacePanel }) => ({
    default: MarketplacePanel,
  })),
);

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "browse",
    path: "browse",
    title: "Marketplace",
    icon: "Puzzle",
    component: MarketplacePanel,
    experimental_usePageTitle: useMarketplacePageTitle,
  });
});
