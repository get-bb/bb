// agents: a page that has been hidden for a while lets go of its connection, and takes it up
// again when it is shown. The server's end of a page's connection is a Durable Object that
// cannot sleep while the page is connected, and is billed for every second of it: a tab or the
// desktop app left open in the background kept one awake around the clock. Push notifications,
// where they are on, arrive all the same; what the page itself would have shown or sounded
// while it was away does not.
import { frameStorage } from "@bb-box/agents-client/frameStorage";
import { useEffect } from "react";

import { setConnectionPaused } from "../../state/connection";

/** How long a page is hidden before it lets go of its connection. */
export const HIDDEN_PAUSE_MS = 10 * 60_000;

/** For tests: a shorter wait, kept by the browser under this key. */
const AFTER_KEY = "agents:hidden-pause-ms";

function pauseAfterMs(): number {
  try {
    const given = Number(frameStorage.getItem(AFTER_KEY));
    return Number.isFinite(given) && given > 0 ? given : HIDDEN_PAUSE_MS;
  } catch {
    return HIDDEN_PAUSE_MS;
  }
}

export function HiddenPause({
  afterMs = pauseAfterMs(),
}: {
  afterMs?: number;
}) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let paused = false;
    const look = () => {
      clearTimeout(timer);
      timer = undefined;
      if (document.visibilityState === "hidden") {
        timer = setTimeout(() => {
          paused = true;
          setConnectionPaused(true);
        }, afterMs);
      } else if (paused) {
        paused = false;
        setConnectionPaused(false);
      }
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      clearTimeout(timer);
      if (paused) setConnectionPaused(false);
    };
  }, [afterMs]);
  return null;
}
