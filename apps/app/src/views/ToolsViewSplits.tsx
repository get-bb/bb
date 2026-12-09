import { defineSplit } from "@/lib/define-split";
import { RouteLoadingSkeleton } from "@/components/ui/route-loading-skeleton";
import { PluginDetailLoading } from "@/components/plugin/PluginDetailLoading";

export const LazyPluginsView = defineSplit<{ detailKey?: string }>({
  id: "plugins-view",
  load: () => import("./ToolsView").then((module) => module.PluginsView),
  loading: () => <RouteLoadingSkeleton isBoundedPane={false} variant="page" />,
  tier: "intent",
});

export const LazyPluginDetailPaneView = defineSplit<{ pluginId: string }>({
  id: "plugin-detail-pane-view",
  load: () =>
    import("./ToolsView").then((module) => module.PluginDetailPaneView),
  loading: PluginDetailLoading,
  tier: "intent",
});
