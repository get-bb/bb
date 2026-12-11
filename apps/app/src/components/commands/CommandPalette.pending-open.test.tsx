// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  defaultExperiments,
  type AppCommandId,
  type AppKeybinding,
} from "@bb/domain";
import { AppCommandProvider } from "./AppCommandProvider";
import { CommandPalette } from "./CommandPalette";
import { settleLazyModules } from "@/test/lazy-modules";

function binding(
  command: AppCommandId,
  key: string,
  shift: boolean,
): AppKeybinding {
  return {
    command,
    desktopOnly: false,
    shortcut: {
      key,
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  };
}

const KEYBINDINGS = [
  binding("palette.open", "p", true),
  binding("thread.new", "o", true),
];

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: defaultAppSettings,
      experiments: defaultExperiments,
      keybindingOverrides: [],
      keybindings: KEYBINDINGS,
      defaultKeybindings: KEYBINDINGS,
    },
  }),
}));

vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () => null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("@/lib/app-query-client", () => ({
  appQueryClient: { fetchQuery: () => Promise.resolve([]) },
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function press(key: string) {
  fireEvent.keyDown(document.activeElement ?? window, {
    key,
    ctrlKey: true,
    shiftKey: true,
  });
}

function renderPalette() {
  render(
    <MemoryRouter>
      <AppCommandProvider>
        <button type="button">origin</button>
        <CommandPalette threadId={null} projectId={null} />
      </AppCommandProvider>
    </MemoryRouter>,
  );
  const origin = screen.getByRole("button", { name: "origin" });
  origin.focus();
  return origin;
}

it("opens on a shortcut pressed before the dialog downloads", async () => {
  const origin = renderPalette();
  await act(async () => {});

  press("p");
  expect(screen.queryByRole("dialog")).toBeNull();
  await settleLazyModules();
  const combobox = screen.getByRole("combobox", { name: "Search commands" });
  expect(document.activeElement).toBe(combobox);

  fireEvent.keyDown(combobox, { key: "Escape" });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(origin);
  });
});
