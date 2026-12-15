import { definePlugin } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { experimental_lazy } from "@get-bb/plugin-sdk/app";

const ModelSignIns = experimental_lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.ModelSignIns,
  })),
);

export default definePlugin({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(settingsSection, {
      id: "sign-ins",
      title: "Model sign-ins",
      description:
        "The models this agent can use. One set for the whole bb server: every thread of bb harness uses them, whoever starts it.",
      component: ModelSignIns,
    });
  },
});
