import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  useReportVisibility,
  type SettingsSectionSearch,
  type SettingsVisibilityProps,
} from "../settings-section-search";

function UpdatesVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  useReportVisibility(
    {
      Plugins: useSystemConfig().data?.experiments.pluginUpdates ?? false,
    },
    onHiddenChange,
  );
  return null;
}

export const updatesSearch: SettingsSectionSearch = {
  keywords: ["upgrade", "version", "release notes", "changelog"],
  settings: [
    { title: "Provider CLIs", keywords: ["agents", "upgrade"] },
    {
      title: "Plugins",
      keywords: ["plugin updates", "outdated", "upgrade"],
    },
  ],
  visibility: UpdatesVisibility,
};
