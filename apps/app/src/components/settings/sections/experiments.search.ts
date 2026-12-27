import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  useReportVisibility,
  type SettingsSectionSearch,
  type SettingsVisibilityProps,
} from "../settings-section-search";

function ExperimentsVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  useReportVisibility(
    {
      "Server performance diagnostics":
        useSystemConfig().data?.performanceDiagnosticsAvailable ?? false,
    },
    onHiddenChange,
  );
  return null;
}

export const experimentsSearch: SettingsSectionSearch = {
  keywords: ["beta", "preview", "labs", "feature flags"],
  settings: [
    { title: "Early adopter", keywords: ["beta", "opt in", "preview"] },
    {
      title: "Sidebar pagination",
      keywords: ["custom", "thread list", "desktop", "mobile", "load more"],
    },
    {
      title: "Server performance diagnostics",
      keywords: ["cpu profile", "logs"],
    },
    {
      title: "Server move",
      keywords: ["migrate", "export", "import", "machine"],
    },
  ],
  visibility: ExperimentsVisibility,
};
