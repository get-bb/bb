import { Theme } from "@astryxdesign/core/theme";
import { bbTheme } from "@bb-box/ui/theme";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";

import { subscribeComposerDraftModelReconciliation } from "./composerDraftStore";
import { environmentThreadShells } from "./state/threads";
import { shellStatusAtom } from "./state/shell";

import { appAtomRegistry, AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";
import { useRenderedAppearance } from "./hooks/useTheme";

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
      </AppAtomRegistryProvider>
    </Theme>
  );
}
