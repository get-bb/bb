// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { BbDesktopBrowserShortcutHandler } from "@bb/desktop-contract";
import {
  pluginCommandId,
  type AppKeybinding,
  type KeyboardCommandId,
} from "@bb/domain";
import { afterEach, expect, it, vi } from "vitest";
import { AppCommandProvider, useAppCommandHandler } from "./AppCommandProvider";

const RENAME = pluginCommandId("example", "rename");
const PAGE = pluginCommandId("example", "page");
const BARE = pluginCommandId("example", "bare");
const JUMP = "thread.jump.2";
const BROWSER = "browser.focusLocation";

function invokeRename(key: string) {
  const mac = navigator.platform.includes("Mac");
  state.onBrowserShortcut?.({
    command: RENAME,
    input: {
      key,
      code: "Key" + key.toUpperCase(),
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey: false,
      altKey: false,
    },
  });
}

const state = vi.hoisted(() => ({
  keybindings: [] as AppKeybinding[],
  publish: vi.fn(),
  onBrowserShortcut: undefined as BbDesktopBrowserShortcutHandler | undefined,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({}),
}));
vi.mock("@/hooks/usePluginCommandBindings", () => ({
  usePluginCommandBindings: () => ({
    keybindings: state.keybindings,
    defaults: [],
  }),
}));
vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () => ({
    setBrowserShortcuts: state.publish,
    onBrowserShortcut: (listener: BbDesktopBrowserShortcutHandler) => {
      state.onBrowserShortcut = listener;
      return () => {
        state.onBrowserShortcut = undefined;
      };
    },
  }),
}));

function binding(
  command: KeyboardCommandId,
  key: string,
  { mod = true, page = false } = {},
): AppKeybinding {
  return {
    command,
    shortcut: {
      key,
      mod,
      alt: false,
      control: false,
      meta: false,
      shift: false,
    },
    desktopOnly: false,
    when: {
      all: page ? ["mainSurface", "pluginPage"] : ["mainSurface"],
      none: ["modalOpen"],
    },
  };
}

function Handler({
  command,
  available,
  run,
}: {
  command: KeyboardCommandId;
  available?: boolean;
  run: () => boolean;
}) {
  useAppCommandHandler(command, run, 0, true, () => available ?? true);
  return null;
}

afterEach(() => {
  cleanup();
  state.keybindings = [];
  state.publish.mockClear();
});

it("publishes available window shortcuts and replaces them on rebind or removal", async () => {
  const run = vi.fn(() => true);
  const rename = binding(RENAME, "r");
  const jump = binding(JUMP, "2");
  const browser = binding(BROWSER, "l");
  state.keybindings = [
    rename,
    jump,
    binding(PAGE, "p", { page: true }),
    binding(BARE, "b", { mod: false }),
    browser,
  ];
  const window = (available: boolean) => (
    <AppCommandProvider>
      <Handler command={RENAME} available={available} run={run} />
      <Handler command={JUMP} run={run} />
      <Handler command={PAGE} run={run} />
      <Handler command={BARE} run={run} />
      <Handler command={BROWSER} run={run} />
    </AppCommandProvider>
  );
  const view = render(window(false));
  await waitFor(() =>
    expect(state.publish).toHaveBeenLastCalledWith([
      { command: null, shortcut: rename.shortcut },
      { command: JUMP, shortcut: jump.shortcut },
      { command: null, shortcut: browser.shortcut },
    ]),
  );
  view.rerender(window(true));
  await waitFor(() =>
    expect(state.publish).toHaveBeenLastCalledWith([
      { command: RENAME, shortcut: rename.shortcut },
      { command: JUMP, shortcut: jump.shortcut },
      { command: null, shortcut: browser.shortcut },
    ]),
  );
  act(() => invokeRename("r"));
  expect(run).toHaveBeenCalledOnce();

  const rebound = binding(RENAME, "g");
  state.keybindings = [rebound];
  view.rerender(window(true));
  await waitFor(() =>
    expect(state.publish).toHaveBeenLastCalledWith([
      { command: RENAME, shortcut: rebound.shortcut },
    ]),
  );
  act(() => invokeRename("r"));
  expect(run).toHaveBeenCalledOnce();
  act(() => invokeRename("g"));
  expect(run).toHaveBeenCalledTimes(2);
  state.keybindings = [];
  view.rerender(window(true));
  await waitFor(() => expect(state.publish).toHaveBeenLastCalledWith([]));
  act(() => invokeRename("g"));
  expect(run).toHaveBeenCalledTimes(2);
});

it("withdraws shortcuts behind a modal and rechecks dispatch before running them", async () => {
  const run = vi.fn(() => true);
  const rename = binding(RENAME, "r");
  state.keybindings = [rename];
  render(
    <AppCommandProvider>
      <Handler command={RENAME} run={run} />
    </AppCommandProvider>,
  );
  await waitFor(() =>
    expect(state.publish).toHaveBeenLastCalledWith([
      { command: RENAME, shortcut: rename.shortcut },
    ]),
  );

  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("data-state", "open");
  act(() => {
    document.body.append(modal);
    invokeRename("r");
  });
  expect(run).not.toHaveBeenCalled();
  await waitFor(() => expect(state.publish).toHaveBeenLastCalledWith([]));
  act(() => modal.remove());
  await waitFor(() =>
    expect(state.publish).toHaveBeenLastCalledWith([
      { command: RENAME, shortcut: rename.shortcut },
    ]),
  );
});
