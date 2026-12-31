import {
  getSettingsSectionPath,
  getSettingsTargetPath,
  type SettingsNavSection,
} from "@/lib/settings-sections";
import type { PluginSettingsEntry } from "@/lib/plugin-settings-entries";
import type { PaletteAction } from "./palette-action";

interface BuildSettingsPaletteActionsArgs {
  navigate: (path: string) => void;
  pluginEntries: readonly PluginSettingsEntry[];
  sections: readonly SettingsNavSection[];
}

export function buildSettingsPaletteActions(
  args: BuildSettingsPaletteActionsArgs,
): PaletteAction[] {
  return [
    ...args.sections.map((section) => ({
      id: `settings:${section.id}`,
      bucket: "Settings" as const,
      group: "Settings",
      title: `${section.label} settings`,
      shortcut: null,
      run: () => args.navigate(getSettingsSectionPath(section.id)),
    })),
    ...args.pluginEntries.map((plugin) => ({
      id: `settings:plugin:${plugin.id}`,
      bucket: "Settings" as const,
      group: "Plugin settings",
      title: `${plugin.label} settings`,
      shortcut: null,
      run: () => args.navigate(getSettingsTargetPath({ pluginId: plugin.id })),
    })),
  ];
}
