import { defaultAppSettings } from "@bb/domain";
import { ProvidersSettingsSection } from "@/components/settings/ProvidersSettingsSection";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export function ProvidersSettings() {
  const systemConfigQuery = useSystemConfig();
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  return (
    <ProvidersSettingsSection
      disabled={systemConfigQuery.data === undefined}
      generalSettings={
        systemConfigQuery.data?.generalSettings ?? defaultAppSettings
      }
      onGeneralSettingsChange={(next) =>
        updateGeneralSettingsMutation.mutateAsync(next).catch(() => undefined)
      }
    />
  );
}
