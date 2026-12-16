import { defineService, local } from "./contract.js";
import type { Json } from "./schema.js";

export type Favicon =
  | "default"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "purple"
  | "pink";
export interface Theme {
  themeId: string;
  customCss: string | null;
  faviconColor: Favicon;
  resolvedCodeTheme: {
    dark: string;
    light: string;
    files: Record<string, Record<string, Json>>;
  };
}
export interface ThemeCatalog {
  dir: string;
  custom: string[];
  plugins: {
    id: string;
    pluginId: string;
    name: string;
    description: string | null;
  }[];
  active: Theme;
}
export const Themes = defineService("system/themes", {
  get: local<(signal?: AbortSignal) => Promise<Theme>>(),
  resolve: local<(themeId: string, signal?: AbortSignal) => Promise<Theme>>(),
  catalog: local<(signal?: AbortSignal) => Promise<ThemeCatalog>>(),
});
export const ThemeSelection = defineService("system/appearance", {
  set: local<
    (themeId: string, input?: { faviconColor: Favicon }) => Promise<Theme>
  >(),
});
export const Guide = defineService("system/guide", {
  render: local<(chapter?: string) => { chapter?: string; content: string }>(),
});

export type Shortcut = {
  key: string;
  mod: boolean;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
};
export interface KeyOverride {
  command: string;
  shortcut: Shortcut | null;
  platform?: "mac" | "windows" | "linux";
}
interface Binding {
  command: string;
  desktopOnly: boolean;
  when: { all: string[]; none: string[] };
}
export interface KeyboardLayout {
  keybindings: (Binding & { shortcut: Shortcut })[];
  defaultKeybindings: (Binding & { shortcut: Shortcut | null })[];
  keybindingOverrides: KeyOverride[];
}
export const Keyboard = defineService("system/keyboard", {
  layout: local<(signal?: AbortSignal) => Promise<KeyboardLayout>>(),
});
export const KeyboardEdits = defineService("system/keyboard-edits", {
  replace:
    local<(overrides: readonly KeyOverride[]) => Promise<KeyOverride[]>>(),
});
