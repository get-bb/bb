import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  appCommandIdSchema,
  isAppKeybindingAvailableForClient,
  matchesAppShortcut,
  keyboardPlatform,
  type AppCommandId,
  type AppKeybindings,
  type AppShortcutInput,
  type KeyboardCommandId,
} from "@bb/domain";
import {
  resolveBbDesktopBrowserShortcut,
  type BbDesktopBrowserShortcuts,
} from "@bb/desktop-contract";

interface ResolveDesktopBrowserAppCommandArgs {
  input: AppShortcutInput;
  platform: string;
  keybindings: AppKeybindings;
  windowShortcuts?: BbDesktopBrowserShortcuts;
  splitNavigationEnabled?: boolean;
  splitNavigationCommands?: readonly AppCommandId[];
}

export function resolveDesktopBrowserAppCommand({
  input,
  platform,
  keybindings,
  windowShortcuts = [],
  splitNavigationEnabled = false,
  splitNavigationCommands = [],
}: ResolveDesktopBrowserAppCommandArgs): KeyboardCommandId | null {
  const isMac = keyboardPlatform(platform) === "mac";
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (
      !binding ||
      !isAppKeybindingAvailableForClient(binding, {
        isDesktop: true,
        platform,
      }) ||
      (!binding.when.all.includes("browserFocus") &&
        binding.command !== "panel.previousTab" &&
        binding.command !== "panel.nextTab" &&
        binding.command !== "pane.focus.previous" &&
        binding.command !== "pane.focus.next" &&
        !PANE_DIRECTION_APP_COMMAND_IDS.some(
          (command) => command === binding.command,
        ))
    )
      continue;
    if (
      !splitNavigationEnabled &&
      (binding.command === "pane.focus.previous" ||
        binding.command === "pane.focus.next")
    ) {
      continue;
    }
    if (
      PANE_DIRECTION_APP_COMMAND_IDS.some(
        (command) => command === binding.command,
      ) &&
      (!splitNavigationEnabled ||
        !splitNavigationCommands.some((command) => command === binding.command))
    )
      continue;
    if (matchesAppShortcut(input, binding.shortcut, isMac)) {
      const command = appCommandIdSchema.safeParse(binding.command);
      if (command.success) return command.data;
    }
  }
  return resolveBbDesktopBrowserShortcut(input, platform, windowShortcuts);
}
