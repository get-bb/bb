import { useLocation } from "react-router-dom";
import {
  SectionSidebar,
  SectionSidebarRow,
} from "@/components/sidebar/SectionSidebar";
import type { RouteSidebarProps } from "@/components/layout/routeSidebar";
import { PLUGIN_PAGES, resolveToolsActivePage } from "./tools-navigation";

export function ResourceSidebar(props: RouteSidebarProps) {
  const location = useLocation();
  const activePage = resolveToolsActivePage(location.pathname, location.search);
  return (
    <SectionSidebar title="Plugins" testIdPrefix="plugins" {...props}>
      <div className="mt-1 space-y-0.5">
        {PLUGIN_PAGES.map((page) => (
          <SectionSidebarRow
            key={page.id}
            active={activePage === page.id}
            label={page.label}
            to={page.to}
          />
        ))}
      </div>
    </SectionSidebar>
  );
}
