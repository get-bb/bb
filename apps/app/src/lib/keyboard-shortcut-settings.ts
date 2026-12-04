import { shortcutsConflict } from "./plugin-command-keybindings";
import {
  canAppKeybindingsFireTogether,
  getCachedKeyboardLayoutMap,
  isPageScopedAppKeybinding,
} from "./app-keybindings";
import {
  QUESTION_ACTION_APP_COMMAND_IDS,
  QUESTION_SELECT_APP_COMMAND_IDS,
  isAppKeybindingAvailableForClient,
  keyboardPlatform,
  keyboardPlatformSchema,
  findAppKeybindingOverride,
  isMacKeyboardPlatform,
  normalizeAppShortcutInputKey,
  type AppShortcutKeyOptions,
  type KeyboardCommandId,
  type AppDefaultKeybindings,
  type AppKeybindingOverrides,
  type AppShortcut,
  type AppShortcutInput,
} from "@bb/domain";

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "OS", "Shift"]);
const QUESTION_COMMANDS = new Set<KeyboardCommandId>([
  ...QUESTION_SELECT_APP_COMMAND_IDS,
  ...QUESTION_ACTION_APP_COMMAND_IDS,
]);

export function appShortcutFromInput(
  input: AppShortcutInput,
  platform: string,
  options?: AppShortcutKeyOptions,
): AppShortcut | null {
  if (
    MODIFIER_KEYS.has(input.key) ||
    input.key === "Dead" ||
    input.key === "Unidentified"
  ) {
    return null;
  }
  const useMetaForMod = isMacKeyboardPlatform(platform);
  const normalizedKey = normalizeAppShortcutInputKey(input, {
    isMac: options?.isMac ?? useMetaForMod,
    layoutMap: options?.layoutMap ?? getCachedKeyboardLayoutMap(),
  });
  if (normalizedKey.length === 0 || normalizedKey.length > 32) {
    return null;
  }
  const mod = useMetaForMod ? input.metaKey : input.ctrlKey;
  return {
    key:
      normalizedKey.length === 1 ? normalizedKey.toLowerCase() : normalizedKey,
    mod,
    meta: input.metaKey && !(mod && useMetaForMod),
    control: input.ctrlKey && !(mod && !useMetaForMod),
    alt: input.altKey,
    shift: input.shiftKey,
  };
}

export function areAppShortcutsEqual(
  left: AppShortcut,
  right: AppShortcut,
): boolean {
  return (
    left.key.toLowerCase() === right.key.toLowerCase() &&
    left.mod === right.mod &&
    left.meta === right.meta &&
    left.control === right.control &&
    left.alt === right.alt &&
    left.shift === right.shift
  );
}

export function allowsBareKeyShortcut(
  defaults: AppDefaultKeybindings,
  command: KeyboardCommandId,
): boolean {
  return (
    QUESTION_COMMANDS.has(command) ||
    defaults.some(
      (binding) =>
        binding.command === command && isPageScopedAppKeybinding(binding),
    )
  );
}

export function canAssignAppShortcut(
  shortcut: AppShortcut,
  allowsBareKey: boolean,
): boolean {
  return (
    shortcut.mod ||
    shortcut.meta ||
    shortcut.control ||
    shortcut.alt ||
    /^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(shortcut.key) ||
    allowsBareKey
  );
}

export function getCommandShortcut(
  defaults: AppDefaultKeybindings,
  overrides: AppKeybindingOverrides,
  command: KeyboardCommandId,
  isDesktop: boolean,
  platform: string,
): AppShortcut | null {
  let defaultShortcut: AppShortcut | null = null;
  let available = false;
  for (let index = defaults.length - 1; index >= 0; index -= 1) {
    const binding = defaults[index];
    if (
      binding?.command === command &&
      isAppKeybindingAvailableForClient(binding, { isDesktop, platform })
    ) {
      available = true;
      defaultShortcut = binding.shortcut;
      break;
    }
  }
  if (!available) return null;
  const override = findAppKeybindingOverride(
    overrides,
    command,
    keyboardPlatform(platform),
  );
  return override === undefined ? defaultShortcut : override.shortcut;
}

export function isAppCommandAvailableForClient(
  defaults: AppDefaultKeybindings,
  command: KeyboardCommandId,
  isDesktop: boolean,
  platform: string,
): boolean {
  return defaults.some(
    (binding) =>
      binding.command === command &&
      isAppKeybindingAvailableForClient(binding, { isDesktop, platform }),
  );
}

export function setCommandShortcutOverride(
  overrides: AppKeybindingOverrides,
  command: KeyboardCommandId,
  shortcut: AppShortcut | null,
  platform: string,
): AppKeybindingOverrides {
  const scope = keyboardPlatform(platform);
  return [
    ...overrides.filter(
      (override) => override.command !== command || override.platform !== scope,
    ),
    { command, shortcut, platform: scope },
  ];
}

export function resetCommandShortcutOverride(
  overrides: AppKeybindingOverrides,
  command: KeyboardCommandId,
  platform: string,
): AppKeybindingOverrides {
  const scope = keyboardPlatform(platform);
  const remaining = overrides.filter(
    (override) =>
      override.command !== command ||
      (override.platform !== undefined && override.platform !== scope),
  );
  const general = overrides.find(
    (override) =>
      override.command === command && override.platform === undefined,
  );
  if (general === undefined) return remaining;
  return [
    ...remaining,
    ...keyboardPlatformSchema.options
      .filter(
        (candidate) =>
          candidate !== scope &&
          !remaining.some(
            (override) =>
              override.command === command && override.platform === candidate,
          ),
      )
      .map((platform) => ({ ...general, platform })),
  ];
}

export function getShortcutConflicts(
  defaults: AppDefaultKeybindings,
  overrides: AppKeybindingOverrides,
  command: KeyboardCommandId,
  isDesktop: boolean,
  platform: string,
): KeyboardCommandId[] {
  const shortcut = getCommandShortcut(
    defaults,
    overrides,
    command,
    isDesktop,
    platform,
  );
  if (shortcut === null) return [];
  const commandBindings = defaults.filter(
    (binding) => binding.command === command,
  );
  return [...new Set(defaults.map((binding) => binding.command))].filter(
    (candidate) => {
      if (candidate === command) return false;
      const candidateShortcut = getCommandShortcut(
        defaults,
        overrides,
        candidate,
        isDesktop,
        platform,
      );
      return (
        candidateShortcut !== null &&
        shortcutsConflict(shortcut, candidateShortcut, platform) &&
        defaults.some(
          (candidateBinding) =>
            candidateBinding.command === candidate &&
            commandBindings.some((binding) =>
              canAppKeybindingsFireTogether(binding, candidateBinding),
            ),
        )
      );
    },
  );
}
