import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import {
  sidebarNavigationPlacement,
  useResolvedSidebarNavigation,
} from "@/components/sidebar/sidebarNavigationProvider";
import { useSidebar } from "@/components/ui/sidebar.js";
import { useMobileRecentsThreadReveal } from "@/views/useMobileRecentsThreadReveal";
import type { RouteSidebar } from "./routeSidebar";

interface AppLayoutSidebarProps {
  routeSidebar: RouteSidebar | null;
  isSettingsActive: boolean;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  isResizing: boolean;
  settingsRoutePath: string;
  backToAppRoutePath: string | null;
}

export function AppLayoutSidebar({
  routeSidebar,
  isSettingsActive,
  onResizeStart,
  isResizing,
  settingsRoutePath,
  backToAppRoutePath,
}: AppLayoutSidebarProps) {
  useMobileRecentsThreadReveal();
  const navigation = useResolvedSidebarNavigation();
  const { isCompactViewport, isMobileSidebarClosing } = useSidebar();
  const holdCurrentSidebar = isCompactViewport && isMobileSidebarClosing;
  const [lastVisible, setLastVisible] = useState({
    routeSidebar,
    backToAppRoutePath,
  });
  const lastVisibleRouteSidebarId = lastVisible.routeSidebar?.id;
  const routeSidebarId = routeSidebar?.id;
  if (
    !holdCurrentSidebar &&
    (lastVisibleRouteSidebarId !== routeSidebarId ||
      lastVisible.backToAppRoutePath !== backToAppRoutePath)
  ) {
    setLastVisible({ routeSidebar, backToAppRoutePath });
  }
  const rendered = holdCurrentSidebar
    ? lastVisible
    : { routeSidebar, backToAppRoutePath };
  const backTo =
    sidebarNavigationPlacement(navigation) === "list"
      ? rendered.backToAppRoutePath
      : null;

  return (
    <AppSidebar
      onResizeStart={onResizeStart}
      isResizing={isResizing}
      isBodyHidden={rendered.routeSidebar !== null}
      navigation={navigation}
      settingsRoutePath={settingsRoutePath}
      isSettingsActive={isSettingsActive}
      alternateBody={
        rendered.routeSidebar?.render({
          backTo,
          isResizing,
          onResizeStart,
        }) ?? null
      }
    />
  );
}
