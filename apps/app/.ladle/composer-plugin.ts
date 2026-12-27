import {
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { collectFixturePlugin } from "@/test/fixtures/plugin-context";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { loadPluginAppDefinition } from "./plugin-app-module";

const COMPOSER_PLUGIN_ID = "bb--composer";

const { appContext, composers } = collectFixturePlugin(
  COMPOSER_PLUGIN_ID,
  await loadPluginAppDefinition(
    import.meta.glob<unknown>("../../../plugins/composer/app.tsx"),
  ),
);

export function registerStoryComposerPlugin(): void {
  setBuiltinPluginIds([COMPOSER_PLUGIN_ID]);
  setPluginSlotRegistrations(
    COMPOSER_PLUGIN_ID,
    makePluginRegistrationSet({ appContext, composers }),
  );
}

registerStoryComposerPlugin();
