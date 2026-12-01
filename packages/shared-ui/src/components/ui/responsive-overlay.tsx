import * as React from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";

import {
  blurActiveKeyboardInputBeforeOverlayOpen,
  blurActiveKeyboardInputBeforeOverlayClose,
  blurActiveKeyboardInputWithin,
  getOverlayTriggerClassName,
  preventOverlayTriggerSelection,
} from "./overlay-trigger.js";
import { useIsCompactViewport } from "./hooks/use-compact-viewport.js";
import { usePointerCoarse } from "./hooks/use-pointer-coarse.js";
import { useMediaQuery } from "./hooks/use-media-query.js";
import {
  createVelocityTracker,
  GESTURE_SETTLE_EASING,
  rubberbandClamp,
  settleGestureRelease,
  type VelocityTracker,
} from "../../lib/gesture-physics.js";
import { playGestureCommitFeedback } from "../../lib/gesture-commit-feedback.js";
import { usePortalScopeProps } from "../../lib/portal-scope.js";
import { cn } from "../../lib/utils.js";
import { isNonImeKey } from "../../lib/ime-keyboard";

export interface ResponsiveOverlayContextValue {
  isCompactViewport: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const RESPONSIVE_DRAWER_REALIZE_FALLBACK_MS = 120;

export const COMPACT_SHEET_CONTENT_STYLE: React.CSSProperties = {
  width: "auto",
  minWidth: "auto",
  maxWidth: "none",
};

const DRAWER_KEYBOARD_INSET_PROPERTY = "--bb-drawer-keyboard-inset";
const DRAWER_KEYBOARD_MIN_OVERLAP_PX = 80;

function resetDrawerKeyboardStyles(drawerElement: HTMLElement | null): void {
  if (drawerElement === null) return;

  drawerElement.style.height = "";
  drawerElement.style.bottom = "";
  drawerElement.style.removeProperty(DRAWER_KEYBOARD_INSET_PROPERTY);
}

export function measureDrawerKeyboardOverlap({
  layoutViewportHeight,
  visualViewportHeight,
  visualViewportOffsetTop,
}: {
  layoutViewportHeight: number;
  visualViewportHeight: number;
  visualViewportOffsetTop: number;
}): number {
  const overlap = Math.round(
    layoutViewportHeight - (visualViewportHeight + visualViewportOffsetTop),
  );
  return overlap >= DRAWER_KEYBOARD_MIN_OVERLAP_PX ? overlap : 0;
}

function trackDrawerKeyboardInset(
  panel: HTMLElement,
  visualViewport: VisualViewport,
): () => void {
  let animationFrame: number | null = null;
  const applyInset = () => {
    animationFrame = null;
    if (visualViewport.scale !== 1) {
      resetDrawerKeyboardStyles(panel);
      return;
    }
    const overlap = measureDrawerKeyboardOverlap({
      layoutViewportHeight: panel.ownerDocument.documentElement.clientHeight,
      visualViewportHeight: visualViewport.height,
      visualViewportOffsetTop: visualViewport.offsetTop,
    });
    if (overlap === 0) {
      panel.style.bottom = "";
      panel.style.removeProperty(DRAWER_KEYBOARD_INSET_PROPERTY);
      return;
    }
    panel.style.bottom = `${overlap}px`;
    panel.style.setProperty(DRAWER_KEYBOARD_INSET_PROPERTY, `${overlap}px`);
  };
  const scheduleUpdate = () => {
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    animationFrame = window.requestAnimationFrame(applyInset);
  };

  applyInset();
  visualViewport.addEventListener("resize", scheduleUpdate);
  visualViewport.addEventListener("scroll", scheduleUpdate);

  return () => {
    visualViewport.removeEventListener("resize", scheduleUpdate);
    visualViewport.removeEventListener("scroll", scheduleUpdate);
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    resetDrawerKeyboardStyles(panel);
  };
}

function useDrawerKeyboardInset(
  panelRef: React.RefObject<HTMLElement | null>,
  open: boolean,
): void {
  React.useEffect(() => {
    const panel = panelRef.current;
    const visualViewport = window.visualViewport;
    if (panel === null || !open || !visualViewport) return;

    return trackDrawerKeyboardInset(panel, visualViewport);
  }, [open, panelRef]);
}

export function useResponsiveOverlayBehavior() {
  const presentation = useIsCompactViewport() ? "drawer" : "floating";
  const isPointerCoarse = usePointerCoarse();

  return {
    presentation,
    supportsHover: presentation === "floating" && !isPointerCoarse,
  };
}

export function useResponsiveRoot(
  controlledOpen: boolean | undefined,
  controlledOnChange: ((open: boolean) => void) | undefined,
  defaultOpen: boolean = false,
): ResponsiveOverlayContextValue {
  const { presentation } = useResponsiveOverlayBehavior();
  const isCompactViewport = presentation === "drawer";
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const onOpenChange = React.useCallback(
    (next: boolean) => {
      if (open && !next && isCompactViewport) {
        blurActiveKeyboardInputBeforeOverlayClose();
      }
      if (!isControlled) {
        setInternalOpen(next);
      }
      controlledOnChange?.(next);
    },
    [isCompactViewport, isControlled, controlledOnChange, open],
  );

  return React.useMemo(
    () => ({ isCompactViewport, open, onOpenChange }),
    [isCompactViewport, open, onOpenChange],
  );
}

interface MobileTriggerProps {
  asChild?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  haspopup: "menu" | "dialog";
  children: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
}

export const MobileTrigger = React.forwardRef<
  HTMLButtonElement,
  MobileTriggerProps &
    Omit<
      React.ButtonHTMLAttributes<HTMLButtonElement>,
      keyof MobileTriggerProps
    >
>(
  (
    {
      asChild,
      open,
      onOpenChange,
      haspopup,
      onClick,
      children,
      className,
      ...domProps
    },
    ref,
  ) => {
    const triggerClassName = getOverlayTriggerClassName(className);
    const handleClick: React.MouseEventHandler<HTMLButtonElement> = (e) => {
      onClick?.(e);
      if (!e.defaultPrevented) {
        if (!open) {
          blurActiveKeyboardInputBeforeOverlayOpen();
        }
        onOpenChange(!open);
      }
    };

    const ariaProps = {
      "aria-expanded": open,
      "aria-haspopup": haspopup,
      "data-state": open ? "open" : "closed",
    } as const;

    if (asChild) {
      return (
        <Slot
          ref={ref}
          onClick={handleClick}
          onMouseDown={preventOverlayTriggerSelection}
          className={triggerClassName}
          {...ariaProps}
          {...domProps}
        >
          {children}
        </Slot>
      );
    }

    return (
      <button
        ref={ref}
        type="button"
        onClick={handleClick}
        onMouseDown={preventOverlayTriggerSelection}
        className={triggerClassName}
        {...ariaProps}
        {...domProps}
      >
        {children}
      </button>
    );
  },
);
MobileTrigger.displayName = "MobileTrigger";

const RADIX_CONTENT_PROP_NAMES = [
  "side",
  "sideOffset",
  "align",
  "alignOffset",
  "collisionPadding",
  "collisionBoundary",
  "arrowPadding",
  "sticky",
  "hideWhenDetached",
  "avoidCollisions",
  "onOpenAutoFocus",
  "onCloseAutoFocus",
  "onEscapeKeyDown",
  "onPointerDownOutside",
  "onFocusOutside",
  "onInteractOutside",
] as const;

type RadixContentPropName = (typeof RADIX_CONTENT_PROP_NAMES)[number];

const RADIX_CONTENT_KEYS: ReadonlySet<string> = new Set(
  RADIX_CONTENT_PROP_NAMES,
);

export function stripRadixContentProps<T extends Record<string, unknown>>(
  props: T,
): Omit<T, RadixContentPropName> {
  const result = {} as Record<string, unknown>;
  for (const key of Object.keys(props)) {
    if (!RADIX_CONTENT_KEYS.has(key)) {
      result[key] = props[key];
    }
  }
  return result as Omit<T, RadixContentPropName>;
}

type DrawerPointerDownOutsideEvent = CustomEvent<{
  originalEvent: PointerEvent;
}>;

interface DrawerDismissalHandlers {
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: DrawerPointerDownOutsideEvent) => void;
  onInteractOutside?: (event: DrawerPointerDownOutsideEvent) => void;
}

interface ResponsiveDrawerShellProps extends DrawerDismissalHandlers {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeOnBackdropClick?: boolean;
  onAfterCloseAutoFocus?: () => void;
  srLabel?: string;
  labelledBy?: string;
  describedBy?: string;
  contentClassName?: string;
  onContentAnimationEnd?: (open: boolean) => void;
  children: React.ReactNode;
}

export function useResponsiveDrawerRealization({
  open,
  enabled = true,
}: {
  open: boolean;
  enabled?: boolean;
}): { isContentRealized: boolean; realizeContent: () => void } {
  const [isContentRealized, setIsContentRealized] = React.useState(false);
  const realizeContent = React.useCallback(
    () => setIsContentRealized(true),
    [],
  );

  React.useEffect(() => {
    if (!enabled || !open || isContentRealized) {
      return;
    }

    let firstFrame: number | null = null;
    let secondFrame: number | null = null;
    firstFrame = window.requestAnimationFrame(() => {
      firstFrame = null;
      secondFrame = window.requestAnimationFrame(() => {
        secondFrame = null;
        realizeContent();
      });
    });
    const fallback = window.setTimeout(
      realizeContent,
      RESPONSIVE_DRAWER_REALIZE_FALLBACK_MS,
    );

    return () => {
      if (firstFrame !== null) {
        window.cancelAnimationFrame(firstFrame);
      }
      if (secondFrame !== null) {
        window.cancelAnimationFrame(secondFrame);
      }
      window.clearTimeout(fallback);
    };
  }, [enabled, isContentRealized, open, realizeContent]);

  return {
    isContentRealized: enabled && isContentRealized,
    realizeContent,
  };
}

export function ResponsiveDrawerShell({
  open,
  onOpenChange,
  onAfterCloseAutoFocus,
  closeOnBackdropClick = true,
  srLabel,
  labelledBy,
  describedBy,
  contentClassName,
  onContentAnimationEnd,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
}: ResponsiveDrawerShellProps) {
  const { isContentRealized } = useResponsiveDrawerRealization({ open });

  if (!open && !isContentRealized) {
    return null;
  }

  return (
    <PersistentResponsiveDrawerShell
      open={open}
      onOpenChange={onOpenChange}
      onAfterCloseAutoFocus={onAfterCloseAutoFocus}
      closeOnBackdropClick={closeOnBackdropClick}
      srLabel={srLabel}
      labelledBy={labelledBy}
      describedBy={describedBy}
      contentClassName={contentClassName}
      onContentAnimationEnd={onContentAnimationEnd}
      onEscapeKeyDown={onEscapeKeyDown}
      onPointerDownOutside={onPointerDownOutside}
      onInteractOutside={onInteractOutside}
    >
      {isContentRealized ? (
        children
      ) : (
        <div
          aria-hidden="true"
          className="min-h-32"
          data-responsive-drawer-placeholder=""
        />
      )}
    </PersistentResponsiveDrawerShell>
  );
}

interface PersistentResponsiveDrawerShellProps extends DrawerDismissalHandlers {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeOnBackdropClick?: boolean;
  onAfterCloseAutoFocus?: () => void;
  srLabel?: string;
  labelledBy?: string;
  describedBy?: string;
  contentClassName?: string;
  motionDurationMs?: number;
  onContentAnimationEnd?: (open: boolean) => void;
  children: React.ReactNode;
}

const PERSISTENT_DRAWER_DRAG_INTENT_PX = 8;
const PERSISTENT_DRAWER_NO_DRAG_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-vaul-no-drag], [data-persistent-drawer-handle]';
const PERSISTENT_DRAWER_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

type PersistentDrawerStackEntry = {
  panel: () => HTMLElement | null;
  dismissOnEscape: (event: KeyboardEvent) => void;
};

type PersistentDrawerStack = {
  entries: PersistentDrawerStackEntry[];
  handleKeyDown: (event: KeyboardEvent) => void;
};

const PERSISTENT_DRAWER_STACK_KEY = Symbol.for("bb.persistent-drawer-stack.v1");

function isPersistentDrawerStack(
  value: unknown,
): value is PersistentDrawerStack {
  return (
    typeof value === "object" &&
    value !== null &&
    "entries" in value &&
    Array.isArray(value.entries) &&
    "handleKeyDown" in value &&
    typeof value.handleKeyDown === "function"
  );
}

function readPersistentDrawerStack(
  ownerDocument: Document,
): PersistentDrawerStack | undefined {
  const stack: unknown = Reflect.get(
    ownerDocument,
    PERSISTENT_DRAWER_STACK_KEY,
  );
  return isPersistentDrawerStack(stack) ? stack : undefined;
}

function getDrawerFocusableElements(panel: HTMLElement): HTMLElement[] {
  return Array.from(
    panel.querySelectorAll<HTMLElement>(PERSISTENT_DRAWER_FOCUSABLE_SELECTOR),
  ).filter(
    (element) => element.closest('[aria-hidden="true"], [inert]') === null,
  );
}

function activeElementIsInAnotherOverlay(
  activeElement: Element | null,
  panel: HTMLElement,
): boolean {
  const overlay = activeElement?.closest<HTMLElement>(
    "[data-bb-portaled-overlay]",
  );
  return overlay !== null && overlay !== undefined && overlay !== panel;
}

function handleDrawerTab(event: KeyboardEvent, panel: HTMLElement): void {
  const activeElement = panel.ownerDocument.activeElement;
  if (
    !panel.contains(activeElement) &&
    activeElementIsInAnotherOverlay(activeElement, panel)
  ) {
    return;
  }

  const focusable = getDrawerFocusableElements(panel);
  event.preventDefault();
  if (focusable.length === 0) {
    panel.focus({ preventScroll: true });
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey) {
    if (
      !panel.contains(activeElement) ||
      activeElement === panel ||
      activeElement === first
    ) {
      last?.focus({ preventScroll: true });
      return;
    }
    const index = focusable.indexOf(activeElement as HTMLElement);
    focusable[Math.max(0, index - 1)]?.focus({ preventScroll: true });
    return;
  }

  if (
    !panel.contains(activeElement) ||
    activeElement === panel ||
    activeElement === last
  ) {
    first?.focus({ preventScroll: true });
    return;
  }
  const index = focusable.indexOf(activeElement as HTMLElement);
  focusable[Math.min(focusable.length - 1, index + 1)]?.focus({
    preventScroll: true,
  });
}

function registerOpenDrawer(
  ownerDocument: Document,
  entry: PersistentDrawerStackEntry,
): () => void {
  let stack = readPersistentDrawerStack(ownerDocument);
  if (stack === undefined) {
    const entries: PersistentDrawerStackEntry[] = [];
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      const topEntry = entries[entries.length - 1];
      const panel = topEntry?.panel() ?? null;
      if (topEntry === undefined || panel === null) {
        return;
      }
      if (isNonImeKey(event, "Escape")) {
        topEntry.dismissOnEscape(event);
        event.preventDefault();
      } else if (event.key === "Tab") {
        handleDrawerTab(event, panel);
      }
    };
    stack = { entries, handleKeyDown };
    Reflect.set(ownerDocument, PERSISTENT_DRAWER_STACK_KEY, stack);
    ownerDocument.addEventListener("keydown", handleKeyDown);
  }
  stack.entries.push(entry);

  return () => {
    const currentStack = readPersistentDrawerStack(ownerDocument);
    if (currentStack === undefined) {
      return;
    }
    const index = currentStack.entries.indexOf(entry);
    if (index >= 0) {
      currentStack.entries.splice(index, 1);
    }
    if (currentStack.entries.length === 0) {
      ownerDocument.removeEventListener("keydown", currentStack.handleKeyDown);
      Reflect.deleteProperty(ownerDocument, PERSISTENT_DRAWER_STACK_KEY);
    }
  };
}

interface UsePersistentOverlayFocusArgs {
  onAfterCloseAutoFocus?: () => void;
  onBeforeCloseAutoFocus?: () => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  open: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  requestClose: () => void;
}

export function usePersistentOverlayFocus({
  onAfterCloseAutoFocus,
  onBeforeCloseAutoFocus,
  onEscapeKeyDown,
  open,
  panelRef,
  requestClose,
}: UsePersistentOverlayFocusArgs): void {
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const onEscapeKeyDownRef = React.useRef(onEscapeKeyDown);
  React.useLayoutEffect(() => {
    onEscapeKeyDownRef.current = onEscapeKeyDown;
  }, [onEscapeKeyDown]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel === null) return;
    const ownerDocument = panel.ownerDocument;
    const previousFocus = ownerDocument.activeElement;
    returnFocusRef.current =
      previousFocus instanceof HTMLElement &&
      previousFocus !== ownerDocument.body
        ? previousFocus
        : null;
    const unregister = registerOpenDrawer(ownerDocument, {
      panel: () => panelRef.current,
      dismissOnEscape: (event) => {
        onEscapeKeyDownRef.current?.(event);
        if (!event.defaultPrevented) requestClose();
      },
    });
    panel.focus({ preventScroll: true });
    return unregister;
  }, [open, panelRef, requestClose]);

  const previousOpenRef = React.useRef(open);
  React.useLayoutEffect(() => {
    let cancelDeferredFocus: (() => void) | undefined;
    if (previousOpenRef.current && !open) {
      onBeforeCloseAutoFocus?.();
      const returnFocus = returnFocusRef.current;
      if (
        returnFocus?.isConnected &&
        returnFocus.closest('[aria-hidden="true"], [inert]') === null
      ) {
        returnFocus.focus({ preventScroll: true });
        if (returnFocus.ownerDocument.activeElement !== returnFocus) {
          const ownerWindow = returnFocus.ownerDocument.defaultView;
          if (ownerWindow !== null) {
            const frame = ownerWindow.requestAnimationFrame(() => {
              if (
                returnFocus.isConnected &&
                returnFocus.closest('[aria-hidden="true"], [inert]') === null
              ) {
                returnFocus.focus({ preventScroll: true });
              }
              onAfterCloseAutoFocus?.();
            });
            cancelDeferredFocus = () => ownerWindow.cancelAnimationFrame(frame);
          }
        }
      }
      returnFocusRef.current = null;
      if (cancelDeferredFocus === undefined) {
        onAfterCloseAutoFocus?.();
      }
    }
    previousOpenRef.current = open;
    return cancelDeferredFocus;
  }, [onAfterCloseAutoFocus, onBeforeCloseAutoFocus, open]);
}

type PersistentDrawerDrag = {
  input: "pointer" | "touch";
  id: number;
  startX: number;
  startY: number;
  offsetY: number;
  height: number;
  velocity: VelocityTracker;
  tracking: boolean;
};

function findTouch(touches: TouchList, id: number): Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    const touch = touches.item(index);
    if (touch?.identifier === id) return touch;
  }
  return null;
}

function isScrolledBelowTop(target: Element, panel: HTMLElement): boolean {
  for (
    let element: Element | null = target;
    element !== null && element !== panel.parentElement;
    element = element.parentElement
  ) {
    if (element.scrollTop > 0) return true;
  }
  return false;
}

export function PersistentResponsiveDrawerShell({
  open,
  onOpenChange,
  onAfterCloseAutoFocus,
  closeOnBackdropClick = true,
  srLabel,
  labelledBy,
  describedBy,
  contentClassName,
  motionDurationMs = 220,
  onContentAnimationEnd,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
}: PersistentResponsiveDrawerShellProps) {
  const panelRef = React.useRef<HTMLDivElement>(null);
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const backdropPointerDownRef = React.useRef<PointerEvent | null>(null);
  const dragRef = React.useRef<PersistentDrawerDrag | null>(null);
  const settledStateRef = React.useRef<boolean | null>(null);
  const labelId = React.useId();
  const portalScopeProps = usePortalScopeProps();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const transitionFor = React.useCallback(
    (property: "transform" | "opacity", durationMs: number) =>
      reducedMotion
        ? "none"
        : `${property} ${durationMs}ms ${GESTURE_SETTLE_EASING}`,
    [reducedMotion],
  );
  const transition = transitionFor("transform", motionDurationMs);
  const backdropTransition = transitionFor("opacity", motionDurationMs);
  const onOpenChangeRef = React.useRef(onOpenChange);
  React.useLayoutEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);
  const requestClose = React.useCallback(() => {
    blurActiveKeyboardInputWithin(panelRef.current);
    resetDrawerKeyboardStyles(panelRef.current);
    onOpenChangeRef.current(false);
  }, []);
  const prepareCloseAutoFocus = React.useCallback(() => {
    blurActiveKeyboardInputWithin(panelRef.current);
    resetDrawerKeyboardStyles(panelRef.current);
  }, []);

  usePersistentOverlayFocus({
    onAfterCloseAutoFocus,
    onBeforeCloseAutoFocus: prepareCloseAutoFocus,
    onEscapeKeyDown,
    open,
    panelRef,
    requestClose,
  });

  const handleBackdropClick = () => {
    const originalEvent = backdropPointerDownRef.current;
    backdropPointerDownRef.current = null;
    if (!closeOnBackdropClick) return;
    if (originalEvent !== null) {
      const outsideEvent: DrawerPointerDownOutsideEvent = new CustomEvent(
        "dismissableLayer.pointerDownOutside",
        { cancelable: true, detail: { originalEvent } },
      );
      onPointerDownOutside?.(outsideEvent);
      onInteractOutside?.(outsideEvent);
      if (outsideEvent.defaultPrevented) return;
    }
    requestClose();
  };

  useDrawerKeyboardInset(panelRef, open);

  const reportSettled = React.useCallback(
    (settledOpen: boolean) => {
      if (settledStateRef.current === settledOpen) {
        return;
      }
      settledStateRef.current = settledOpen;
      onContentAnimationEnd?.(settledOpen);
    },
    [onContentAnimationEnd],
  );

  React.useEffect(() => {
    settledStateRef.current = null;
    const timeout = window.setTimeout(
      () => reportSettled(open),
      motionDurationMs + 50,
    );
    return () => window.clearTimeout(timeout);
  }, [motionDurationMs, open, reportSettled]);

  const setDragPosition = React.useCallback(
    (offsetY: number, height: number, settleMs: number | null) => {
      const panel = panelRef.current;
      const backdrop = backdropRef.current;
      if (panel === null || backdrop === null) {
        return;
      }
      panel.style.transition =
        settleMs === null ? "none" : transitionFor("transform", settleMs);
      panel.style.transform = `translate3d(0, ${offsetY}px, 0)`;
      backdrop.style.transition =
        settleMs === null ? "none" : transitionFor("opacity", settleMs);
      backdrop.style.opacity = String(
        Math.max(0, Math.min(1, 1 - offsetY / height)),
      );
    },
    [transitionFor],
  );

  const beginDrag = React.useCallback(
    (
      input: PersistentDrawerDrag["input"],
      id: number,
      clientX: number,
      clientY: number,
      timeStamp: number,
      tracking: boolean,
    ) => {
      dragRef.current = {
        input,
        id,
        startX: clientX,
        startY: clientY,
        offsetY: 0,
        height: Math.max(panelRef.current?.clientHeight ?? 0, 1),
        velocity: createVelocityTracker(timeStamp, clientY),
        tracking,
      };
    },
    [],
  );

  const trackDrag = React.useCallback(
    (drag: PersistentDrawerDrag, clientY: number, timeStamp: number) => {
      drag.velocity.add(timeStamp, clientY);
      drag.offsetY = rubberbandClamp(
        clientY - drag.startY,
        0,
        Number.POSITIVE_INFINITY,
        drag.height,
      );
      setDragPosition(drag.offsetY, drag.height, null);
    },
    [setDragPosition],
  );

  const releaseDrag = React.useCallback(
    (
      drag: PersistentDrawerDrag,
      clientY: number,
      timeStamp: number,
      cancelled: boolean,
    ) => {
      dragRef.current = null;
      if (!drag.tracking) return;
      if (!cancelled) trackDrag(drag, clientY, timeStamp);
      const release = settleGestureRelease({
        position: drag.offsetY,
        velocityPxPerSec: cancelled ? 0 : drag.velocity.velocityPxPerSec(),
        targets: [0, drag.height],
        maxDurationMs: motionDurationMs,
      });
      const close = !cancelled && release.target === drag.height;
      setDragPosition(
        close ? drag.height : 0,
        drag.height,
        cancelled ? motionDurationMs : release.durationMs,
      );
      if (close) {
        playGestureCommitFeedback(panelRef.current?.ownerDocument ?? document);
        requestClose();
      }
    },
    [motionDurationMs, requestClose, setDragPosition, trackDrag],
  );

  const handleDragStart = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!open || event.button !== 0) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      beginDrag(
        "pointer",
        event.pointerId,
        event.clientX,
        event.clientY,
        event.timeStamp,
        true,
      );
      event.preventDefault();
    },
    [beginDrag, open],
  );

  const handleDragMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (drag?.input !== "pointer" || drag.id !== event.pointerId) {
        return;
      }
      trackDrag(drag, event.clientY, event.timeStamp);
      event.preventDefault();
    },
    [trackDrag],
  );

  const finishDrag = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      if (drag?.input !== "pointer" || drag.id !== event.pointerId) {
        return;
      }
      releaseDrag(drag, event.clientY, event.timeStamp, cancelled);
      event.preventDefault();
    },
    [releaseDrag],
  );

  React.useEffect(() => {
    const panel = panelRef.current;
    if (!open || panel === null) return;
    const handleTouchMove = (event: TouchEvent) => {
      const drag = dragRef.current;
      if (drag?.input !== "touch") {
        endGesture();
        return;
      }
      const touch = findTouch(event.changedTouches, drag.id);
      if (touch === null) return;
      if (!drag.tracking) {
        const deltaX = touch.clientX - drag.startX;
        const deltaY = touch.clientY - drag.startY;
        if (
          Math.abs(deltaY) < PERSISTENT_DRAWER_DRAG_INTENT_PX &&
          Math.abs(deltaX) < PERSISTENT_DRAWER_DRAG_INTENT_PX
        ) {
          return;
        }
        if (
          deltaY <= Math.abs(deltaX) ||
          !event.cancelable ||
          !(event.target instanceof Element) ||
          isScrolledBelowTop(event.target, panel)
        ) {
          dragRef.current = null;
          endGesture();
          return;
        }
        drag.tracking = true;
        drag.startY = touch.clientY;
      }
      event.preventDefault();
      trackDrag(drag, touch.clientY, event.timeStamp);
    };
    const handleTouchEnd = (event: TouchEvent) => {
      const drag = dragRef.current;
      if (drag?.input !== "touch") {
        endGesture();
        return;
      }
      const touch = findTouch(event.changedTouches, drag.id);
      if (touch === null) return;
      endGesture();
      if (drag.tracking && event.cancelable) event.preventDefault();
      releaseDrag(
        drag,
        touch.clientY,
        event.timeStamp,
        event.type === "touchcancel",
      );
    };
    const handleTouchStart = (event: TouchEvent) => {
      const touch = event.touches.item(0);
      if (
        event.touches.length !== 1 ||
        touch === null ||
        dragRef.current !== null ||
        !(event.target instanceof Element) ||
        event.target.closest(PERSISTENT_DRAWER_NO_DRAG_SELECTOR) !== null ||
        isScrolledBelowTop(event.target, panel)
      ) {
        return;
      }
      beginDrag(
        "touch",
        touch.identifier,
        touch.clientX,
        touch.clientY,
        event.timeStamp,
        false,
      );
      panel.addEventListener("touchmove", handleTouchMove, { passive: false });
      panel.addEventListener("touchend", handleTouchEnd);
      panel.addEventListener("touchcancel", handleTouchEnd);
    };
    function endGesture() {
      panel?.removeEventListener("touchmove", handleTouchMove);
      panel?.removeEventListener("touchend", handleTouchEnd);
      panel?.removeEventListener("touchcancel", handleTouchEnd);
    }
    panel.addEventListener("touchstart", handleTouchStart, { passive: true });
    return () => {
      panel.removeEventListener("touchstart", handleTouchStart);
      endGesture();
      if (dragRef.current?.input === "touch") dragRef.current = null;
    };
  }, [beginDrag, open, releaseDrag, trackDrag]);

  const portalTarget = typeof document === "undefined" ? null : document.body;
  if (portalTarget === null) {
    return null;
  }

  return createPortal(
    <>
      <div
        ref={backdropRef}
        {...portalScopeProps}
        aria-hidden="true"
        data-persistent-drawer-backdrop=""
        data-state={open ? "open" : "closed"}
        className="fixed inset-0 z-50 bg-surface-dim"
        style={{
          opacity: open ? 1 : 0,
          pointerEvents: open ? "auto" : "none",
          transition: backdropTransition,
        }}
        onPointerDown={(event) => {
          backdropPointerDownRef.current = event.nativeEvent;
        }}
        onClick={handleBackdropClick}
        onTouchMove={(event) => event.preventDefault()}
      />
      <div
        ref={panelRef}
        {...portalScopeProps}
        aria-hidden={!open}
        aria-labelledby={
          labelledBy ?? (srLabel === undefined ? undefined : labelId)
        }
        aria-describedby={describedBy}
        aria-modal={open || undefined}
        data-bb-portaled-overlay=""
        data-persistent-drawer-content=""
        data-state={open ? "open" : "closed"}
        inert={!open}
        role="dialog"
        tabIndex={-1}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 mt-24 flex max-h-[calc(92dvh-var(--bb-drawer-keyboard-inset,0px))] flex-col rounded-t-xl border bg-background pb-[var(--bb-safe-area-bottom,env(safe-area-inset-bottom))] outline-none",
          contentClassName,
        )}
        style={{
          transform: open ? "translate3d(0, 0, 0)" : "translate3d(0, 100%, 0)",
          transition,
          willChange: open ? "transform" : undefined,
        }}
        onTransitionEnd={(event) => {
          if (
            event.currentTarget === event.target &&
            event.propertyName === "transform"
          ) {
            event.currentTarget.style.transition = transition;
            reportSettled(open);
          }
        }}
      >
        <div
          data-persistent-drawer-handle=""
          className="mx-auto flex h-8 w-16 shrink-0 touch-none cursor-grab items-center justify-center active:cursor-grabbing"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={(event) => finishDrag(event, false)}
          onPointerCancel={(event) => finishDrag(event, true)}
        >
          <div className="h-1 w-10 rounded-full bg-muted-foreground/20" />
        </div>
        <div
          aria-hidden="true"
          data-persistent-drawer-overscroll=""
          className="pointer-events-none absolute inset-x-0 top-full h-full bg-inherit"
        />
        {srLabel === undefined ? null : (
          <h2 id={labelId} className="sr-only">
            {srLabel}
          </h2>
        )}
        {children}
      </div>
    </>,
    portalTarget,
  );
}
