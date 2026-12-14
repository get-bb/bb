// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  BOOK_FOLD_QUERY,
  PAGE_PAIR_QUERY,
  resolveBookFoldSidebar,
  useBookFoldPanel,
  useBookFoldPanelRegistration,
  useBookFoldThreadPlaceholder,
  usePageLayout,
  type BookFoldPanel,
} from "./book-fold";

function mockMatchingQueries(matching: readonly string[]) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: matching.includes(query),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as MediaQueryList,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("usePageLayout", () => {
  it("follows the fold when the browser reports two pages", () => {
    mockMatchingQueries([BOOK_FOLD_QUERY, PAGE_PAIR_QUERY]);
    expect(renderHook(() => usePageLayout()).result.current).toBe("fold");
  });

  it("pairs pages on a narrow touch screen that reports no fold", () => {
    mockMatchingQueries([PAGE_PAIR_QUERY]);
    expect(renderHook(() => usePageLayout()).result.current).toBe("pair");
  });

  it("leaves a wide or pointer-driven screen to its three columns", () => {
    mockMatchingQueries([]);
    expect(renderHook(() => usePageLayout()).result.current).toBeNull();
  });

  it("leaves a phone-width screen to the compact layout", () => {
    mockMatchingQueries([
      BOOK_FOLD_QUERY,
      PAGE_PAIR_QUERY,
      COMPACT_VIEWPORT_QUERY,
    ]);
    expect(renderHook(() => usePageLayout()).result.current).toBeNull();
  });
});

describe("resolveBookFoldSidebar", () => {
  it("leaves the sidebar to its stored state when the screen is flat", () => {
    for (const isSidebarOpen of [true, false]) {
      expect(
        resolveBookFoldSidebar({
          layout: null,
          isOverlayOpen: true,
          isSidebarOpen,
          panel: { open: true },
        }),
      ).toEqual({ spread: null, open: isSidebarOpen, overlay: false });
    }
  });

  it("gives the trailing page to an open panel and floats the list", () => {
    for (const layout of ["fold", "pair"] as const) {
      expect(
        resolveBookFoldSidebar({
          layout,
          isOverlayOpen: false,
          isSidebarOpen: true,
          panel: { open: true },
        }),
      ).toEqual({ spread: "panel", open: false, overlay: true });
      expect(
        resolveBookFoldSidebar({
          layout,
          isOverlayOpen: true,
          isSidebarOpen: false,
          panel: { open: true },
        }),
      ).toEqual({ spread: "panel", open: true, overlay: true });
    }
  });

  it("keeps the list on the leading page of a fold when no panel is open, whatever was stored", () => {
    for (const panel of [null, { open: false }]) {
      expect(
        resolveBookFoldSidebar({
          layout: "fold",
          isOverlayOpen: true,
          isSidebarOpen: false,
          panel,
        }),
      ).toEqual({ spread: "list", open: true, overlay: false });
    }
  });

  it("leaves the list at its stored width on paired pages when no panel is open", () => {
    for (const panel of [null, { open: false }]) {
      for (const isSidebarOpen of [true, false]) {
        expect(
          resolveBookFoldSidebar({
            layout: "pair",
            isOverlayOpen: true,
            isSidebarOpen,
            panel,
          }),
        ).toEqual({ spread: null, open: isSidebarOpen, overlay: false });
      }
    }
  });
});

describe("useBookFoldThreadPlaceholder", () => {
  function renderPlaceholder(isStoredPanelOpen: boolean) {
    return renderHook(
      ({ open }: { open: boolean }) =>
        useBookFoldThreadPlaceholder({
          holdsThreadPage: true,
          isStoredPanelOpen: open,
        }),
      { initialProps: { open: isStoredPanelOpen } },
    );
  }

  it("holds the page for the panel this thread last left open on paired pages", () => {
    mockMatchingQueries([PAGE_PAIR_QUERY]);
    const reader = renderHook(() => useBookFoldPanel());
    const placeholder = renderPlaceholder(true);
    expect(reader.result.current?.open).toBe(true);

    placeholder.rerender({ open: false });
    expect(reader.result.current?.open).toBe(false);

    placeholder.unmount();
    expect(reader.result.current).toBeNull();
  });

  it("follows the device-wide companion on a fold, not the thread", () => {
    window.localStorage.clear();
    mockMatchingQueries([BOOK_FOLD_QUERY]);
    const reader = renderHook(() => useBookFoldPanel());
    const placeholder = renderPlaceholder(false);
    expect(reader.result.current?.open).toBe(true);
    placeholder.unmount();
  });

  it("registers nothing on a screen with three columns", () => {
    mockMatchingQueries([]);
    const reader = renderHook(() => useBookFoldPanel());
    const placeholder = renderPlaceholder(true);
    expect(reader.result.current).toBeNull();
    placeholder.unmount();
  });
});

describe("book fold panel registration", () => {
  function renderPanel(initial: BookFoldPanel | null) {
    return renderHook(
      ({ panel }: { panel: BookFoldPanel | null }) =>
        useBookFoldPanelRegistration(panel),
      { initialProps: { panel: initial } },
    );
  }

  it("reports no panel until a screen registers one, and none after it leaves", () => {
    const reader = renderHook(() => useBookFoldPanel());
    expect(reader.result.current).toBeNull();

    const screen = renderPanel({ open: false, show: () => {} });
    expect(reader.result.current?.open).toBe(false);

    screen.rerender({ panel: { open: true, show: () => {} } });
    expect(reader.result.current?.open).toBe(true);

    screen.unmount();
    expect(reader.result.current).toBeNull();
  });

  it("shows the panel through the latest callback without publishing a new snapshot", () => {
    const reader = renderHook(() => useBookFoldPanel());
    const first = vi.fn();
    const latest = vi.fn();
    const screen = renderPanel({ open: false, show: first });
    const snapshot = reader.result.current;

    screen.rerender({ panel: { open: false, show: latest } });
    expect(reader.result.current).toBe(snapshot);

    act(() => reader.result.current?.show());
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    screen.unmount();
  });

  it("keeps a panel registered, and first in line, while it opens and closes", () => {
    const reader = renderHook(() => useBookFoldPanel());
    const showFirst = vi.fn();
    const showSecond = vi.fn();
    const first = renderPanel({ open: false, show: showFirst });
    const second = renderPanel({ open: false, show: showSecond });
    const seen: (boolean | null)[] = [];
    const watcher = renderHook(() => {
      seen.push(useBookFoldPanel()?.open ?? null);
    });

    first.rerender({ panel: { open: true, show: showFirst } });
    first.rerender({ panel: { open: false, show: showFirst } });
    expect(seen).not.toContain(null);

    act(() => reader.result.current?.show());
    expect(showFirst).toHaveBeenCalledTimes(1);
    expect(showSecond).not.toHaveBeenCalled();
    watcher.unmount();
    first.unmount();
    second.unmount();
  });

  it("is open while any registered panel is open", () => {
    const reader = renderHook(() => useBookFoldPanel());
    const loading = renderPanel({ open: true, show: () => {} });
    const layout = renderPanel({ open: false, show: () => {} });
    expect(reader.result.current?.open).toBe(true);

    loading.unmount();
    expect(reader.result.current?.open).toBe(false);
    layout.unmount();
  });
});
