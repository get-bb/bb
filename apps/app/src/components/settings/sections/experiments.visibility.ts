import { useSystemConfig } from "@/hooks/queries/system-queries";
import type { SettingsVisibilityProps } from "@/lib/settings-slots";
import { useReportVisibility } from "../useReportVisibility";

export function ExperimentsVisibility({
  onHiddenChange,
}: SettingsVisibilityProps) {
  useReportVisibility(
    {
      "Server performance diagnostics":
        useSystemConfig().data?.performanceDiagnosticsAvailable ?? false,
    },
    onHiddenChange,
  );
  return null;
}
