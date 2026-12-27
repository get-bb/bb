import { useMemo } from "react";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useHostDaemon, useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import type { LocalHostDaemonAccessState } from "@/lib/local-host-daemon-access";
import type { PluginFileOpenerSlot } from "@/lib/plugin-slots";
import {
  SETTINGS_NAV_SECTIONS,
  type SettingsNavSection,
} from "@/lib/settings-sections";

export function filterSettingsNavSections({
  hasDaemon,
  accessState,
  fileOpenerCount,
  serverRoutes,
}: {
  hasDaemon: boolean;
  accessState: LocalHostDaemonAccessState;
  fileOpenerCount: number;
  serverRoutes: boolean;
}): readonly SettingsNavSection[] {
  return SETTINGS_NAV_SECTIONS.filter((section) => {
    switch (section.id) {
      case "files":
        return (
          hasDaemon || accessState !== "unavailable" || fileOpenerCount > 0
        );
      case "devices":
        return serverRoutes;
      default:
        return true;
    }
  });
}

export function useSettingsNavSections(
  fileOpeners: readonly PluginFileOpenerSlot[],
): readonly SettingsNavSection[] {
  const { hasDaemon } = useHostDaemon();
  const { accessState } = useLocalHostDaemonAccess();
  const serverRoutes =
    useSystemConfig().data?.experiments.serverRoutes ?? false;

  return useMemo(
    () =>
      filterSettingsNavSections({
        hasDaemon,
        accessState,
        fileOpenerCount: fileOpeners.length,
        serverRoutes,
      }),
    [accessState, serverRoutes, fileOpeners.length, hasDaemon],
  );
}
