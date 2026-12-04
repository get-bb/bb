import { DO_CODE_APP_NAME } from "./doCode";
import type { DesktopAppBranding } from "@do-code/shared/types";
import { formatAppDisplayName } from "./branding.logic";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
// do-code: the product's name.
export const APP_BASE_NAME =
  injectedDesktopAppBranding?.baseName ?? DO_CODE_APP_NAME;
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
