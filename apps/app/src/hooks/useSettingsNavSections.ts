import { useMemo } from "react";
import type { Experiments } from "@bb/domain";
import { useIsMember } from "@/lib/membership";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useHostDaemon, useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import type { LocalHostDaemonAccessState } from "@/lib/local-host-daemon-access";
import {
  usePluginSlotKind,
  type PluginFileOpenerSlot,
} from "@/lib/plugin-slots";
import {
  readSettingsSections,
  type SettingsNavSection,
} from "@/lib/settings-sections";

export function useSettingsSections(): readonly SettingsNavSection[] {
  const slots = usePluginSlotKind("appSlots");
  return useMemo(() => readSettingsSections(slots), [slots]);
}

export function filterSettingsNavSections({
  sections,
  hasDaemon,
  accessState,
  fileOpenerCount,
  experiments,
  isMember = false,
}: {
  sections: readonly SettingsNavSection[];
  hasDaemon: boolean;
  accessState: LocalHostDaemonAccessState;
  fileOpenerCount: number;
  experiments: Partial<Experiments> | undefined;
  isMember?: boolean;
}): readonly SettingsNavSection[] {
  return sections.filter((section) => {
    if (isMember && section.ownedByOwner === "all") return false;
    if (section.id === "files") {
      return hasDaemon || accessState !== "unavailable" || fileOpenerCount > 0;
    }
    return (
      section.experiments === undefined ||
      section.experiments.some((key) => experiments?.[key] === true)
    );
  });
}

export function useSettingsNavSections(
  fileOpeners: readonly PluginFileOpenerSlot[],
): readonly SettingsNavSection[] {
  const sections = useSettingsSections();
  const { hasDaemon } = useHostDaemon();
  const { accessState } = useLocalHostDaemonAccess();
  const experiments = useSystemConfig().data?.experiments;
  const isMember = useIsMember();

  return useMemo(
    () =>
      filterSettingsNavSections({
        sections,
        hasDaemon,
        accessState,
        fileOpenerCount: fileOpeners.length,
        experiments,
        isMember,
      }),
    [
      accessState,
      experiments,
      fileOpeners.length,
      hasDaemon,
      isMember,
      sections,
    ],
  );
}
