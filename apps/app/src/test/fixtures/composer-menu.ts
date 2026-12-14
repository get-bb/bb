import { definePlugin } from "@get-bb/plugin-sdk/next";
import { composerCustomization } from "@get-bb/plugin-sdk/next/app";
import { composerCustomization as automationMenu } from "../../../../../plugins/automations/composer";
import guideApp from "../../../../../plugins/bb-guide/app";
import { collectPluginAppRegistrations } from "@/lib/plugin-app-definition";
import { setPluginSlotRegistrations } from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "./plugins";

const automations = definePlugin({
  runtime: "app",
  inject: ["slots"],
  apply({ slots }) {
    slots.register(composerCustomization, automationMenu);
  },
});

export function registerComposerMenuPlugins() {
  setPluginSlotRegistrations(
    "bb-guide",
    makePluginRegistrationSet(collectPluginAppRegistrations(guideApp)),
  );
  setPluginSlotRegistrations(
    "automations",
    makePluginRegistrationSet(collectPluginAppRegistrations(automations)),
  );
}
