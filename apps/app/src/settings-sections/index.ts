import type { ComponentType } from "react";
import type { ExperimentalSettingsSection } from "@get-bb/plugin-sdk";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { SETTINGS_SLOTS, type SettingsSectionData } from "@/lib/settings-slots";
import { generalSection } from "./general";
import { providersSection } from "./providers";
import { aiServicesSection } from "./ai-services";
import { appearanceSection } from "./appearance";
import { keyboardSection } from "./keyboard";
import { browserSection } from "./browser";
import { filesSection } from "./files";
import { projectsSection } from "./projects";
import { machinesSection } from "./machines";
import { mobileSection } from "./mobile";
import { devicesSection } from "./devices";
import { peopleSection } from "./people";
import { environmentVariablesSection } from "./environment-variables";
import { updatesSection } from "./updates";
import { pluginsSection } from "./plugins";
import { marketplacesSection } from "./marketplaces";
import { archivedSection } from "./archived";
import { sectionView, sectionVisibility } from "./parts";

const sectionOrder: readonly ExperimentalSettingsSection[] = [
  "general",
  "providers",
  "ai-services",
  "appearance",
  "keyboard",
  "browser",
  "files",
  "projects",
  "machines",
  "mobile",
  "devices",
  "people",
  "environment-variables",
  "updates",
  "plugins",
  "marketplaces",
  "experiments",
  "community",
  "archived",
];

const sections = {
  general: { data: generalSection, component: sectionView("GeneralSettings") },
  providers: {
    data: providersSection,
    component: sectionView("ProvidersSettings"),
  },
  "ai-services": {
    data: aiServicesSection,
    component: sectionView("AiServicesSettingsSection"),
  },
  appearance: {
    data: appearanceSection,
    component: sectionView("AppearanceSettings"),
  },
  keyboard: {
    data: keyboardSection,
    component: sectionView("KeyboardSettingsSection"),
  },
  browser: {
    data: browserSection,
    component: sectionView("BrowserSettingsSection"),
  },
  files: { data: filesSection, component: sectionView("FilesSettings") },
  projects: {
    data: projectsSection,
    component: sectionView("ProjectsSettingsSection"),
  },
  machines: {
    data: machinesSection,
    component: sectionView("MachinesSettings"),
  },
  mobile: { data: mobileSection, component: sectionView("MobileAppSection") },
  devices: {
    data: devicesSection,
    component: sectionView("DevicesSettingsSection"),
  },
  people: { data: peopleSection, component: sectionView("PeopleSettings") },
  "environment-variables": {
    data: environmentVariablesSection,
    component: sectionView("MachineEnvironmentSettings"),
  },
  updates: {
    data: updatesSection,
    component: sectionView("UpdatesSettingsSection"),
  },
  plugins: {
    data: pluginsSection,
    component: sectionView("InstalledPluginsSettings"),
  },
  marketplaces: {
    data: marketplacesSection,
    component: sectionView("MarketplacesSettingsSection"),
  },
  archived: {
    data: archivedSection,
    component: sectionView("ArchivedThreadsSettingsSection"),
  },
} satisfies Partial<
  Record<
    ExperimentalSettingsSection,
    { data: SettingsSectionData; component: ComponentType<object> }
  >
>;
type CoreSettingsSection = keyof typeof sections;

const visibilities = {
  general: sectionVisibility("GeneralVisibility"),
  appearance: sectionVisibility("AppearanceVisibility"),
  files: sectionVisibility("FilesVisibility"),
  updates: sectionVisibility("UpdatesVisibility"),
};

function contribution(
  target: string,
  id: string,
  order: number,
  component: ComponentType<object>,
  data?: SettingsSectionData,
) {
  return {
    kind: "contribution" as const,
    target,
    id,
    order,
    component,
    ...(data !== undefined && { data }),
    pluginId: CORE_PLUGIN_ID,
    generation: 0,
  };
}

export const coreSettingsSlots = [
  ...sectionOrder.flatMap((id, index) => {
    if (!isCoreSettingsSection(id)) return [];
    const { data, component } = sections[id];
    return [
      contribution(SETTINGS_SLOTS.section, id, index * 10, component, data),
    ];
  }),
  ...Object.entries(visibilities).map(([id, component], index) =>
    contribution(
      SETTINGS_SLOTS.searchVisibility,
      id,
      index * 10,
      component as ComponentType<object>,
    ),
  ),
  contribution(
    SETTINGS_SLOTS.background,
    "files",
    0,
    sectionView("KeepLocalOpenTargetsLoaded"),
  ),
];

export function coreSettingsSectionLabel(id: CoreSettingsSection): string {
  return sections[id].data.label;
}

function isCoreSettingsSection(id: string): id is CoreSettingsSection {
  return Object.hasOwn(sections, id);
}

export function isSettingsSectionId(
  id: string,
): id is ExperimentalSettingsSection {
  return (sectionOrder as readonly string[]).includes(id);
}
