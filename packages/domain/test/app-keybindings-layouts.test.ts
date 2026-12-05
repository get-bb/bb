import { describe, expect, it } from "vitest";
import {
  matchesAppShortcut,
  normalizeAppShortcutInputKey,
  type AppShortcut,
  type AppShortcutInput,
} from "../src/app-keybindings.js";

function shortcut(key: string, modifiers: Partial<AppShortcut> = {}) {
  return {
    key,
    mod: false,
    meta: false,
    control: false,
    alt: false,
    shift: false,
    ...modifiers,
  };
}

function press(
  key: string,
  code: string,
  modifiers: Partial<AppShortcutInput> = {},
): AppShortcutInput {
  return {
    key,
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

const ctrl = { ctrlKey: true };
const ctrlShift = { ctrlKey: true, shiftKey: true };

describe("app shortcut keys across keyboard layouts", () => {
  it.each([
    { layout: "US", input: press("k", "KeyK", ctrl), key: "k" },
    { layout: "Russian", input: press("л", "KeyK", ctrl), key: "k" },
    { layout: "Russian", input: press("З", "KeyP", ctrlShift), key: "p" },
    {
      layout: "Russian",
      input: press("Х", "BracketLeft", ctrlShift),
      key: "[",
    },
    {
      layout: "Russian",
      input: press("Ъ", "BracketRight", ctrlShift),
      key: "]",
    },
    { layout: "Russian", input: press("б", "Comma", ctrl), key: "," },
    { layout: "Russian", input: press("1", "Digit1", ctrl), key: "1" },
    { layout: "Ukrainian", input: press("і", "KeyS", ctrl), key: "s" },
    { layout: "Greek", input: press("κ", "KeyK", ctrl), key: "k" },
    { layout: "Greek", input: press("ς", "KeyW", ctrl), key: "w" },
    { layout: "Hebrew", input: press("ל", "KeyK", ctrl), key: "k" },
    { layout: "Hebrew", input: press("/", "KeyQ", ctrl), key: "/" },
    { layout: "Arabic", input: press("ن", "KeyK", ctrl), key: "k" },
    { layout: "Arabic", input: press("١", "Digit1", ctrl), key: "1" },
    { layout: "Dvorak", input: press("k", "KeyV", ctrl), key: "k" },
    { layout: "Colemak", input: press("e", "KeyK", ctrl), key: "e" },
    { layout: "AZERTY", input: press("a", "KeyQ", ctrl), key: "a" },
    { layout: "AZERTY", input: press("&", "Digit1", ctrl), key: "1" },
    { layout: "no code", input: press("&", "", ctrl), key: "&" },
    { layout: "numpad", input: press("1", "Numpad1", ctrl), key: "1" },
    { layout: "QWERTZ", input: press("z", "KeyY", ctrl), key: "z" },
    { layout: "QWERTZ", input: press("ü", "BracketLeft", ctrl), key: "ü" },
    { layout: "Turkish", input: press("ı", "KeyI", ctrl), key: "ı" },
  ])("$layout $input.key on $input.code is $key", ({ input, key }) => {
    expect(normalizeAppShortcutInputKey(input).toLowerCase()).toBe(key);
  });

  it.each([
    ["1", "&"],
    ["2", "é"],
    ["3", '"'],
    ["4", "'"],
    ["5", "("],
    ["6", "§"],
    ["7", "è"],
    ["8", "!"],
    ["9", "ç"],
    ["0", "à"],
  ])("uses the digit row for %s shortcuts and recording", (digit, symbol) => {
    for (const useMetaForMod of [true, false]) {
      for (const shiftKey of [true, false]) {
        const input = press(shiftKey ? digit : symbol, `Digit${digit}`, {
          metaKey: useMetaForMod,
          ctrlKey: !useMetaForMod,
          shiftKey,
        });
        expect(
          matchesAppShortcut(
            input,
            shortcut(digit, { mod: true, shift: shiftKey }),
            useMetaForMod,
          ),
        ).toBe(true);
        expect(normalizeAppShortcutInputKey(input)).toBe(digit);
        expect(
          matchesAppShortcut(
            input,
            shortcut(digit, { mod: true, shift: !shiftKey }),
            useMetaForMod,
          ),
        ).toBe(false);
      }
    }
  });

  it.each([
    { layout: "Russian", input: press("л", "KeyK", ctrl) },
    { layout: "Greek", input: press("κ", "KeyK", ctrl) },
    { layout: "Hebrew", input: press("ל", "KeyK", ctrl) },
    { layout: "Arabic", input: press("ن", "KeyK", ctrl) },
    { layout: "Dvorak", input: press("k", "KeyV", ctrl) },
  ])("$layout fires Ctrl+K", ({ input }) => {
    expect(matchesAppShortcut(input, shortcut("k", { mod: true }), false)).toBe(
      true,
    );
  });

  it("keeps Latin layouts on their own letters", () => {
    expect(
      matchesAppShortcut(
        press("k", "KeyV", ctrl),
        shortcut("v", { mod: true }),
        false,
      ),
    ).toBe(false);
    expect(
      matchesAppShortcut(
        press("e", "KeyK", ctrl),
        shortcut("k", { mod: true }),
        false,
      ),
    ).toBe(false);
    expect(
      matchesAppShortcut(
        press("ü", "BracketLeft", ctrlShift),
        shortcut("[", { mod: true, shift: true }),
        false,
      ),
    ).toBe(false);
  });

  it("fires Mod+Shift+[ from the Cyrillic Х position on macOS", () => {
    expect(
      matchesAppShortcut(
        press("Х", "BracketLeft", { metaKey: true, shiftKey: true }),
        shortcut("[", { mod: true, shift: true }),
        true,
      ),
    ).toBe(true);
  });

  it.each([
    ["л", "KeyK"],
    ["&", "Digit1"],
    ["é", "Digit2"],
  ])("still matches shortcuts saved under %s", (key, code) => {
    expect(
      matchesAppShortcut(
        press(key, code, ctrl),
        shortcut(key, { mod: true }),
        false,
      ),
    ).toBe(true);
  });

  it.each([
    {
      layout: "Polish",
      input: press("ą", "KeyA", { ctrlKey: true, altKey: true }),
    },
    {
      layout: "German",
      input: press("@", "KeyQ", { ctrlKey: true, altKey: true }),
    },
    {
      layout: "Serbian",
      input: press("ђ", "BracketLeft", { ctrlKey: true, altKey: true }),
    },
  ])(
    "does not turn Windows AltGr text on $layout into Ctrl or Alt shortcuts",
    ({ input }) => {
      const physical = normalizeAppShortcutInputKey(input);
      for (const modifiers of [
        { mod: true },
        { alt: true },
        { control: true },
      ]) {
        expect(
          matchesAppShortcut(input, shortcut(physical, modifiers), false),
        ).toBe(false);
      }
    },
  );

  it("keeps macOS Option compositions on the physical key", () => {
    expect(
      matchesAppShortcut(
        press("π", "KeyP", { altKey: true }),
        shortcut("p", { alt: true }),
        true,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("π", "KeyP", { altKey: true }),
        shortcut("π", { alt: true }),
        true,
      ),
    ).toBe(false);
  });

  it("matches macOS Russian Mod+Alt+S when Option produces ASCII z on KeyS", () => {
    const cmdOptS = press("z", "KeyS", { metaKey: true, altKey: true });
    const modAltS = shortcut("s", { mod: true, alt: true });
    const modAltZ = shortcut("z", { mod: true, alt: true });

    expect(matchesAppShortcut(cmdOptS, modAltS, true)).toBe(true);
    expect(matchesAppShortcut(cmdOptS, modAltZ, true)).toBe(false);
    expect(
      matchesAppShortcut(cmdOptS, modAltS, true, {
        layoutMap: new Map([["KeyS", "s"]]),
      }),
    ).toBe(true);
    expect(
      matchesAppShortcut(cmdOptS, modAltS, true, {
        layoutMap: new Map([["KeyS", "\u044b"]]),
      }),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("Z", "KeyS", { metaKey: true, altKey: true, shiftKey: true }),
        shortcut("s", { mod: true, alt: true, shift: true }),
        true,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("f", "KeyA", { metaKey: true, altKey: true }),
        shortcut("a", { mod: true, alt: true }),
        true,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("[", "BracketLeft", { metaKey: true, altKey: true }),
        shortcut("[", { mod: true, alt: true }),
        true,
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("\u044b", "KeyS", { metaKey: true }),
        shortcut("s", { mod: true }),
        true,
      ),
    ).toBe(true);
  });

  it("keeps macOS Dvorak - QWERTY Command Option shortcuts on the Command layer", () => {
    const layoutMap = new Map([
      ["KeyS", "o"],
      ["Semicolon", "s"],
    ]);
    const modAltS = shortcut("s", { mod: true, alt: true });

    expect(
      matchesAppShortcut(
        press("s", "KeyS", { metaKey: true }),
        shortcut("s", { mod: true }),
        true,
        { layoutMap },
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press("s", "KeyS", { metaKey: true, altKey: true }),
        modAltS,
        true,
        { layoutMap },
      ),
    ).toBe(true);
    expect(
      matchesAppShortcut(
        press(";", "Semicolon", { metaKey: true, altKey: true }),
        modAltS,
        true,
        { layoutMap },
      ),
    ).toBe(false);
  });

  it.each([
    {
      layout: "QWERTY",
      noAlt: press("s", "KeyS", { metaKey: true }),
      winAlt: press("s", "KeyS", { ctrlKey: true, altKey: true }),
      macAlt: press("\u00df", "KeyS", { metaKey: true, altKey: true }),
      layoutMap: new Map([["KeyS", "s"]]),
      expected: "s",
      wrong: "z",
    },
    {
      layout: "Dvorak",
      noAlt: press("k", "KeyV", { metaKey: true }),
      winAlt: press("k", "KeyV", { ctrlKey: true, altKey: true }),
      macAlt: press("\u02da", "KeyV", { metaKey: true, altKey: true }),
      layoutMap: new Map([["KeyV", "k"]]),
      expected: "k",
      wrong: "v",
    },
    {
      layout: "AZERTY",
      noAlt: press("a", "KeyQ", { metaKey: true }),
      winAlt: press("a", "KeyQ", { ctrlKey: true, altKey: true }),
      macAlt: press("\u00e6", "KeyQ", { metaKey: true, altKey: true }),
      layoutMap: new Map([["KeyQ", "a"]]),
      expected: "a",
      wrong: "q",
    },
    {
      layout: "QWERTZ",
      noAlt: press("z", "KeyY", { metaKey: true }),
      winAlt: press("z", "KeyY", { ctrlKey: true, altKey: true }),
      macAlt: press("\u00a5", "KeyY", { metaKey: true, altKey: true }),
      layoutMap: new Map([["KeyY", "z"]]),
      expected: "z",
      wrong: "y",
    },
    {
      layout: "Colemak",
      noAlt: press("e", "KeyK", { metaKey: true }),
      winAlt: press("e", "KeyK", { ctrlKey: true, altKey: true }),
      macAlt: press("Dead", "KeyK", { metaKey: true, altKey: true }),
      layoutMap: new Map([["KeyK", "e"]]),
      expected: "e",
      wrong: "k",
    },
  ])(
    "preserves $layout layout keys with and without Alt/Option",
    ({ noAlt, winAlt, macAlt, layoutMap, expected, wrong }) => {
      expect(
        matchesAppShortcut(noAlt, shortcut(expected, { mod: true }), true),
      ).toBe(true);
      expect(
        matchesAppShortcut(noAlt, shortcut(wrong, { mod: true }), true),
      ).toBe(false);

      expect(
        matchesAppShortcut(
          winAlt,
          shortcut(expected, { mod: true, alt: true }),
          false,
        ),
      ).toBe(true);
      expect(
        matchesAppShortcut(
          winAlt,
          shortcut(wrong, { mod: true, alt: true }),
          false,
        ),
      ).toBe(false);
      expect(
        matchesAppShortcut(
          winAlt,
          shortcut(expected, { mod: true, alt: true }),
          false,
          { layoutMap: new Map([[winAlt.code, wrong]]) },
        ),
      ).toBe(true);

      expect(
        matchesAppShortcut(
          macAlt,
          shortcut(expected, { mod: true, alt: true }),
          true,
          { layoutMap },
        ),
      ).toBe(true);
      expect(
        matchesAppShortcut(
          macAlt,
          shortcut(wrong, { mod: true, alt: true }),
          true,
          { layoutMap },
        ),
      ).toBe(false);
    },
  );

  it("handles QWERTZ umlaut and dead-key layoutMap entries with Alt/Option", () => {
    const qwertzMap = new Map([["BracketLeft", "\u00fc"]]);
    expect(
      matchesAppShortcut(
        press("\u2022", "BracketLeft", { metaKey: true, altKey: true }),
        shortcut("\u00fc", { mod: true, alt: true }),
        true,
        { layoutMap: qwertzMap },
      ),
    ).toBe(true);

    expect(
      normalizeAppShortcutInputKey(
        press("Dead", "BracketLeft", { altKey: true }),
        { isMac: true, layoutMap: new Map([["BracketLeft", "Dead"]]) },
      ),
    ).toBe("[");
  });
});
