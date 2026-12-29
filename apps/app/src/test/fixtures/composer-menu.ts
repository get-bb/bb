import { Composer } from "@get-bb/plugin";
import { definePlugin, type AppPlugin } from "@get-bb/plugin/app";
import type { PluginAppDefinition } from "@get-bb/plugin-sdk";
import { composerCustomization as automationMenu } from "../../../../../plugins/automations/composer";
import guideApp from "../../../../../plugins/bb-guide/app";
import { setPluginSlotRegistrations } from "@/lib/plugin-slots";
import { collectFixturePlugin } from "./plugin-context";
import { makePluginRegistrationSet } from "./plugins";

const automations = definePlugin({
  inject: [Composer],
  apply(ctx) {
    ctx.composer.customization.add(automationMenu);
  },
});

const asDefinition = (plugin: AppPlugin) =>
  plugin as AppPlugin & PluginAppDefinition;

export function registerComposerMenuPlugins() {
  setPluginSlotRegistrations(
    "bb-guide",
    makePluginRegistrationSet(
      collectFixturePlugin("bb-guide", asDefinition(guideApp)),
    ),
  );
  setPluginSlotRegistrations(
    "automations",
    makePluginRegistrationSet(
      collectFixturePlugin("automations", asDefinition(automations)),
    ),
  );
}
