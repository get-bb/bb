import {
  AiServices,
  Navigate,
  Projects,
  Providers,
  System,
  Threads,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/ui";
import { Settings, SettingsView } from "./contract";
import {
  aiServicesSection,
  archivedSection,
  communitySection,
  experimentsSection,
  providersSection,
} from "./sections";

const ProvidersSettings = lazy(() => import("./sections/providers"));
const AiServicesSettings = lazy(() => import("./sections/ai-services"));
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
    AiServices,
    Navigate,
    Projects,
    Providers,
    Settings,
    System,
    Threads,
  ],
  provides: [SettingsView],
  apply(ctx) {
    const { section, searchVisibility } = ctx.provide(SettingsView, {});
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
