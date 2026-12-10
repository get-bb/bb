// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import { DesktopZoomIndicator } from "./DesktopZoomIndicator";

describe("DesktopZoomIndicator", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete window.bbDesktop;
  });

  function setup() {
    const changeListener = { current: (_factor: number) => undefined };
    const unsubscribe = vi.fn();
    const zoom = vi.fn();
    window.bbDesktop = {
      onZoomChange: vi.fn((callback) => {
        changeListener.current = callback;
        return unsubscribe;
      }),
      zoom,
    } as unknown as Window["bbDesktop"];
    const view = render(<DesktopZoomIndicator />);
    return {
      emitZoomChange: (factor: number) => changeListener.current(factor),
      unsubscribe,
      view,
      zoom,
    };
  }

  it("renders nothing without zoom notifications and unsubscribes", () => {
    window.bbDesktop = {} as Window["bbDesktop"];
    const view = render(<DesktopZoomIndicator />);
    expect(view.container.childElementCount).toBe(0);
    view.unmount();

    const { unsubscribe, view: subscribedView } = setup();
    subscribedView.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("shows each zoom change and hides two seconds after the last one", async () => {
    vi.useFakeTimers();
    const { emitZoomChange, zoom } = setup();
    act(() => emitZoomChange(1.1));
    await settleLazyModules();
    expect(screen.getByRole("toolbar", { name: "Zoom" }).textContent).toContain(
      "110%",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    act(() => emitZoomChange(1.25));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole("toolbar", { name: "Zoom" }).textContent).toContain(
      "125%",
    );
    act(() => screen.getByRole("button", { name: "Zoom in" }).click());
    expect(zoom).toHaveBeenCalledWith("in");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(screen.queryByRole("toolbar", { name: "Zoom" })).toBeNull();
  });
});
