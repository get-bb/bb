import {
  persistClientSettingsPatch,
  useMergedSettings,
  type UnifiedSettings,
} from "../../hooks/useSettings";
import { saveAppSettings, useAppSettings } from "../../state/appSettings";
import { toastManager } from "~/toasts";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  planScopedSettingsPatch,
  type ScopedSettingsPatch,
} from "./scopedSettings";

export function useScopedSettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  return useMergedSettings(useAppSettings(), selector);
}

export function useUpdateScopedSettings() {
  const { environment } = useSettingsScope();
  return (patch: ScopedSettingsPatch) => {
    const plan = planScopedSettingsPatch(environment, patch);
    if (plan.unavailableReason) {
      toastManager.add({
        type: "warning",
        title: "Setting not saved",
        description: plan.unavailableReason,
      });
      return;
    }
    if (plan.hasClientWrite) void persistClientSettingsPatch(plan.clientPatch);
    if (plan.appWrite !== null) void saveAppSettings(plan.appWrite);
  };
}
