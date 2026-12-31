// @vitest-environment jsdom

import { showBack } from "./app/BackAction.js";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Badge, SidebarNavigationItem } from "@get-bb/plugin/ui";
import type { ExperimentalSidebarNavigationProps } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";

const app = await loadPluginApp(() => import("./app"), {
  pluginId: "navigation",
});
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
  action: SidebarNavigationItem["action"],
  overrides: Partial<SidebarNavigationItem> = {},
): SidebarNavigationItem {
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
  overrides: Partial<SidebarNavigationItem> = {},
): SidebarNavigationItem {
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
  items: readonly SidebarNavigationItem[],
  activeItemId: string | null = null,
) {
  return renderSlot(rail!, props("rail"), {
    sidebarNavigation: {
      items,
      activeItemId,
      isHomeActive: activeItemId === null,
    },
  });
}

function renderTopList(
  items: readonly SidebarNavigationItem[],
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
  item: SidebarNavigationItem,
  badge: Badge,
  overrides: Partial<SidebarNavigationItem> = {},
): SidebarNavigationItem {
  return { ...item, badge, ...overrides };
}

afterEach(cleanup);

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
});

describe("Rail header", () => {
  function renderHeader(
    items: readonly SidebarNavigationItem[],
    isShortcutModifierHeld = false,
  ) {
    return renderSlot(
      { component: RailHeader! },
      { width: 200, controlSize: 28, isCompactViewport: false },
      { sidebarNavigation: { items, isShortcutModifierHeld } },
    );
  }

  it("restores New thread after a secondary view releases the header", () => {
    renderHeader([NEW_THREAD]);
    const onBack = vi.fn();
    const onVisibleChange = vi.fn();
    let release: () => void = () => {};
    act(() => {
      release = showBack({
        title: "Archived",
        backLabel: "Back to threads",
        onBack,
        onVisibleChange,
      });
    });
    try {
      expect(screen.queryByRole("button", { name: /New thread/ })).toBeNull();
      expect(screen.getByRole("heading", { name: "Archived" })).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Back to threads" }));
      expect(onBack).toHaveBeenCalledOnce();
      expect(onVisibleChange).toHaveBeenLastCalledWith(true);
    } finally {
      act(() => release());
    }
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button", { name: /New thread/ })).toBeDefined();
  });

  it("draws New thread even when it is hidden from the rail", () => {
    const view = renderHeader([{ ...NEW_THREAD, isVisible: false }, PLUGINS]);

    fireEvent.click(screen.getByRole("button", { name: "New thread (⌘N)" }));

    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: NEW_THREAD.id, target: "current" },
    ]);
  });
});

describe("Top list", () => {
  it.each(["More", "Docs panel options"])(
    "keeps the page interactive while %s is open",
    async (name) => {
      renderTopList([NEW_THREAD, SEARCH, DOCS]);

      fireEvent.pointerDown(screen.getByRole("button", { name }), {
        button: 0,
      });
      await screen.findByRole("menu");

      expect
        .soft(getComputedStyle(document.body).pointerEvents)
        .not.toBe("none");
      expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    },
  );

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
