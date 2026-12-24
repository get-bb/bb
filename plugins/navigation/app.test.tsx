// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ExperimentalBadge,
  ExperimentalSidebarNavigationItem,
  ExperimentalSidebarNavigationProps,
} from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));
const rail = app.experimentalSidebarNavigations.find(
  (registration) => registration.id === "rail",
);
const topList = app.experimentalSidebarNavigations.find(
  (registration) => registration.id === "top-list",
);
if (!rail || !topList) throw new Error("navigation providers not registered");
const RailHeader = rail.headerComponent;
if (!RailHeader) throw new Error("Rail registers no header");

function hostItem(
  id: string,
  label: string,
  action: ExperimentalSidebarNavigationItem["action"],
  overrides: Partial<ExperimentalSidebarNavigationItem> = {},
): ExperimentalSidebarNavigationItem {
  return {
    id,
    label,
    icon: { kind: "host", name: "extensions" },
    action,
    isDisabled: false,
    isVisible: true,
    isLoading: false,
    pluginId: null,
    shortcut: null,
    badge: null,
    ...overrides,
  };
}

function panelItem(
  pluginId: string,
  panelId: string,
  label: string,
  overrides: Partial<ExperimentalSidebarNavigationItem> = {},
): ExperimentalSidebarNavigationItem {
  return {
    id: `${pluginId}/${panelId}`,
    label,
    icon: { kind: "plugin", pluginId, icon: "BookOpen" },
    action: { kind: "open-plugin-panel", pluginId, panelId },
    isDisabled: false,
    isVisible: true,
    isLoading: false,
    pluginId,
    shortcut: null,
    badge: null,
    ...overrides,
  };
}

const NEW_THREAD = hostItem(
  "__bb__/new-thread",
  "New thread",
  { kind: "new-thread" },
  { shortcut: { label: "⌘N", ariaKeyShortcuts: "Meta+N" } },
);
const SEARCH = hostItem(
  "__bb__/search-threads",
  "Search threads",
  { kind: "search-threads" },
  { isVisible: false },
);
const PLUGINS = hostItem("__bb__/extensions", "Plugins", {
  kind: "open-extensions",
});
const DOCS = panelItem("garden", "docs", "Docs");
const ALERTS = panelItem("garden", "alerts", "Alerts");

function props(
  placement: ExperimentalSidebarNavigationProps["placement"],
): ExperimentalSidebarNavigationProps {
  return {
    isCompactViewport: false,
    placement,
    experimental_Original: () => null,
  };
}

function renderRail(
  items: readonly ExperimentalSidebarNavigationItem[],
  activeItemId: string | null = null,
  overrides: {
    experimental_sidebarOpen?: boolean;
    experimental_sidebarPanelItemId?: string | null;
  } = {},
) {
  return renderSlot(rail!, props("rail"), {
    sidebarNavigation: {
      items,
      activeItemId,
      isHomeActive: activeItemId === null,
      ...overrides,
    },
  });
}

function renderTopList(
  items: readonly ExperimentalSidebarNavigationItem[],
  activeItemId: string | null = null,
) {
  return renderSlot(topList!, props("list"), {
    sidebarNavigation: { items, activeItemId },
  });
}

function badgeOf(element: HTMLElement): HTMLElement | null {
  return element.querySelector<HTMLElement>("[data-nav-rail-badge]");
}

function withBadge(
  item: ExperimentalSidebarNavigationItem,
  badge: ExperimentalBadge,
  overrides: Partial<ExperimentalSidebarNavigationItem> = {},
): ExperimentalSidebarNavigationItem {
  return { ...item, badge, ...overrides };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("Rail", () => {
  it("requests split navigation through the host on a modifier click", () => {
    const view = renderRail([NEW_THREAD, PLUGINS, DOCS]);

    fireEvent.click(screen.getByRole("button", { name: "Docs" }), {
      metaKey: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
    fireEvent.click(screen.getByRole("button", { name: "Plugins" }), {
      metaKey: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: "Home" }), {
      ctrlKey: true,
    });

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: DOCS.id, target: "split" },
      { method: "activate", itemId: PLUGINS.id, target: "current" },
      { method: "activate", itemId: PLUGINS.id, target: "split" },
      { method: "goHome", target: "current" },
      { method: "goHome", target: "tab" },
    ]);
  });

  it("marks More with the strongest tone hidden under it and lists the hidden badges in its name", () => {
    renderRail([
      PLUGINS,
      withBadge(DOCS, { count: 2, label: "2 drafts" }, { isVisible: false }),
      withBadge(
        ALERTS,
        { tone: "warning", label: "1 due today" },
        { isVisible: false },
      ),
    ]);

    const more = screen.getByRole("button", {
      name: "More, Docs: 2 drafts, Alerts: 1 due today",
    });
    expect(badgeOf(more)?.dataset.navBadgeTone).toBe("warning");
  });

  it("offers plugin actions only on plugin destinations", async () => {
    const view = renderRail([PLUGINS, DOCS]);

    fireEvent.contextMenu(screen.getByRole("button", { name: "Plugins" }));
    const hostMenu = await screen.findByRole("menu", {
      name: "Plugins options",
    });
    expect(
      within(hostMenu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Hide from rail", "Customize navigation"]);
    fireEvent.click(
      within(hostMenu).getByRole("menuitem", { name: "Hide from rail" }),
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "Docs" }));
    const panelMenu = await screen.findByRole("menu", {
      name: "Docs panel options",
    });
    fireEvent.click(
      within(panelMenu).getByRole("menuitem", { name: "View details" }),
    );

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "setVisible", itemId: PLUGINS.id, isVisible: false },
      { method: "openDetails", itemId: DOCS.id },
    ]);
  });

  it("lets rail plugin items opt into opening in the sidebar and toggles collapse on repeat clicks", async () => {
    const view = renderRail([PLUGINS, DOCS, ALERTS]);

    fireEvent.contextMenu(screen.getByRole("button", { name: "Docs" }));
    const panelMenu = await screen.findByRole("menu", {
      name: "Docs panel options",
    });
    fireEvent.click(
      within(panelMenu).getByRole("menuitem", { name: "Open in sidebar" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Alerts" }));
    fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    fireEvent.click(screen.getByRole("button", { name: "Docs" }), {
      metaKey: true,
    });

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      {
        method: "experimental_openInSidebar",
        itemId: DOCS.id,
        threadOpenPolicy: "preserve-threads",
      },
      { method: "activate", itemId: ALERTS.id, target: "current" },
      {
        method: "experimental_openInSidebar",
        itemId: DOCS.id,
        threadOpenPolicy: "preserve-threads",
      },
      { method: "activate", itemId: DOCS.id, target: "split" },
    ]);

    cleanup();

    const hostedOpen = renderRail([PLUGINS, DOCS], null, {
      experimental_sidebarOpen: true,
      experimental_sidebarPanelItemId: DOCS.id,
    });
    expect(
      screen.getByRole("button", { name: "Docs" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("button", { name: "Home" }).getAttribute("aria-current"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(hostedOpen.inspection.sidebarNavigationCalls).toEqual([
      { method: "experimental_setSidebarOpen", open: false },
      { method: "experimental_openInSidebar", itemId: null },
      { method: "goHome", target: "current" },
    ]);

    cleanup();

    const hostedCollapsed = renderRail([PLUGINS, DOCS], null, {
      experimental_sidebarOpen: false,
      experimental_sidebarPanelItemId: DOCS.id,
    });
    fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    expect(hostedCollapsed.inspection.sidebarNavigationCalls).toEqual([
      { method: "experimental_setSidebarOpen", open: true },
    ]);

    fireEvent.contextMenu(screen.getByRole("button", { name: "Docs" }));
    const uncheckMenu = await screen.findByRole("menu", {
      name: "Docs panel options",
    });
    fireEvent.click(
      within(uncheckMenu).getByRole("menuitem", { name: "Open in sidebar" }),
    );
    expect(hostedCollapsed.inspection.sidebarNavigationCalls.at(-1)).toEqual({
      method: "experimental_openInSidebar",
      itemId: null,
    });
  });
});

describe("Rail header", () => {
  function renderHeader(
    items: readonly ExperimentalSidebarNavigationItem[],
    isShortcutModifierHeld = false,
  ) {
    return renderSlot(
      { component: RailHeader! },
      { width: 200, controlSize: 28, isCompactViewport: false },
      { sidebarNavigation: { items, isShortcutModifierHeld } },
    );
  }

  it("draws New thread even when it is hidden from the rail", () => {
    const view = renderHeader([{ ...NEW_THREAD, isVisible: false }, PLUGINS]);

    fireEvent.click(screen.getByRole("button", { name: "New thread (⌘N)" }));

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: NEW_THREAD.id, target: "current" },
    ]);
  });
});

describe("Top list", () => {
  it("shows More only when something is hidden, and activates hidden items from it", async () => {
    renderTopList([NEW_THREAD, PLUGINS]);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    cleanup();

    const view = renderTopList([NEW_THREAD, SEARCH, PLUGINS]);
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Search threads" }),
    );

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: SEARCH.id, target: "current" },
    ]);
  });

  it("hides a row from its options button", async () => {
    const view = renderTopList([NEW_THREAD, DOCS]);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Docs panel options" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Hide from sidebar" }),
    );

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "setVisible", itemId: DOCS.id, isVisible: false },
    ]);
  });
});
