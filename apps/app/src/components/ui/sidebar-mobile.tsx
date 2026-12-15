import * as React from "react";
import { flushSync } from "react-dom";
import { cn } from "@bb/shared-ui/lib/utils";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { isCompactSecondaryPanelSwipeOpening } from "./secondary-panel-shelf-visibility.js";
import {
  browserNavigationEdgeGuardPx,
  ensureActiveTouchTracker,
  findTouchById,
  hasTextSelectionWithin,
  isHorizontallyScrollableElement,
  listenToGesture,
  resolveSingleStartTouch,
} from "./gesture-dom.js";
import { useHorizontalDismissDrag } from "./use-horizontal-dismiss-drag.js";
import {
  applySidebarMobileDragStyles,
  clampSidebarMobileWidth,
  clearSidebarMobileDragAttributes,
  clearSidebarMobileDragStyles,
  SIDEBAR_MOBILE_DRAG_SETTLE_MS,
} from "./sidebar-mobile-motion.js";

const SIDEBAR_MOBILE_DRAG_INTENT_PX = 3;
const SIDEBAR_MOBILE_DOUBLE_TAP_MS = 320;
const SIDEBAR_MOBILE_DOUBLE_TAP_DISTANCE_PX = 24;
const SIDEBAR_MOBILE_SWIPE_OPEN_EDGE_ZONE_PX = 72;
const SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX = 12;
const SIDEBAR_MOBILE_SWIPE_OPEN_RATIO = 0.33;
const SIDEBAR_MOBILE_SWIPE_OPEN_FLING_MIN_RATIO = 0.12;
const SIDEBAR_MOBILE_SWIPE_OPEN_FLING_VELOCITY_PX_PER_SEC = 450;
const SIDEBAR_MOBILE_SWIPE_OPEN_FLING_MAX_IDLE_MS = 100;
const SIDEBAR_MOBILE_WHEEL_SWIPE_OPEN_DISTANCE_PX = 90;
const SIDEBAR_MOBILE_WHEEL_SWIPE_RESET_MS = 250;
const SIDEBAR_MOBILE_BACKDROP_TRANSITION_CLASS =
  "[transition:opacity_220ms_cubic-bezier(0.32,0.72,0,1),translate_220ms_cubic-bezier(0.32,0.72,0,1)]";

type SidebarInsetSwipeSession = {
  kind: "pointer" | "touch";
  id: number;
  startX: number;
  startY: number;
  panelWidth: number;
  lastProgress: number;
  lastClientX: number;
  lastTimeMs: number;
  velocityX: number;
  isDragging: boolean;
  selectionRoot: Element | null;
  startTarget: Element | null;
  canPreventDefault: boolean;
};

function clampSidebarMobileSwipeProgress(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function createSidebarInsetSwipeSession({
  kind,
  id,
  startX,
  startY,
  startTimeMs,
  selectionRoot,
  startTarget,
  canPreventDefault,
  panelWidth,
}: {
  kind: "pointer" | "touch";
  id: number;
  startX: number;
  startY: number;
  startTimeMs: number;
  selectionRoot: Element | null;
  startTarget: Element | null;
  canPreventDefault: boolean;
  panelWidth: number;
}): SidebarInsetSwipeSession {
  return {
    kind,
    id,
    startX,
    startY,
    panelWidth,
    lastProgress: 0,
    lastClientX: startX,
    lastTimeMs: startTimeMs,
    velocityX: 0,
    isDragging: false,
    selectionRoot,
    startTarget,
    canPreventDefault,
  };
}

function isSidebarSwipeEdgeZoneTouch(clientX: number): boolean {
  return (
    clientX >= browserNavigationEdgeGuardPx() &&
    clientX < SIDEBAR_MOBILE_SWIPE_OPEN_EDGE_ZONE_PX
  );
}

function shouldOpenSidebarMobileSwipe(
  session: SidebarInsetSwipeSession,
  releaseTimeMs: number,
): boolean {
  return (
    session.lastProgress >= SIDEBAR_MOBILE_SWIPE_OPEN_RATIO ||
    (session.lastProgress >= SIDEBAR_MOBILE_SWIPE_OPEN_FLING_MIN_RATIO &&
      session.velocityX >=
        SIDEBAR_MOBILE_SWIPE_OPEN_FLING_VELOCITY_PX_PER_SEC &&
      releaseTimeMs - session.lastTimeMs <=
        SIDEBAR_MOBILE_SWIPE_OPEN_FLING_MAX_IDLE_MS)
  );
}

function isInsideHorizontalScrollRegion(target: Element): boolean {
  let element: Element | null = target;
  while (element !== null) {
    if (isHorizontallyScrollableElement(element)) {
      return true;
    }
    if (
      element.matches('[data-sidebar="inset"], [data-sidebar-mobile-backdrop]')
    ) {
      return false;
    }
    element = element.parentElement;
  }

  return false;
}

function getSidebarSwipeSelectionRoot(
  target: EventTarget | null,
): Element | null {
  return target instanceof Element
    ? target.closest("[data-sidebar-swipe-selectable]")
    : null;
}

function shouldIgnoreSidebarSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  if (
    target.closest(
      [
        "input",
        "textarea",
        "select",
        '[contenteditable="true"]',
        '[role="slider"]',
        '[data-sidebar="panel"]',
        '[data-sidebar="trigger"]',
        "[data-vaul-drawer]",
        "[data-vaul-no-drag]",
        "[data-no-sidebar-swipe]",
      ].join(", "),
    ) !== null
  ) {
    return true;
  }

  const selectionRoot = getSidebarSwipeSelectionRoot(target);
  return selectionRoot !== null && hasTextSelectionWithin(selectionRoot);
}

function isSidebarInsetSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  const ownerDocument = target.ownerDocument;
  const isDocumentRootTarget =
    target === ownerDocument.body || target === ownerDocument.documentElement;
  if (
    isDocumentRootTarget &&
    ownerDocument.querySelector(
      '[data-sidebar="panel"][data-state="closed"]',
    ) !== null
  ) {
    return true;
  }

  return (
    target.closest(
      '[data-sidebar="inset"], [data-sidebar-mobile-backdrop][data-state="closed"]',
    ) !== null
  );
}

function getTrackedSwipeTouch(
  event: TouchEvent,
  identifier: number,
): Touch | null {
  return (
    findTouchById(event.touches, identifier) ??
    findTouchById(event.changedTouches, identifier)
  );
}

interface SidebarMobilePanelProps extends React.ComponentProps<"div"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDismiss: () => void;
  suppressOpenAnimation: boolean;
  backdropStyle?: React.CSSProperties;
  getPanelWidth: () => number;
  onWidthChange?: (width: number | null) => void;
  onPreviewWidthChange: (width: number | null) => void;
}

const SIDEBAR_MOBILE_TAB_STOP_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getSidebarMobileTabStops(panel: HTMLElement): HTMLElement[] {
  const doc = panel.ownerDocument;
  const triggerStops = Array.from(
    doc.querySelectorAll('[data-sidebar="trigger"]'),
  ).filter((element) => !panel.contains(element));
  const panelStops = Array.from(
    panel.querySelectorAll(SIDEBAR_MOBILE_TAB_STOP_SELECTOR),
  );
  return [...triggerStops, ...panelStops].filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      !element.matches(":disabled") &&
      !element.hasAttribute("hidden") &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.closest("[inert]") === null,
  );
}

type SidebarMobileResizeSession = {
  pointerId: number;
  startX: number;
  startWidth: number;
  latestWidth: number;
  moved: boolean;
};

function SidebarMobileResizeHandle({
  getPanelWidth,
  onWidthChange,
  onPreviewWidthChange,
}: {
  getPanelWidth: () => number;
  onWidthChange: (width: number | null) => void;
  onPreviewWidthChange: (width: number | null) => void;
}) {
  const [isResizing, setIsResizing] = React.useState(false);
  const sessionRef = React.useRef<SidebarMobileResizeSession | null>(null);
  const animationFrameRef = React.useRef<number | null>(null);
  const lastTapRef = React.useRef<{ time: number; x: number }>({
    time: 0,
    x: 0,
  });

  const cancelPendingFrame = React.useCallback(() => {
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  const endResize = React.useCallback(
    (commit: boolean) => {
      const session = sessionRef.current;
      if (session === null) {
        return;
      }
      sessionRef.current = null;
      cancelPendingFrame();
      document.body.classList.remove("sidebar-resizing");
      setIsResizing(false);
      onPreviewWidthChange(null);
      if (commit && session.moved) {
        onWidthChange(session.latestWidth);
      }
    },
    [cancelPendingFrame, onPreviewWidthChange, onWidthChange],
  );

  React.useEffect(() => {
    if (!isResizing) {
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (session === null || event.pointerId !== session.pointerId) {
        return;
      }
      const delta = event.clientX - session.startX;
      if (!session.moved && Math.abs(delta) >= SIDEBAR_MOBILE_DRAG_INTENT_PX) {
        session.moved = true;
      }
      session.latestWidth = clampSidebarMobileWidth(session.startWidth + delta);
      if (animationFrameRef.current === null) {
        animationFrameRef.current = window.requestAnimationFrame(() => {
          animationFrameRef.current = null;
          const activeSession = sessionRef.current;
          if (activeSession !== null) {
            onPreviewWidthChange(activeSession.latestWidth);
          }
        });
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (session === null || event.pointerId !== session.pointerId) {
        return;
      }
      const moved = session.moved;
      endResize(true);
      if (!moved) {
        const now = Date.now();
        if (
          now - lastTapRef.current.time <= SIDEBAR_MOBILE_DOUBLE_TAP_MS &&
          Math.abs(event.clientX - lastTapRef.current.x) <=
            SIDEBAR_MOBILE_DOUBLE_TAP_DISTANCE_PX
        ) {
          lastTapRef.current = { time: 0, x: 0 };
          onWidthChange(null);
        } else {
          lastTapRef.current = { time: now, x: event.clientX };
        }
      } else {
        lastTapRef.current = { time: 0, x: 0 };
      }
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (session === null || event.pointerId !== session.pointerId) {
        return;
      }
      endResize(false);
    };

    const handleBlur = () => {
      endResize(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isNonImeKey(event, "Escape")) {
        endResize(false);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown);
      endResize(false);
    };
  }, [endResize, isResizing, onPreviewWidthChange, onWidthChange]);

  React.useEffect(
    () => () => {
      endResize(false);
    },
    [endResize],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const startWidth = clampSidebarMobileWidth(getPanelWidth());
    sessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      latestWidth: startWidth,
      moved: false,
    };
    document.body.classList.add("sidebar-resizing");
    setIsResizing(true);
  };

  return (
    <div
      data-testid="sidebar-mobile-resize-handle"
      data-no-sidebar-swipe=""
      className={cn(
        "fixed inset-y-0 z-50 w-8 -translate-x-1/2 touch-none select-none cursor-col-resize",
        "before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-sidebar-border before:transition-colors",
        isResizing && "before:bg-foreground/40",
      )}
      style={{ left: "var(--sidebar-width-mobile)" }}
      onPointerDown={handlePointerDown}
    />
  );
}

export const SidebarMobilePanel = React.forwardRef<
  HTMLDivElement,
  SidebarMobilePanelProps
>(
  (
    {
      open,
      onOpenChange,
      onDismiss,
      suppressOpenAnimation,
      backdropStyle,
      getPanelWidth,
      onWidthChange,
      onPreviewWidthChange,
      className,
      style,
      children,
      onPointerDown,
      onTouchStart,
      ...props
    },
    ref,
  ) => {
    const panelRef = React.useRef<HTMLDivElement | null>(null);
    const backdropRef = React.useRef<HTMLDivElement | null>(null);
    const setPanelRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        panelRef.current = node;
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      },
      [ref],
    );

    React.useEffect(() => {
      if (!open) {
        return;
      }

      const previouslyFocused =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const shouldMoveFocus =
        previouslyFocused?.matches('[data-sidebar="trigger"]:focus-visible') ??
        false;
      if (shouldMoveFocus) {
        panelRef.current?.focus({ preventScroll: true });
      }

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented) {
          return;
        }
        if (isNonImeKey(event, "Escape")) {
          onDismiss();
          return;
        }
        if (event.key !== "Tab") {
          return;
        }
        const panel = panelRef.current;
        const shell = panel?.parentElement ?? null;
        if (panel === null || shell === null) {
          return;
        }
        const doc = panel.ownerDocument;
        const active = doc.activeElement;
        if (active !== null && active !== doc.body && !shell.contains(active)) {
          return;
        }
        const stops = getSidebarMobileTabStops(panel);
        if (stops.length === 0) {
          return;
        }
        event.preventDefault();
        const direction = event.shiftKey ? -1 : 1;
        const activeIndex =
          active instanceof HTMLElement ? stops.indexOf(active) : -1;
        for (let step = 1; step <= stops.length; step += 1) {
          const nextIndex =
            activeIndex === -1
              ? event.shiftKey
                ? stops.length - step
                : step - 1
              : (((activeIndex + direction * step) % stops.length) +
                  stops.length) %
                stops.length;
          const candidate = stops[nextIndex];
          candidate?.focus({ preventScroll: true });
          if (doc.activeElement === candidate) {
            return;
          }
        }
      };
      window.addEventListener("keydown", handleKeyDown);

      return () => {
        window.removeEventListener("keydown", handleKeyDown);
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          panelRef.current?.contains(active)
        ) {
          active.blur();
          if (shouldMoveFocus) {
            previouslyFocused?.focus({ preventScroll: true });
          }
        }
      };
    }, [open, onDismiss]);

    const { beginPointerDrag, beginTouchDrag } = useHorizontalDismissDrag({
      direction: "left",
      dismissTiming: "settled",
      enabled: open,
      getWidth: getPanelWidth,
      onClear: clearSidebarMobileDragStyles,
      onDismiss: () => onOpenChange(false),
      onProgress: ({ progress, settling }) => {
        applySidebarMobileDragStyles({
          progress,
          settling,
          panelWidth: getPanelWidth(),
        });
      },
      resetKey: open ? "open" : "closed",
      shouldBeginDrag: () => true,
      suppressClick: true,
    });

    const beginPanelPointerDrag = (
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      onPointerDown?.(event);
      beginPointerDrag(event);
    };

    const beginPanelTouchDrag = (event: React.TouchEvent<HTMLDivElement>) => {
      onTouchStart?.(event);
      beginTouchDrag(event);
    };

    const suppressedOpenTransitionStyle =
      open && suppressOpenAnimation
        ? ({ transition: "none" } satisfies React.CSSProperties)
        : undefined;

    return (
      <>
        <div
          ref={backdropRef}
          data-sidebar-mobile-backdrop=""
          data-testid="sidebar-mobile-backdrop"
          data-state={open ? "open" : "closed"}
          className={cn(
            "fixed inset-0 z-40 bg-transparent will-change-[opacity,translate]",
            "data-[state=open]:translate-x-(--sidebar-width-mobile)",
            SIDEBAR_MOBILE_BACKDROP_TRANSITION_CLASS,
            "data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0",
          )}
          style={{ ...suppressedOpenTransitionStyle, ...backdropStyle }}
          onClick={onDismiss}
          onPointerDown={beginPointerDrag}
          onTouchStart={beginTouchDrag}
        />
        <div
          ref={setPanelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Sidebar"
          tabIndex={-1}
          inert={!open}
          data-sidebar="panel"
          data-sidebar-state={open ? "expanded" : "collapsed"}
          data-state={open ? "open" : "closed"}
          data-collapsible=""
          data-variant="sidebar"
          data-side="left"
          data-vaul-drawer-direction="left"
          className={cn(
            "group fixed inset-y-0 left-0 z-0 flex h-(--bb-shell-height) w-(--sidebar-width-mobile) touch-pan-y select-none flex-col bg-sidebar text-sidebar-foreground outline-none",
            "border-border-seam data-[side=left]:border-r",
            className,
          )}
          style={style}
          onPointerDown={beginPanelPointerDrag}
          onTouchStart={beginPanelTouchDrag}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            className="flex h-full w-full flex-col bg-sidebar pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
          >
            {children}
          </div>
        </div>
        {open && onWidthChange ? (
          <SidebarMobileResizeHandle
            getPanelWidth={getPanelWidth}
            onWidthChange={onWidthChange}
            onPreviewWidthChange={onPreviewWidthChange}
          />
        ) : null}
      </>
    );
  },
);
SidebarMobilePanel.displayName = "SidebarMobilePanel";

export interface SidebarInsetSwipeProps {
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  openMobileSidebar: () => void;
  setSuppressMobileOpenAnimation: (suppress: boolean) => void;
  setSuppressMobileCloseAnimation: (suppress: boolean) => void;
  getMobilePanelWidth: () => number;
}

export function SidebarInsetSwipe({
  openMobile,
  setOpenMobile,
  openMobileSidebar,
  setSuppressMobileOpenAnimation,
  setSuppressMobileCloseAnimation,
  getMobilePanelWidth,
}: SidebarInsetSwipeProps): null {
  const swipeSessionRef = React.useRef<SidebarInsetSwipeSession | null>(null);
  const removeSwipeListenersRef = React.useRef<(() => void) | null>(null);
  const removeSwipeClickSuppressorRef = React.useRef<(() => void) | null>(null);
  const swipeClickSuppressorTimeoutRef = React.useRef<number | null>(null);
  const wheelSwipeDeltaRef = React.useRef(0);
  const wheelSwipeResetTimeoutRef = React.useRef<number | null>(null);
  const mobileDragSettleTimeoutRef = React.useRef<number | null>(null);

  const clearSwipeSession = React.useCallback(() => {
    removeSwipeListenersRef.current?.();
    removeSwipeListenersRef.current = null;
    swipeSessionRef.current = null;
  }, []);

  const clearMobileDragSettleTimeout = React.useCallback(() => {
    if (mobileDragSettleTimeoutRef.current !== null) {
      window.clearTimeout(mobileDragSettleTimeoutRef.current);
      mobileDragSettleTimeoutRef.current = null;
    }
  }, []);

  const recoverInterruptedMobileSwipe = React.useCallback(() => {
    clearSwipeSession();
    clearMobileDragSettleTimeout();
    flushSync(() => {
      setSuppressMobileCloseAnimation(true);
      setOpenMobile(false);
    });
    clearSidebarMobileDragStyles();
  }, [
    clearMobileDragSettleTimeout,
    clearSwipeSession,
    setOpenMobile,
    setSuppressMobileCloseAnimation,
  ]);

  const clearWheelSwipe = React.useCallback(() => {
    wheelSwipeDeltaRef.current = 0;
    if (wheelSwipeResetTimeoutRef.current !== null) {
      window.clearTimeout(wheelSwipeResetTimeoutRef.current);
      wheelSwipeResetTimeoutRef.current = null;
    }
  }, []);

  const suppressNextSwipeClick = React.useCallback(() => {
    removeSwipeClickSuppressorRef.current?.();
    if (swipeClickSuppressorTimeoutRef.current !== null) {
      window.clearTimeout(swipeClickSuppressorTimeoutRef.current);
      swipeClickSuppressorTimeoutRef.current = null;
    }

    const suppressClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      removeSwipeClickSuppressorRef.current?.();
    };
    const removeSuppressor = () => {
      window.removeEventListener("click", suppressClick, {
        capture: true,
      });
      removeSwipeClickSuppressorRef.current = null;
      if (swipeClickSuppressorTimeoutRef.current !== null) {
        window.clearTimeout(swipeClickSuppressorTimeoutRef.current);
        swipeClickSuppressorTimeoutRef.current = null;
      }
    };

    window.addEventListener("click", suppressClick, {
      capture: true,
      once: true,
    });
    removeSwipeClickSuppressorRef.current = removeSuppressor;
    swipeClickSuppressorTimeoutRef.current = window.setTimeout(
      removeSuppressor,
      400,
    );
  }, []);

  const settleMobileSwipe = React.useCallback(
    (open: boolean) => {
      clearMobileDragSettleTimeout();
      applySidebarMobileDragStyles({
        progress: open ? 1 : 0,
        settling: true,
        panelWidth: getMobilePanelWidth(),
      });
      mobileDragSettleTimeoutRef.current = window.setTimeout(() => {
        mobileDragSettleTimeoutRef.current = null;
        if (open) {
          setSuppressMobileOpenAnimation(true);
          clearSidebarMobileDragStyles();
        } else {
          flushSync(() => {
            setSuppressMobileCloseAnimation(true);
            setOpenMobile(false);
          });
          clearSidebarMobileDragAttributes();
        }
      }, SIDEBAR_MOBILE_DRAG_SETTLE_MS);
    },
    [
      clearMobileDragSettleTimeout,
      getMobilePanelWidth,
      setOpenMobile,
      setSuppressMobileCloseAnimation,
      setSuppressMobileOpenAnimation,
    ],
  );

  const continueSwipe = React.useCallback(
    (clientX: number, clientY: number, event: PointerEvent | TouchEvent) => {
      const session = swipeSessionRef.current;
      if (session === null) {
        return;
      }

      const deltaX = clientX - session.startX;
      const deltaY = clientY - session.startY;
      const absDeltaX = Math.abs(deltaX);
      const absDeltaY = Math.abs(deltaY);

      if (
        !session.isDragging &&
        absDeltaY > SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX &&
        absDeltaY > absDeltaX * 1.15
      ) {
        clearSidebarMobileDragStyles();
        clearSwipeSession();
        return;
      }

      const progress = clampSidebarMobileSwipeProgress(
        deltaX / session.panelWidth,
      );

      if (!session.isDragging) {
        if (
          deltaX < SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX ||
          absDeltaX <= absDeltaY * 1.25
        ) {
          return;
        }

        if (
          isCompactSecondaryPanelSwipeOpening() ||
          (session.startTarget !== null &&
            (!session.startTarget.isConnected ||
              isInsideHorizontalScrollRegion(session.startTarget)))
        ) {
          clearSidebarMobileDragStyles();
          clearSwipeSession();
          return;
        }

        session.isDragging = true;
        clearMobileDragSettleTimeout();
        flushSync(() => {
          setSuppressMobileOpenAnimation(true);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);
        });
      }

      if (session.canPreventDefault && event.cancelable) {
        event.preventDefault();
      }

      const elapsedMs = event.timeStamp - session.lastTimeMs;
      if (elapsedMs > 0 && clientX !== session.lastClientX) {
        session.velocityX =
          ((clientX - session.lastClientX) / elapsedMs) * 1000;
        session.lastClientX = clientX;
        session.lastTimeMs = event.timeStamp;
      }
      session.lastProgress = progress;
      applySidebarMobileDragStyles({
        progress,
        settling: false,
        panelWidth: getMobilePanelWidth(),
      });
    },
    [
      clearMobileDragSettleTimeout,
      clearSwipeSession,
      getMobilePanelWidth,
      setOpenMobile,
      setSuppressMobileCloseAnimation,
      setSuppressMobileOpenAnimation,
    ],
  );

  const handleSwipeMove = React.useCallback(
    (event: PointerEvent) => {
      const session = swipeSessionRef.current;
      if (
        session === null ||
        session.kind !== "pointer" ||
        event.pointerId !== session.id
      ) {
        return;
      }

      continueSwipe(event.clientX, event.clientY, event);
    },
    [continueSwipe],
  );

  const finishMobileSwipe = React.useCallback(
    (event: PointerEvent | TouchEvent) => {
      const session = swipeSessionRef.current;
      if (session === null) {
        return;
      }

      clearSwipeSession();
      if (!session.isDragging) {
        clearSidebarMobileDragStyles();
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }

      suppressNextSwipeClick();
      settleMobileSwipe(shouldOpenSidebarMobileSwipe(session, event.timeStamp));
    },
    [clearSwipeSession, settleMobileSwipe, suppressNextSwipeClick],
  );

  const handleSwipeEnd = React.useCallback(
    (event: PointerEvent) => {
      const session = swipeSessionRef.current;
      if (
        session === null ||
        session.kind !== "pointer" ||
        event.pointerId !== session.id
      ) {
        return;
      }

      if (event.type === "pointerup") {
        continueSwipe(event.clientX, event.clientY, event);
      }
      finishMobileSwipe(event);
    },
    [continueSwipe, finishMobileSwipe],
  );

  const handleTouchMove = React.useCallback(
    (event: TouchEvent) => {
      const session = swipeSessionRef.current;
      if (session === null || session.kind !== "touch") {
        return;
      }

      const touch = getTrackedSwipeTouch(event, session.id);
      if (touch == null) {
        return;
      }

      continueSwipe(touch.clientX, touch.clientY, event);
    },
    [continueSwipe],
  );

  const handleTouchEnd = React.useCallback(
    (event: TouchEvent) => {
      const session = swipeSessionRef.current;
      if (session === null || session.kind !== "touch") {
        return;
      }

      const touch = findTouchById(event.changedTouches, session.id);
      if (touch === null) {
        return;
      }

      if (event.type === "touchend") {
        continueSwipe(touch.clientX, touch.clientY, event);
      }
      finishMobileSwipe(event);
    },
    [continueSwipe, finishMobileSwipe],
  );

  const startTouchSwipe = React.useCallback(
    (event: TouchEvent) => {
      const touch = resolveSingleStartTouch(event);
      if (
        touch === null ||
        event.defaultPrevented ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      if (touch.clientX < browserNavigationEdgeGuardPx()) {
        return;
      }

      if (openMobile) {
        if (!swipeSessionRef.current?.isDragging) {
          return;
        }
        recoverInterruptedMobileSwipe();
      } else {
        clearSwipeSession();
      }

      const canPreventDefault = isSidebarSwipeEdgeZoneTouch(touch.clientX);
      swipeSessionRef.current = createSidebarInsetSwipeSession({
        kind: "touch",
        id: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startTimeMs: event.timeStamp,
        selectionRoot: getSidebarSwipeSelectionRoot(event.target),
        startTarget: event.target instanceof Element ? event.target : null,
        canPreventDefault,
        panelWidth: getMobilePanelWidth(),
      });

      const removers = [
        listenToGesture(event.target, "touchmove", handleTouchMove, {
          passive: !canPreventDefault,
        }),
        listenToGesture(event.target, "touchend", handleTouchEnd),
        listenToGesture(event.target, "touchcancel", handleTouchEnd),
      ];
      removeSwipeListenersRef.current = () => {
        for (const remove of removers) remove();
      };
    },
    [
      clearSwipeSession,
      getMobilePanelWidth,
      handleTouchEnd,
      handleTouchMove,
      openMobile,
      recoverInterruptedMobileSwipe,
    ],
  );

  const startPointerSwipe = React.useCallback(
    (event: PointerEvent) => {
      if (
        event.defaultPrevented ||
        event.pointerType !== "touch" ||
        !event.isPrimary ||
        event.button !== 0 ||
        event.clientX < browserNavigationEdgeGuardPx() ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      if (openMobile) {
        if (!swipeSessionRef.current?.isDragging) {
          return;
        }
        recoverInterruptedMobileSwipe();
      } else {
        clearSwipeSession();
      }
      swipeSessionRef.current = createSidebarInsetSwipeSession({
        kind: "pointer",
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTimeMs: event.timeStamp,
        selectionRoot: getSidebarSwipeSelectionRoot(event.target),
        startTarget: event.target instanceof Element ? event.target : null,
        canPreventDefault: true,
        panelWidth: getMobilePanelWidth(),
      });

      const removers = [
        listenToGesture(event.target, "pointermove", handleSwipeMove, {
          passive: false,
        }),
        listenToGesture(event.target, "pointerup", handleSwipeEnd),
        listenToGesture(event.target, "pointercancel", handleSwipeEnd),
      ];
      removeSwipeListenersRef.current = () => {
        for (const remove of removers) remove();
      };
    },
    [
      clearSwipeSession,
      getMobilePanelWidth,
      handleSwipeEnd,
      handleSwipeMove,
      openMobile,
      recoverInterruptedMobileSwipe,
    ],
  );

  React.useEffect(() => {
    const cancelSwipeForTextSelection = () => {
      const session = swipeSessionRef.current;
      const selectionRoot = session?.selectionRoot;
      if (
        session !== null &&
        selectionRoot !== null &&
        selectionRoot !== undefined &&
        hasTextSelectionWithin(selectionRoot)
      ) {
        if (session.isDragging) {
          recoverInterruptedMobileSwipe();
        } else {
          clearSwipeSession();
        }
      }
    };

    ensureActiveTouchTracker(document);
    document.addEventListener("pointerdown", startPointerSwipe, {
      capture: true,
      passive: true,
    });
    document.addEventListener("touchstart", startTouchSwipe, {
      capture: true,
      passive: true,
    });
    document.addEventListener("selectionchange", cancelSwipeForTextSelection);
    return () => {
      document.removeEventListener("pointerdown", startPointerSwipe, {
        capture: true,
      });
      document.removeEventListener("touchstart", startTouchSwipe, {
        capture: true,
      });
      document.removeEventListener(
        "selectionchange",
        cancelSwipeForTextSelection,
      );
    };
  }, [
    clearSwipeSession,
    recoverInterruptedMobileSwipe,
    startPointerSwipe,
    startTouchSwipe,
  ]);

  const handleWheelSwipe = React.useCallback(
    (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        openMobile ||
        event.clientX < browserNavigationEdgeGuardPx() ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      const absDeltaX = Math.abs(event.deltaX);
      const absDeltaY = Math.abs(event.deltaY);
      if (
        absDeltaX < SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX ||
        absDeltaX <= absDeltaY * 1.25
      ) {
        return;
      }

      if (
        event.target instanceof Element &&
        isInsideHorizontalScrollRegion(event.target)
      ) {
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }

      wheelSwipeDeltaRef.current += event.deltaX;
      if (wheelSwipeResetTimeoutRef.current !== null) {
        window.clearTimeout(wheelSwipeResetTimeoutRef.current);
      }

      wheelSwipeResetTimeoutRef.current = window.setTimeout(() => {
        wheelSwipeDeltaRef.current = 0;
        wheelSwipeResetTimeoutRef.current = null;
      }, SIDEBAR_MOBILE_WHEEL_SWIPE_RESET_MS);

      if (
        Math.abs(wheelSwipeDeltaRef.current) <
        SIDEBAR_MOBILE_WHEEL_SWIPE_OPEN_DISTANCE_PX
      ) {
        return;
      }

      clearWheelSwipe();
      openMobileSidebar();
    },
    [clearWheelSwipe, openMobile, openMobileSidebar],
  );

  React.useEffect(() => {
    document.addEventListener("wheel", handleWheelSwipe, {
      capture: true,
      passive: false,
    });
    return () => {
      document.removeEventListener("wheel", handleWheelSwipe, {
        capture: true,
      });
      clearWheelSwipe();
    };
  }, [clearWheelSwipe, handleWheelSwipe]);

  React.useEffect(
    () => () => {
      clearSwipeSession();
      removeSwipeClickSuppressorRef.current?.();
      if (swipeClickSuppressorTimeoutRef.current !== null) {
        window.clearTimeout(swipeClickSuppressorTimeoutRef.current);
        swipeClickSuppressorTimeoutRef.current = null;
      }
      clearWheelSwipe();
      clearMobileDragSettleTimeout();
      clearSidebarMobileDragStyles();
    },
    [clearMobileDragSettleTimeout, clearSwipeSession, clearWheelSwipe],
  );

  React.useEffect(() => {
    if (openMobile && swipeSessionRef.current === null) {
      clearSwipeSession();
    }
  }, [clearSwipeSession, openMobile]);

  return null;
}
