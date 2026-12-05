import {
  ClientSettingsSchema,
  type ClientSettings,
} from "@bb-box/agents-shared/types";

import {
  getLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import { withoutLegacyEnvironmentKeys } from "./legacyEnvironmentKeys";

export const CLIENT_SETTINGS_STORAGE_KEY = "agents:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  const settings = getLocalStorageItem(
    CLIENT_SETTINGS_STORAGE_KEY,
    ClientSettingsSchema,
  );
  if (settings?.sidebarProjectGroupingOverrides === undefined) return settings;
  return {
    ...settings,
    sidebarProjectGroupingOverrides: withoutLegacyEnvironmentKeys(
      settings.sidebarProjectGroupingOverrides,
    ),
  };
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(
    CLIENT_SETTINGS_STORAGE_KEY,
    settings,
    ClientSettingsSchema,
  );
}
