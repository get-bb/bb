import { Navigate, System } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/ui";
import { SettingsView } from "./contract";
import { communitySection, experimentsSection } from "./sections";

const Community = lazy(() => import("./sections/community"));
const Experiments = lazy(() => import("./sections/experiments"));
const ExperimentsVisibility = lazy(() =>
  import("./sections/experiments").then((module) => ({
    default: module.ExperimentsVisibility,
  })),
);

export default definePlugin({
  inject: [Navigate, System],
  provides: [SettingsView],
  apply(ctx) {
    const { section, searchVisibility } = ctx.provide(SettingsView, {});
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
  },
});
