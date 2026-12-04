import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const ModelSignIns = experimental_lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.ModelSignIns,
  })),
);

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "sign-ins",
    title: "Model sign-ins",
    description:
      "The models this agent can use. One set for the whole bb server: every thread of the server agent uses them, whoever starts it.",
    component: ModelSignIns,
  });
});
