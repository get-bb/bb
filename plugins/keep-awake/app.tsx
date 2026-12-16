import { useService } from "@get-bb/plugin-sdk/next/react";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { definePlugin, defineService } from "@get-bb/plugin-sdk/next";
import { createSettingsModel, type Model } from "./model.js";
import { configurationOwner, keepAwake } from "./configuration.js";
import { KeepAwakeSettings } from "./settings.js";

const settingsModel = defineService<Model>(`${configurationOwner}:settings`);
function Section() {
  const model = useService(settingsModel);
  return model ? <KeepAwakeSettings model={model} /> : null;
}

export default definePlugin({
  runtime: "app",
  inject: ["slots", keepAwake],
  apply(ctx) {
    const service = ctx.configuration;
    const model = createSettingsModel(service.getConfiguration(), service);
    ctx.provide(settingsModel, model);
    ctx.slots.register(settingsSection, {
      id: "configuration",
      component: Section,
    });
  },
});
