import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { PluginActionContextProvider } from "./lib/plugin-action-context-provider";
import { App } from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { ApplicationUrlDialog } from "./components/ApplicationUrlDialog";
import { AppToaster } from "./components/AppToaster";
import { RouteNavigationProvider } from "./components/ui/app-route-anchor";
import { registerProviderCliInstallQueryClient } from "./components/provider-cli/provider-cli-install-store";
import { initializePreferredTheme } from "./hooks/useTheme";
import { initializeFavicon } from "./lib/favicon-color-preference";
import { installForeignDomMutationGuard } from "./lib/foreign-dom-mutation-guard";
import { installAppQueryClientBrowserEvents } from "./lib/query-client";
import { appQueryClient } from "./lib/app-query-client";
import { seedPluginListFromAppShell } from "./lib/app-shell-plugin-list";
import {
  getAccessState,
  PAIR_ROUTE_PATH,
  readAccessStateFromAppShell,
  showPairingScreen,
  watchSessionOnSocketLoss,
} from "./lib/access-state";
import { sdk } from "./lib/sdk";
import { startInitialThreadReads } from "./lib/initial-thread-reads";
import { wsManager } from "./lib/ws";
import { pairingCodeFromHash } from "./components/access/pairing-code";
import { AccessGate } from "./components/access/AccessGate";
import { applyAppFrameGeometry, getBbDesktopInfo } from "./lib/bb-desktop";
import { applyCachedAppThemeCss } from "./lib/themes";
import { installStaleChunkRecovery } from "./lib/stale-chunk-recovery";
import { moveStylesheetPropertiesToRegistry } from "./lib/stylesheet-property-registry";
import { installTouchSelectionPassthrough } from "./lib/touch-selection-passthrough";
import "./app.css";
import { setGestureCommitFeedback } from "@bb/shared-ui/lib/gesture-commit-feedback";
import { playGestureCommitHaptic } from "./components/ui/gesture-dom";

installStaleChunkRecovery();
installForeignDomMutationGuard();
installTouchSelectionPassthrough(document);

Error.stackTraceLimit = 50;

installAppQueryClientBrowserEvents(appQueryClient);
registerProviderCliInstallQueryClient(appQueryClient);
const shellAccess = readAccessStateFromAppShell(document);
if (window.location.pathname === PAIR_ROUTE_PATH) {
  if (
    shellAccess === "unknown" &&
    pairingCodeFromHash(window.location.hash) !== null
  ) {
    showPairingScreen();
  } else if (shellAccess !== "signed-out") {
    window.history.replaceState(window.history.state, "", "/");
  }
}
startInitialThreadReads(appQueryClient, {
  pathname: window.location.pathname,
  signedIn: getAccessState().signedIn,
});
watchSessionOnSocketLoss({
  onSocketLost: (listener) => wsManager.onSocketLost(listener),
  readSession: () => sdk.experimental_access.session(),
});
seedPluginListFromAppShell(appQueryClient, document, performance.timeOrigin);

initializePreferredTheme();
applyCachedAppThemeCss();
initializeFavicon();
applyAppFrameGeometry(document.documentElement, getBbDesktopInfo());
if (typeof CSS.registerProperty === "function") {
  moveStylesheetPropertiesToRegistry(document.styleSheets, CSS);
}

setGestureCommitFeedback(document, playGestureCommitHaptic);

createRoot(document.getElementById("root")!, {
  onUncaughtError: (error, errorInfo) => {
    console.error(
      "[bb] uncaught render error — the app root was torn down",
      error,
      errorInfo.componentStack,
    );
  },
}).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={appQueryClient}>
        <AccessGate>
          <BrowserRouter>
            <RouteNavigationProvider>
              <PluginActionContextProvider>
                <App />
              </PluginActionContextProvider>
            </RouteNavigationProvider>
            <AppToaster />
            <ApplicationUrlDialog />
          </BrowserRouter>
        </AccessGate>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
