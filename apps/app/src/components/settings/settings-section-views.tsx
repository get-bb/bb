import type { ComponentType } from "react";
import type { ExperimentKey } from "@bb/domain";
import { AiServicesSettingsSection } from "./AiServicesSettingsSection";
import { ArchivedThreadsSettingsSection } from "./ArchivedThreadsSettingsSection";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { DevicesSettingsSection } from "./DevicesSettingsSection";
import { KeyboardSettingsSection } from "./KeyboardSettingsSection";
import { MachineAccessSettings } from "@/components/machines/MachineAccessSettings";
import { MachineEnvironmentSettings } from "./MachineEnvironmentSettings";
import { MachinesSettingsSection } from "./MachinesSettingsSection";
import { MarketplacesSettingsSection } from "./MarketplacesSettingsSection";
import { MobileAppSection } from "./MobileAppSection";
import { ProjectsSettingsSection } from "./ProjectsSettingsSection";
import { UpdatesSettingsSection } from "./UpdatesSettingsSection";
import { AppearanceSettings } from "./sections/appearance";
import { CommunitySettings } from "./sections/community";
import { ExperimentsSettings } from "./sections/experiments";
import { FilesSettings, KeepLocalOpenTargetsLoaded } from "./sections/files";
import { GeneralSettings } from "./sections/general";
import { InstalledPluginsSettings } from "./sections/installed-plugins";
import { ProvidersSettings } from "./sections/providers";
import type { SettingsSectionId } from "@/lib/settings-sections";

export interface SettingsSectionView {
  component: ComponentType;
  description?: string;
  experiment?: ExperimentKey;
  keepLoaded?: ComponentType;
  layout?: "page" | "own-header" | "full-width";
}

function MachinesSettings() {
  return (
    <MachinesSettingsSection>
      <MachineAccessSettings />
    </MachinesSettingsSection>
  );
}

export const SETTINGS_SECTION_VIEWS: Record<
  SettingsSectionId,
  SettingsSectionView
> = {
  general: { component: GeneralSettings },
  providers: { component: ProvidersSettings },
  "ai-services": {
    component: AiServicesSettingsSection,
    description:
      "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  },
  appearance: { component: AppearanceSettings },
  keyboard: { component: KeyboardSettingsSection },
  browser: { component: BrowserSettingsSection },
  files: { component: FilesSettings, keepLoaded: KeepLocalOpenTargetsLoaded },
  projects: { component: ProjectsSettingsSection, layout: "own-header" },
  machines: { component: MachinesSettings, layout: "own-header" },
  mobile: { component: MobileAppSection },
  devices: {
    component: DevicesSettingsSection,
    description: "Sign in other browsers, phones and computers to this bb.",
    experiment: "serverRoutes",
  },
  "environment-variables": { component: MachineEnvironmentSettings },
  updates: { component: UpdatesSettingsSection },
  plugins: { component: InstalledPluginsSettings, layout: "full-width" },
  marketplaces: { component: MarketplacesSettingsSection },
  experiments: { component: ExperimentsSettings },
  community: { component: CommunitySettings },
  archived: { component: ArchivedThreadsSettingsSection },
};
