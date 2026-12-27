import type { SettingsSectionId } from "@/lib/settings-sections";
import { generalSearch } from "./sections/general.search";
import { providersSearch } from "./sections/providers.search";
import { aiServicesSearch } from "./sections/ai-services.search";
import { appearanceSearch } from "./sections/appearance.search";
import { keyboardSearch } from "./sections/keyboard.search";
import { browserSearch } from "./sections/browser.search";
import { filesSearch } from "./sections/files.search";
import { projectsSearch } from "./sections/projects.search";
import { machinesSearch } from "./sections/machines.search";
import { mobileSearch } from "./sections/mobile.search";
import { devicesSearch } from "./sections/devices.search";
import { environmentVariablesSearch } from "./sections/environment-variables.search";
import { updatesSearch } from "./sections/updates.search";
import { pluginsSearch } from "./sections/plugins.search";
import { marketplacesSearch } from "./sections/marketplaces.search";
import { experimentsSearch } from "./sections/experiments.search";
import { communitySearch } from "./sections/community.search";
import { archivedSearch } from "./sections/archived.search";
import type { SettingsSectionSearch } from "./settings-section-search";

export const SETTINGS_SECTION_SEARCHES: Record<
  SettingsSectionId,
  SettingsSectionSearch
> = {
  general: generalSearch,
  providers: providersSearch,
  "ai-services": aiServicesSearch,
  appearance: appearanceSearch,
  keyboard: keyboardSearch,
  browser: browserSearch,
  files: filesSearch,
  projects: projectsSearch,
  machines: machinesSearch,
  mobile: mobileSearch,
  devices: devicesSearch,
  "environment-variables": environmentVariablesSearch,
  updates: updatesSearch,
  plugins: pluginsSearch,
  marketplaces: marketplacesSearch,
  experiments: experimentsSearch,
  community: communitySearch,
  archived: archivedSearch,
};
