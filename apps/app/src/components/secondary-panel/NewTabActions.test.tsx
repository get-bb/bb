// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPluginLogoStoreForTest } from "@/lib/plugin-logos";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import type { PluginPanelActionEntry } from "@/components/plugin/PluginPanelActions";
import { setCompactSidebarDrawerShowing } from "@/components/ui/sidebar-mobile-drawer-visibility";
import {
  matchNewTabActions,
  NewTabActions,
  useNewTabActions,
  type NewTabAction,
  type UseNewTabActionsArgs,
} from "./NewTabActions";
import { newTabActionOrderAtom } from "./newTabActionsAtoms";

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandShortcut: () => null,
  useAppCommandShortcuts: (commands: readonly string[]) =>
    new Map(
      commands.map((command) => [
        command,
        { label: `keys for ${command}`, ariaKeyshortcuts: "Control+K" },
      ]),
    ),
  useIsAppCommandModifierHeld: () => false,
}));

const START_TERMINAL_ID = "file-search-result-start-terminal";

function pluginAction(id: string, title: string): PluginPanelActionEntry {
  return {
    id: `plugin-action:${id}`,
    pluginId: id,
    icon: null,
    title,
    onSelect: () => undefined,
  };
}

const sideChat = pluginAction("side-chat", "Start side chat");
const quickstart = pluginAction("quickstart", "Quickstart");

function ActionsHarness(props: UseNewTabActionsArgs) {
  return <NewTabActions actions={useNewTabActions(props)} />;
}

function renderActions(
  storedOrder: string[],
  pluginActions: PluginPanelActionEntry[],
) {
  const store = createStore();
  store.set(newTabActionOrderAtom, storedOrder);
  return render(
    <Provider store={store}>
      <ActionsHarness
        onStartTerminal={() => undefined}
        pluginActions={pluginActions}
      />
    </Provider>,
  );
}

function actionLabels(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "")
    .filter((label) => label.length > 0);
}

afterEach(() => {
  cleanup();
  resetPluginLogoStoreForTest();
  setCompactSidebarDrawerShowing(false);
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("matchNewTabActions", () => {
  const actions = [
    "Open browser",
    "Start terminal",
    "Changes",
    "PR",
    "Review",
    "Start side chat",
  ].map((label): NewTabAction => ({
    id: label,
    icon: null,
    label,
    disabled: false,
    shortcut: null,
    trailing: null,
    onSelect: () => undefined,
  }));
  const labels = (query: string) =>
    matchNewTabActions(actions, query).map((action) => action.label);

  it.each([
    ["terminal", ["Start terminal"]],
    ["REVIEW", ["Review"]],
    ["start", ["Start terminal", "Start side chat"]],
    ["chat side", ["Start side chat"]],
    ["st ch", ["Start side chat"]],
  ])("matches word prefixes of %j", (query, expected) => {
    expect(labels(query)).toEqual(expected);
  });

  it.each(["src", "erminal", "  ", "terminal x"])(
    "leaves file queries like %j to file search",
    (query) => {
      expect(labels(query)).toEqual([]);
    },
  );
});

describe("NewTabActions", () => {
  it("renders built-in and plugin actions in the order the user saved", () => {
    renderActions([sideChat.id, START_TERMINAL_ID], [sideChat]);

    expect(actionLabels()).toEqual(["Start side chat", "Start terminal"]);
  });

  it("shows a plugin action's shortcut and trailing component", () => {
    renderActions(
      [],
      [
        {
          ...sideChat,
          command: "plugin:side-chat/open",
          trailing: <button type="button">Pick machine</button>,
        },
      ],
    );

    expect(
      screen
        .getByRole("button", { name: /^Start side chat/ })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+K");
    expect(screen.getByRole("button", { name: "Pick machine" })).toBeTruthy();
  });

  it("appends an action the saved order has never seen", () => {
    renderActions([sideChat.id, START_TERMINAL_ID], [sideChat, quickstart]);

    expect(actionLabels()).toEqual([
      "Start side chat",
      "Start terminal",
      "Quickstart",
    ]);
  });

  it("installs touch reorder on a compact viewport while the sidebar drawer is closed", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: true,
        media: COMPACT_VIEWPORT_QUERY,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    setCompactSidebarDrawerShowing(false);
    const addSpy = vi.spyOn(window, "addEventListener");

    renderActions([], [sideChat]);

    const touchMoveInstalls = addSpy.mock.calls.filter(
      ([type]) => type === "touchmove",
    );
    expect(touchMoveInstalls).toHaveLength(1);
    expect(touchMoveInstalls[0]?.[2]).toEqual({
      capture: false,
      passive: false,
    });
  });

  it.each([
    { shape: "a non-array", stored: {} },
    { shape: "a non-string entry", stored: ["side-chat", 7] },
  ])("uses the default order after stored data has $shape", ({ stored }) => {
    window.localStorage.setItem(
      "bb.newTab.actionOrder",
      JSON.stringify(stored),
    );
    const store = createStore();

    render(
      <Provider store={store}>
        <ActionsHarness
          onStartTerminal={() => undefined}
          pluginActions={[sideChat]}
        />
      </Provider>,
    );

    expect(store.get(newTabActionOrderAtom)).toEqual([]);
    expect(actionLabels()).toEqual(["Start terminal", "Start side chat"]);
  });
});
