import { createContext, useContext } from "react";
import { atom } from "jotai";
import type { ExperimentalSidebarPanelThreadOpenPolicy } from "@get-bb/plugin-sdk";
import { useOptionalSidebar } from "@/components/ui/sidebar.js";

export interface SidebarHostedPanelSelection {
  itemId: string;
  pluginId: string;
  panelId: string;
  panelPath: string;
  title: string;
  threadOpenPolicy: ExperimentalSidebarPanelThreadOpenPolicy;
}

export const sidebarHostedPanelAtom = atom<SidebarHostedPanelSelection | null>(
  null,
);

export const SidebarHostedThreadOpenPolicyContext =
  createContext<ExperimentalSidebarPanelThreadOpenPolicy | null>(null);

export function useSidebarHostedThreadOpenPolicy(): ExperimentalSidebarPanelThreadOpenPolicy | null {
  return useContext(SidebarHostedThreadOpenPolicyContext);
}

export function useSidebarOpenState(): {
  isOpen: boolean;
  setOpen: (open: boolean) => void;
} {
  const sidebar = useOptionalSidebar();
  const isCompact = sidebar?.isCompactViewport ?? false;
  const isOpen = sidebar
    ? isCompact
      ? sidebar.openMobile
      : sidebar.open
    : true;
  const setOpen = (nextOpen: boolean) => {
    if (!sidebar) return;
    if (sidebar.isCompactViewport) {
      if (nextOpen) {
        sidebar.openMobileSidebar();
      } else {
        sidebar.closeMobileSidebar();
      }
      return;
    }
    sidebar.setOpen(nextOpen);
  };
  return { isOpen, setOpen };
}
