import { AGENTS_APP_NAME } from "./agents";
import type { DesktopAppBranding } from "@bb-box/agents-shared/types";
import { formatAppDisplayName } from "./branding.logic";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
// agents: the product's name.
export const APP_BASE_NAME =
  injectedDesktopAppBranding?.baseName ?? AGENTS_APP_NAME;
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ??
  (import.meta.env.DEV ? "Dev" : "Beta");
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({
    baseName: APP_BASE_NAME,
    stageLabel: APP_STAGE_LABEL,
  });
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
