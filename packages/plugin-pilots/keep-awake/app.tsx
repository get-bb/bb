import { definePlugin } from "@get-bb/plugin/app";
import { appServices } from "./api.js";
import { createSettingsModel } from "../../../plugins/keep-awake/model.js";
import { KeepAwakeSettings } from "../../../plugins/keep-awake/settings.js";

export default definePlugin({
  ...appServices,
  apply(ctx) {
    const service = ctx.keepAwakeConfiguration;
    const model = createSettingsModel(service.getConfiguration(), service);
    ctx.settingsView.section.add({
      id: "configuration",
      component: () => <KeepAwakeSettings model={model} />,
    });
  },
});
