import { useMemo, useState } from "react";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  useCliCommandStatus,
  useServerServiceStatus,
} from "@/hooks/queries/system-settings-queries";
import { useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import { useIsDesktopLocalServerActive } from "@/hooks/useServerChoices";
import { isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { localhostLinkRewriteDescription } from "@/lib/localhost-link-rewrite-description";
import { hasKeyedChoices, usePluginChoices } from "./PluginChoiceSettings";
import type { SettingsSearchCondition } from "./settings-search";

export function useSettingsSearchConditions(): ReadonlySet<SettingsSearchCondition> {
  const pluginChoices = usePluginChoices();
  const choiceLabels = new Set(
    pluginChoices.slots.map((choice) => choice.label),
  );
  const { accessState } = useLocalHostDaemonAccess();
  const cliCommandSupported = useCliCommandStatus().data?.supported ?? false;
  const serverServiceStatus = useServerServiceStatus().data;
  const serverServiceAvailable =
    serverServiceStatus !== undefined &&
    (serverServiceStatus.unsupportedReason === null ||
      serverServiceStatus.serviceFile !== null);
  const systemConfig = useSystemConfig().data;
  const performanceDiagnosticsAvailable =
    systemConfig?.performanceDiagnosticsAvailable ?? false;
  const pluginUpdatesEnabled = systemConfig?.experiments.pluginUpdates ?? false;
  const [desktopBrowserAvailable] = useState(isDesktopBrowserAvailable);
  const desktopQuitConfirmationAvailable = useIsDesktopLocalServerActive();
  const [rewritesLocalhostLinks] = useState(
    () =>
      localhostLinkRewriteDescription(
        typeof window === "undefined" ? undefined : window.location.hostname,
      ) !== null,
  );
  const hasFileOpeners =
    hasKeyedChoices(pluginChoices.fileOpeners) ||
    hasKeyedChoices(pluginChoices.fileOpenerFilenames);
  const hasMarkdownRendererChoices =
    hasKeyedChoices(pluginChoices.codeFences) ||
    hasKeyedChoices(pluginChoices.directives);
  const hasComposers = choiceLabels.has("Composer");
  const hasDiffRenderers = choiceLabels.has("Diffs");
  const hasSourceCodeRenderers = choiceLabels.has("Source code");
  const hasThreadLists = choiceLabels.has("Sidebar thread list");
  const hasSidebarNavigations = choiceLabels.has("Navigation");
  const hasThreadHeaderTitles = choiceLabels.has("Thread header title");
  const hasThreadRailOutlines = choiceLabels.has("Thread outline");
  const hasFilePreferences = accessState !== "unavailable";

  return useMemo(() => {
    const conditions: [SettingsSearchCondition, boolean][] = [
      ["markdownRendererChoices", hasMarkdownRendererChoices],
      ["cliCommand", cliCommandSupported],
      ["serverService", serverServiceAvailable],
      ["composers", hasComposers],
      ["desktopBrowser", desktopBrowserAvailable],
      ["desktopQuitConfirmation", desktopQuitConfirmationAvailable],
      ["diffRenderers", hasDiffRenderers],
      ["fileOpeners", hasFileOpeners],
      ["filePreferences", hasFilePreferences],
      ["localhostLinkRewrite", rewritesLocalhostLinks],
      ["performanceDiagnostics", performanceDiagnosticsAvailable],
      ["pluginUpdates", pluginUpdatesEnabled],
      ["sidebarNavigations", hasSidebarNavigations],
      ["sourceCodeRenderers", hasSourceCodeRenderers],
      ["threadHeaderTitles", hasThreadHeaderTitles],
      ["threadRailOutlines", hasThreadRailOutlines],
      ["threadLists", hasThreadLists],
    ];
    return new Set(
      conditions.flatMap(([condition, met]) => (met ? [condition] : [])),
    );
  }, [
    cliCommandSupported,
    serverServiceAvailable,
    hasMarkdownRendererChoices,
    hasFileOpeners,
    desktopBrowserAvailable,
    desktopQuitConfirmationAvailable,
    hasComposers,
    hasDiffRenderers,
    hasFilePreferences,
    hasSidebarNavigations,
    hasSourceCodeRenderers,
    hasThreadHeaderTitles,
    hasThreadRailOutlines,
    hasThreadLists,
    performanceDiagnosticsAvailable,
    pluginUpdatesEnabled,
    rewritesLocalhostLinks,
  ]);
}
