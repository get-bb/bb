import type {
  AppCommandContext,
  AppCommandContextKey,
  AppKeybinding,
  AppShortcut,
  AppShortcutKeyOptions,
  AppShortcutLayoutMap,
} from "@bb/domain";
import { isMacKeyboardPlatform } from "@bb/domain";

export interface AppShortcutPresentation {
  ariaKeyshortcuts: string;
  label: string;
}

export function browserPlatform(): string {
  return typeof navigator === "undefined" ? "" : navigator.platform;
}

let cachedLayoutMap: AppShortcutLayoutMap | null = null;
let cachedKeyboardObj: object | null = null;
let inFlightLayoutRefresh: Promise<void> | null = null;

function isLayoutMapLike(value: unknown): value is AppShortcutLayoutMap {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "get") === "function"
  );
}

function readNavigatorKeyboard(): {
  keyboardObj: object;
  getLayoutMap: () => Promise<AppShortcutLayoutMap | null>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
} | null {
  if (typeof navigator === "undefined") return null;
  const keyboard: unknown = Reflect.get(navigator, "keyboard");
  if (typeof keyboard !== "object" || keyboard === null) return null;
  const getLayoutMap: unknown = Reflect.get(keyboard, "getLayoutMap");
  if (typeof getLayoutMap !== "function") return null;
  const addEventListener: unknown = Reflect.get(keyboard, "addEventListener");
  const removeEventListener: unknown = Reflect.get(
    keyboard,
    "removeEventListener",
  );
  return {
    keyboardObj: keyboard,
    getLayoutMap: async () => {
      const result: unknown = await Reflect.apply(getLayoutMap, keyboard, []);
      return isLayoutMapLike(result) ? result : null;
    },
    addEventListener:
      typeof addEventListener === "function"
        ? (type, listener) => {
            Reflect.apply(addEventListener, keyboard, [type, listener]);
          }
        : undefined,
    removeEventListener:
      typeof removeEventListener === "function"
        ? (type, listener) => {
            Reflect.apply(removeEventListener, keyboard, [type, listener]);
          }
        : undefined,
  };
}

export function getCachedKeyboardLayoutMap(): AppShortcutLayoutMap | undefined {
  const keyboard = readNavigatorKeyboard();
  if (keyboard === null) {
    cachedLayoutMap = null;
    cachedKeyboardObj = null;
    inFlightLayoutRefresh = null;
    return undefined;
  }
  if (keyboard.keyboardObj !== cachedKeyboardObj) {
    cachedLayoutMap = null;
    cachedKeyboardObj = keyboard.keyboardObj;
    inFlightLayoutRefresh = null;
  }
  return cachedLayoutMap ?? undefined;
}

export function refreshKeyboardLayoutMap(): Promise<void> {
  const keyboard = readNavigatorKeyboard();
  if (keyboard === null) {
    cachedLayoutMap = null;
    cachedKeyboardObj = null;
    inFlightLayoutRefresh = null;
    return Promise.resolve();
  }
  if (keyboard.keyboardObj !== cachedKeyboardObj) {
    cachedLayoutMap = null;
    cachedKeyboardObj = keyboard.keyboardObj;
    inFlightLayoutRefresh = null;
  }
  if (inFlightLayoutRefresh !== null) return inFlightLayoutRefresh;
  const targetKeyboard = keyboard.keyboardObj;
  const refresh = keyboard
    .getLayoutMap()
    .then(
      (map) => {
        if (cachedKeyboardObj === targetKeyboard) {
          cachedLayoutMap = map;
        }
      },
      () => {},
    )
    .finally(() => {
      if (inFlightLayoutRefresh === refresh) {
        inFlightLayoutRefresh = null;
      }
    });
  inFlightLayoutRefresh = refresh;
  return refresh;
}

export function subscribeKeyboardLayoutMap(): () => void {
  void refreshKeyboardLayoutMap();
  if (typeof window === "undefined") return () => {};
  const handleRefresh = () => {
    void refreshKeyboardLayoutMap();
  };
  const handleVisibilityChange = () => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      void refreshKeyboardLayoutMap();
    }
  };
  window.addEventListener("focus", handleRefresh);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  const keyboard = readNavigatorKeyboard();
  keyboard?.addEventListener?.("layoutchange", handleRefresh);
  return () => {
    window.removeEventListener("focus", handleRefresh);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    keyboard?.removeEventListener?.("layoutchange", handleRefresh);
  };
}

export function resetKeyboardLayoutMapCache(): void {
  cachedLayoutMap = null;
  cachedKeyboardObj = null;
  inFlightLayoutRefresh = null;
}

export function appShortcutKeyOptions(): AppShortcutKeyOptions {
  return {
    isMac: isMacKeyboardPlatform(browserPlatform()),
    layoutMap: getCachedKeyboardLayoutMap(),
  };
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

export function isTypeaheadKeyboardTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('[role="menu"], [role="menubar"], [role="listbox"]') !== null
  );
}

function isAppCommandContextActive(
  binding: Pick<AppKeybinding, "command">,
  context: AppCommandContext,
  pluginPageId: string | null,
  key: AppCommandContextKey,
): boolean {
  if (key !== "pluginPage") return context[key];
  return (
    pluginPageId !== null &&
    binding.command.startsWith(`plugin:${pluginPageId}/`)
  );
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

export function isAppCommandWhenSatisfied(
  binding: Pick<AppKeybinding, "command" | "when">,
  context: AppCommandContext,
  pluginPageId: string | null,
): boolean {
  return binding.when.all.every((key) =>
    isAppCommandContextActive(binding, context, pluginPageId, key),
  );
}

export function matchesAppCommandContext(
  binding: Pick<AppKeybinding, "command" | "when">,
  context: AppCommandContext,
  pluginPageId: string | null,
): boolean {
  return (
    isAppCommandWhenSatisfied(binding, context, pluginPageId) &&
    binding.when.none.every(
      (key) => !isAppCommandContextActive(binding, context, pluginPageId, key),
    )
  );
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
