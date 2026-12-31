import { useState } from "react";
import { useCliCommandStatus } from "@/hooks/queries/system-settings-queries";
import { useIsDesktopLocalServerActive } from "@/hooks/useServerChoices";
import { isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { localhostLinkRewriteDescription } from "@/lib/localhost-link-rewrite-description";
import type { SettingsVisibilityProps } from "@/lib/settings-slots";
import { useReportVisibility } from "../useReportVisibility";

export function GeneralVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  const asksBeforeQuitting = useIsDesktopLocalServerActive();
  const cliCommandSupported = useCliCommandStatus().data?.supported ?? false;
  const [desktopBrowserAvailable] = useState(isDesktopBrowserAvailable);
  const [rewritesLocalhostLinks] = useState(
    () =>
      localhostLinkRewriteDescription(
        typeof window === "undefined" ? undefined : window.location.hostname,
      ) !== null,
  );
  useReportVisibility(
    {
      "Ask before quitting": asksBeforeQuitting,
      "Open links in the in-app browser": desktopBrowserAvailable,
      "Rewrite localhost links": rewritesLocalhostLinks,
      "bb CLI": cliCommandSupported,
    },
    onHiddenChange,
  );
  return null;
}
