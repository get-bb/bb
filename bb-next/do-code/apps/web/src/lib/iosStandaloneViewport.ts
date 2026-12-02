// On an iPhone, Do Code added to the Home Screen can come back from the keyboard with a short
// window: innerHeight, visualViewport.height and 100dvh all keep a smaller height than the one
// the page had before, so the page ends above the bottom of the screen and leaves blank space
// under the composer until the app is closed. WebKit measures the window again when a
// full-height element leaves layout and comes back, so after the keyboard has gone and nothing
// is being typed in, the app's root is hidden and shown in the same task (nothing is painted in
// between) and every scroll position that flip would lose is put back.
// https://dev.to/cederhook/fixing-the-ios-standalone-pwa-keyboard-bug-that-shrinks-your-viewport-for-good-63d

/** Less than this is rounding, not a short window. */
const SLACK_PX = 4;
/** How long after a focus change or a viewport resize the keyboard is given to finish leaving. */
const SETTLE_MS = 150;

export interface WindowMeasure {
  readonly innerHeight: number;
  /** The visual viewport's height and offset: shorter or moved while a keyboard is up. */
  readonly visualHeight: number;
  readonly visualOffsetTop: number;
  /** The tallest the window has been at this width. */
  readonly tallest: number;
  /** Whether a field that brings up the keyboard has focus. */
  readonly typing: boolean;
}

/** Whether the window is short of the height it had, with no keyboard to account for it. */
export function windowStuckShort(measure: WindowMeasure): boolean {
  if (measure.typing) return false;
  // A keyboard on its way in or out shows as a visual viewport smaller than the window, or
  // scrolled down it; either way the time to look again is when it has settled.
  if (measure.innerHeight - measure.visualHeight > 1) return false;
  if (Math.round(measure.visualOffsetTop) !== 0) return false;
  return measure.tallest - measure.innerHeight > SLACK_PX;
}

type StandaloneNavigator = Navigator & { readonly standalone?: boolean };

const isTypingTarget = (element: Element | null): boolean =>
  element instanceof HTMLElement &&
  (element.isContentEditable ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement &&
      !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(
        element.type,
      )));

/** Hide and show `root` in one task, keeping every scroll position inside it. */
function remeasure(root: HTMLElement) {
  const scrolled: Array<readonly [Element, number, number]> = [];
  for (const element of root.querySelectorAll("*")) {
    if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
      scrolled.push([element, element.scrollTop, element.scrollLeft]);
    }
  }
  const display = root.style.display;
  root.style.display = "none";
  void root.offsetHeight;
  root.style.display = display;
  for (const [element, top, left] of scrolled) {
    element.scrollTop = top;
    element.scrollLeft = left;
  }
}

/**
 * Watch for the short window and measure it again when it happens. Only in iOS's Home Screen
 * apps (`navigator.standalone`), where a short window is this bug and not a browser's toolbar.
 */
export function healIosStandaloneViewport(win: Window = window): () => void {
  if ((win.navigator as StandaloneNavigator).standalone !== true) return () => {};
  const doc = win.document;
  const viewport = win.visualViewport;
  const tallestAt = new Map<number, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const note = () => {
    const width = win.innerWidth;
    tallestAt.set(width, Math.max(tallestAt.get(width) ?? 0, win.innerHeight));
  };

  const look = () => {
    timer = undefined;
    const root = doc.getElementById("root");
    if (root === null) return;
    const tallest = tallestAt.get(win.innerWidth) ?? win.innerHeight;
    const stuck = windowStuckShort({
      innerHeight: win.innerHeight,
      visualHeight: viewport?.height ?? win.innerHeight,
      visualOffsetTop: viewport?.offsetTop ?? 0,
      tallest,
      typing: isTypingTarget(doc.activeElement),
    });
    if (!stuck) return;
    remeasure(root);
    // Still short, the window really is this tall now (a call's banner, say): it is what the
    // next short window is measured against, so it is not hidden and shown again for nothing.
    tallestAt.set(win.innerWidth, win.innerHeight);
  };

  const soon = () => {
    note();
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(look, SETTLE_MS);
  };
  const onVisible = () => {
    if (doc.visibilityState === "visible") soon();
  };

  note();
  doc.addEventListener("focusout", soon);
  doc.addEventListener("visibilitychange", onVisible);
  win.addEventListener("resize", soon);
  viewport?.addEventListener("resize", soon);
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    doc.removeEventListener("focusout", soon);
    doc.removeEventListener("visibilitychange", onVisible);
    win.removeEventListener("resize", soon);
    viewport?.removeEventListener("resize", soon);
  };
}
