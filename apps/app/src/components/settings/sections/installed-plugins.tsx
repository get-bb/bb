import { matchPath, useLocation } from "react-router-dom";
import { PluginsOverview } from "@/components/plugin/PluginsOverview";
import { SETTINGS_PLUGIN_ROUTE_PATH } from "@/lib/route-paths";
import { PluginDetailPaneView } from "@/views/ToolsView";

export function InstalledPluginsSettings() {
  const { pathname } = useLocation();
  const pluginId = matchPath(SETTINGS_PLUGIN_ROUTE_PATH, pathname)?.params
    .pluginId;
  return (
    <div className="-mx-4 -mt-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mt-5">
      {pluginId ? (
        <PluginDetailPaneView pluginId={pluginId} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col pt-4 md:pt-5">
          <PluginsOverview mode="installed" />
        </div>
      )}
    </div>
  );
}
