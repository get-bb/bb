import { isInsideNativeShell } from "@/lib/native-shell/native-shell";

const BROWSER_NAVIGATION_EDGE_PX = 24;

export function browserNavigationEdgeGuardPx(): number {
  return isInsideNativeShell() ? 0 : BROWSER_NAVIGATION_EDGE_PX;
}

function touchAt(
  touches: TouchList | null | undefined,
  index: number,
): Touch | null {
  if (touches == null) return null;
  return typeof touches.item === "function"
    ? touches.item(index)
    : (touches[index] ?? null);
}

export function findTouchById(
  touches: TouchList | null | undefined,
  id: number,
): Touch | null {
  const length = touches?.length ?? 0;
  for (let index = 0; index < length; index += 1) {
    const touch = touchAt(touches, index);
    if (touch?.identifier === id) return touch;
  }
  return null;
}

type ActiveTouchTracker = {
  ids: Set<number>;
  suspectIds: Set<number>;
  lastStartEvent: TouchEvent | null;
  lastStartResult: Touch | null;
};

const activeTouchTrackers = new WeakMap<Document, ActiveTouchTracker>();

function pruneMissingTouches(
  tracker: ActiveTouchTracker,
  touches: TouchList | null | undefined,
) {
  if (tracker.ids.size > 0) {
    for (const id of tracker.ids) {
      if (findTouchById(touches, id) === null) tracker.ids.delete(id);
    }
  }
  if (tracker.suspectIds.size > 0) {
    for (const id of tracker.suspectIds) {
      if (findTouchById(touches, id) === null) {
        tracker.suspectIds.delete(id);
      }
    }
  }
}

function recordStartedTouches(
  tracker: ActiveTouchTracker,
  event: TouchEvent,
  fallbackTouch: Touch | null = null,
) {
  const changedLength = event.changedTouches?.length ?? 0;
  if (changedLength > 0) {
    for (let index = 0; index < changedLength; index += 1) {
      const touch = touchAt(event.changedTouches, index);
      if (touch !== null && typeof touch.identifier === "number") {
        tracker.suspectIds.delete(touch.identifier);
        tracker.ids.add(touch.identifier);
      }
    }
    return;
  }
  const single =
    fallbackTouch ??
    ((event.touches?.length ?? 0) === 1 ? touchAt(event.touches, 0) : null);
  if (single !== null && typeof single.identifier === "number") {
    tracker.suspectIds.delete(single.identifier);
    tracker.ids.add(single.identifier);
  }
}

function getActiveTouchTracker(doc: Document): ActiveTouchTracker {
  const existing = activeTouchTrackers.get(doc);
  if (existing !== undefined) return existing;

  const tracker: ActiveTouchTracker = {
    ids: new Set(),
    suspectIds: new Set(),
    lastStartEvent: null,
    lastStartResult: null,
  };
  activeTouchTrackers.set(doc, tracker);

  const view = doc.defaultView ?? window;
  const markIdsSuspect = () => {
    for (const id of tracker.ids) tracker.suspectIds.add(id);
    tracker.ids.clear();
    tracker.lastStartEvent = null;
    tracker.lastStartResult = null;
  };
  const onTouchStart = (event: TouchEvent) => {
    pruneMissingTouches(tracker, event.touches);
    recordStartedTouches(tracker, event);
  };
  const onTouchMove = (event: TouchEvent) => {
    if (tracker.suspectIds.size === 0) return;
    const changedLength = event.changedTouches?.length ?? 0;
    for (let index = 0; index < changedLength; index += 1) {
      const touch = touchAt(event.changedTouches, index);
      if (
        touch !== null &&
        typeof touch.identifier === "number" &&
        tracker.suspectIds.delete(touch.identifier)
      ) {
        tracker.ids.add(touch.identifier);
      }
    }
  };
  const onTouchEnd = (event: TouchEvent) => {
    const changedLength = event.changedTouches?.length ?? 0;
    for (let index = 0; index < changedLength; index += 1) {
      const touch = touchAt(event.changedTouches, index);
      if (touch !== null && typeof touch.identifier === "number") {
        tracker.ids.delete(touch.identifier);
        tracker.suspectIds.delete(touch.identifier);
      }
    }
    if ((event.touches?.length ?? 0) === 0) {
      tracker.ids.clear();
      tracker.suspectIds.clear();
    }
    tracker.lastStartEvent = null;
    tracker.lastStartResult = null;
  };
  const onVisibilityChange = () => {
    if (doc.visibilityState === "hidden") markIdsSuspect();
  };

  view.addEventListener("touchstart", onTouchStart, {
    capture: true,
    passive: true,
  });
  view.addEventListener("touchmove", onTouchMove, {
    capture: true,
    passive: true,
  });
  view.addEventListener("touchend", onTouchEnd, {
    capture: true,
    passive: true,
  });
  view.addEventListener("touchcancel", onTouchEnd, {
    capture: true,
    passive: true,
  });
  view.addEventListener("resize", markIdsSuspect, { passive: true });
  view.addEventListener("blur", markIdsSuspect);
  doc.addEventListener("visibilitychange", onVisibilityChange);

  return tracker;
}

export function ensureActiveTouchTracker(doc: Document): void {
  getActiveTouchTracker(doc);
}

export function resolveSingleStartTouch(event: TouchEvent): Touch | null {
  const doc =
    event.target instanceof Node && event.target.ownerDocument !== null
      ? event.target.ownerDocument
      : document;
  const tracker = getActiveTouchTracker(doc);
  if (tracker.lastStartEvent === event) {
    return tracker.lastStartResult;
  }

  pruneMissingTouches(tracker, event.touches);

  const touchesLength = event.touches?.length ?? 0;
  const changedLength = event.changedTouches?.length ?? 0;
  let result: Touch | null = null;
  if (touchesLength === 1) {
    result = touchAt(event.touches, 0);
  } else if (touchesLength > 1 && changedLength === 1) {
    const started = touchAt(event.changedTouches, 0);
    if (started !== null) {
      let hasOtherLiveTouch = false;
      for (let index = 0; index < touchesLength; index += 1) {
        const touch = touchAt(event.touches, index);
        if (
          touch !== null &&
          touch.identifier !== started.identifier &&
          typeof touch.identifier === "number" &&
          tracker.ids.has(touch.identifier)
        ) {
          hasOtherLiveTouch = true;
          break;
        }
      }
      if (!hasOtherLiveTouch) {
        result = started;
      }
    }
  }

  recordStartedTouches(tracker, event, result);

  tracker.lastStartEvent = event;
  tracker.lastStartResult = result;
  return result;
}

function isHorizontallyScrollableElement(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null || !(element instanceof view.HTMLElement)) return false;
  const overflowX = view.getComputedStyle(element).overflowX;
  return (
    (overflowX === "auto" ||
      overflowX === "scroll" ||
      overflowX === "overlay") &&
    element.scrollWidth > element.clientWidth + 1
  );
}

export function startsInHorizontalScroller(
  startPath: readonly EventTarget[],
  isBoundary: (element: Element) => boolean,
): boolean {
  for (const element of startPath) {
    if (!(element instanceof Element)) continue;
    if (isHorizontallyScrollableElement(element)) return true;
    if (isBoundary(element)) return false;
  }
  return false;
}

export function hasTextSelectionWithin(root: Element): boolean {
  const selection = root.ownerDocument.getSelection();
  if (selection === null || selection.isCollapsed) return false;
  return (
    (selection.anchorNode !== null && root.contains(selection.anchorNode)) ||
    (selection.focusNode !== null && root.contains(selection.focusNode))
  );
}

export function listenToGesture<K extends keyof GlobalEventHandlersEventMap>(
  origin: EventTarget | null,
  type: K,
  listener: (event: GlobalEventHandlersEventMap[K]) => void,
  options?: AddEventListenerOptions,
): () => void {
  let lastEvent: Event | null = null;
  const handle = (event: GlobalEventHandlersEventMap[K]) => {
    if (event === lastEvent) return;
    lastEvent = event;
    listener(event);
  };
  const targets: GlobalEventHandlers[] = [window];
  if (origin instanceof HTMLElement || origin instanceof SVGElement) {
    targets.push(origin);
  }
  for (const target of targets) {
    target.addEventListener(type, handle, options);
  }
  return () => {
    for (const target of targets) {
      target.removeEventListener(type, handle, options);
    }
  };
}
