import { useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import { hasKeyedChoices, usePluginChoices } from "../PluginChoiceSettings";
import {
  useReportVisibility,
  type SettingsSectionSearch,
  type SettingsVisibilityProps,
} from "../settings-section-search";

function FilesVisibility({ onHiddenChange }: SettingsVisibilityProps) {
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

export const filesSearch: SettingsSectionSearch = {
  keywords: ["editor", "open with"],
  settings: [
    {
      title: "Default apps",
      keywords: [
        "editor",
        "directory default",
        "file default",
        "open with",
        "file preferences",
      ],
    },
    {
      title: "File openers",
      keywords: ["extensions", "file types", "viewer", "plugins"],
    },
  ],
  visibility: FilesVisibility,
};
