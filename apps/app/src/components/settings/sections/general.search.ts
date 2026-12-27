import { useState } from "react";
import { useCliCommandStatus } from "@/hooks/queries/system-settings-queries";
import { useIsDesktopLocalServerActive } from "@/hooks/useServerChoices";
import { isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { localhostLinkRewriteDescription } from "@/lib/localhost-link-rewrite-description";
import {
  useReportVisibility,
  type SettingsSectionSearch,
  type SettingsVisibilityProps,
} from "../settings-section-search";

function GeneralVisibility({ onHiddenChange }: SettingsVisibilityProps) {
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

export const generalSearch: SettingsSectionSearch = {
  keywords: ["preferences"],
  settings: [
    {
      title: "Navigate to threads on creation",
      keywords: ["new thread", "open", "background"],
    },
    {
      title: "Default thread followup behavior",
      keywords: ["enter", "steer", "queue", "follow-up"],
    },
    {
      title: "Ask before quitting",
      keywords: ["quit", "agents", "confirmation", "desktop"],
    },
    {
      title: "Thread archive confirmation",
      keywords: ["confirm", "child threads"],
    },
    {
      title: "Show messages from before a context clear",
      keywords: ["history", "clear context"],
    },
    {
      title: "App links",
      keywords: [
        "always allow",
        "native apps",
        "linear",
        "reflect",
        "slack",
        "application links",
        "deep links",
        "URL schemes",
        "approvals",
        "permissions",
      ],
    },
    {
      title: "Open links in the in-app browser",
      keywords: ["url", "web"],
    },
    {
      title: "Rewrite localhost links",
      keywords: ["url", "port", "remote"],
    },
    {
      title: "New branch prefix",
      keywords: ["git", "worktree", "branch name"],
    },
    {
      title: "bb CLI",
      keywords: ["command line", "terminal", "path", "install"],
    },
    { title: "bb CLI skills", keywords: ["agents", "install"] },
    {
      title: "Microphone",
      keywords: ["voice input", "audio", "dictation", "speech"],
    },
    {
      title: "Streamer mode",
      keywords: ["privacy", "screen share", "hide models"],
    },
    {
      title: "Share anonymous usage data",
      keywords: ["privacy", "telemetry", "analytics"],
    },
    {
      title: "Show diagnostic events",
      keywords: ["debug", "troubleshooting", "logs"],
    },
  ],
  visibility: GeneralVisibility,
};
