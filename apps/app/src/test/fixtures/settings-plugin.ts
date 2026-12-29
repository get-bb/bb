import type { AppPlugin } from "@get-bb/plugin/app";
import type { PluginAppDefinition } from "@get-bb/plugin-sdk";
import { createAppResources } from "@/lib/app-resources";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import { setPluginSlotRegistrations } from "@/lib/plugin-slots";
import { SETTINGS_PLUGIN_ID } from "@/lib/settings-slots";
import { collectFixturePlugin } from "./plugin-context";
import { makePluginRegistrationSet } from "./plugins";

export async function registerSettingsPlugin(): Promise<void> {
  installPluginRuntime();
  const { default: app } = await import("../../../../../plugins/settings/app");
  setPluginSlotRegistrations(
    SETTINGS_PLUGIN_ID,
    makePluginRegistrationSet(
      collectFixturePlugin(
        SETTINGS_PLUGIN_ID,
        app as AppPlugin & PluginAppDefinition,
        undefined,
        undefined,
        createAppResources,
      ),
    ),
  );
}
