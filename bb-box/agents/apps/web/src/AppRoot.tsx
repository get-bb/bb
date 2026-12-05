import { Theme } from "@astryxdesign/core/theme";
import { bbTheme } from "@bb-box/ui/theme";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { bootCurtainHeld, liftBootCurtain } from "./bootCurtain";
import type { ThreadId } from "@bb-box/agents-shared/types";
import { scopeThreadRef } from "~/model/environment";
import { useQuietThreadShell } from "./state/entities";
import { useEnvironmentShellStatus } from "./state/shell";
import { useThreadChat } from "./state/threadViews";

import { subscribeComposerDraftModelReconciliation } from "./composerDraftStore";
import { environmentThreadShells } from "./state/threads";
import { shellStatusAtom } from "./state/shell";

import { appAtomRegistry, AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";
import { useRenderedAppearance } from "./hooks/useTheme";

/** The longest the picture waits for the page's entrances to end once what it waits for is in. */
const SETTLE_MS = 400;

/** The thread an address opens (`/$threadId`), if it opens one. */
const threadOf = (pathname: string): string | null => {
  const place = pathname.replace(/^\/+|\/+$/g, "");
  return place === "" ||
    place.includes("/") ||
    place === "new" ||
    place === "settings"
    ? null
    : place;
};

/**
 * agents: lifts index.html's picture of the page loading (bootCurtain.ts) once the app under it
 * has what it was a picture of: the threads list, live, and on a thread's address its messages.
 * Lifted after the frame that draws them has been painted, so the picture gives way to the
 * page in one step.
 */
function BootCurtain({ router }: { readonly router: AppRouter }) {
  const [pathname, setPathname] = useState(router.state.location.pathname);
  useEffect(
    () =>
      router.subscribe("onResolved", () =>
        setPathname(router.state.location.pathname),
      ),
    [router],
  );
  const [lifted, setLifted] = useState(() => !bootCurtainHeld());
  const live = useEnvironmentShellStatus() === "live";
  const thread = threadOf(pathname);
  // Only a thread the list has is waited for (and so followed): one it does not have is a
  // teammate's or gone, and the route decides what to draw for it.
  const listed =
    useQuietThreadShell(
      thread === null ? null : scopeThreadRef(thread as ThreadId),
    ) !== null;
  const chat = useThreadChat(!lifted && listed ? thread : null);
  // "/" draws nothing: it opens a new thread's draft in its place (_chat.index.tsx).
  const ready =
    live && pathname !== "/" && (!listed || chat.state !== undefined);
  useEffect(() => {
    if (!ready || lifted) return;
    let gone = false;
    // The frame React's commit is painted in, then the rows' entrances and the like (finite
    // animations, a few hundred milliseconds at most), then the picture goes: the page is
    // shown as it is, not as it settles.
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    void (async () => {
      await frame();
      const settling = document
        .getAnimations()
        .filter(
          (animation) =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
            animation.playState === "running",
        )
        .map((animation) => animation.finished.catch(() => undefined));
      await Promise.race([
        Promise.all(settling),
        new Promise((done) => setTimeout(done, SETTLE_MS)),
      ]);
      await frame();
      if (gone) return;
      liftBootCurtain();
      setLifted(true);
    })();
    return () => {
      gone = true;
    };
  }, [ready, lifted]);
  return null;
}

/** The app: the router, inside Astryx's theme and the one atom registry. */
export function AppRoot({ router }: { readonly router: AppRouter }) {
  useEffect(
    () =>
      subscribeComposerDraftModelReconciliation({
        registry: appAtomRegistry,
        threadShellAtom: environmentThreadShells.threadShellAtom,
        threadRefsAtom: environmentThreadShells.threadRefsAtom,
        shellStatusAtom,
      }),
    [],
  );
  // Astryx with bb box's theme (BB's look, @bb-box/ui), as the shell and every app's page have
  // it: its tokens and components, in the light or dark the app resolved (custom themes
  // recolour the tokens in index.css).
  const appearance = useRenderedAppearance();
  return (
    <Theme theme={bbTheme} mode={appearance}>
      <AppAtomRegistryProvider>
        <RouterProvider router={router} />
        <BootCurtain router={router} />
      </AppAtomRegistryProvider>
    </Theme>
  );
}
