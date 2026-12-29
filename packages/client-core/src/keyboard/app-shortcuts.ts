import {
  isMacKeyboardPlatform,
  type AppKeybinding,
  type AppShortcut,
} from "@bb/domain";

export interface AppShortcutPresentation {
  ariaKeyshortcuts: string;
  label: string;
}

function appKeybindingPage(
  binding: Pick<AppKeybinding, "command" | "when">,
): string | null {
  if (binding.when.all.includes("settingsPage")) return "settings";
  if (!binding.when.all.includes("pluginPage")) return null;
  return binding.command.slice(0, binding.command.indexOf("/") + 1);
}

export function isPageScopedAppKeybinding(
  binding: Pick<AppKeybinding, "command" | "when">,
): boolean {
  return appKeybindingPage(binding) !== null;
}

export function canAppKeybindingsFireTogether(
  left: Pick<AppKeybinding, "command" | "when">,
  right: Pick<AppKeybinding, "command" | "when">,
): boolean {
  const leftPage = appKeybindingPage(left);
  const rightPage = appKeybindingPage(right);
  return leftPage === null || rightPage === null || leftPage === rightPage;
}

const SHORTCUT_KEY_GLYPHS: Readonly<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

export function formatAppShortcut(
  shortcut: AppShortcut,
  platform: string,
): string {
  const useMetaForMod = isMacKeyboardPlatform(platform);
  const showMeta = shortcut.meta || (shortcut.mod && useMetaForMod);
  const showControl = shortcut.control || (shortcut.mod && !useMetaForMod);
  const key =
    shortcut.key.length === 1
      ? shortcut.key.toUpperCase()
      : (SHORTCUT_KEY_GLYPHS[shortcut.key] ?? shortcut.key);

  if (useMetaForMod) {
    const parts: string[] = [];
    if (showControl) parts.push("⌃");
    if (shortcut.alt) parts.push("⌥");
    if (shortcut.shift) parts.push("⇧");
    if (showMeta) parts.push("⌘");
    parts.push(key);
    return parts.join(" ");
  }

  const parts: string[] = [];
  if (showControl) parts.push("Ctrl");
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  if (showMeta) parts.push("Meta");
  parts.push(key);
  return parts.join(" + ");
}

export function formatAppShortcutAria(
  shortcut: AppShortcut,
  platform: string,
): string {
  const useMetaForMod = isMacKeyboardPlatform(platform);
  const parts: string[] = [];
  if (shortcut.control || (shortcut.mod && !useMetaForMod)) {
    parts.push("Control");
  }
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  if (shortcut.meta || (shortcut.mod && useMetaForMod)) parts.push("Meta");
  parts.push(
    shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key,
  );
  return parts.join("+");
}

export function presentAppShortcut(
  shortcut: AppShortcut,
  platform: string,
): AppShortcutPresentation {
  return {
    ariaKeyshortcuts: formatAppShortcutAria(shortcut, platform),
    label: formatAppShortcut(shortcut, platform),
  };
}

export function appShortcutMatchesQuery(
  shortcut: AppShortcut,
  platform: string,
  query: string,
): boolean {
  const tokens = query
    .toLowerCase()
    .split(/[\s+]+/u)
    .filter((token) => token.length > 0);
  if (query.trimEnd().endsWith("+")) tokens.push("+");
  if (tokens.length === 0) return false;
  const useMetaForMod = isMacKeyboardPlatform(platform);
  const modifiers = new Set<string>();
  if (shortcut.mod) modifiers.add("mod");
  if (shortcut.meta || (shortcut.mod && useMetaForMod)) {
    modifiers.add("cmd");
    modifiers.add("command");
    modifiers.add("meta");
  }
  if (shortcut.control || (shortcut.mod && !useMetaForMod)) {
    modifiers.add("ctrl");
    modifiers.add("control");
  }
  if (shortcut.alt) {
    modifiers.add("alt");
    modifiers.add("opt");
    modifiers.add("option");
  }
  if (shortcut.shift) modifiers.add("shift");
  const key = shortcut.key.toLowerCase();
  return tokens.every((token) => modifiers.has(token) || key.includes(token));
}
