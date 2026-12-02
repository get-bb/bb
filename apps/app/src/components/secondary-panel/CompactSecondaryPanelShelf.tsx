import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { GESTURE_SETTLE_EASING } from "@bb/shared-ui/lib/gesture-physics";
import { cn } from "@bb/shared-ui/lib/utils";
import { usePersistentOverlayFocus } from "@bb/shared-ui/responsive-overlay";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { hasTextSelectionWithin } from "@/components/ui/gesture-dom";
import {
  claimPageGesture,
  isPageHeldBy,
  ownsPageGesture,
  writePageMotion,
  type PageGestureToken,
} from "@/components/ui/page-gesture-owner";
import { useHorizontalDismissDrag } from "@/components/ui/use-horizontal-dismiss-drag";
import {
  setCompactSecondaryPanelPresentation,
  setCompactSecondaryPanelSwipeOpening,
} from "@/components/ui/secondary-panel-shelf-visibility";
import { isCompactSidebarDrawerShowing } from "@/components/ui/sidebar-mobile-drawer-visibility";

const SHELF_TRANSITION_CLASS =
  "[transition:translate_220ms_cubic-bezier(0.32,0.72,0,1)] data-[state=closed]:[transition:translate_220ms_cubic-bezier(0.32,0.72,0,1),visibility_0s_linear_220ms] motion-reduce:transition-none!";
const SHELF_SETTLE_MS = 220;

const PAGE_AT_REST = { translate: "", transition: "" };

function findPage(document: Document | undefined): HTMLElement | null {
  const page = document?.querySelector('[data-sidebar="inset"]');
  return page instanceof HTMLElement ? page : null;
}

function shelfDragTransition(settleMs: number | null): string {
  return settleMs === null
    ? "none"
    : `translate ${settleMs}ms ${GESTURE_SETTLE_EASING}`;
}

interface CompactSecondaryPanelShelfProps {
  children: ReactNode;
  onClose: () => void;
  onContentAnimationEnd?: (open: boolean) => void;
  onOpen?: () => void;
  open: boolean;
  srLabel: string;
}

export function CompactSecondaryPanelShelf({
  children,
  onClose,
  onContentAnimationEnd,
  onOpen,
  open,
  srLabel,
}: CompactSecondaryPanelShelfProps) {
  const labelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const draggedInsetRef = useRef<HTMLElement | null>(null);
  const draggedInsetTokenRef = useRef<PageGestureToken | null>(null);
  const ownCommitTokenRef = useRef<PageGestureToken | null>(null);
  const state = open ? "full" : "closed";
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const requestClose = useCallback(() => onCloseRef.current(), []);
  const onOpenRef = useRef(onOpen);
  useLayoutEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);
  const openDraggedInsetRef = useRef<HTMLElement | null>(null);
  const canSwipeOpen = onOpen !== undefined && !open;

  const clearDragStyles = useCallback((token: PageGestureToken | null) => {
    if (token !== null && ownsPageGesture(token)) {
      writePageMotion(token, draggedInsetRef.current, PAGE_AT_REST);
    } else if (isPageHeldBy("secondary-panel")) {
      return;
    }
    draggedInsetRef.current = null;
    draggedInsetTokenRef.current = null;
    const panel = panelRef.current;
    if (panel !== null) {
      panel.style.translate = "";
      panel.style.transition = "";
      panel.style.visibility = "";
      panel.style.zIndex = "";
    }
  }, []);

  const applyDragProgress = useCallback(
    ({
      progress,
      settleMs,
      token,
      width,
    }: {
      progress: number;
      settleMs: number | null;
      token: PageGestureToken;
      width: number;
    }) => {
      const panel = panelRef.current;
      if (panel === null || !ownsPageGesture(token)) {
        return;
      }
      const transition = shelfDragTransition(settleMs);
      panel.style.translate = `${width * (1 - progress)}px`;
      panel.style.transition = transition;
      panel.style.visibility = "visible";
      panel.style.zIndex = String(APP_OVERLAY_LAYER.secondaryPanelFullPage);
      const inset = findPage(panel.ownerDocument);
      draggedInsetRef.current = inset;
      draggedInsetTokenRef.current = token;
      writePageMotion(token, inset, {
        translate: `${-width * progress}px`,
        transition,
      });
    },
    [],
  );

  const commitClose = useCallback(
    (token: PageGestureToken) => {
      ownCommitTokenRef.current = token;
      requestClose();
    },
    [requestClose],
  );

  const {
    beginPointerDrag,
    beginTouchDrag,
    retireSettle: retireCloseSettle,
  } = useHorizontalDismissDrag({
    direction: "right",
    dismissTiming: "immediate",
    enabled: open,
    getWidth: () => panelRef.current?.clientWidth ?? 0,
    onClear: clearDragStyles,
    onDismiss: commitClose,
    onProgress: applyDragProgress,
    resetKey: state,
    rubberband: false,
    shouldBeginDrag: () => true,
    suppressClick: false,
    surface: "secondary-panel",
  });

  const clearOpenDragStyles = useCallback((token: PageGestureToken | null) => {
    if (token !== null && ownsPageGesture(token)) {
      writePageMotion(token, openDraggedInsetRef.current, PAGE_AT_REST);
    } else if (isPageHeldBy("secondary-panel")) {
      return;
    }
    setCompactSecondaryPanelSwipeOpening(false);
    if (openDraggedInsetRef.current === null) {
      return;
    }
    openDraggedInsetRef.current = null;
    const panel = panelRef.current;
    if (panel !== null) {
      panel.style.visibility = "";
      panel.style.translate = "";
      panel.style.transition = "";
    }
  }, []);

  const applyOpenDragProgress = useCallback(
    ({
      progress,
      settleMs,
      token,
      width,
    }: {
      progress: number;
      settleMs: number | null;
      token: PageGestureToken;
      width: number;
    }) => {
      const panel = panelRef.current;
      const inset = findPage(panel?.ownerDocument);
      if (panel === null || inset === null || !ownsPageGesture(token)) {
        return;
      }
      if (openDraggedInsetRef.current === null) {
        retireCloseSettle();
        clearDragStyles(token);
      }
      openDraggedInsetRef.current = inset;
      setCompactSecondaryPanelSwipeOpening(true);
      writePageMotion(token, inset, {
        translate: `${-width * (1 - progress)}px`,
        transition: shelfDragTransition(settleMs),
      });
      panel.style.visibility = "visible";
      panel.style.translate = "0px";
      panel.style.transition = "none";
    },
    [clearDragStyles, retireCloseSettle],
  );

  const canBeginOpenDrag = useCallback(() => {
    const inset = findPage(panelRef.current?.ownerDocument);
    return (
      !isCompactSidebarDrawerShowing() &&
      inset?.getAttribute("data-sidebar-shelf") !== "open"
    );
  }, []);

  const readInterruptedOpenProgress = useCallback(() => {
    const inset = draggedInsetRef.current;
    const token = draggedInsetTokenRef.current;
    if (inset === null || token === null || !ownsPageGesture(token)) {
      return null;
    }
    const width = inset.ownerDocument.documentElement.clientWidth;
    const offset = Number.parseFloat(getComputedStyle(inset).translate);
    return width > 0 && Number.isFinite(offset) ? 1 + offset / width : null;
  }, []);

  const commitOpen = useCallback(
    (token: PageGestureToken) => {
      ownCommitTokenRef.current = token;
      flushSync(() => onOpenRef.current?.());
      clearOpenDragStyles(token);
    },
    [clearOpenDragStyles],
  );

  const {
    beginNativePointerDrag: beginOpenPointerDrag,
    beginNativeTouchDrag: beginOpenTouchDrag,
    retireSettle: retireOpenSettle,
  } = useHorizontalDismissDrag({
    direction: "left",
    dismissTiming: "settled",
    enabled: canSwipeOpen,
    getInterruptedProgress: readInterruptedOpenProgress,
    getWidth: () =>
      panelRef.current?.ownerDocument.documentElement.clientWidth ?? 0,
    onClear: clearOpenDragStyles,
    onDismiss: commitOpen,
    onProgress: applyOpenDragProgress,
    resetKey: state,
    rubberband: false,
    shouldBeginDrag: canBeginOpenDrag,
    suppressClick: true,
    surface: "secondary-panel",
  });

  const renderedOpenRef = useRef(open);
  useLayoutEffect(() => {
    if (renderedOpenRef.current === open) return;
    renderedOpenRef.current = open;
    const ownCommit = ownCommitTokenRef.current;
    ownCommitTokenRef.current = null;
    if (ownCommit !== null && ownsPageGesture(ownCommit)) return;
    if (isCompactSidebarDrawerShowing()) return;
    const token = claimPageGesture("secondary-panel");
    retireCloseSettle();
    retireOpenSettle();
    clearDragStyles(token);
    clearOpenDragStyles(token);
    writePageMotion(
      token,
      findPage(panelRef.current?.ownerDocument),
      PAGE_AT_REST,
    );
  }, [
    clearDragStyles,
    clearOpenDragStyles,
    open,
    retireCloseSettle,
    retireOpenSettle,
  ]);

  const portalTarget = document.body;

  useEffect(() => {
    if (!canSwipeOpen) {
      return;
    }
    const inset = portalTarget.ownerDocument.querySelector(
      '[data-sidebar="inset"]',
    );
    if (!(inset instanceof HTMLElement)) {
      return;
    }
    const startPointer = (event: PointerEvent) => {
      if (!isCompactSidebarDrawerShowing()) {
        beginOpenPointerDrag(event, inset);
      }
    };
    const startTouch = (event: TouchEvent) => {
      if (!isCompactSidebarDrawerShowing()) {
        beginOpenTouchDrag(event, inset);
      }
    };
    inset.addEventListener("pointerdown", startPointer, { passive: true });
    inset.addEventListener("touchstart", startTouch, { passive: true });
    return () => {
      inset.removeEventListener("pointerdown", startPointer);
      inset.removeEventListener("touchstart", startTouch);
    };
  }, [beginOpenPointerDrag, beginOpenTouchDrag, canSwipeOpen, portalTarget]);

  const requestEscapeClose = useCallback(() => {
    claimPageGesture("secondary-panel");
    requestClose();
  }, [requestClose]);

  usePersistentOverlayFocus({
    open,
    panelRef,
    requestClose: requestEscapeClose,
  });

  useLayoutEffect(() => {
    if (open) return;
    const panel = panelRef.current;
    if (panel === null) return;
    if (hasTextSelectionWithin(panel)) {
      panel.ownerDocument.getSelection()?.removeAllRanges();
    }
  }, [open]);

  useEffect(() => {
    setCompactSecondaryPanelPresentation(state);
    return () => setCompactSecondaryPanelPresentation("closed");
  }, [state]);

  useEffect(() => {
    if (onContentAnimationEnd === undefined) return;
    const timer = window.setTimeout(
      () => onContentAnimationEnd(open),
      SHELF_SETTLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [onContentAnimationEnd, open]);

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      data-bb-portaled-overlay=""
      tabIndex={-1}
      inert={!open}
      data-testid="secondary-panel-shelf"
      data-state={state}
      style={
        {
          "--secondary-panel-shelf-layer":
            state === "full"
              ? APP_OVERLAY_LAYER.secondaryPanelFullPage
              : APP_OVERLAY_LAYER.secondaryPanel,
        } as CSSProperties
      }
      className={cn(
        "fixed inset-y-0 right-0 z-(--secondary-panel-shelf-layer) flex h-(--bb-shell-height) flex-col overflow-hidden border-l border-border-seam bg-sidebar pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--bb-safe-area-bottom,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] outline-none",
        "w-full data-[state=closed]:translate-x-[calc(100%-var(--secondary-panel-width-mobile))] data-[state=full]:border-l-0",
        SHELF_TRANSITION_CLASS,
        "data-[state=closed]:invisible",
      )}
      onPointerDown={beginPointerDrag}
      onTouchStart={beginTouchDrag}
    >
      <span id={labelId} className="sr-only">
        {srLabel}
      </span>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    </div>,
    portalTarget,
  );
}
