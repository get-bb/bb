import { MachineAccessSettings } from "@/components/machines/MachineAccessSettings";
import { PluginPageSettingsSections } from "@/components/plugin/PluginSettingsSections";
import { useIsMember } from "@/lib/membership";
import { MachinesSettingsSection } from "./MachinesSettingsSection";

export { AiServicesSettingsSection } from "./AiServicesSettingsSection";
export { ArchivedThreadsSettingsSection } from "./ArchivedThreadsSettingsSection";
export { BrowserSettingsSection } from "./BrowserSettingsSection";
export { DevicesSettingsSection } from "./DevicesSettingsSection";
export { KeyboardSettingsSection } from "./KeyboardSettingsSection";
export { MachineEnvironmentSettings } from "./MachineEnvironmentSettings";
export { MarketplacesSettingsSection } from "./MarketplacesSettingsSection";
export { MobileAppSection } from "./MobileAppSection";
export { ProjectsSettingsSection } from "./ProjectsSettingsSection";
export { UpdatesSettingsSection } from "./UpdatesSettingsSection";
export { AppearanceSettings } from "./sections/appearance";
export { CommunitySettings } from "./sections/community";
export { ExperimentsSettings } from "./sections/experiments";
export { FilesSettings, KeepLocalOpenTargetsLoaded } from "./sections/files";
export { GeneralSettings } from "./sections/general";
export { InstalledPluginsSettings } from "./sections/installed-plugins";
export { ProvidersSettings } from "./sections/providers";

export function PeopleSettings() {
  return <PluginPageSettingsSections page="people" />;
}

export function MachinesSettings() {
  const isMember = useIsMember();
  return (
    <MachinesSettingsSection>
      {isMember ? null : <MachineAccessSettings />}
    </MachinesSettingsSection>
  );
}
