import { useMemo } from "react";
import {
  applyAppKeybindingOverrides,
  type AppDefaultKeybindings,
  type AppKeybindingOverrides,
} from "@bb/domain";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useBuiltinPluginIds, usePluginSlotKind } from "@/lib/plugin-slots";
import { browserPlatform } from "@/lib/app-keybindings";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { pluginCommandDefaults } from "@/lib/plugin-command-defaults";
import { resolvePluginCommandDefaults } from "@/lib/plugin-command-keybindings";

const EMPTY_DEFAULTS: AppDefaultKeybindings = [];
const EMPTY_OVERRIDES: AppKeybindingOverrides = [];

export function usePluginCommandBindings() {
  const { data } = useSystemConfig();
  const commandPaletteActions = usePluginSlotKind("commandPaletteActions");
  const builtinPluginIds = useBuiltinPluginIds();
  const builtInDefaults = data?.defaultKeybindings ?? EMPTY_DEFAULTS;
  const overrides = data?.keybindingOverrides ?? EMPTY_OVERRIDES;
  const isDesktop = getBbDesktopInfo() !== null;
  const platform = browserPlatform();
  return useMemo(() => {
    const { pluginDefaults, bundledCommands } = pluginCommandDefaults(
      commandPaletteActions,
      builtinPluginIds,
    );
    const resolved = resolvePluginCommandDefaults(
      [...builtInDefaults, ...pluginDefaults],
      overrides,
      isDesktop,
      platform,
      bundledCommands,
    );
    const pluginIds = new Set(pluginDefaults.map((binding) => binding.command));
    return {
      ...resolved,
      commands: commandPaletteActions,
      keybindings: [
        ...(data?.keybindings ?? []),
        ...applyAppKeybindingOverrides(
          resolved.defaults.filter((binding) => pluginIds.has(binding.command)),
          overrides,
        ),
      ],
    };
  }, [
    builtInDefaults,
    builtinPluginIds,
    commandPaletteActions,
    data?.keybindings,
    isDesktop,
    overrides,
    platform,
  ]);
}
