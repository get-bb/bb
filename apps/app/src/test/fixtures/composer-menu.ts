import { Composer } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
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

export function registerComposerMenuPlugins() {
  setPluginSlotRegistrations(
    "bb-guide",
    makePluginRegistrationSet(collectFixturePlugin("bb-guide", guideApp)),
  );
  setPluginSlotRegistrations(
    "automations",
    makePluginRegistrationSet(collectFixturePlugin("automations", automations)),
  );
}
