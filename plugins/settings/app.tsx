import {
  Access,
  AiServices,
  Composer,
  Hosts,
  Navigate,
  People,
  Projects,
  Providers,
  ServerMove,
  System,
  Theme,
  Threads,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { LocalSettings, Sharing } from "@get-bb/plugin/bb-only";
import { lazy } from "@get-bb/plugin/ui";
import { Settings, SettingsView } from "./contract";
import {
  aiServicesSection,
  appearanceSection,
  archivedSection,
  browserSection,
  communitySection,
  devicesSection,
  environmentVariablesSection,
  experimentsSection,
  filesSection,
  generalSection,
  keyboardSection,
  machinesSection,
  mobileSection,
  peopleSection,
  projectsSection,
  providersSection,
} from "./sections";

const General = lazy(() => import("./sections/general"));
const GeneralVisibility = lazy(() =>
  import("./sections/general-visibility").then((module) => ({
    default: module.GeneralVisibility,
  })),
);
const ProvidersSettings = lazy(() => import("./sections/providers"));
const AiServicesSettings = lazy(() => import("./sections/ai-services"));
const Appearance = lazy(() => import("./sections/appearance"));
const AppearanceVisibility = lazy(() =>
  import("./sections/appearance-visibility").then((module) => ({
    default: module.AppearanceVisibility,
  })),
);
const Keyboard = lazy(() => import("./sections/keyboard"));
const Browser = lazy(() => import("./sections/browser"));
const Files = lazy(() => import("./sections/files"));
const FilesVisibility = lazy(() =>
  import("./sections/files-visibility").then((module) => ({
    default: module.FilesVisibility,
  })),
);
const KeepOpenTargetsLoaded = lazy(() =>
  import("./sections/files-visibility").then((module) => ({
    default: module.KeepOpenTargetsLoaded,
  })),
);
const ProjectsSettings = lazy(() => import("./sections/projects"));
const ProjectSettings = lazy(() => import("./sections/project"));
const MachinesSettings = lazy(() => import("./sections/machines"));
const MachineSettings = lazy(() => import("./sections/machine"));
const MobileSettings = lazy(() => import("./sections/mobile"));
const DevicesSettings = lazy(() => import("./sections/devices"));
const PeopleSettings = lazy(() => import("./sections/people"));
const EnvironmentVariables = lazy(
  () => import("./sections/environment-variables"),
);
const ArchivedThreads = lazy(() => import("./sections/archived"));
const Community = lazy(() => import("./sections/community"));
const Experiments = lazy(() => import("./sections/experiments"));
const ExperimentsVisibility = lazy(() =>
  import("./sections/experiments").then((module) => ({
    default: module.ExperimentsVisibility,
  })),
);

export default definePlugin({
  inject: [
    Access,
    AiServices,
    Composer,
    Hosts,
    LocalSettings,
    Navigate,
    People,
    Projects,
    Providers,
    ServerMove,
    Settings,
    Sharing,
    System,
    Theme,
    Threads,
  ],
  provides: [SettingsView],
  apply(ctx) {
    const { section, detail, searchVisibility, background } = ctx.provide(
      SettingsView,
      {},
    );
    section.add({
      id: "general",
      order: 0,
      data: generalSection,
      component: General,
    });
    searchVisibility.add({ id: "general", component: GeneralVisibility });
    section.add({
      id: "providers",
      order: 10,
      data: providersSection,
      component: ProvidersSettings,
    });
    section.add({
      id: "ai-services",
      order: 20,
      data: aiServicesSection,
      component: AiServicesSettings,
    });
    section.add({
      id: "appearance",
      order: 30,
      data: appearanceSection,
      component: Appearance,
    });
    searchVisibility.add({ id: "appearance", component: AppearanceVisibility });
    section.add({
      id: "keyboard",
      order: 40,
      data: keyboardSection,
      component: Keyboard,
    });
    section.add({
      id: "browser",
      order: 50,
      data: browserSection,
      component: Browser,
    });
    section.add({
      id: "files",
      order: 60,
      data: filesSection,
      component: Files,
    });
    searchVisibility.add({ id: "files", component: FilesVisibility });
    background.add({ id: "files", component: KeepOpenTargetsLoaded });
    section.add({
      id: "projects",
      order: 70,
      data: projectsSection,
      component: ProjectsSettings,
    });
    detail.add({ id: "projects", component: ProjectSettings });
    section.add({
      id: "machines",
      order: 80,
      data: machinesSection,
      component: MachinesSettings,
    });
    detail.add({ id: "machines", component: MachineSettings });
    section.add({
      id: "mobile",
      order: 90,
      data: mobileSection,
      component: MobileSettings,
    });
    section.add({
      id: "devices",
      order: 100,
      data: devicesSection,
      component: DevicesSettings,
    });
    section.add({
      id: "people",
      order: 110,
      data: peopleSection,
      component: PeopleSettings,
    });
    section.add({
      id: "environment-variables",
      order: 120,
      data: environmentVariablesSection,
      component: EnvironmentVariables,
    });
    section.add({
      id: "experiments",
      order: 160,
      data: experimentsSection,
      component: Experiments,
    });
    searchVisibility.add({
      id: "experiments",
      component: ExperimentsVisibility,
    });
    section.add({
      id: "community",
      order: 170,
      data: communitySection,
      component: Community,
    });
    section.add({
      id: "archived",
      order: 180,
      data: archivedSection,
      component: ArchivedThreads,
    });
  },
});
