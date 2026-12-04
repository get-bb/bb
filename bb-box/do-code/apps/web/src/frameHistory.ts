// do-code: the router's history in bb box's frame (bb-box/docs/protocol/4-frames.md). The
// frame does not change its own address (WebKit refuses `pushState` in a sandboxed document),
// so the app's place is kept in memory and the shell's address follows it:
// - a push or a replace in the app is told to the shell (`navigate`), which puts
//   `/a/<app-id><path>` in the address bar and in its one history;
// - Back and Forward are the shell's (the browser's buttons, or the app's own shortcuts, which
//   walk the tab's history): the shell tells the frame where it is now, and the app goes there
//   without telling the shell again;
// - a link's `href` is the shell's address for the place, so a modified click (a new tab, a
//   copied link) has a real one, while a plain click stays in the app's router;
// - the first place is the shell's, from `init`, query and fragment included.
import {
  createMemoryHistory,
  type AnyRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import type { Session } from "@bb-box/app-kit/frontend";

export function frameHistory(
  bb: Pick<Session, "app" | "path" | "navigate" | "onNavigate">,
): RouterHistory {
  const history = createMemoryHistory({ initialEntries: [bb.path] });
  const base = `/a/${encodeURIComponent(bb.app.id)}`;
  const createHref = history.createHref;
  history.createHref = (href) => `${base}${createHref(href)}`;
  history.back = () => window.history.back();
  history.forward = () => window.history.forward();
  history.go = (delta) => window.history.go(delta);
  // A place the shell went to is taken without being told back to it.
  let fromShell: string | undefined;
  bb.onNavigate((path) => {
    if (path === history.location.href) return;
    fromShell = path;
    history.replace(path);
  });
  history.subscribe(({ location, action }) => {
    if (location.href === fromShell) {
      fromShell = undefined;
      return;
    }
    if (action.type === "PUSH" || action.type === "REPLACE") {
      bb.navigate(location.href, { replace: action.type === "REPLACE" });
    }
  });
  return history;
}

/**
 * The router's first load, before `RouterProvider` is drawn. A redirect while it loads (`/settings`
 * opens General) is a navigation the router leaves to its history's listeners to load, unless the
 * history has none; this history has one of its own (the shell's, above) before the router's own
 * comes with `RouterProvider`, so until then the router's load listens too, or the first load
 * waits for ever.
 */
export async function loadFirstPlace(router: AnyRouter): Promise<void> {
  const unsubscribe = router.history.subscribe(router.load);
  try {
    await router.load();
  } finally {
    unsubscribe();
  }
}
