import { useEffect, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import { useAtom } from "jotai";
import type { ExperimentalSidebarPanelThreadOpenPolicy } from "@get-bb/plugin-sdk";
import { useCloseMobileSidebar } from "@/components/ui/sidebar.js";
import {
  SidebarResizeHandle,
  SidebarTopReserveRow,
} from "@/components/sidebar/SidebarChrome";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { RouteNavigationCallbackContext } from "@/components/ui/app-route-anchor";
import {
  usePluginFrontendSettled,
  usePluginSlotKind,
  type PluginNavPanelSlot,
} from "@/lib/plugin-slots";
import type { RouteSidebar } from "@/components/layout/routeSidebar";
import {
  sidebarHostedPanelAtom,
  SidebarHostedThreadOpenPolicyContext,
} from "./sidebarHostedPanelState";

function SidebarHostedPanelBody({
  panel,
  threadOpenPolicy,
  isResizing,
  onResizeMouseDown,
}: {
  panel: PluginNavPanelSlot;
  threadOpenPolicy: ExperimentalSidebarPanelThreadOpenPolicy;
  isResizing: boolean;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  const closeOnMobile = useCloseMobileSidebar();
  return (
    <section
      aria-label={panel.title}
      data-testid="sidebar-hosted-panel-body"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <SidebarTopReserveRow
        testId="sidebar-hosted-panel-top-reserve-row"
        headerSlot={
          <div
            data-sidebar-header-slot=""
            className="flex h-full min-w-0 flex-1 items-center"
          >
            <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-muted-foreground">
              {panel.title}
            </span>
          </div>
        }
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <RouteNavigationCallbackContext.Provider value={closeOnMobile}>
          <SidebarHostedThreadOpenPolicyContext.Provider
            value={threadOpenPolicy}
          >
            <PluginSlotMount
              key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
              pluginId={panel.pluginId}
              slotKind="navPanel"
              slotId={panel.id}
            >
              <panel.component subPath="" />
            </PluginSlotMount>
          </SidebarHostedThreadOpenPolicyContext.Provider>
        </RouteNavigationCallbackContext.Provider>
      </div>
      <SidebarResizeHandle
        testId="sidebar-hosted-panel-resize-handle"
        isResizing={isResizing}
        onMouseDown={onResizeMouseDown}
      />
    </section>
  );
}

export function useResolvedSidebarHostedPanel(): RouteSidebar | null {
  const [selection, setSelection] = useAtom(sidebarHostedPanelAtom);
  const navPanels = usePluginSlotKind("navPanels");
  const pluginSettled = usePluginFrontendSettled(selection?.pluginId ?? "");
  const panel = useMemo(() => {
    if (selection === null) return null;
    return (
      navPanels.find(
        (candidate) =>
          candidate.pluginId === selection.pluginId &&
          (candidate.id === selection.panelId ||
            candidate.path === selection.panelPath),
      ) ?? null
    );
  }, [navPanels, selection]);

  useEffect(() => {
    if (selection !== null && panel === null && pluginSettled) {
      setSelection(null);
    }
  }, [panel, pluginSettled, selection, setSelection]);

  return useMemo<RouteSidebar | null>(() => {
    if (selection === null || panel === null) return null;
    return {
      id: `hosted-panel/${panel.pluginId}/${panel.id}/${panel.generation}/${selection.threadOpenPolicy}`,
      render: ({ isResizing, onResizeMouseDown }) => (
        <SidebarHostedPanelBody
          panel={panel}
          threadOpenPolicy={selection.threadOpenPolicy}
          isResizing={isResizing}
          onResizeMouseDown={onResizeMouseDown}
        />
      ),
    };
  }, [panel, selection]);
}
