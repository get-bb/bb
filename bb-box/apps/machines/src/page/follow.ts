// How Machines' page keeps its list of computers fresh without a clock: it follows the member's
// `computers` topic, and reads the list again when the topic says one changed, when events were
// missed, once more as soon as the follow is there (a change between the first read and it is
// not lost), and whenever the page is seen again (the focus back, or the page shown again).
//
// A follow that cannot be made is tried again: after half a second, then twice as long each time,
// four seconds at most between tries. While the page is hidden it waits, and is tried again as
// soon as the page is shown.

/** The page as the follow needs it: whether it is shown, and when it is seen again. */
export type Seen = {
  visible(): boolean;
  /** `focus`: the frame has the focus back; `shown`: the page is visible again. */
  on(event: "focus" | "shown", then: () => void): () => void;
};

export const FIRST_RETRY_MS = 500;
export const LAST_RETRY_MS = 4_000;

export function followFresh(input: {
  /** Subscribe to the topic: `changed` for each change, `gone` when events were missed. */
  subscribe: (changed: () => void, gone: () => void) => Promise<() => void>;
  reload: () => void;
  page: Seen;
  /** Told of each try that fails. */
  failed?: (failure: unknown) => void;
}): () => void {
  const { subscribe, reload, page } = input;
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let waitsToBeShown = false;
  let delay = FIRST_RETRY_MS;
  const attempt = () => {
    retry = undefined;
    waitsToBeShown = false;
    subscribe(reload, reload).then(
      (off) => {
        if (stopped) return off();
        unsubscribe = off;
        reload();
      },
      (failure: unknown) => {
        if (stopped) return;
        input.failed?.(failure);
        if (!page.visible()) {
          waitsToBeShown = true;
          return;
        }
        retry = setTimeout(attempt, delay);
        delay = Math.min(delay * 2, LAST_RETRY_MS);
      },
    );
  };
  const offFocus = page.on("focus", reload);
  const offShown = page.on("shown", () => {
    reload();
    if (waitsToBeShown) attempt();
  });
  attempt();
  return () => {
    stopped = true;
    if (retry !== undefined) clearTimeout(retry);
    unsubscribe?.();
    offFocus();
    offShown();
  };
}

/** The browser's page: the window's focus, and the document's visibility. */
export const browserPage: Seen = {
  visible: () => document.visibilityState === "visible",
  on(event, then) {
    if (event === "focus") {
      window.addEventListener("focus", then);
      return () => window.removeEventListener("focus", then);
    }
    const changed = () => {
      if (document.visibilityState === "visible") then();
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  },
};
