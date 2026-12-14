// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveBookFoldSidebar,
  useBookFoldPanel,
  useBookFoldPanelRegistration,
  type BookFoldPanel,
} from "./book-fold";

describe("resolveBookFoldSidebar", () => {
  it("leaves the sidebar to its stored state when the screen is flat", () => {
    for (const isSidebarOpen of [true, false]) {
      expect(
        resolveBookFoldSidebar({
          isBookFold: false,
          isOverlayOpen: true,
          isSidebarOpen,
          panel: { open: true },
        }),
      ).toEqual({ spread: null, open: isSidebarOpen, overlay: false });
    }
  });

  it("gives the trailing page to an open panel and floats the list", () => {
    expect(
      resolveBookFoldSidebar({
        isBookFold: true,
        isOverlayOpen: false,
        isSidebarOpen: true,
        panel: { open: true },
      }),
    ).toEqual({ spread: "panel", open: false, overlay: true });
    expect(
      resolveBookFoldSidebar({
        isBookFold: true,
        isOverlayOpen: true,
        isSidebarOpen: false,
        panel: { open: true },
      }),
    ).toEqual({ spread: "panel", open: true, overlay: true });
  });

  it("keeps the list on the leading page when no panel is open, whatever was stored", () => {
    for (const panel of [null, { open: false }]) {
      expect(
        resolveBookFoldSidebar({
          isBookFold: true,
          isOverlayOpen: true,
          isSidebarOpen: false,
          panel,
        }),
      ).toEqual({ spread: "list", open: true, overlay: false });
    }
  });
});

describe("book fold panel registration", () => {
  afterEach(() => {
    cleanup();
  });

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
