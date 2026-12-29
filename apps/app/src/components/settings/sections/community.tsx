import { defaultAppSettings } from "@bb/domain";
import { CommunitySettingsSection } from "@/components/settings/CommunitySettingsSection";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export function CommunitySettings() {
  const systemConfigQuery = useSystemConfig();
  const generalSettings =
    systemConfigQuery.data?.generalSettings ?? defaultAppSettings;
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  return (
    <CommunitySettingsSection
      setupGuideDisabled={systemConfigQuery.data === undefined}
      onReplaySetupGuide={() =>
        updateGeneralSettingsMutation.mutate({
          ...generalSettings,
          onboardingCompletedAt: null,
        })
      }
    />
  );
}
