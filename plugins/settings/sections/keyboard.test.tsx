// @vitest-environment jsdom

import { createElement, type ComponentProps } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAppKeybindingOverrides,
  defaultAppSettings,
  type AppDefaultKeybindings,
  type AppKeybindingOverrides,
  type AppShortcut,
} from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { System } from "@get-bb/plugin";
import { LocalSettings, type Commands } from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { choiceOf } from "../testing/choice";
import { testCommands } from "../testing/local-settings";
import { renderSection, testConfig } from "../testing/render-section";

const showErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast,
}));

const recorderButtonCalls = vi.hoisted(() => new Map<string, number>());

const defaultKeybindings = [
  {
    command: "thread.new",
    desktopOnly: false,
    shortcut: {
      key: "o",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: true,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "thread.new",
    desktopOnly: true,
    shortcut: {
      key: "n",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "thread.rename",
    desktopOnly: false,
    shortcut: null,
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "thread.archive",
    desktopOnly: false,
    shortcut: null,
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "thread.jump.1",
    desktopOnly: false,
    shortcut: {
      key: "1",
      mod: false,
      meta: false,
      control: true,
      alt: false,
      shift: false,
    },
    when: {
      all: ["mainSurface", "webSurface", "macPlatform"],
      none: ["modalOpen"],
    },
  },
  {
    command: "thread.jump.1",
    desktopOnly: false,
    shortcut: {
      key: "1",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: true,
    },
    when: {
      all: ["mainSurface", "webSurface"],
      none: ["modalOpen", "macPlatform"],
    },
  },
  {
    command: "thread.jump.1",
    desktopOnly: true,
    shortcut: {
      key: "1",
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "app.back",
    desktopOnly: false,
    shortcut: {
      key: "Escape",
      mod: false,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  },
  {
    command: "question.select.1",
    desktopOnly: false,
    shortcut: {
      key: "1",
      mod: false,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: {
      all: ["mainSurface", "questionOpen"],
      none: ["modalOpen", "editableFocus"],
    },
  },
] as AppDefaultKeybindings;

vi.mock("@bb/shared-ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bb/shared-ui/button")>();
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      const label = props["aria-label"];
      if (
        typeof label === "string" &&
        label.startsWith("Record shortcut for ")
      ) {
        recorderButtonCalls.set(
          label,
          (recorderButtonCalls.get(label) ?? 0) + 1,
        );
      }
      return createElement(actual.Button, props);
    },
  };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  recorderButtonCalls.clear();
});

const keys = (key: string, held: Partial<AppShortcut> = {}): AppShortcut => ({
  key,
  mod: false,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  ...held,
});

function withPluginCommands(
  added: readonly { id: string; title: string; shortcut?: AppShortcut }[],
): Commands {
  const command = (id: string) => `plugin:test-shortcuts/${id}` as const;
  return {
    ...testCommands,
    groups: [
      ...testCommands.groups,
      {
        label: "Plugin commands",
        commands: added.map(({ id, title }) => ({
          command: command(id),
          label: title,
          description: "Plugin: test-shortcuts",
        })),
      },
    ],
    pluginDefaults: added.map(({ id, shortcut = null }) => ({
      command: command(id),
      desktopOnly: false,
      shortcut,
      when: { all: ["mainSurface"], none: ["modalOpen"] },
    })),
  };
}

async function show({
  commands = testCommands,
  isDesktop = false,
  member = false,
  overrides = [],
}: {
  commands?: Commands;
  isDesktop?: boolean;
  member?: boolean;
  overrides?: AppKeybindingOverrides;
} = {}) {
  const configWith = (next: AppKeybindingOverrides) => ({
    ...testConfig,
    generalSettings: defaultAppSettings,
    defaultKeybindings,
    keybindings: applyAppKeybindingOverrides(defaultKeybindings, next),
    keybindingOverrides: next,
  });
  const config = choiceOf(configWith(overrides));
  const saved = () => config.observe().getSnapshot().data.keybindingOverrides;
  const replaceKeyboard = vi.fn(async (next: AppKeybindingOverrides) => {
    act(() => config.set(configWith(next)));
    return next as never;
  });
  const updateGeneral = vi.fn(() => new Promise<never>(() => {}));
  await renderSection("keyboard", [
    fakeInApp(System, {
      observe: config.observe,
      settings: { replaceKeyboard, updateGeneral } as never,
    }),
    fakeInApp(LocalSettings, {
      commands: { observe: choiceOf(commands).observe },
      isDesktop,
      isMember: choiceOf(member),
    }),
  ]);
  await screen.findByRole("textbox", { name: "Search keyboard shortcuts" });
  return {
    replaceKeyboard,
    saved,
    settled: () =>
      waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: /^Record shortcut for New thread,/ })
            .matches(":disabled"),
        ).toBe(false),
      ),
    updateGeneral,
  };
}

const recorderOf = (label: string, shortcut: string) =>
  screen.getByRole("button", {
    name: `Record shortcut for ${label}, current shortcut ${shortcut}`,
  });

describe("keyboard settings", () => {
  it.each(["Reset shortcut for Open first plugin", "Reset all"])(
    "%s removes an explicit plugin default and restores conflict suppression",
    async (resetLabel) => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux");
      const shortcut = keys("i", { mod: true, shift: true });
      const { saved } = await show({
        commands: withPluginCommands([
          { id: "first", title: "Open first plugin", shortcut },
          { id: "second", title: "Open second plugin", shortcut },
        ]),
        overrides: [
          {
            command: "plugin:test-shortcuts/first",
            platform: "linux",
            shortcut,
          },
        ],
      });
      expect(recorderOf("Open first plugin", "Ctrl + Shift + I")).toBeTruthy();
      const reset = screen.getByRole("button", { name: resetLabel });
      expect(reset.hasAttribute("disabled")).toBe(false);
      fireEvent.click(reset);
      expect(saved()).toEqual([]);
      for (const label of ["Open first plugin", "Open second plugin"])
        expect(recorderOf(label, "unassigned")).toBeTruthy();
      expect(screen.getAllByText(/Default shortcut left unbound/)).toHaveLength(
        2,
      );
    },
  );

  it("resets a shared binding to each surface's defaults while preserving other platforms", async () => {
    const platform = vi
      .spyOn(navigator, "platform", "get")
      .mockReturnValue("MacIntel");
    const { saved } = await show({
      overrides: [
        { command: "thread.new", shortcut: keys("g", { mod: true }) },
        { command: "thread.new", platform: "windows", shortcut: null },
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Reset shortcut for New thread" }),
    );
    expect(recorderOf("New thread", "⇧ ⌘ O")).toBeTruthy();
    const overrides = saved();
    cleanup();
    await show({ overrides });
    expect(recorderOf("New thread", "⇧ ⌘ O")).toBeTruthy();
    cleanup();
    await show({ overrides, isDesktop: true });
    expect(recorderOf("New thread", "⌘ N")).toBeTruthy();
    cleanup();
    platform.mockReturnValue("Linux");
    await show({ overrides, isDesktop: true });
    expect(recorderOf("New thread", "Ctrl + G")).toBeTruthy();
    cleanup();
    platform.mockReturnValue("Win32");
    await show({ overrides, isDesktop: true });
    expect(recorderOf("New thread", "unassigned")).toBeTruthy();
  });

  it("keeps UI edits and both reset actions on the current platform", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const general = {
      command: "thread.new",
      shortcut: keys("g", { mod: true }),
    } as const;
    const mac = {
      command: "thread.new",
      platform: "mac",
      shortcut: null,
    } as const;
    const otherWindows = {
      command: "app.back",
      platform: "windows",
      shortcut: null,
    } as const;
    const sharedRename = { ...general, command: "thread.rename" } as const;
    const { saved, settled } = await show({
      overrides: [sharedRename, general, mac, otherWindows],
    });
    const recorder = recorderOf("New thread", "Ctrl + G");
    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "u", ctrlKey: true, shiftKey: true });
    expect(saved()).toEqual([
      sharedRename,
      general,
      mac,
      otherWindows,
      {
        command: "thread.new",
        platform: "windows",
        shortcut: expect.objectContaining({ key: "u", mod: true, shift: true }),
      },
    ]);
    await settled();
    fireEvent.click(
      screen.getByRole("button", { name: "Clear shortcut for New thread" }),
    );
    expect(saved()).toEqual([
      sharedRename,
      general,
      mac,
      otherWindows,
      { command: "thread.new", platform: "windows", shortcut: null },
    ]);
    await settled();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset shortcut for New thread" }),
    );
    expect(saved()).toEqual([
      sharedRename,
      mac,
      otherWindows,
      { ...general, platform: "linux" },
    ]);
    await settled();
    expect(recorderOf("New thread", "Ctrl + Shift + O")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Reset shortcut for New thread" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    expect(saved()).toEqual([
      mac,
      { ...general, platform: "linux" },
      { ...sharedRename, platform: "mac" },
      { ...sharedRename, platform: "linux" },
    ]);
    await settled();
    expect(recorderOf("Rename thread", "unassigned")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Reset all" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("puts Reset all in the page header", async () => {
    await show();
    expect(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Reset all",
      }),
    ).toBeTruthy();
  });

  it("ranks exact labels, label prefixes, label substrings, IDs, and descriptions in order", async () => {
    await show({
      commands: withPluginCommands([
        { id: "sidebar-open", title: "Open navigation" },
        { id: "tools", title: "Sidebar tools" },
        { id: "exact", title: "Sidebar" },
        { id: "settings", title: "Sidebar settings" },
      ]),
    });

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search keyboard shortcuts" }),
      {
        target: { value: "  SiDeBaR  " },
      },
    );

    const labels = screen
      .getAllByRole("button", { name: /^Record shortcut for / })
      .map(
        (recorder) =>
          recorder.getAttribute("aria-label")?.split(", current shortcut")[0],
      );
    expect(labels).toEqual([
      "Record shortcut for Sidebar",
      "Record shortcut for Sidebar tools",
      "Record shortcut for Sidebar settings",
      "Record shortcut for Toggle sidebar",
      "Record shortcut for Open navigation",
      "Record shortcut for Previous thread",
    ]);
  });

  it("finds commands by their shortcut keys and modifiers", async () => {
    await show();
    const search = screen.getByRole("textbox", {
      name: "Search keyboard shortcuts",
    });

    fireEvent.change(search, { target: { value: "escape" } });
    expect(recorderOf("Back to app", "Escape")).toBeDefined();
    expect(
      screen.queryByRole("button", {
        name: /^Record shortcut for New thread,/,
      }),
    ).toBeNull();

    fireEvent.change(search, { target: { value: "ctrl+shift+o" } });
    expect(recorderOf("New thread", "Ctrl + Shift + O")).toBeDefined();

    fireEvent.change(search, { target: { value: "ctrl+shift+u" } });
    expect(
      screen.getByText("No shortcuts match “ctrl+shift+u”."),
    ).toBeDefined();
  });

  it.each([",", "[", "]", "\\", "/", "+"])(
    "finds the literal %s key without matching unrelated modifier shortcuts",
    async (key) => {
      await show({
        overrides: [
          {
            command: "thread.new",
            platform: "linux",
            shortcut: keys(key, { mod: true }),
          },
        ],
      });
      const search = screen.getByRole("textbox", {
        name: "Search keyboard shortcuts",
      });

      for (const query of [key, `ctrl+${key}`]) {
        fireEvent.change(search, { target: { value: query } });
        expect(
          screen.getByRole("button", {
            name: /^Record shortcut for New thread,/,
          }),
        ).toBeDefined();
        expect(
          screen.queryByRole("button", {
            name: /^Record shortcut for Open thread 1,/,
          }),
        ).toBeNull();
      }
    },
  );

  it("restores category and command order when the search is cleared", async () => {
    await show();
    const labels = () =>
      screen
        .getAllByRole("button", { name: /^Record shortcut for / })
        .map((recorder) => recorder.getAttribute("aria-label"));
    const headings = () =>
      screen
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent);
    const before = [labels(), headings()];
    const search = screen.getByRole("textbox", {
      name: "Search keyboard shortcuts",
    });

    fireEvent.change(search, { target: { value: "sidebar" } });
    expect([labels(), headings()]).not.toEqual(before);
    fireEvent.change(search, { target: { value: "  " } });

    expect([labels(), headings()]).toEqual(before);
  });

  it("lists commands without defaults and persists bindings under stable plugin IDs", async () => {
    const { saved } = await show({
      commands: withPluginCommands([
        { id: "open", title: "Open plugin issue" },
      ]),
    });
    const recorder = recorderOf("Open plugin issue", "unassigned");
    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "i", ctrlKey: true, shiftKey: true });
    expect(saved()).toEqual([
      {
        command: "plugin:test-shortcuts/open",
        platform: "linux",
        shortcut: expect.objectContaining({ key: "i", mod: true, shift: true }),
      },
    ]);
  });

  it("explains when a plugin default conflicts with a core shortcut", async () => {
    await show({
      commands: withPluginCommands([
        {
          id: "open",
          title: "Open plugin issue",
          shortcut: keys("o", { mod: true, shift: true }),
        },
      ]),
    });
    expect(
      screen.getByText(
        /Default shortcut left unbound: also used by New thread/,
      ),
    ).toBeTruthy();
    expect(recorderOf("Open plugin issue", "unassigned")).toBeTruthy();
  });

  it("records, clears, and resets a command shortcut", async () => {
    const { saved, settled } = await show();
    const defaults = screen.getByLabelText("Default shortcuts for New thread");
    const webGroup = within(defaults).getByText("Web").parentElement;
    const webDefault = within(webGroup!).getByText("Ctrl + Shift + O");
    expect(webDefault.tagName).toBe("KBD");
    expect(webDefault.getAttribute("aria-hidden")).toBe("false");
    const desktopGroup = within(defaults).getByText("Desktop").parentElement;
    expect(within(desktopGroup!).getByText("Ctrl + N")).toBeDefined();
    expect(within(defaults).queryByText("macOS web")).toBeNull();
    expect(within(defaults).queryByText("Windows/Linux web")).toBeNull();
    const recorder = recorderOf("New thread", "Ctrl + Shift + O");
    const recorderShortcut = within(recorder).getByText("Ctrl + Shift + O");
    expect(recorderShortcut.tagName).toBe("KBD");
    expect(recorderShortcut.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(recorder);
    expect(screen.getByText("Press keys")).toBeDefined();
    fireEvent.keyDown(recorder, {
      key: "U",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(saved()).toEqual([
      {
        command: "thread.new",
        platform: "linux",
        shortcut: keys("u", { mod: true, shift: true }),
      },
    ]);
    await settled();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Clear shortcut for New thread",
      }),
    );
    expect(saved()).toEqual([
      { command: "thread.new", shortcut: null, platform: "linux" },
    ]);
    await settled();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset shortcut for New thread",
      }),
    );
    expect(saved()).toEqual([]);
  });

  it("lets users assign a command that has no default shortcut", async () => {
    const { saved } = await show();
    const recorder = recorderOf("Rename thread", "unassigned");
    expect(recorder.hasAttribute("disabled")).toBe(false);
    expect(within(recorder).getByText("Unassigned")).toBeDefined();

    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, {
      key: "R",
      ctrlKey: true,
      shiftKey: true,
    });

    expect(saved()).toEqual([
      {
        command: "thread.rename",
        platform: "linux",
        shortcut: keys("r", { mod: true, shift: true }),
      },
    ]);
  });

  it("keeps unaffected shortcut controls stable while saving", async () => {
    const { replaceKeyboard } = await show();
    const pending = createDeferredPromise<never>();
    replaceKeyboard.mockReturnValue(pending.promise);
    const recorder = recorderOf("New thread", "Ctrl + Shift + O");
    fireEvent.click(recorder);
    recorderButtonCalls.clear();
    fireEvent.keyDown(recorder, { key: "U", ctrlKey: true, shiftKey: true });
    expect([...recorderButtonCalls.keys()]).toEqual([
      "Record shortcut for New thread, current shortcut Ctrl + Shift + U",
    ]);
    expect(recorder.matches(":disabled")).toBe(true);
    expect(recorder.closest('[aria-busy="true"]')).not.toBeNull();
    expect(
      recorderOf("Rename thread", "unassigned").closest('[aria-busy="true"]'),
    ).toBeNull();
    await act(async () => pending.resolve(undefined as never));
    expect(recorder.matches(":disabled")).toBe(false);
    expect(recorder.closest('[aria-busy="true"]')).toBeNull();
  });

  it("asks before replacing a conflicting assignment and supports cancel", async () => {
    const { replaceKeyboard, saved, settled } = await show();
    const newThreadRecorder = recorderOf("New thread", "Ctrl + Shift + O");
    fireEvent.click(newThreadRecorder);
    fireEvent.keyDown(newThreadRecorder, {
      key: "U",
      ctrlKey: true,
      shiftKey: true,
    });
    await settled();

    const jumpRecorder = recorderOf("Open thread 1", "Ctrl + Shift + 1");
    fireEvent.click(jumpRecorder);
    fireEvent.keyDown(jumpRecorder, {
      key: "U",
      ctrlKey: true,
      shiftKey: true,
    });

    expect(screen.getByRole("alert").textContent).toContain("New thread");
    expect(replaceKeyboard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(jumpRecorder);
    fireEvent.keyDown(jumpRecorder, {
      key: "U",
      ctrlKey: true,
      shiftKey: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Replace binding" }));
    expect(saved()).toEqual(
      expect.arrayContaining([
        { command: "thread.new", shortcut: null, platform: "linux" },
        {
          command: "thread.jump.1",
          platform: "linux",
          shortcut: expect.objectContaining({ key: "u" }),
        },
      ]),
    );
  });

  it("rolls reset-all draft state back when saving fails", async () => {
    const { replaceKeyboard } = await show({
      overrides: [
        {
          command: "thread.new",
          platform: "linux",
          shortcut: keys("u", { mod: true, shift: true }),
        },
      ],
    });
    const pending = createDeferredPromise<never>();
    replaceKeyboard.mockReturnValue(pending.promise);

    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    expect(replaceKeyboard).toHaveBeenLastCalledWith([]);
    expect(recorderOf("New thread", "Ctrl + Shift + O")).toBeDefined();

    const error = new Error("offline");
    await act(async () => pending.reject(error));

    expect(recorderOf("New thread", "Ctrl + Shift + U")).toBeDefined();
    expect(showErrorToast).toHaveBeenCalledExactlyOnceWith({
      error,
      fallbackMessage: "Failed to update keyboard shortcuts.",
    });
  });

  it("selects the active desktop shortcut from the displayed surface defaults", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await show({ isDesktop: true });

    const defaults = screen.getByLabelText(
      "Default shortcuts for Open thread 1",
    );
    const webGroup = within(defaults).getByText("Web").parentElement;
    expect(within(webGroup!).getByText("⌃ 1")).toBeDefined();
    const desktopGroup = within(defaults).getByText("Desktop").parentElement;
    expect(within(desktopGroup!).getByText("⌘ 1")).toBeDefined();
    expect(recorderOf("Open thread 1", "⌘ 1")).toBeDefined();
  });

  it("turns the keyboard hints on at once", async () => {
    const { updateGeneral } = await show();
    const hints = screen.getByRole("switch", {
      name: "Show keyboard hints when holding CMD / Control",
    });
    const shown = String(defaultAppSettings.showKeyboardHints);
    expect(hints.getAttribute("aria-checked")).toBe(shown);
    fireEvent.click(hints);
    await waitFor(() =>
      expect(hints.getAttribute("aria-checked")).not.toBe(shown),
    );
    expect(updateGeneral).toHaveBeenCalledTimes(1);
  });

  it("shows a member the shortcuts, without changing them", async () => {
    await show({ member: true });
    expect(
      recorderOf("New thread", "Ctrl + Shift + O").matches(":disabled"),
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("switch", {
        name: "Show keyboard hints when holding CMD / Control",
      }).disabled,
    ).toBe(true);
  });
});
