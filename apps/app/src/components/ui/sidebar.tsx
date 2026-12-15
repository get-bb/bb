import * as React from "react";
import { flushSync } from "react-dom";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { Slot } from "@radix-ui/react-slot";

import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { cn } from "@bb/shared-ui/lib/utils";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { setCompactSidebarDrawerShowing } from "./sidebar-mobile-drawer-visibility.js";
import { usePanelShelfState } from "./secondary-panel-shelf-visibility.js";
import {
  applySidebarMobileDragStyles,
  clampSidebarMobileWidth,
  clearSidebarMobileDragAttributes,
  getSidebarMobilePanelWidth,
  SIDEBAR_MOBILE_DRAG_SETTLE_MS,
  sidebarMobileWidthStyle,
  type SidebarMobileWidthStyle,
} from "./sidebar-mobile-motion.js";
import { MACOS_WINDOW_DRAG_CLASS } from "@/lib/bb-desktop";
import { loadWithDownloadRetries } from "@/lib/define-split";

const SIDEBAR_WIDTH = "16rem";
const SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS = 1000;
const SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS =
  "max-md:[transition:translate_220ms_cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none!";

const SIDEBAR_FRAME_CLASS =
  "bg-sidebar bg-[linear-gradient(var(--surface-recessed),var(--surface-recessed))] pt-(--bb-window-title-bar-height) pr-(--bb-window-frame-lip) pb-(--bb-window-frame-lip) [--bb-window-frame-top:var(--bb-window-title-bar-height)] [--bb-window-frame-lip:var(--bb-frame-window-lip)]";
const SIDEBAR_FRAME_LEADING_LIP_CLASS =
  "pl-(--bb-window-frame-leading-lip) [--bb-window-frame-leading-lip:var(--bb-window-frame-lip)]";
const SIDEBAR_FRAMED_PANEL_CLASS =
  "group-data-[framed]/sidebar-wrapper:top-(--bb-window-frame-top) group-data-[framed]/sidebar-wrapper:h-[calc(var(--bb-shell-height)_-_var(--bb-window-frame-top)_-_var(--bb-window-frame-lip))] group-data-[framed]/sidebar-wrapper:border-r-0! group-data-[framed]/sidebar-wrapper:bg-transparent";
const SIDEBAR_FRAMED_CARD_EDGE_CLASS = "border-y border-l border-border";
const SIDEBAR_FRAMED_INSET_CLASS =
  "isolate px-px pb-px [mask-repeat:no-repeat] [mask-size:100%_100%] -mt-(--bb-window-title-bar-height) h-[calc(100%+var(--bb-window-title-bar-height))] bg-transparent [clip-path:inset(0_round_0_0_var(--bb-frame-card-radius)_0)] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:top-(--bb-window-title-bar-height) before:-z-10 before:rounded-tr-(--bb-frame-card-radius) before:rounded-br-(--bb-frame-card-radius) before:bg-background";
const SIDEBAR_FRAMED_INSET_EDGE_CLASS =
  "pointer-events-none absolute inset-x-0 bottom-0 top-(--bb-window-title-bar-height) z-50 rounded-tr-(--bb-frame-card-radius) rounded-br-(--bb-frame-card-radius) border border-border";
const SIDEBAR_FRAMED_EXPANDED_INSET_CLASS =
  "[mask-image:var(--bb-window-card-mask-square-left)] after:pointer-events-none after:absolute after:top-0 after:left-0 after:h-(--bb-window-title-bar-height) after:w-px after:bg-border";
const SIDEBAR_FRAMED_COLLAPSED_INSET_CLASS =
  "[mask-image:var(--bb-window-card-mask)] [clip-path:inset(0_round_0_0_var(--bb-frame-card-radius)_var(--bb-frame-card-radius))] before:rounded-tl-(--bb-frame-card-radius) before:rounded-bl-(--bb-frame-card-radius) [transition:clip-path_0s_linear_200ms] before:[transition:border-top-left-radius_0s_linear_200ms,border-bottom-left-radius_0s_linear_200ms]";
const SIDEBAR_FRAMED_COLLAPSED_INSET_EDGE_CLASS =
  "rounded-tl-(--bb-frame-card-radius) rounded-bl-(--bb-frame-card-radius) [transition:border-top-left-radius_0s_linear_200ms,border-bottom-left-radius_0s_linear_200ms]";

type SidebarMobileModule = typeof import("./sidebar-mobile.js");

let sidebarMobileModule: SidebarMobileModule | null = null;
let sidebarMobileLoad: Promise<SidebarMobileModule> | null = null;
const sidebarMobileListeners = new Set<() => void>();

export function preloadSidebarMobile(): Promise<SidebarMobileModule> {
  sidebarMobileLoad ??= loadWithDownloadRetries(
    () => import("./sidebar-mobile.js"),
  ).then(
    (module) => {
      sidebarMobileModule = module;
      for (const listener of sidebarMobileListeners) listener();
      return module;
    },
    (error: unknown) => {
      sidebarMobileLoad = null;
      throw error;
    },
  );
  return sidebarMobileLoad;
}

function subscribeSidebarMobile(listener: () => void): () => void {
  sidebarMobileListeners.add(listener);
  return () => {
    sidebarMobileListeners.delete(listener);
  };
}

function getSidebarMobileModule(): SidebarMobileModule | null {
  return sidebarMobileModule;
}

function warmSidebarMobile(): void {
  void preloadSidebarMobile().catch(() => undefined);
}

function useSidebarMobileModule(
  isCompactViewport: boolean,
): SidebarMobileModule | null {
  const loaded = React.useSyncExternalStore(
    subscribeSidebarMobile,
    getSidebarMobileModule,
    getSidebarMobileModule,
  );
  React.useEffect(() => {
    if (isCompactViewport && loaded === null) warmSidebarMobile();
  }, [isCompactViewport, loaded]);
  return isCompactViewport ? loaded : null;
}

function scheduleSidebarMobileRealization(realize: () => void): () => void {
  let settled = false;
  let idleHandle: number | null = null;
  let firstFrame: number | null = null;
  let secondFrame: number | null = null;
  const cancel = () => {
    if (idleHandle !== null) {
      window.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
    if (firstFrame !== null) {
      window.cancelAnimationFrame(firstFrame);
      firstFrame = null;
    }
    if (secondFrame !== null) {
      window.cancelAnimationFrame(secondFrame);
      secondFrame = null;
    }
    window.clearTimeout(timeout);
  };
  const run = () => {
    if (settled) {
      return;
    }
    settled = true;
    cancel();
    realize();
  };
  const timeout = window.setTimeout(run, SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS);
  if (typeof window.requestIdleCallback === "function") {
    idleHandle = window.requestIdleCallback(
      () => {
        idleHandle = null;
        run();
      },
      { timeout: SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS },
    );
  } else {
    firstFrame = window.requestAnimationFrame(() => {
      firstFrame = null;
      secondFrame = window.requestAnimationFrame(() => {
        secondFrame = null;
        run();
      });
    });
  }
  return () => {
    settled = true;
    cancel();
  };
}

type SidebarContext = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  openMobileSidebar: () => void;
  closeMobileSidebar: () => void;
  isMobileSidebarClosing: boolean;
  isMobileSidebarRealized: boolean;
  suppressMobileOpenAnimation: boolean;
  setSuppressMobileOpenAnimation: (suppress: boolean) => void;
  suppressMobileCloseAnimation: boolean;
  setSuppressMobileCloseAnimation: (suppress: boolean) => void;
  isCompactViewport: boolean;
  toggleSidebar: () => void;
  mobileWidth: number | null;
  onMobileWidthChange?: (width: number | null) => void;
  setPreviewMobileWidth: (width: number | null) => void;
  getMobilePanelWidth: () => number;
};

const SidebarContext = React.createContext<SidebarContext | null>(null);

const SidebarWidthContext = React.createContext<string>(SIDEBAR_WIDTH);

const SidebarShowingContext = React.createContext<boolean | null>(null);

const SidebarCollapsedRailWidthContext = React.createContext<string | null>(
  null,
);

function useSidebar() {
  const context = React.useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.");
  }

  return context;
}

function useIsSidebarShowing(): boolean {
  const isShowing = React.useContext(SidebarShowingContext);
  if (isShowing === null) {
    throw new Error(
      "useIsSidebarShowing must be used within a SidebarProvider.",
    );
  }
  return isShowing;
}

function useOptionalIsSidebarShowing(): boolean | null {
  return React.useContext(SidebarShowingContext);
}

const SidebarFramedContext = React.createContext(false);

function useIsSidebarFramed(): boolean {
  return React.useContext(SidebarFramedContext);
}

function useSidebarKeepsCollapsedRail(): boolean {
  return React.useContext(SidebarCollapsedRailWidthContext) !== null;
}

function useCloseMobileSidebar() {
  const { closeMobileSidebar } = useSidebar();
  return closeMobileSidebar;
}

const SidebarProvider = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    defaultOpen?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    width?: string;
    collapsedRailWidth?: string;
    framed?: boolean;
    mobileWidth?: number | null;
    onMobileWidthChange?: (width: number | null) => void;
  }
>(
  (
    {
      defaultOpen = true,
      open: openProp,
      onOpenChange: setOpenProp,
      width = SIDEBAR_WIDTH,
      collapsedRailWidth,
      framed = false,
      mobileWidth = null,
      onMobileWidthChange,
      className,
      style,
      children,
      ...props
    },
    ref,
  ) => {
    const isCompactViewport = useIsCompactViewport();
    const desktopCollapsedRailWidth = isCompactViewport
      ? null
      : (collapsedRailWidth ?? null);
    const isFramed = framed && !isCompactViewport;
    const [openMobile, setOpenMobile] = React.useState(false);
    const [suppressMobileOpenAnimation, setSuppressMobileOpenAnimation] =
      React.useState(false);
    const [suppressMobileCloseAnimation, setSuppressMobileCloseAnimation] =
      React.useState(false);
    const [isMobileSidebarClosing, setIsMobileSidebarClosing] =
      React.useState(false);
    const [hasRealizedMobileSidebar, setHasRealizedMobileSidebar] =
      React.useState(false);
    const realizeMobileSidebar = React.useCallback(() => {
      setHasRealizedMobileSidebar(true);
    }, []);
    const [previewMobileWidth, setPreviewMobileWidth] = React.useState<
      number | null
    >(null);
    const activePreviewMobileWidth =
      openMobile && isCompactViewport ? previewMobileWidth : null;
    const effectiveMobileWidth = activePreviewMobileWidth ?? mobileWidth;
    const clampedMobileWidth =
      effectiveMobileWidth !== null && Number.isFinite(effectiveMobileWidth)
        ? clampSidebarMobileWidth(effectiveMobileWidth)
        : null;
    const getMobilePanelWidth = React.useCallback(
      () => getSidebarMobilePanelWidth(clampedMobileWidth),
      [clampedMobileWidth],
    );
    const mobileSettleTimeoutRef = React.useRef<number | null>(null);

    const clearMobileSettleTimeout = React.useCallback(() => {
      if (mobileSettleTimeoutRef.current !== null) {
        window.clearTimeout(mobileSettleTimeoutRef.current);
        mobileSettleTimeoutRef.current = null;
      }
    }, []);

    const openMobileRef = React.useRef(openMobile);
    React.useEffect(() => {
      openMobileRef.current = openMobile;
    }, [openMobile]);

    React.useEffect(() => {
      setCompactSidebarDrawerShowing(isCompactViewport && openMobile);
      return () => {
        setCompactSidebarDrawerShowing(false);
      };
    }, [isCompactViewport, openMobile]);

    const closeMobileSidebar = React.useCallback(() => {
      if (!openMobileRef.current || mobileSettleTimeoutRef.current !== null) {
        return;
      }

      React.startTransition(() => {
        setIsMobileSidebarClosing(true);
      });
    }, []);

    React.useLayoutEffect(() => {
      if (!isMobileSidebarClosing || mobileSettleTimeoutRef.current !== null) {
        return;
      }

      applySidebarMobileDragStyles({
        progress: 0,
        settling: true,
        panelWidth: getMobilePanelWidth(),
      });
      mobileSettleTimeoutRef.current = window.setTimeout(() => {
        mobileSettleTimeoutRef.current = null;
        flushSync(() => {
          setSuppressMobileOpenAnimation(false);
          setSuppressMobileCloseAnimation(true);
          setIsMobileSidebarClosing(false);
          setOpenMobile(false);
        });
        clearSidebarMobileDragAttributes();
      }, SIDEBAR_MOBILE_DRAG_SETTLE_MS);
    }, [getMobilePanelWidth, isMobileSidebarClosing]);

    const openMobileSidebarRef = React.useRef<() => void>(() => {});
    const openMobileSidebar = React.useCallback(() => {
      if (openMobileRef.current || mobileSettleTimeoutRef.current !== null) {
        return;
      }

      if (getSidebarMobileModule() === null) {
        void preloadSidebarMobile().then(
          () => openMobileSidebarRef.current(),
          () => undefined,
        );
        return;
      }

      React.startTransition(() => {
        realizeMobileSidebar();
      });
      applySidebarMobileDragStyles({
        progress: 1,
        settling: true,
        panelWidth: getMobilePanelWidth(),
      });
      mobileSettleTimeoutRef.current = window.setTimeout(() => {
        mobileSettleTimeoutRef.current = null;
        flushSync(() => {
          setSuppressMobileOpenAnimation(true);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);
        });
        clearSidebarMobileDragAttributes();
      }, SIDEBAR_MOBILE_DRAG_SETTLE_MS);
    }, [getMobilePanelWidth, realizeMobileSidebar]);
    React.useEffect(() => {
      openMobileSidebarRef.current = openMobileSidebar;
    }, [openMobileSidebar]);

    React.useEffect(
      () => () => {
        clearMobileSettleTimeout();
      },
      [clearMobileSettleTimeout],
    );

    if (isCompactViewport && openMobile && !hasRealizedMobileSidebar) {
      setHasRealizedMobileSidebar(true);
    }
    const isMobileSidebarRealized =
      isCompactViewport && hasRealizedMobileSidebar;
    React.useEffect(() => {
      if (!isCompactViewport || hasRealizedMobileSidebar) {
        return;
      }
      return scheduleSidebarMobileRealization(realizeMobileSidebar);
    }, [hasRealizedMobileSidebar, isCompactViewport, realizeMobileSidebar]);

    const [animationOpenMobile, setAnimationOpenMobile] =
      React.useState(openMobile);
    if (animationOpenMobile !== openMobile) {
      setAnimationOpenMobile(openMobile);
      if (openMobile) {
        setSuppressMobileCloseAnimation(false);
      } else {
        setSuppressMobileOpenAnimation(false);
      }
    }

    const [_open, _setOpen] = React.useState(defaultOpen);
    const open = openProp ?? _open;
    const setOpen = React.useCallback(
      (value: boolean | ((value: boolean) => boolean)) => {
        const openState = typeof value === "function" ? value(open) : value;
        if (setOpenProp) {
          setOpenProp(openState);
        } else {
          _setOpen(openState);
        }
      },
      [setOpenProp, open],
    );

    const toggleSidebar = React.useCallback(() => {
      if (!isCompactViewport) {
        setOpen((open) => !open);
        return;
      }
      if (openMobile) {
        closeMobileSidebar();
        return;
      }
      openMobileSidebar();
    }, [
      closeMobileSidebar,
      isCompactViewport,
      openMobile,
      openMobileSidebar,
      setOpen,
    ]);

    const state = open ? "expanded" : "collapsed";

    const contextValue = React.useMemo<SidebarContext>(
      () => ({
        state,
        open,
        setOpen,
        isCompactViewport,
        openMobile,
        setOpenMobile,
        openMobileSidebar,
        closeMobileSidebar,
        isMobileSidebarClosing,
        isMobileSidebarRealized,
        suppressMobileOpenAnimation,
        setSuppressMobileOpenAnimation,
        suppressMobileCloseAnimation,
        setSuppressMobileCloseAnimation,
        toggleSidebar,
        mobileWidth: clampedMobileWidth,
        onMobileWidthChange,
        setPreviewMobileWidth,
        getMobilePanelWidth,
      }),
      [
        state,
        open,
        setOpen,
        isCompactViewport,
        openMobile,
        setOpenMobile,
        openMobileSidebar,
        closeMobileSidebar,
        isMobileSidebarClosing,
        isMobileSidebarRealized,
        suppressMobileOpenAnimation,
        setSuppressMobileOpenAnimation,
        suppressMobileCloseAnimation,
        setSuppressMobileCloseAnimation,
        toggleSidebar,
        clampedMobileWidth,
        onMobileWidthChange,
        getMobilePanelWidth,
      ],
    );

    const isSidebarShowing = isCompactViewport ? openMobile : open;
    const resolvedMobileWidthStyle = React.useMemo<SidebarMobileWidthStyle>(
      () =>
        clampedMobileWidth !== null
          ? { "--sidebar-width-mobile": `${clampedMobileWidth}px` }
          : sidebarMobileWidthStyle,
      [clampedMobileWidth],
    );

    return (
      <SidebarContext.Provider value={contextValue}>
        <SidebarShowingContext.Provider value={isSidebarShowing}>
          <SidebarWidthContext.Provider value={width}>
            <SidebarCollapsedRailWidthContext.Provider
              value={desktopCollapsedRailWidth}
            >
              <SidebarFramedContext.Provider value={isFramed}>
                {}
                <div
                  data-framed={isFramed ? "" : undefined}
                  style={
                    {
                      ...resolvedMobileWidthStyle,
                      ...(isFramed
                        ? {
                            "--bb-window-card-collapsed-left":
                              desktopCollapsedRailWidth ??
                              "var(--bb-window-frame-leading-lip)",
                          }
                        : {}),
                      ...style,
                    } as React.CSSProperties
                  }
                  className={cn(
                    "group/sidebar-wrapper flex h-full min-h-0 w-full max-md:overflow-clip",
                    isFramed && SIDEBAR_FRAME_CLASS,
                    isFramed &&
                      desktopCollapsedRailWidth === null &&
                      SIDEBAR_FRAME_LEADING_LIP_CLASS,
                    className,
                  )}
                  ref={ref}
                  {...props}
                >
                  {isFramed ? (
                    <div
                      aria-hidden="true"
                      data-testid="window-title-bar-drag-region"
                      className={cn(
                        "fixed inset-x-0 top-0 h-(--bb-window-title-bar-height)",
                        MACOS_WINDOW_DRAG_CLASS,
                      )}
                    />
                  ) : null}
                  {children}
                </div>
              </SidebarFramedContext.Provider>
            </SidebarCollapsedRailWidthContext.Provider>
          </SidebarWidthContext.Provider>
        </SidebarShowingContext.Provider>
      </SidebarContext.Provider>
    );
  },
);
SidebarProvider.displayName = "SidebarProvider";

const Sidebar = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(
  ({ className, style, children, ...props }, ref) => {
    const {
      isCompactViewport,
      state,
      openMobile,
      setOpenMobile,
      closeMobileSidebar,
      isMobileSidebarRealized,
      suppressMobileOpenAnimation,
      setSuppressMobileOpenAnimation,
      suppressMobileCloseAnimation,
      setSuppressMobileCloseAnimation,
      getMobilePanelWidth,
      onMobileWidthChange,
      setPreviewMobileWidth,
    } = useSidebar();
    const mobile = useSidebarMobileModule(isCompactViewport);
    const width = React.useContext(SidebarWidthContext);
    const collapsedRailWidth = React.useContext(
      SidebarCollapsedRailWidthContext,
    );
    const widthStyle = {
      "--sidebar-width": width,
      ...(collapsedRailWidth === null
        ? {}
        : { "--sidebar-rail-width": collapsedRailWidth }),
    } as React.CSSProperties;
    const handleOpenMobileChange = React.useCallback(
      (nextOpen: boolean) => {
        if (nextOpen) {
          setSuppressMobileCloseAnimation(false);
        } else {
          setSuppressMobileOpenAnimation(false);
        }
        setOpenMobile(nextOpen);
      },
      [
        setOpenMobile,
        setSuppressMobileCloseAnimation,
        setSuppressMobileOpenAnimation,
      ],
    );
    const shouldSuppressMobileCloseAnimation =
      !openMobile && suppressMobileCloseAnimation;
    const mobileBackdropStyle = React.useMemo<
      React.CSSProperties | undefined
    >(() => {
      if (shouldSuppressMobileCloseAnimation) {
        return {
          opacity: 0,
          translate: "0px",
          pointerEvents: "none",
          transition: "none",
        };
      }

      return undefined;
    }, [shouldSuppressMobileCloseAnimation]);

    if (isCompactViewport) {
      if (mobile === null) return null;
      return (
        <mobile.SidebarMobilePanel
          ref={ref}
          open={openMobile}
          onOpenChange={handleOpenMobileChange}
          onDismiss={closeMobileSidebar}
          suppressOpenAnimation={suppressMobileOpenAnimation}
          backdropStyle={mobileBackdropStyle}
          getPanelWidth={getMobilePanelWidth}
          onWidthChange={onMobileWidthChange}
          onPreviewWidthChange={setPreviewMobileWidth}
          className={className}
          style={style}
          {...props}
        >
          {isMobileSidebarRealized ? children : null}
        </mobile.SidebarMobilePanel>
      );
    }

    return (
      <div
        ref={ref}
        className="group peer text-sidebar-foreground"
        data-state={state}
        data-collapsible={
          state === "collapsed"
            ? collapsedRailWidth === null
              ? "offcanvas"
              : "rail"
            : ""
        }
        data-variant="sidebar"
        data-side="left"
      >
        {}
        <div
          data-sidebar="gap"
          style={widthStyle}
          className={cn(
            "relative hidden h-full w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear md:block",
            "group-data-[collapsible=offcanvas]:w-0",
            "group-data-[collapsible=rail]:w-(--sidebar-rail-width)",
          )}
        />
        <div
          data-sidebar="panel"
          className={cn(
            "fixed inset-y-0 z-10 flex h-(--bb-shell-height) w-(--sidebar-width) select-none flex-col bg-sidebar text-sidebar-foreground [transition:left_200ms_linear,right_200ms_linear,width_200ms_linear,visibility_0s_linear_0s]",
            "group-data-[collapsible=offcanvas]:invisible group-data-[collapsible=offcanvas]:[transition:left_200ms_linear,right_200ms_linear,width_200ms_linear,visibility_0s_linear_200ms]",
            "left-(--bb-window-frame-leading-lip) group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]",
            "group-data-[collapsible=rail]:w-(--sidebar-rail-width)",
            "border-border-seam group-data-[side=left]:border-r",
            SIDEBAR_FRAMED_PANEL_CLASS,
            className,
          )}
          style={{ ...widthStyle, ...style }}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            className="flex h-full w-full flex-col bg-sidebar group-data-[framed]/sidebar-wrapper:bg-transparent pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
          >
            {children}
          </div>
        </div>
      </div>
    );
  },
);
Sidebar.displayName = "Sidebar";

const SidebarCollapsibleBody = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & { contentInFlow?: boolean }
>(({ className, children, contentInFlow = false, ...props }, ref) => {
  const { open } = useSidebar();
  const width = React.useContext(SidebarWidthContext);
  const collapsedRailWidth = React.useContext(SidebarCollapsedRailWidthContext);
  const isFramed = useIsSidebarFramed();
  return (
    <div
      ref={ref}
      data-sidebar="collapsible-body"
      inert={collapsedRailWidth !== null && !open ? true : undefined}
      className={cn(
        "relative min-w-0 flex-1 [transition:visibility_0s_linear_0s]",
        "group-data-[collapsible=rail]:invisible group-data-[collapsible=rail]:[transition:visibility_0s_linear_200ms]",
        isFramed
          ? [
              "rounded-tl-(--bb-frame-card-radius) rounded-bl-(--bb-frame-card-radius) bg-sidebar [clip-path:inset(0_-6px_0_0_round_var(--bb-frame-card-radius)_0_0_var(--bb-frame-card-radius))]",
              SIDEBAR_FRAMED_CARD_EDGE_CLASS,
            ]
          : "[clip-path:inset(0_-6px_0_0)]",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex",
          contentInFlow ? "relative h-full" : "absolute inset-y-0 right-0",
        )}
        style={{
          width:
            collapsedRailWidth === null
              ? "100%"
              : `calc(${width} - ${collapsedRailWidth})`,
        }}
      >
        {children}
      </div>
    </div>
  );
});
SidebarCollapsibleBody.displayName = "SidebarCollapsibleBody";

const SidebarTrigger = React.forwardRef<
  React.ComponentRef<typeof Button>,
  React.ComponentProps<typeof Button>
>(({ className, onClick, "aria-expanded": ariaExpanded, ...props }, ref) => {
  const { isCompactViewport, open, openMobile, toggleSidebar } = useSidebar();

  return (
    <Button
      ref={ref}
      data-sidebar="trigger"
      variant="ghost"
      size="icon"
      className={cn(
        COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
        "select-none",
        className,
      )}
      aria-expanded={ariaExpanded ?? (isCompactViewport ? openMobile : open)}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      {...props}
    >
      <Icon name="PanelLeft" />
      <span className="sr-only">Toggle Sidebar</span>
    </Button>
  );
});
SidebarTrigger.displayName = "SidebarTrigger";

const SidebarInset = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"main">
>(({ className, children, ...props }, ref) => {
  const {
    isCompactViewport,
    open,
    openMobile,
    setOpenMobile,
    openMobileSidebar,
    suppressMobileOpenAnimation,
    setSuppressMobileOpenAnimation,
    setSuppressMobileCloseAnimation,
    getMobilePanelWidth,
  } = useSidebar();
  const isFramed = useIsSidebarFramed();
  const mobile = useSidebarMobileModule(isCompactViewport);
  const shelfState = isCompactViewport
    ? openMobile
      ? "open"
      : "closed"
    : undefined;
  const panelShelfState = usePanelShelfState({
    isCompactViewport,
    isSidebarDrawerOpen: openMobile,
  });

  return (
    <main
      ref={ref}
      data-sidebar="inset"
      data-sidebar-shelf={shelfState}
      data-panel-shelf={panelShelfState}
      style={
        openMobile && suppressMobileOpenAnimation
          ? { transition: "none" }
          : undefined
      }
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background max-md:z-30",
        SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS,
        "data-[sidebar-shelf=open]:translate-x-(--sidebar-width-mobile) data-[sidebar-shelf]:will-change-[translate]",
        "data-[panel-shelf=full]:-translate-x-full data-[panel-shelf]:will-change-[translate]",
        isFramed && SIDEBAR_FRAMED_INSET_CLASS,
        isFramed && open && SIDEBAR_FRAMED_EXPANDED_INSET_CLASS,
        isFramed && !open && SIDEBAR_FRAMED_COLLAPSED_INSET_CLASS,
        className,
      )}
      {...props}
    >
      {children}
      {mobile === null ? null : (
        <mobile.SidebarInsetSwipe
          openMobile={openMobile}
          setOpenMobile={setOpenMobile}
          openMobileSidebar={openMobileSidebar}
          setSuppressMobileOpenAnimation={setSuppressMobileOpenAnimation}
          setSuppressMobileCloseAnimation={setSuppressMobileCloseAnimation}
          getMobilePanelWidth={getMobilePanelWidth}
        />
      )}
      {isFramed ? (
        <span
          aria-hidden
          data-sidebar="inset-edge"
          className={cn(
            SIDEBAR_FRAMED_INSET_EDGE_CLASS,
            !open && SIDEBAR_FRAMED_COLLAPSED_INSET_EDGE_CLASS,
          )}
        />
      ) : null}
    </main>
  );
});
SidebarInset.displayName = "SidebarInset";

const SidebarFooter = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  );
});
SidebarFooter.displayName = "SidebarFooter";

const SidebarContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRefs(ref, contentRef);
  React.useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const readScrollbarLane = () => element.offsetWidth - element.clientWidth;
    const publishScrollbarLane = (lane: number) => {
      element.style.setProperty("--bb-sidebar-scrollbar-lane", `${lane}px`);
    };
    publishScrollbarLane(readScrollbarLane());
    return observeSharedResize(element, {
      read: readScrollbarLane,
      write: publishScrollbarLane,
    });
  }, []);
  return (
    <div
      ref={composedRef}
      data-sidebar="content"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto bg-sidebar [scrollbar-gutter:stable]",
        className,
      )}
      {...props}
    />
  );
});
SidebarContent.displayName = "SidebarContent";

const SidebarMenu = React.forwardRef<
  HTMLUListElement,
  React.ComponentProps<"ul">
>(({ className, ...props }, ref) => (
  <ul
    ref={ref}
    data-sidebar="menu"
    className={cn("flex w-full min-w-0 flex-col gap-1", className)}
    {...props}
  />
));
SidebarMenu.displayName = "SidebarMenu";

const SidebarMenuItem = React.forwardRef<
  HTMLLIElement,
  React.ComponentProps<"li">
>(({ className, ...props }, ref) => (
  <li
    ref={ref}
    data-sidebar="menu-item"
    className={cn("group/menu-item relative", className)}
    {...props}
  />
));
SidebarMenuItem.displayName = "SidebarMenuItem";

const SIDEBAR_MENU_BUTTON_CLASS =
  "flex h-8 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm outline-none ring-sidebar-ring transition-[width,height,padding] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[state=open]:hover:bg-sidebar-accent data-[state=open]:hover:text-sidebar-accent-foreground [&>span:last-child]:truncate [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0";

const SidebarMenuButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & {
    asChild?: boolean;
    tooltip?: React.ComponentProps<typeof TooltipContent>;
  }
>(({ asChild = false, tooltip, className, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  const { isCompactViewport, state } = useSidebar();

  const button = (
    <Comp
      ref={ref}
      data-sidebar="menu-button"
      className={cn(SIDEBAR_MENU_BUTTON_CLASS, className)}
      {...props}
    />
  );

  if (!tooltip) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isCompactViewport}
        {...tooltip}
      />
    </Tooltip>
  );
});
SidebarMenuButton.displayName = "SidebarMenuButton";

export {
  clampSidebarMobileWidth,
  Sidebar,
  SidebarCollapsibleBody,
  SidebarContent,
  SidebarFooter,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useCloseMobileSidebar,
  useIsSidebarFramed,
  useIsSidebarShowing,
  useOptionalIsSidebarShowing,
  useSidebar,
  useSidebarKeepsCollapsedRail,
};
