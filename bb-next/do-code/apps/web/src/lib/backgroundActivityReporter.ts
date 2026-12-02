// do-code: whether the person is looking at this tab (it is seen and has the keyboard), told to
// the page's front every 25 seconds and whenever the tab comes to the front, leaves it, comes
// back online or is used after a lull. The front says it to the gateway (`push.attention`) so
// the person's other devices are left alone while they look. Started once the page knows its
// server (state/connection.ts).

const REPORT_INTERVAL_MS = 25_000;
const RECENT_INTERACTION_WINDOW_MS = 45_000;
/** Reports asked for within this long of each other are made once. */
const DEBOUNCE_MS = 250;

export function wasRecentlyInteracted(lastInteractionAtMs: number, observedAtMs: number): boolean {
  return (
    lastInteractionAtMs <= observedAtMs &&
    observedAtMs - lastInteractionAtMs <= RECENT_INTERACTION_WINDOW_MS
  );
}

/** Report through `attend` (the page's front, `Page.attend`) until the returned stop. */
export function startBackgroundActivityReporter(
  attend: (looking: boolean) => Promise<void>,
  now: () => number = Date.now,
): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const report = () => {
    const looking = document.visibilityState === "visible" && document.hasFocus();
    // A report the gateway did not take is not retried: the next one says it again.
    void attend(looking).catch(() => {});
  };
  const requestReport = () => {
    clearTimeout(debounce);
    debounce = setTimeout(report, DEBOUNCE_MS);
  };
  let lastInteractionAtMs = now();
  const recordInteraction = () => {
    const observedAtMs = now();
    const wasRecent = wasRecentlyInteracted(lastInteractionAtMs, observedAtMs);
    lastInteractionAtMs = observedAtMs;
    if (!wasRecent) requestReport();
  };
  const passive = { passive: true } as const;
  document.addEventListener("visibilitychange", requestReport);
  window.addEventListener("focus", requestReport);
  window.addEventListener("blur", requestReport);
  window.addEventListener("online", requestReport);
  window.addEventListener("pointermove", recordInteraction);
  window.addEventListener("keydown", recordInteraction);
  window.addEventListener("wheel", recordInteraction, passive);
  window.addEventListener("touchstart", recordInteraction, passive);
  requestReport();
  const interval = setInterval(requestReport, REPORT_INTERVAL_MS);
  return () => {
    clearTimeout(debounce);
    clearInterval(interval);
    document.removeEventListener("visibilitychange", requestReport);
    window.removeEventListener("focus", requestReport);
    window.removeEventListener("blur", requestReport);
    window.removeEventListener("online", requestReport);
    window.removeEventListener("pointermove", recordInteraction);
    window.removeEventListener("keydown", recordInteraction);
    window.removeEventListener("wheel", recordInteraction);
    window.removeEventListener("touchstart", recordInteraction);
  };
}
