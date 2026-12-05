import {
  SectionSidebar,
  SectionSidebarRow,
} from "@/components/sidebar/SectionSidebar";
import type { RouteSidebarProps } from "@/components/layout/routeSidebar";
import {
  getInstalledPluginsRoutePath,
  getMarketplaceRoutePath,
  MARKETPLACE_PLUGIN_ID,
} from "@/lib/route-paths";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";

export function ResourceSidebar(props: RouteSidebarProps) {
  const marketplace = usePluginNavPanelChrome().some(
    ({ chrome }) =>
      chrome.pluginId === MARKETPLACE_PLUGIN_ID && chrome.path === "browse",
  );
  return (
    <SectionSidebar title="Plugins" testIdPrefix="plugins" {...props}>
      <div className="mt-1 space-y-0.5">
        {marketplace ? (
          <SectionSidebarRow
            active={false}
            label="Browse plugins"
            to={getMarketplaceRoutePath()}
          />
        ) : null}
        <SectionSidebarRow
          active
          label="Installed plugins"
          to={getInstalledPluginsRoutePath()}
        />
      </div>
    </SectionSidebar>
  );
}
