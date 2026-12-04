/**
 * The shell's held waits (the list of apps, the members) are asked only while the tab is shown.
 *
 * A browser keeps about six connections to one host over plain HTTP/1.1, shared by all its tabs,
 * and bb box's own address is plain `http://`. Each tab already holds an event stream; a held
 * wait in every tab as well would let three tabs starve every other request. So a tab in the
 * background holds none: the wait on its way is called off when the tab is hidden, and asked
 * again at once when it is shown. Asked with the version the page last saw, it is answered at
 * once if the list changed meanwhile.
 */

/** Resolves once the tab is shown (at once if it is), or once `stop` ends. */
const untilShown = (stop: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (document.visibilityState !== "hidden" || stop.aborted) return resolve();
    const finish = () => {
      document.removeEventListener("visibilitychange", changed);
      stop.removeEventListener("abort", finish);
      resolve();
    };
    const changed = () => {
      if (document.visibilityState !== "hidden") finish();
    };
    document.addEventListener("visibilitychange", changed);
    stop.addEventListener("abort", finish);
  });

/**
 * One held wait, `read(signal)`, asked once the tab is shown. Undefined when it was called off:
 * the tab was hidden on the way (ask again), or `stop` ended.
 */
export async function whileShown<T>(
  stop: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  await untilShown(stop);
  if (stop.aborted) return undefined;
  const hidden = new AbortController();
  const changed = () => {
    if (document.visibilityState === "hidden") hidden.abort();
  };
  document.addEventListener("visibilitychange", changed);
  try {
    return await read(AbortSignal.any([stop, hidden.signal]));
  } catch (failure) {
    if (hidden.signal.aborted || stop.aborted) return undefined;
    throw failure;
  } finally {
    document.removeEventListener("visibilitychange", changed);
  }
}
