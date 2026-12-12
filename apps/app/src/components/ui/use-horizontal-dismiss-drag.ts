import { playGestureCommitHaptic } from "@/lib/native-shell/gesture-haptic";
import * as React from "react";

import {
  createVelocityTracker,
  rubberbandClamp,
  settleGestureRelease,
  type VelocityTracker,
} from "@bb/shared-ui/lib/gesture-physics";
import { useLatestRef } from "@bb/shared-ui/hooks/use-latest-ref";
import {
  browserNavigationEdgeGuardPx,
  ensureActiveTouchTracker,
  findTouchById,
  hasTextSelectionWithin,
  isHorizontallyScrollableElement,
  listenToGesture,
  resolveSingleStartTouch,
} from "./gesture-dom";
import {
  claimPageGesture,
  ownsPageGesture,
  type PageGestureSurface,
  type PageGestureToken,
} from "./page-gesture-owner";

const DRAG_INTENT_PX = 12;
const DRAG_SETTLE_MS = 220;
const DRAG_CLICK_SUPPRESSION_MS = 400;
const IGNORED_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-vaul-no-drag], [data-no-sidebar-swipe], [data-no-secondary-panel-swipe]';

type DragInput = "pointer" | "touch";

type DragSession = {
  input: DragInput;
  id: number;
  startX: number;
  startY: number;
  width: number;
  startProgress: number;
  progress: number;
  velocity: VelocityTracker;
  dragging: boolean;
  token: PageGestureToken | null;
  target: Element | null;
  boundary: Element;
};

type DragProgress = {
  progress: number;
  settleMs: number | null;
  token: PageGestureToken;
  width: number;
};

type Options = {
  direction: "left" | "right";
  dismissTiming: "immediate" | "settled";
  enabled: boolean;
  getInterruptedProgress?: () => number | null;
  getWidth: () => number;
  onClear: (token: PageGestureToken | null) => void;
  onDismiss: (token: PageGestureToken) => void;
  onProgress: (progress: DragProgress) => void;
  resetKey: string;
  reverseStartSelector?: string;
  rubberband: boolean;
  shouldBeginDrag: () => boolean;
  suppressClick: boolean;
  surface: PageGestureSurface;
};

type Point = { x: number; y: number };

function isTouchEvent(event: Event): event is TouchEvent {
  return "touches" in event && "changedTouches" in event;
}

function trackedPoint(event: Event, session: DragSession): Point | null {
  if (session.input === "touch") {
    if (!isTouchEvent(event)) return null;
    const touch =
      findTouchById(event.touches, session.id) ??
      findTouchById(event.changedTouches, session.id);
    return touch === null ? null : { x: touch.clientX, y: touch.clientY };
  }
  if (
    !("pointerId" in event) ||
    event.pointerId !== session.id ||
    !("clientX" in event) ||
    typeof event.clientX !== "number" ||
    !("clientY" in event) ||
    typeof event.clientY !== "number"
  ) {
    return null;
  }
  return { x: event.clientX, y: event.clientY };
}

function startsInHorizontalScroller(session: DragSession): boolean {
  let element = session.target;
  while (element !== null) {
    if (isHorizontallyScrollableElement(element)) return true;
    if (element === session.boundary) return false;
    element = element.parentElement;
  }
  return false;
}

function canStartAgainstDismissal(
  session: DragSession,
  options: Pick<Options, "reverseStartSelector" | "rubberband">,
): boolean {
  return (
    options.rubberband &&
    options.reverseStartSelector !== undefined &&
    session.target !== null &&
    session.target.closest(options.reverseStartSelector) !== null
  );
}

function isStale(session: DragSession): boolean {
  return session.token !== null && !ownsPageGesture(session.token);
}

function suppressNextClick() {
  const cleanup = () => {
    window.removeEventListener("click", suppress, { capture: true });
    window.clearTimeout(timeout);
  };
  const suppress = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    cleanup();
  };
  const timeout = window.setTimeout(cleanup, DRAG_CLICK_SUPPRESSION_MS);
  window.addEventListener("click", suppress, { capture: true, once: true });
}

export function useHorizontalDismissDrag(options: Options) {
  const optionsRef = useLatestRef(options);
  const sessionRef = React.useRef<DragSession | null>(null);
  const removeListenersRef = React.useRef<(() => void) | null>(null);
  const settleTimeoutRef = React.useRef<number | null>(null);
  const lastTokenRef = React.useRef<PageGestureToken | null>(null);

  const clearSession = React.useCallback(() => {
    removeListenersRef.current?.();
    removeListenersRef.current = null;
    sessionRef.current = null;
  }, []);

  const abandonSession = React.useCallback(() => {
    const session = sessionRef.current;
    if (session === null) return;
    clearSession();
    if (session.dragging) optionsRef.current.onClear(session.token);
  }, [clearSession, optionsRef]);

  const clearSettle = React.useCallback(() => {
    if (settleTimeoutRef.current === null) return;
    window.clearTimeout(settleTimeoutRef.current);
    settleTimeoutRef.current = null;
  }, []);

  const settle = React.useCallback(
    (
      progress: number,
      token: PageGestureToken,
      width: number,
      dismiss: boolean,
      settleMs: number,
    ) => {
      clearSettle();
      const current = optionsRef.current;
      current.onProgress({ progress, settleMs, token, width });
      if (dismiss && current.dismissTiming === "immediate") {
        playGestureCommitHaptic();
        current.onDismiss(token);
      }
      settleTimeoutRef.current = window.setTimeout(() => {
        settleTimeoutRef.current = null;
        if (
          dismiss &&
          current.dismissTiming === "settled" &&
          ownsPageGesture(token)
        ) {
          playGestureCommitHaptic();
          optionsRef.current.onDismiss(token);
        } else {
          optionsRef.current.onClear(token);
        }
      }, settleMs);
    },
    [clearSettle, optionsRef],
  );

  const move = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;
      if (session === null) return;
      if (isStale(session)) {
        clearSession();
        return;
      }
      const point = trackedPoint(event, session);
      if (point === null) return;
      if (
        !session.dragging &&
        (event.defaultPrevented || hasTextSelectionWithin(session.boundary))
      ) {
        clearSession();
        return;
      }
      const direction = optionsRef.current.direction === "left" ? -1 : 1;
      let deltaX = point.x - session.startX;
      const deltaY = point.y - session.startY;
      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);
      if (!session.dragging) {
        if (absY > DRAG_INTENT_PX && absY > absX * 1.15) {
          clearSession();
          return;
        }
        const towardDismiss = deltaX * direction >= DRAG_INTENT_PX;
        const reverseStart =
          !towardDismiss &&
          absX >= DRAG_INTENT_PX &&
          canStartAgainstDismissal(session, optionsRef.current);
        if ((!towardDismiss && !reverseStart) || absX <= absY * 1.25) {
          return;
        }
        if (
          !optionsRef.current.shouldBeginDrag() ||
          (session.target !== null &&
            (!session.target.isConnected ||
              startsInHorizontalScroller(session)))
        ) {
          clearSession();
          return;
        }
        session.dragging = true;
        clearSettle();
        const interrupted =
          optionsRef.current.getInterruptedProgress?.() ?? null;
        if (interrupted !== null) {
          session.startProgress = Math.min(1, Math.max(0, interrupted));
          session.startX = point.x;
          deltaX = 0;
        }
        session.token = claimPageGesture(optionsRef.current.surface);
        lastTokenRef.current = session.token;
      }
      const token = session.token;
      if (token === null) return;
      if (event.cancelable) event.preventDefault();
      session.velocity.add(event.timeStamp, point.x);
      const openPx = session.startProgress * session.width - deltaX * direction;
      const trackedPx = optionsRef.current.rubberband
        ? rubberbandClamp(openPx, 0, session.width, session.width)
        : Math.min(session.width, Math.max(0, openPx));
      session.progress = trackedPx / session.width;
      optionsRef.current.onProgress({
        progress: session.progress,
        settleMs: null,
        token,
        width: session.width,
      });
    },
    [clearSession, clearSettle, optionsRef],
  );

  const finish = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;
      if (session === null) return;
      const point = trackedPoint(event, session);
      if (point === null) return;
      clearSession();
      if (isStale(session)) return;
      const token = session.token;
      if (!session.dragging || token === null) return;
      if (event.cancelable) event.preventDefault();
      if (optionsRef.current.suppressClick) suppressNextClick();
      session.velocity.add(event.timeStamp, point.x);
      const direction = optionsRef.current.direction === "left" ? -1 : 1;
      const release = settleGestureRelease({
        position: session.progress * session.width,
        velocityPxPerSec: -direction * session.velocity.velocityPxPerSec(),
        targets: [0, session.width],
        maxDurationMs: DRAG_SETTLE_MS,
      });
      const dismiss = release.target === 0;
      settle(
        dismiss ? 0 : 1,
        token,
        session.width,
        dismiss,
        release.durationMs,
      );
    },
    [clearSession, optionsRef, settle],
  );

  const cancel = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;
      if (session === null || trackedPoint(event, session) === null) return;
      clearSession();
      if (isStale(session)) return;
      if (session.dragging && session.token !== null) {
        settle(1, session.token, session.width, false, DRAG_SETTLE_MS);
      }
    },
    [clearSession, settle],
  );

  const listen = React.useCallback(
    (session: DragSession) => {
      const origin = session.target;
      const ownerDocument = session.boundary.ownerDocument;
      const ownerWindow = ownerDocument.defaultView ?? window;
      const abandonWhenHidden = () => {
        if (ownerDocument.visibilityState === "hidden") abandonSession();
      };
      ownerWindow.addEventListener("blur", abandonSession);
      ownerDocument.addEventListener("visibilitychange", abandonWhenHidden);
      const removers =
        session.input === "pointer"
          ? [
              listenToGesture(origin, "pointermove", move, { passive: false }),
              listenToGesture(origin, "pointerup", finish),
              listenToGesture(origin, "pointercancel", cancel),
            ]
          : [
              listenToGesture(origin, "touchmove", move, { passive: false }),
              listenToGesture(origin, "touchend", finish),
              listenToGesture(origin, "touchcancel", cancel),
            ];
      removeListenersRef.current = () => {
        ownerWindow.removeEventListener("blur", abandonSession);
        ownerDocument.removeEventListener(
          "visibilitychange",
          abandonWhenHidden,
        );
        for (const remove of removers) remove();
      };
    },
    [abandonSession, cancel, finish, move],
  );

  const start = React.useCallback(
    (
      input: DragInput,
      id: number,
      x: number,
      y: number,
      timeStamp: number,
      target: EventTarget | null,
      boundary: Element,
    ) => {
      if (hasTextSelectionWithin(boundary)) return;
      const view = boundary.ownerDocument.defaultView;
      const edgeGuardPx = browserNavigationEdgeGuardPx();
      if (
        (optionsRef.current.direction === "left" &&
          view !== null &&
          x > view.innerWidth - edgeGuardPx) ||
        (optionsRef.current.direction === "right" && x < edgeGuardPx)
      ) {
        return;
      }
      const session: DragSession = {
        input,
        id,
        startX: x,
        startY: y,
        width: Math.max(optionsRef.current.getWidth(), 1),
        startProgress: 1,
        progress: 1,
        velocity: createVelocityTracker(timeStamp, x),
        dragging: false,
        token: null,
        target: target instanceof Element ? target : null,
        boundary,
      };
      sessionRef.current = session;
      listen(session);
    },
    [listen, optionsRef],
  );

  const beginNativePointerDrag = React.useCallback(
    (event: PointerEvent, boundary: Element) => {
      if (
        event.pointerType !== "touch" ||
        !event.isPrimary ||
        event.button !== 0 ||
        sessionRef.current?.input === "touch"
      ) {
        return;
      }
      abandonSession();
      if (
        !optionsRef.current.enabled ||
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest(IGNORED_TARGET_SELECTOR) !== null)
      ) {
        return;
      }
      start(
        "pointer",
        event.pointerId,
        event.clientX,
        event.clientY,
        event.timeStamp,
        event.target,
        boundary,
      );
    },
    [abandonSession, optionsRef, start],
  );

  const beginNativeTouchDrag = React.useCallback(
    (event: TouchEvent, boundary: Element) => {
      const touch = resolveSingleStartTouch(event);
      if (touch === null) return;
      abandonSession();
      if (
        !optionsRef.current.enabled ||
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest(IGNORED_TARGET_SELECTOR) !== null)
      ) {
        return;
      }
      start(
        "touch",
        touch.identifier,
        touch.clientX,
        touch.clientY,
        event.timeStamp,
        event.target,
        boundary,
      );
    },
    [abandonSession, optionsRef, start],
  );

  const beginPointerDrag = React.useCallback<
    React.PointerEventHandler<HTMLDivElement>
  >(
    (event) => beginNativePointerDrag(event.nativeEvent, event.currentTarget),
    [beginNativePointerDrag],
  );

  const beginTouchDrag = React.useCallback<
    React.TouchEventHandler<HTMLDivElement>
  >(
    (event) => beginNativeTouchDrag(event.nativeEvent, event.currentTarget),
    [beginNativeTouchDrag],
  );

  React.useLayoutEffect(() => {
    clearSession();
    if (options.enabled || options.dismissTiming === "settled") {
      clearSettle();
      optionsRef.current.onClear(lastTokenRef.current);
    }
  }, [
    clearSession,
    clearSettle,
    options.dismissTiming,
    options.enabled,
    options.resetKey,
    optionsRef,
  ]);

  React.useEffect(() => {
    ensureActiveTouchTracker(document);
  }, []);

  React.useEffect(
    () => () => {
      clearSession();
      clearSettle();
      optionsRef.current.onClear(lastTokenRef.current);
    },
    [clearSession, clearSettle, optionsRef],
  );

  return {
    retireSettle: clearSettle,
    beginNativePointerDrag,
    beginNativeTouchDrag,
    beginPointerDrag,
    beginTouchDrag,
  };
}
