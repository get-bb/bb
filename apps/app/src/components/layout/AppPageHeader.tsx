import { useRef, useState, type ReactNode, type Ref } from "react";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import {
  useIsSidebarFramed,
  useIsSidebarShowing,
  useSidebarKeepsCollapsedRail,
} from "@/components/ui/sidebar.js";
import {
  COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
  COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  CHROME_ROW_CLASS,
  CHROME_ROW_HEIGHT_CLASS,
  getBbDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_TITLE_BAR_BAND_CLASS,
  MACOS_TITLE_BAR_COLLAPSED_SIDEBAR_RESERVE_CLASS,
  MACOS_TITLE_BAR_CONTROL_AXIS_CLASS,
  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
  MACOS_TITLE_BAR_ROW_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/bb-desktop";
import { useDesktopWindowState } from "@/hooks/useDesktopWindowState";
import { cn } from "@bb/shared-ui/lib/utils";
import { scrollPageToTop } from "@/lib/page-scroll-to-top";
import { resolveWindowTopLeftReserveClassName } from "./windowTopLeftReserve";

export const HEADER_ICON_BUTTON_CLASS = COARSE_POINTER_HEADER_ICON_BUTTON_CLASS;

export const HEADER_PANE_ACTION_ICON_BUTTON_CLASS =
  COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS;

export const HEADER_SEAM_CLASS = "border-b border-border-seam-vertical/60";

export const APP_PAGE_HEADER_SURFACE_CLASS = "bg-surface-scrim";

interface AppPageHeaderProps {
  center?: ReactNode;
  actions?: ReactNode;
  className?: string;
  headerRef?: Ref<HTMLElement>;
  isWindowDragRegion?: boolean;
  ownsWindowTopLeft?: boolean;
}

export function AppPageHeader({
  center,
  actions,
  className,
  headerRef,
  isWindowDragRegion = true,
  ownsWindowTopLeft = true,
}: AppPageHeaderProps) {
  const isSidebarShowing = useIsSidebarShowing();
  const sidebarKeepsCollapsedRail = useSidebarKeepsCollapsedRail();
  const isCompactViewport = useIsCompactViewport();
  const isInTitleBar = useIsSidebarFramed() && isWindowDragRegion;
  const localHeaderRef = useRef<HTMLElement>(null);
  const composedHeaderRef = useComposedRefs(headerRef, localHeaderRef);
  const handleScrollToTop = () => {
    if (localHeaderRef.current) scrollPageToTop(localHeaderRef.current);
  };
  const [desktopInfo] = useState(getBbDesktopInfo);
  const desktopWindowState = useDesktopWindowState();
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const reserveMacosTrafficLights = shouldReserveMacosTrafficLights({
    desktopInfo,
    windowState: desktopWindowState,
  });
  const windowTopLeftReserveClassName =
    isInTitleBar &&
    ownsWindowTopLeft &&
    (isCompactViewport || !isSidebarShowing)
      ? MACOS_TITLE_BAR_COLLAPSED_SIDEBAR_RESERVE_CLASS
      : resolveWindowTopLeftReserveClassName({
          isCompactViewport,
          isSidebarShowing,
          ownsWindowTopLeft,
          reserveMacosTrafficLights,
          sidebarKeepsCollapsedRail,
        });
  return (
    <header
      ref={composedHeaderRef}
      onClick={
        isCompactViewport
          ? (event) => {
              if (
                event.defaultPrevented ||
                !(event.target instanceof Element) ||
                !event.currentTarget.contains(event.target) ||
                event.target.closest(
                  'button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"])',
                )
              ) {
                return;
              }
              handleScrollToTop();
            }
          : undefined
      }
      className={cn(
        isInTitleBar
          ? [MACOS_TITLE_BAR_BAND_CLASS, MACOS_TITLE_BAR_CONTROL_AXIS_CLASS]
          : [
              CHROME_ROW_HEIGHT_CLASS,
              HEADER_SEAM_CLASS,
              APP_PAGE_HEADER_SURFACE_CLASS,
            ],
        "@container/page-header relative shrink-0 select-none px-4",
        usesDesktopChrome && isWindowDragRegion && MACOS_WINDOW_DRAG_CLASS,
        className,
      )}
    >
      {isCompactViewport ? (
        <button
          type="button"
          aria-label="Scroll to top"
          className="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onClick={handleScrollToTop}
        />
      ) : null}
      <div
        data-testid="app-page-header-content-row"
        className={cn(
          CHROME_ROW_CLASS,
          isInTitleBar && MACOS_TITLE_BAR_ROW_CLASS,
          "relative z-10 gap-1 md:gap-2",
          isCompactViewport && "pointer-events-none",
          usesDesktopChrome && [
            MACOS_CHROME_CONTROL_AXIS_CLASS,
            MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
          ],
          "transition-[padding] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
          windowTopLeftReserveClassName,
        )}
      >
        {center ? (
          <div className="flex min-w-0 flex-1 items-center">
            <div className="pointer-events-auto flex min-w-0 max-w-full items-center gap-2">
              {center}
            </div>
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}
        {actions ? (
          <div
            className={cn(
              "pointer-events-auto flex shrink-0 items-center gap-1",
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
