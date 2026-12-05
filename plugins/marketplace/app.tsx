import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

import { getMarketplaceRoutePath } from "@bb/client-core";
import { parseMarketplaceRoute } from "./routes";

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
    experimental_usePageTitle({ subPath }) {
      const route = parseMarketplaceRoute(subPath);
      if (route.kind === "missing") return null;
      if (route.kind === "browse")
        return { title: "Browse", windowTitle: "Browse · Marketplace" };
      return {
        breadcrumbs: [
          { label: "Browse", to: getMarketplaceRoutePath() },
          { label: route.id },
        ],
        windowTitle: route.id + " · Marketplace",
      };
    },
  });
});
