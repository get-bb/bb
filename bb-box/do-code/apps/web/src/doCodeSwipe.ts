// do-code: on a phone, a sideways swipe opens the sidebar on that side, and the opposite swipe
// closes it. The left one is the thread sidebar, the right one the thread's right panel; both
// are sheets there. The gesture is recognized here; who opens what is in AppSidebarLayout
// (left) and ChatView (right, through `setSwipeRightPanel`).

/** The way the finger moved: "right" pulls the left sidebar in, "left" the right panel. */
export type SwipeDirection = "left" | "right";

export interface SwipePoint {
  x: number;
  y: number;
  time: number;
}

/** How far the finger must travel sideways before the swipe counts. */
export const SWIPE_MIN_DISTANCE_PX = 56;
/** A slower drag than this is reading, selecting or hesitating, not a swipe. */
export const SWIPE_MAX_DURATION_MS = 600;
/** Movement below this has no direction yet. */
export const SWIPE_LOCK_DISTANCE_PX = 10;
/** Sideways travel must exceed vertical travel by this factor, at the lock and at the end. */
export const SWIPE_AXIS_RATIO = 1.5;

/**
 * Whether the first real movement of a touch is sideways. Decided once, early, so that a
 * vertical scroll that drifts sideways later is never taken for a swipe.
 * `null` while the finger has not moved far enough to tell.
 */
export function resolveSwipeAxis(
  start: SwipePoint,
  current: SwipePoint,
): boolean | null {
  const dx = Math.abs(current.x - start.x);
  const dy = Math.abs(current.y - start.y);
  if (Math.max(dx, dy) < SWIPE_LOCK_DISTANCE_PX) return null;
  return dx > dy * SWIPE_AXIS_RATIO;
}

export function resolveSwipe(
  start: SwipePoint,
  end: SwipePoint,
): SwipeDirection | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (end.time - start.time > SWIPE_MAX_DURATION_MS) return null;
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE_PX) return null;
  if (Math.abs(dx) <= Math.abs(dy) * SWIPE_AXIS_RATIO) return null;
  return dx > 0 ? "right" : "left";
}

export interface SwipeSidebars {
  leftOpen: boolean;
  /** `null` where there is no right panel to open: off a thread, or a thread without one. */
  rightOpen: boolean | null;
}

export type SwipeAction =
  | "open-left"
  | "close-left"
  | "open-right"
  | "close-right";

/** An open sidebar is closed by swiping it back the way it came; otherwise the swipe opens. */
export function resolveSwipeAction(
  direction: SwipeDirection,
  sidebars: SwipeSidebars,
): SwipeAction | null {
  if (direction === "right") {
    if (sidebars.rightOpen) return "close-right";
    return sidebars.leftOpen ? null : "open-left";
  }
  if (sidebars.leftOpen) return "close-left";
  return sidebars.rightOpen === false ? "open-right" : null;
}

// Things a sideways drag already means something to. `data-swipe-ignore` opts anything else out.
const SWIPE_IGNORED_SELECTOR = [
  "[data-swipe-ignore]",
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "canvas",
  "video",
  "[role='slider']",
  "[draggable='true']",
].join(",");

/** The sidebars' own sheets, marked where they are drawn. */
export const SWIPE_SHEET_ATTRIBUTE = "data-swipe-sheet";
const SWIPE_APP_SELECTOR = "[data-slot='sidebar-wrapper']";
// Beside the sheet, a touch lands on its viewport, which lies over the backdrop.
const SWIPE_SHEET_SELECTOR = `[${SWIPE_SHEET_ATTRIBUTE}], [data-slot='sheet-viewport'], [data-slot='sheet-backdrop']`;

function scrollsSideways(element: Element): boolean {
  if (element.scrollWidth <= element.clientWidth + 1) return false;
  const overflowX = getComputedStyle(element).overflowX;
  return overflowX === "auto" || overflowX === "scroll";
}

/**
 * Whether a touch that starts on `target` may become a swipe. With a sidebar open it has to
 * start on that sheet or beside it; with none open, in the app itself, so that a dialog,
 * menu or toast over the page keeps its touches. Anything that scrolls sideways keeps them too.
 */
export function canSwipeFrom(
  target: EventTarget | null,
  sidebarOpen: boolean,
): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(SWIPE_IGNORED_SELECTOR)) return false;
  if (!target.closest(sidebarOpen ? SWIPE_SHEET_SELECTOR : SWIPE_APP_SELECTOR))
    return false;
  for (
    let element: Element | null = target;
    element;
    element = element.parentElement
  ) {
    if (scrollsSideways(element)) return false;
  }
  return true;
}

export interface SwipeRightPanel {
  isOpen: () => boolean;
  open: () => void;
  close: () => void;
}

let swipeRightPanel: SwipeRightPanel | null = null;

/** The thread view on screen says how its right panel is opened; `null` when it has none. */
export function setSwipeRightPanel(panel: SwipeRightPanel | null): () => void {
  swipeRightPanel = panel;
  return () => {
    if (swipeRightPanel === panel) swipeRightPanel = null;
  };
}

export function getSwipeRightPanel(): SwipeRightPanel | null {
  return swipeRightPanel;
}

function touchPoint(touch: Touch, time: number): SwipePoint {
  return { x: touch.clientX, y: touch.clientY, time };
}

/**
 * Listens for sideways swipes anywhere in the window, sheets included (they are portaled
 * outside the app). The listeners are passive: scrolling is never held up, and a touch that
 * turns out to be a scroll is dropped at its first movement.
 */
export function listenForSwipes(options: {
  isSidebarOpen: () => boolean;
  onSwipe: (direction: SwipeDirection) => void;
}): () => void {
  let start: SwipePoint | null = null;
  let sideways: boolean | null = null;

  const reset = () => {
    start = null;
    sideways = null;
  };
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    const single = event.touches.length === 1 && touch !== undefined;
    if (!single || !canSwipeFrom(event.target, options.isSidebarOpen())) {
      reset();
      return;
    }
    start = touchPoint(touch, event.timeStamp);
    sideways = null;
  };
  const onTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!start || sideways !== null) return;
    if (event.touches.length !== 1 || !touch) {
      reset();
      return;
    }
    sideways = resolveSwipeAxis(start, touchPoint(touch, event.timeStamp));
    if (sideways === false) reset();
  };
  const onTouchEnd = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    const from = start;
    const wasSideways = sideways;
    reset();
    if (!from || !wasSideways || !touch || event.touches.length > 0) return;
    // A drag that selected text was a selection.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const direction = resolveSwipe(from, touchPoint(touch, event.timeStamp));
    if (direction) options.onSwipe(direction);
  };

  const listenerOptions = { passive: true } as const;
  window.addEventListener("touchstart", onTouchStart, listenerOptions);
  window.addEventListener("touchmove", onTouchMove, listenerOptions);
  window.addEventListener("touchend", onTouchEnd, listenerOptions);
  window.addEventListener("touchcancel", reset, listenerOptions);
  return () => {
    window.removeEventListener("touchstart", onTouchStart);
    window.removeEventListener("touchmove", onTouchMove);
    window.removeEventListener("touchend", onTouchEnd);
    window.removeEventListener("touchcancel", reset);
  };
}
