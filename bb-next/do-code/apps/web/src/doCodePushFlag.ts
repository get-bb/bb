// do-code: whether push notifications are on in this browser, as the browser remembers it
// (doCodePush.ts turns them on and off). Kept apart so that what only asks can ask without
// loading the rest.

/** Kept by the browser while notifications are on in it: what is checked at each start. */
const STORAGE_KEY = "do-code:push";

export function rememberPush(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(STORAGE_KEY, "on");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // A browser that keeps nothing: the subscription itself is what counts.
  }
}

/**
 * Whether they are on here. The page's own system alert for a thread is left out where they
 * are: the server's arrives for the same thing, and a person would be told twice.
 */
export function pushRemembered(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}
