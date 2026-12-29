import { MachineAccessSettings } from "@/components/machines/MachineAccessSettings";
import { useIsMember } from "@/lib/membership";
import { MachinesSettingsSection } from "./MachinesSettingsSection";

export { BrowserSettingsSection } from "./BrowserSettingsSection";
export { KeyboardSettingsSection } from "./KeyboardSettingsSection";
export { MachineEnvironmentSettings } from "./MachineEnvironmentSettings";
export { MarketplacesSettingsSection } from "./MarketplacesSettingsSection";
export { ProjectsSettingsSection } from "./ProjectsSettingsSection";
export { UpdatesSettingsSection } from "./UpdatesSettingsSection";
export { AppearanceSettings } from "./sections/appearance";
export { FilesSettings, KeepLocalOpenTargetsLoaded } from "./sections/files";
export { GeneralSettings } from "./sections/general";
export { InstalledPluginsSettings } from "./sections/installed-plugins";

export function MachinesSettings() {
  const isMember = useIsMember();
  return (
    <MachinesSettingsSection>
      {isMember ? null : <MachineAccessSettings />}
    </MachinesSettingsSection>
  );
}
