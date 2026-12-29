import {
  pluginCommandId,
  type AppDefaultKeybindings,
  type KeyboardCommandId,
} from "@bb/domain";
import type { PluginSlotSnapshot } from "@/lib/plugin-slots";

export function pluginCommandDefaults(
  commands: PluginSlotSnapshot["commandPaletteActions"],
  builtinPluginIds: ReadonlySet<string>,
): {
  pluginDefaults: AppDefaultKeybindings;
  bundledCommands: ReadonlySet<KeyboardCommandId>;
} {
  return {
    pluginDefaults: commands.map((command) => ({
      command: pluginCommandId(command.pluginId, command.id),
      desktopOnly: false,
      shortcut: command.defaultShortcut,
      when:
        command.target === "composer"
          ? {
              all: ["mainSurface", "promptAvailable"],
              none: ["modalOpen", "terminalFocus", "browserFocus"],
            }
          : command.experimental_keyScope === "pluginPage"
            ? {
                all: ["mainSurface", "pluginPage"],
                none: ["modalOpen", "editableFocus"],
              }
            : { all: ["mainSurface"], none: ["modalOpen"] },
    })),
    bundledCommands: new Set(
      commands
        .filter((command) => builtinPluginIds.has(command.pluginId))
        .map((command) => pluginCommandId(command.pluginId, command.id)),
    ),
  };
}
