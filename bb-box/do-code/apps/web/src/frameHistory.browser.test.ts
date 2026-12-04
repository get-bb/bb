import type { Session } from "@bb-box/app-kit/frontend";
import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type AnyRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { frameHistory, loadFirstPlace } from "./frameHistory";
import { routeTree } from "./routeTree.gen";

/** The shell, as the frame's history sees it: where the app starts, and what it was told. */
function shellAt(path: string) {
  const told: Array<{ path: string; replace: boolean }> = [];
  const session = {
    app: { id: "do-code", name: "Do Code" },
    path,
    navigate: (to: string, options?: { replace?: boolean }) =>
      told.push({ path: to, replace: options?.replace === true }),
    onNavigate: () => () => {},
  } satisfies Pick<Session, "app" | "path" | "navigate" | "onNavigate">;
  return { session, told };
}

/** The first load, or a failure once it has taken a second (it used to wait for ever). */
const loadedSoon = (router: AnyRouter) =>
  Promise.race([
    loadFirstPlace(router).then(() => "loaded"),
    new Promise((resolve) => setTimeout(() => resolve("still loading"), 1_000)),
  ]);

describe("the frame's first place", () => {
  it("is loaded when the address redirects, and the shell is told where it ended", async () => {
    const root = createRootRoute();
    const old = createRoute({
      getParentRoute: () => root,
      path: "/old",
      beforeLoad: () => {
        throw redirect({ to: "/new", replace: true });
      },
    });
    const now = createRoute({ getParentRoute: () => root, path: "/new" });
    const shell = shellAt("/old");
    const router = createRouter({
      routeTree: root.addChildren([old, now]),
      history: frameHistory(shell.session),
    });

    expect(await loadedSoon(router)).toBe("loaded");
    expect(router.state.location.pathname).toBe("/new");
    expect(shell.told).toEqual([{ path: "/new", replace: true }]);
  });

  it.each(["/settings/archive", "/settings/nope", "/nonsense/path"])(
    "%s is a page that is not here, at the address as typed",
    async (path) => {
      const shell = shellAt(path);
      const router = createRouter({
        routeTree,
        history: frameHistory(shell.session),
      });

      expect(await loadedSoon(router)).toBe("loaded");
      expect(router.state.location.pathname).toBe(path);
      // The router draws the not-found page where a match is marked so.
      expect(
        router.state.matches.some((match) => match._notFound === true),
      ).toBe(true);
      expect(shell.told).toEqual([]);
    },
  );
});
