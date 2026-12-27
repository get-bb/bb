import { useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import { hasKeyedChoices, usePluginChoices } from "../PluginChoiceSettings";
import type { SettingsVisibilityProps } from "@/lib/settings-slots";
import { useReportVisibility } from "../useReportVisibility";

export function FilesVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  const { accessState } = useLocalHostDaemonAccess();
  const choices = usePluginChoices();
  useReportVisibility(
    {
      "Default apps": accessState !== "unavailable",
      "File openers":
        hasKeyedChoices(choices.fileOpeners) ||
        hasKeyedChoices(choices.fileOpenerFilenames),
    },
    onHiddenChange,
  );
  return null;
}
