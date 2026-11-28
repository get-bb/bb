import { describe, expect, it } from "vitest";
import type { AppKeybindings } from "@bb/domain";
import { resolveDesktopBrowserAppCommand } from "../src/desktop-browser-shortcuts.js";

const keybindings: AppKeybindings = [
  {
    command: "thread.search",
    desktopOnly: false,
    shortcut: {
      key: "k",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: { all: ["mainSurface"], none: [] },
  },
  {
    command: "browser.focusLocation",
    desktopOnly: true,
    shortcut: {
      key: "l",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: { all: ["mainSurface", "browserFocus"], none: [] },
  },
];

describe("resolveDesktopBrowserAppCommand", () => {
  it.each([
    "panel.previousTab",
    "panel.nextTab",
    "pane.focus.previous",
    "pane.focus.next",
  ] as const)("forwards rebound %s from native browser content", (command) => {
    const binding: AppKeybindings[number] = {
      ...keybindings[0]!,
      command,
      shortcut: {
        ...keybindings[0]!.shortcut,
        key: "ArrowRight",
        shift: true,
      },
    };
    const input = {
      key: "ArrowRight",
      code: "ArrowRight",
      altKey: false,
      ctrlKey: false,
      metaKey: true,
      shiftKey: true,
    };
    expect(
      resolveDesktopBrowserAppCommand({
        input,
        platform: "darwin",
        keybindings: [binding],
        splitNavigationEnabled: true,
      }),
    ).toBe(command);
  });

  it.each([
    { command: "panel.nextTab", control: true, shift: false },
    { command: "pane.focus.right", control: true, shift: true },
  ] as const)(
    "respects platform scope for $command",
    ({ command, control, shift }) => {
      const binding: AppKeybindings[number] = {
        ...keybindings[0]!,
        command,
        shortcut: {
          ...keybindings[0]!.shortcut,
          key: "ArrowRight",
          control,
          shift,
        },
        when: { all: ["mainSurface", "macPlatform"], none: [] },
      };
      const args = {
        input: {
          key: "ArrowRight",
          code: "ArrowRight",
          altKey: false,
          ctrlKey: true,
          metaKey: false,
          shiftKey: shift,
        },
        platform: "win32",
        keybindings: [binding],
        splitNavigationEnabled: true,
        splitNavigationCommands: [command],
      };
      expect(resolveDesktopBrowserAppCommand(args)).toBeNull();
      expect(
        resolveDesktopBrowserAppCommand({
          ...args,
          platform: "darwin",
          input: { ...args.input, metaKey: true, ctrlKey: control },
        }),
      ).toBe(command);
      expect(
        resolveDesktopBrowserAppCommand({
          ...args,
          keybindings: [
            {
              ...binding,
              when: { all: ["mainSurface"], none: ["macPlatform"] },
            },
          ],
        }),
      ).toBe(command);
    },
  );

  it("only intercepts a directional shortcut when that neighbor exists", () => {
    const binding: AppKeybindings[number] = {
      ...keybindings[0]!,
      command: "pane.focus.down",
      shortcut: { ...keybindings[0]!.shortcut, key: "ArrowDown", shift: true },
    };
    const args = {
      input: {
        key: "ArrowDown",
        code: "ArrowDown",
        altKey: false,
        ctrlKey: false,
        metaKey: true,
        shiftKey: true,
      },
      platform: "darwin",
      keybindings: [binding],
      splitNavigationEnabled: true,
    };
    expect(resolveDesktopBrowserAppCommand(args)).toBeNull();
    expect(
      resolveDesktopBrowserAppCommand({
        ...args,
        splitNavigationCommands: ["pane.focus.down"],
      }),
    ).toBe("pane.focus.down");
    expect(
      resolveDesktopBrowserAppCommand({
        ...args,
        splitNavigationCommands: ["pane.focus.up"],
      }),
    ).toBeNull();
    expect(
      resolveDesktopBrowserAppCommand({
        ...args,
        splitNavigationEnabled: false,
        splitNavigationCommands: ["pane.focus.down"],
      }),
    ).toBeNull();
  });

  it("keeps frontend plugin commands out of native browser dispatch", () => {
    expect(
      resolveDesktopBrowserAppCommand({
        input: {
          key: "i",
          code: "KeyI",
          altKey: false,
          ctrlKey: true,
          metaKey: false,
          shiftKey: false,
        },
        platform: "win32",
        keybindings: [
          {
            command: "plugin:example/open",
            desktopOnly: false,
            shortcut: {
              key: "i",
              mod: true,
              meta: false,
              control: false,
              alt: false,
              shift: false,
            },
            when: { all: ["browserFocus"], none: [] },
          },
        ],
      }),
    ).toBeNull();
  });

  it("resolves only browser commands using platform modifier semantics", () => {
    expect(
      resolveDesktopBrowserAppCommand({
        input: {
          altKey: false,
          ctrlKey: false,
          code: "KeyL",
          key: "l",
          metaKey: true,
          shiftKey: false,
        },
        platform: "darwin",
        keybindings,
      }),
    ).toBe("browser.focusLocation");
    expect(
      resolveDesktopBrowserAppCommand({
        input: {
          altKey: false,
          ctrlKey: false,
          code: "KeyK",
          key: "k",
          metaKey: true,
          shiftKey: false,
        },
        platform: "darwin",
        keybindings,
      }),
    ).toBeNull();
    expect(
      resolveDesktopBrowserAppCommand({
        input: {
          altKey: false,
          ctrlKey: true,
          code: "KeyL",
          key: "l",
          metaKey: false,
          shiftKey: false,
        },
        platform: "win32",
        keybindings,
      }),
    ).toBe("browser.focusLocation");
  });

  it("uses last-binding precedence and normalizes shifted punctuation", () => {
    const reloadBinding: AppKeybindings[number] = {
      command: "browser.reload",
      desktopOnly: true,
      shortcut: {
        key: "[",
        mod: true,
        meta: false,
        control: false,
        alt: false,
        shift: true,
      },
      when: { all: ["mainSurface", "browserFocus"], none: [] },
    };
    const focusBinding: AppKeybindings[number] = {
      ...reloadBinding,
      command: "browser.focusLocation",
    };
    expect(
      resolveDesktopBrowserAppCommand({
        input: {
          altKey: false,
          ctrlKey: false,
          code: "BracketLeft",
          key: "{",
          metaKey: true,
          shiftKey: true,
        },
        platform: "darwin",
        keybindings: [...keybindings, focusBinding, reloadBinding],
      }),
    ).toBe("browser.reload");
  });
});

describe("window shortcuts in the native Browser", () => {
  const shortcut = keybindings[0]!.shortcut;
  const input = {
    altKey: false,
    code: "KeyK",
    ctrlKey: false,
    key: "k",
    metaKey: true,
    shiftKey: false,
  };
  const plugin = "plugin:example/action" as const;

  it("matches resolved plugin and numbered thread bindings", () => {
    const windowShortcuts = [
      { command: plugin, shortcut },
      {
        command: "thread.jump.2" as const,
        shortcut: { ...shortcut, key: "2" },
      },
    ];
    const args = { input, platform: "darwin", keybindings, windowShortcuts };
    expect(resolveDesktopBrowserAppCommand(args)).toBe(plugin);
    expect(
      resolveDesktopBrowserAppCommand({
        ...args,
        input: { ...input, key: "2", code: "Digit2" },
      }),
    ).toBe("thread.jump.2");
    expect(
      resolveDesktopBrowserAppCommand({
        ...args,
        windowShortcuts: [],
      }),
    ).toBeNull();
  });

  it("does not fall through an unavailable winner to an earlier binding", () => {
    const windowShortcuts = [
      { command: plugin, shortcut },
      { command: null, shortcut },
    ];
    expect(
      resolveDesktopBrowserAppCommand({
        input,
        platform: "darwin",
        keybindings,
        windowShortcuts,
      }),
    ).toBeNull();
  });

  it("leaves dedicated Browser commands in charge of their chords", () => {
    expect(
      resolveDesktopBrowserAppCommand({
        input: { ...input, code: "KeyL", key: "l" },
        platform: "darwin",
        keybindings,
        windowShortcuts: [
          { command: plugin, shortcut: { ...shortcut, key: "l" } },
        ],
      }),
    ).toBe("browser.focusLocation");
  });

  it.each([
    {
      platform: "darwin",
      key: "k",
      code: "KeyK",
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    {
      platform: "darwin",
      key: "K",
      code: "KeyK",
      meta: false,
      control: false,
      alt: false,
      shift: true,
    },
    {
      platform: "darwin",
      key: "c",
      code: "KeyC",
      meta: true,
      control: false,
      alt: false,
      shift: false,
    },
    {
      platform: "linux",
      key: "V",
      code: "KeyV",
      meta: false,
      control: true,
      alt: false,
      shift: true,
    },
    {
      platform: "win32",
      key: "€",
      code: "KeyE",
      meta: false,
      control: true,
      alt: true,
      shift: false,
    },
  ])(
    "leaves page input $key in place on $platform",
    ({ platform, key, code, meta, control, alt, shift }) => {
      expect(
        resolveDesktopBrowserAppCommand({
          input: {
            key,
            code,
            metaKey: meta,
            ctrlKey: control,
            altKey: alt,
            shiftKey: shift,
          },
          platform,
          keybindings,
          windowShortcuts: [
            {
              command: plugin,
              shortcut: {
                key: key === "€" ? "e" : key.toLowerCase(),
                mod: false,
                meta,
                control,
                alt,
                shift,
              },
            },
          ],
        }),
      ).toBeNull();
    },
  );
});
