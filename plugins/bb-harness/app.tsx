import { Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/experimental-ui";
import { SignInsService } from "./src/sign-ins/contract.js";

const ModelSignIns = lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.ModelSignIns,
  })),
);

export default definePlugin({
  inject: [Shell, SignInsService],
  apply(ctx) {
    ctx.shell.settingsSection.add({
      id: "sign-ins",
      title: "Model sign-ins",
      description:
        "The models this agent can use. One set for the whole bb server: every thread of bb harness uses them, whoever starts it.",
      component: ModelSignIns,
    });
  },
});
