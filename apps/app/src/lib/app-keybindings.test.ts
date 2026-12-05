import { afterEach, describe, expect, it, vi } from "vitest";
import {
  matchesAppShortcut,
  type AppCommandContext,
  type AppKeybinding,
  type AppShortcut,
} from "@bb/domain";
import {
  appShortcutKeyOptions,
  appShortcutMatchesQuery,
  formatAppShortcut,
  formatAppShortcutAria,
  getCachedKeyboardLayoutMap,
  matchesAppCommandContext,
  refreshKeyboardLayoutMap,
  resetKeyboardLayoutMapCache,
} from "./app-keybindings";

const MOD_N: AppShortcut = {
  key: "n",
  mod: true,
  meta: false,
  control: false,
  alt: false,
  shift: false,
};

const ALT_P: AppShortcut = {
  key: "p",
  mod: false,
  meta: false,
  control: false,
  alt: true,
  shift: false,
};

const CONTEXT: AppCommandContext = {
  mainSurface: true,
  modalOpen: false,
  editableFocus: false,
  terminalFocus: false,
  browserFocus: false,
  modelPickerOpen: false,
  questionOpen: false,
  questionFocus: false,
  promptAvailable: false,
  pluginPage: false,
  settingsPage: false,
  splitActive: false,
  webSurface: false,
  macPlatform: false,
  windowsPlatform: false,
  linuxPlatform: false,
};

describe("app keybindings", () => {
  it("maps mod to the platform primary modifier and rejects extras", () => {
    const base = {
      key: "N",
      code: "KeyN",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    expect(matchesAppShortcut(base, MOD_N, true)).toBe(true);
    expect(
      matchesAppShortcut(
        { ...base, metaKey: false, ctrlKey: true },
        MOD_N,
        false,
      ),
    ).toBe(true);
    expect(matchesAppShortcut({ ...base, shiftKey: true }, MOD_N, true)).toBe(
      false,
    );
  });

  it("matches shifted punctuation against its unshifted binding key", () => {
    expect(
      matchesAppShortcut(
        {
          key: "{",
          code: "BracketLeft",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        { ...MOD_N, key: "[", shift: true },
        true,
      ),
    ).toBe(true);
  });

  it.each([
    ["m", "µ", "KeyM"],
    ["p", "π", "KeyP"],
    ["t", "†", "KeyT"],
  ])(
    "matches Alt+%s by physical key when macOS reports %s",
    (key, composed, code) => {
      const shortcut: AppShortcut = {
        key,
        mod: false,
        meta: false,
        control: false,
        alt: true,
        shift: false,
      };
      expect(
        matchesAppShortcut(
          {
            key: composed,
            code,
            metaKey: false,
            ctrlKey: false,
            altKey: true,
            shiftKey: false,
          },
          shortcut,
          true,
        ),
      ).toBe(true);
    },
  );

  it.each([
    ["m", "Â", "KeyM"],
    ["p", "∏", "KeyP"],
    ["t", "ˇ", "KeyT"],
  ])(
    "matches Alt+Shift+%s by physical key when macOS reports %s",
    (key, composed, code) => {
      expect(
        matchesAppShortcut(
          {
            key: composed,
            code,
            metaKey: false,
            ctrlKey: false,
            altKey: true,
            shiftKey: true,
          },
          { ...ALT_P, key, shift: true },
          true,
        ),
      ).toBe(true);
    },
  );

  it("keeps forward and backward Alt cycles mutually exclusive", () => {
    const input = {
      key: "m",
      code: "KeyM",
      metaKey: false,
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
    };
    const forward = { ...ALT_P, key: "m" };
    const backward = { ...forward, shift: true };

    expect(matchesAppShortcut(input, forward, false)).toBe(true);
    expect(matchesAppShortcut(input, backward, false)).toBe(false);
    expect(
      matchesAppShortcut(
        { ...input, key: "M", shiftKey: true },
        forward,
        false,
      ),
    ).toBe(false);
    expect(
      matchesAppShortcut(
        { ...input, key: "M", shiftKey: true },
        backward,
        false,
      ),
    ).toBe(true);
  });

  it("matches an uncomposed alt chord by key across platforms", () => {
    expect(
      matchesAppShortcut(
        {
          key: "m",
          code: "KeyM",
          metaKey: false,
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
        },
        { ...ALT_P, key: "m" },
        false,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        {
          key: "a",
          code: "KeyQ",
          metaKey: false,
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
        },
        { ...ALT_P, key: "a" },
        false,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        {
          key: "a",
          code: "KeyQ",
          metaKey: false,
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
        },
        { ...ALT_P, key: "q" },
        false,
      ),
    ).toBe(false);
  });

  it("requires every positive context and excludes every negative context", () => {
    const binding: AppKeybinding = {
      command: "terminal.open",
      desktopOnly: false,
      shortcut: MOD_N,
      when: {
        all: ["mainSurface"],
        none: ["editableFocus", "terminalFocus"],
      },
    };
    expect(matchesAppCommandContext(binding, CONTEXT, null)).toBe(true);
    expect(
      matchesAppCommandContext(
        binding,
        { ...CONTEXT, editableFocus: true },
        null,
      ),
    ).toBe(false);
    expect(
      matchesAppCommandContext(
        binding,
        { ...CONTEXT, mainSurface: false },
        null,
      ),
    ).toBe(false);
  });

  it("scopes a plugin page binding to the focused page of the command's own plugin", () => {
    const binding: AppKeybinding = {
      command: "plugin:tasks/new-task",
      desktopOnly: false,
      shortcut: { ...MOD_N, key: "c", mod: false },
      when: {
        all: ["mainSurface", "pluginPage"],
        none: ["modalOpen", "editableFocus"],
      },
    };
    expect(matchesAppCommandContext(binding, CONTEXT, "tasks")).toBe(true);
    expect(matchesAppCommandContext(binding, CONTEXT, null)).toBe(false);
    expect(matchesAppCommandContext(binding, CONTEXT, "docs")).toBe(false);
    expect(matchesAppCommandContext(binding, CONTEXT, "task")).toBe(false);
    expect(
      matchesAppCommandContext(
        binding,
        { ...CONTEXT, editableFocus: true },
        "tasks",
      ),
    ).toBe(false);
    expect(
      matchesAppCommandContext(
        binding,
        { ...CONTEXT, modalOpen: true },
        "tasks",
      ),
    ).toBe(false);
  });

  it("formats platform-specific shortcut labels", () => {
    expect(formatAppShortcut(MOD_N, "MacIntel")).toBe("⌘ N");
    expect(formatAppShortcut(MOD_N, "Win32")).toBe("Ctrl + N");
    expect(formatAppShortcutAria(MOD_N, "MacIntel")).toBe("Meta+N");
    expect(formatAppShortcutAria(MOD_N, "Win32")).toBe("Control+N");

    expect(formatAppShortcut(ALT_P, "MacIntel")).toBe("⌥ P");
    expect(formatAppShortcut(ALT_P, "Win32")).toBe("Alt + P");
    expect(formatAppShortcutAria(ALT_P, "MacIntel")).toBe("Alt+P");
  });

  it("matches search queries against shortcut keys and modifiers", () => {
    const escape: AppShortcut = {
      key: "Escape",
      mod: false,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    };
    const modShiftO: AppShortcut = {
      key: "o",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: true,
    };
    expect(appShortcutMatchesQuery(escape, "Win32", "escape")).toBe(true);
    expect(appShortcutMatchesQuery(escape, "Win32", "esc")).toBe(true);
    expect(appShortcutMatchesQuery(escape, "Win32", "enter")).toBe(false);
    expect(appShortcutMatchesQuery(modShiftO, "Win32", "ctrl shift o")).toBe(
      true,
    );
    expect(appShortcutMatchesQuery(modShiftO, "Win32", "ctrl+shift+o")).toBe(
      true,
    );
    expect(appShortcutMatchesQuery(modShiftO, "MacIntel", "cmd shift o")).toBe(
      true,
    );
    expect(appShortcutMatchesQuery(modShiftO, "MacIntel", "ctrl o")).toBe(
      false,
    );
    expect(appShortcutMatchesQuery(modShiftO, "Win32", "ctrl o")).toBe(true);
    expect(appShortcutMatchesQuery(modShiftO, "Win32", "ctrl+shift+p")).toBe(
      false,
    );
  });

  it("formats arrow keys as arrow glyphs", () => {
    const shortcut: AppShortcut = {
      key: "ArrowLeft",
      mod: true,
      meta: false,
      control: true,
      alt: false,
      shift: false,
    };
    expect(formatAppShortcut(shortcut, "MacIntel")).toBe("⌃ ⌘ ←");
    expect(formatAppShortcut(shortcut, "Win32")).toBe("Ctrl + ←");
    expect(formatAppShortcutAria(shortcut, "MacIntel")).toBe(
      "Control+Meta+ArrowLeft",
    );
  });
});

describe("keyboard layout map cache", () => {
  afterEach(() => {
    resetKeyboardLayoutMapCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("caches navigator.keyboard.getLayoutMap and updates on refresh", async () => {
    let currentMap = new Map([["KeyS", "s"]]);
    const getLayoutMap = vi.fn(async () => currentMap);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      keyboard: { getLayoutMap },
    });

    await refreshKeyboardLayoutMap();
    expect(getCachedKeyboardLayoutMap()).toBe(currentMap);
    expect(appShortcutKeyOptions()).toEqual({
      isMac: true,
      layoutMap: currentMap,
    });

    currentMap = new Map([["KeyV", "k"]]);
    await refreshKeyboardLayoutMap();
    expect(getCachedKeyboardLayoutMap()).toBe(currentMap);
    expect(
      matchesAppShortcut(
        {
          key: "\u02da",
          code: "KeyV",
          metaKey: true,
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
        },
        {
          key: "k",
          mod: true,
          meta: false,
          control: false,
          alt: true,
          shift: false,
        },
        true,
        appShortcutKeyOptions(),
      ),
    ).toBe(true);
  });

  it("invalidates cached layout when navigator.keyboard is replaced", async () => {
    const firstMap = new Map([["KeyS", "s"]]);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      keyboard: { getLayoutMap: async () => firstMap },
    });
    await refreshKeyboardLayoutMap();
    expect(getCachedKeyboardLayoutMap()).toBe(firstMap);

    const secondMap = new Map([["KeyQ", "a"]]);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      keyboard: { getLayoutMap: async () => secondMap },
    });
    expect(getCachedKeyboardLayoutMap()).toBeUndefined();
    await refreshKeyboardLayoutMap();
    expect(getCachedKeyboardLayoutMap()).toBe(secondMap);
  });
});
