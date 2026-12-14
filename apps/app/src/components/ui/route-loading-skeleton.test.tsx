// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOOK_FOLD_QUERY, useBookFoldPanel } from "@/lib/book-fold";
import { RouteLoadingSkeleton } from "./route-loading-skeleton";

function setScreen({ isBookFold }: { isBookFold: boolean }) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: isBookFold && query === BOOK_FOLD_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

describe("RouteLoadingSkeleton on a screen folded like a book", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("holds the thread's page and its panel's page while a thread loads", () => {
    setScreen({ isBookFold: true });
    const panel = renderHook(() => useBookFoldPanel());
    expect(panel.result.current).toBeNull();

    const view = render(
      <RouteLoadingSkeleton isBoundedPane={false} variant="thread" />,
    );
    expect(panel.result.current?.open).toBe(true);

    view.unmount();
    expect(panel.result.current).toBeNull();
  });

  it("holds the thread's page beside the list when the panel was put away", () => {
    window.localStorage.setItem("bb.book-fold.companion", "list");
    setScreen({ isBookFold: true });
    const panel = renderHook(() => useBookFoldPanel());

    render(<RouteLoadingSkeleton isBoundedPane={false} variant="thread" />);
    expect(panel.result.current?.open).toBe(false);

    act(() => panel.result.current?.show());
    expect(panel.result.current?.open).toBe(true);
    expect(window.localStorage.getItem("bb.book-fold.companion")).toBe("panel");
  });

  it("claims no page for a split pane, a screen with no panel or a flat screen", () => {
    setScreen({ isBookFold: true });
    const panel = renderHook(() => useBookFoldPanel());
    render(<RouteLoadingSkeleton isBoundedPane variant="thread" />);
    render(<RouteLoadingSkeleton isBoundedPane={false} variant="page" />);
    render(
      <RouteLoadingSkeleton isBoundedPane={false} variant="root-compose" />,
    );
    expect(panel.result.current).toBeNull();

    cleanup();
    setScreen({ isBookFold: false });
    const flatPanel = renderHook(() => useBookFoldPanel());
    render(<RouteLoadingSkeleton isBoundedPane={false} variant="thread" />);
    expect(flatPanel.result.current).toBeNull();
  });
});
