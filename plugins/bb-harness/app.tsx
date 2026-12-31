import { Ui, Shell, System } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/ui";
import { PROVIDER_ID } from "./src/declaration.js";
import { ModelIcon, modelIconLabel } from "./src/model-icon/icon.js";
import { SignInsService } from "./src/sign-ins/contract.js";

const ModelSignIns = lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.ModelSignIns,
  })),
);

export default definePlugin({
  inject: [Ui, Shell, SignInsService, System],
  apply(ctx) {
    ctx.shell.providerIcon.add({
      providerKind: "agent",
      providerId: PROVIDER_ID,
      icon: ModelIcon,
      modelLabel: modelIconLabel,
    });
    ctx.shell.settingsSection.add({
      id: "sign-ins",
      title: "Model sign-ins",
      description:
        "The models this agent can use. One set for the whole bb server: every thread of bb harness uses them, whoever starts it.",
      component: ModelSignIns,
    });
  },
});
