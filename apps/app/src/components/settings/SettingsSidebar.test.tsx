// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAppKeybindingOverrides,
  defaultAppSettings,
  type AppDefaultKeybindings,
  type AppKeybindingOverrides,
} from "@bb/domain";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { readSettingsSearchAnchor } from "@/lib/settings-sections";
import { ALL_SETTINGS_SECTIONS } from "@/test/fixtures/all-settings-sections";
import {
  SettingsSidebarContent,
  type SettingsSidebarPluginSettingSearch,
} from "./SettingsSidebar";

const SETTINGS_SEARCH_BINDINGS: AppDefaultKeybindings = [
  {
    command: "settings.search",
    desktopOnly: false,
    shortcut: {
      key: "/",
      mod: false,
      meta: false,
      control: false,
      alt: false,
      shift: false,
    },
    when: {
      all: ["mainSurface", "settingsPage"],
      none: ["modalOpen", "editableFocus"],
    },
  },
];

const testState = vi.hoisted(() => ({
  overrides: [] as AppKeybindingOverrides,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: { ...defaultAppSettings, showKeyboardHints: false },
      defaultKeybindings: SETTINGS_SEARCH_BINDINGS,
      keybindings: applyAppKeybindingOverrides(
        SETTINGS_SEARCH_BINDINGS,
        testState.overrides,
      ),
      keybindingOverrides: testState.overrides,
    },
  }),
}));

vi.mock("@/lib/bb-desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bb-desktop")>()),
  getBbDesktopInfo: () => null,
}));

const configurablePlugin = {
  hasSettingsForm: true,
  icon: null,
  id: "linear",
  label: "Linear",
};

const linearApiKeySetting = {
  description: "Used to read and update issues.",
  key: "apiKey",
  label: "API key",
  pluginId: "linear",
};

interface RenderSidebarOptions {
  activePluginId?: string | null;
  pluginSettingSearch?: Partial<SettingsSidebarPluginSettingSearch>;
}

function LocationProbe() {
  const location = useLocation();
  return (
    <div
      data-testid="location"
      data-anchor={readSettingsSearchAnchor(location.state) ?? ""}
    >
      {location.pathname}
    </div>
  );
}

function sidebarTree({
  activePluginId = null,
  pluginSettingSearch,
}: RenderSidebarOptions = {}) {
  return (
    <MemoryRouter initialEntries={["/settings"]}>
      <LocationProbe />
      <RouteNavigationProvider>
        <AppCommandProvider>
          <SidebarProvider>
            <SettingsSidebarContent
              backTo={null}
              isResizing={false}
              navigation={{
                activePluginId,
                activeSection: activePluginId === null ? "general" : null,
                pluginEntries: [configurablePlugin],
                sections: ALL_SETTINGS_SECTIONS,
              }}
              onResizeMouseDown={() => {}}
              pluginSettingSearch={{
                entries: [linearApiKeySetting],
                isLoading: false,
                onActivate: () => {},
                ...pluginSettingSearch,
              }}
              hiddenSettings={{}}
            />
          </SidebarProvider>
        </AppCommandProvider>
      </RouteNavigationProvider>
    </MemoryRouter>
  );
}

function renderSidebar(options?: RenderSidebarOptions) {
  const { wrapper } = createQueryClientTestHarness();
  return render(sidebarTree(options), { wrapper });
}

afterEach(cleanup);

function searchInput(): HTMLElement {
  return screen.getByRole("combobox", { name: "Search settings" });
}

function search(query: string): HTMLElement {
  const input = searchInput();
  fireEvent.change(input, { target: { value: query } });
  return input;
}

function pressKey(target: EventTarget, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function resultNames(): (string | null)[] {
  return screen.getAllByRole("option").map((option) => option.textContent);
}

describe("SettingsSidebarContent rows", () => {
  it("marks the open page and opens another one from its row", () => {
    renderSidebar();
    expect(
      screen
        .getByRole("link", { name: "General" })
        .getAttribute("aria-current"),
    ).toBe("page");

    fireEvent.click(screen.getByRole("link", { name: "Keyboard" }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/keyboard",
    );

    fireEvent.click(screen.getByRole("link", { name: "Linear" }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/plugins/linear",
    );
  });
});

describe("SettingsSidebarContent search", () => {
  it("opens the highlighted setting with Enter and returns to the section list", () => {
    renderSidebar();
    const input = search("theme");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      screen.getAllByRole("option")[1]?.id,
    );
    fireEvent.keyDown(input, { key: "Enter" });

    const location = screen.getByTestId("location");
    expect(location.textContent).toBe("/settings/appearance");
    expect(location.dataset.anchor).toBe("Palette");
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: "General" })).toBeDefined();
  });

  it("wraps from the first result to the last with ArrowUp", () => {
    renderSidebar();
    const input = search("theme");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByTestId("location").dataset.anchor).toBe("Palette");
  });

  it("opens a clicked result, including a plugin settings page", () => {
    renderSidebar();
    search("linear");
    fireEvent.click(screen.getByRole("option", { name: /^Linear/ }));

    const location = screen.getByTestId("location");
    expect(location.textContent).toBe("/settings/plugins/linear");
    expect(location.dataset.anchor).toBe("");
  });

  it("opens a setting inside a plugin's page and carries its anchor", () => {
    renderSidebar();
    search("api key");
    expect(resultNames()).toEqual(["API keyLinear"]);
    fireEvent.click(screen.getByRole("option", { name: /API key/ }));

    const location = screen.getByTestId("location");
    expect(location.textContent).toBe("/settings/plugins/linear");
    expect(location.dataset.anchor).toBe("API key");
  });

  it("asks for plugin settings when the field is first focused", () => {
    const onActivate = vi.fn();
    renderSidebar({ pluginSettingSearch: { onActivate } });
    expect(onActivate).not.toHaveBeenCalled();

    fireEvent.focus(searchInput());
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("holds back the empty message while plugin settings are still loading", () => {
    const { rerender } = renderSidebar({
      pluginSettingSearch: { entries: [], isLoading: true },
    });
    search("api key");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("option")).toBeNull();

    rerender(
      sidebarTree({ pluginSettingSearch: { entries: [], isLoading: false } }),
    );
    expect(screen.getByRole("status").textContent).toBe("No settings found");
  });

  it("clears the query with Escape without letting the key leave Settings", () => {
    renderSidebar();
    const input = search("theme");

    expect(pressKey(input, "Escape").defaultPrevented).toBe(true);
    expect(screen.getByRole("link", { name: "General" })).toBeDefined();
    expect(pressKey(input, "Escape").defaultPrevented).toBe(false);
  });

  it("focuses the field with / unless the key was typed into another input", () => {
    renderSidebar();
    const other = document.createElement("input");
    document.body.append(other);
    try {
      fireEvent.keyDown(other, { key: "/" });
      expect(document.activeElement).not.toBe(searchInput());

      expect(pressKey(document.body, "/").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(searchInput());
    } finally {
      other.remove();
    }
  });

  it("follows a rebind of the search shortcut in its key and its label", () => {
    testState.overrides = [
      {
        command: "settings.search",
        shortcut: {
          key: "s",
          mod: false,
          meta: false,
          control: false,
          alt: false,
          shift: false,
        },
      },
    ];
    try {
      renderSidebar();
      expect(screen.getByText("S")).toBeDefined();

      expect(pressKey(document.body, "/").defaultPrevented).toBe(false);
      expect(document.activeElement).not.toBe(searchInput());
      expect(pressKey(document.body, "s").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(searchInput());
    } finally {
      testState.overrides = [];
    }
  });
});
