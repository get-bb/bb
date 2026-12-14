// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOOK_FOLD_QUERY,
  PAGE_PAIR_QUERY,
  useBookFoldPanel,
} from "@/lib/book-fold";
import { resetFixedPanelTabsStateForTest } from "@/lib/fixed-panel-tabs";
import {
  EMPTY_FIXED_PANEL_TABS_STATE,
  createThreadInfoFixedPanelTab,
  getFixedPanelTabsStateStorageKey,
  serializeFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs-state";
import { RouteLoadingSkeleton } from "./route-loading-skeleton";

type Screen = "fold" | "pair" | "flat";

const MATCHING_QUERIES: Record<Screen, readonly string[]> = {
  fold: [BOOK_FOLD_QUERY, PAGE_PAIR_QUERY],
  pair: [PAGE_PAIR_QUERY],
  flat: [],
};

function setScreen(screen: Screen) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: MATCHING_QUERIES[screen].includes(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function storePanelOpen(threadId: string) {
  const tab = createThreadInfoFixedPanelTab();
  window.localStorage.setItem(
    getFixedPanelTabsStateStorageKey({ threadId }),
    serializeFixedPanelTabsState({
      state: {
        ...EMPTY_FIXED_PANEL_TABS_STATE,
        lastUsedAt: Date.now(),
        secondary: {
          ...EMPTY_FIXED_PANEL_TABS_STATE.secondary,
          activeTabId: tab.id,
          isOpen: true,
          tabs: [tab],
        },
      },
    }),
  );
}

function renderOnThread(threadId: string, skeleton: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[`/projects/proj_1/threads/${threadId}`]}>
      {skeleton}
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  resetFixedPanelTabsStateForTest();
});

describe("RouteLoadingSkeleton on a screen folded like a book", () => {
  it("holds the thread's page and its panel's page while a thread loads", () => {
    setScreen("fold");
    const panel = renderHook(() => useBookFoldPanel());
    expect(panel.result.current).toBeNull();

    const view = renderOnThread(
      "thr_fold_open",
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(panel.result.current?.open).toBe(true);

    view.unmount();
    expect(panel.result.current).toBeNull();
  });

  it("holds the thread's page beside the list when the panel was put away", () => {
    window.localStorage.setItem("bb.book-fold.companion", "list");
    setScreen("fold");
    const panel = renderHook(() => useBookFoldPanel());

    renderOnThread(
      "thr_fold_list",
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(panel.result.current?.open).toBe(false);

    act(() => panel.result.current?.show());
    expect(panel.result.current?.open).toBe(true);
    expect(window.localStorage.getItem("bb.book-fold.companion")).toBe("panel");
  });

  it("claims no page for a split pane, a screen with no panel or a flat screen", () => {
    setScreen("fold");
    const panel = renderHook(() => useBookFoldPanel());
    renderOnThread(
      "thr_fold_none",
      <>
        <RouteLoadingSkeleton isBoundedPane variant="thread" />
        <RouteLoadingSkeleton isBoundedPane={false} variant="page" />
        <RouteLoadingSkeleton isBoundedPane={false} variant="root-compose" />
      </>,
    );
    expect(panel.result.current).toBeNull();

    cleanup();
    setScreen("flat");
    const flatPanel = renderHook(() => useBookFoldPanel());
    renderOnThread(
      "thr_flat",
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(flatPanel.result.current).toBeNull();
  });
});

describe("RouteLoadingSkeleton on a narrow touch screen with no fold", () => {
  it("holds the panel's page for a thread whose panel was left open", () => {
    storePanelOpen("thr_pair_open");
    setScreen("pair");
    const panel = renderHook(() => useBookFoldPanel());

    const view = renderOnThread(
      "thr_pair_open",
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(panel.result.current?.open).toBe(true);

    view.unmount();
    expect(panel.result.current).toBeNull();
  });

  it("keeps the flat layout for a thread whose panel is closed, whatever the fold companion says", () => {
    window.localStorage.setItem("bb.book-fold.companion", "panel");
    storePanelOpen("thr_pair_other");
    setScreen("pair");
    const panel = renderHook(() => useBookFoldPanel());

    renderOnThread(
      "thr_pair_closed",
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(panel.result.current?.open).toBe(false);

    act(() => panel.result.current?.show());
    expect(panel.result.current?.open).toBe(false);
  });
});
