export type PageGestureToken = number & {
  readonly __brand: "PageGestureToken";
};

export type PageGestureSurface = "sidebar" | "secondary-panel";

export type PageMotionStyles = Partial<
  Record<"opacity" | "pointerEvents" | "transition" | "translate", string>
>;

let currentToken = 0 as PageGestureToken;
let currentSurface: PageGestureSurface | null = null;
let writingPageMotion = false;

export function claimPageGesture(
  surface: PageGestureSurface,
): PageGestureToken {
  currentToken = (currentToken + 1) as PageGestureToken;
  currentSurface = surface;
  return currentToken;
}

export function currentPageGesture(): PageGestureToken {
  return currentToken;
}

export function ownsPageGesture(token: PageGestureToken): boolean {
  return token === currentToken;
}

export function isPageHeldBy(surface: PageGestureSurface): boolean {
  return currentSurface === surface;
}

export function writePageMotion(
  token: PageGestureToken,
  element: HTMLElement | null,
  styles: PageMotionStyles,
): boolean {
  if (element === null || !ownsPageGesture(token)) return false;
  writingPageMotion = true;
  try {
    for (const [property, value] of Object.entries(styles)) {
      element.style[property as keyof PageMotionStyles] = value;
    }
  } finally {
    writingPageMotion = false;
  }
  return true;
}

export function isWritingPageMotion(): boolean {
  return writingPageMotion;
}
