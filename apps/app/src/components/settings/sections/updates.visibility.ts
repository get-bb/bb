import { useSystemConfig } from "@/hooks/queries/system-queries";
import type { SettingsVisibilityProps } from "@/lib/settings-slots";
import { useReportVisibility } from "../useReportVisibility";

export function UpdatesVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  useReportVisibility(
    {
      Plugins: useSystemConfig().data?.experiments.pluginUpdates ?? false,
    },
    onHiddenChange,
  );
  return null;
}
