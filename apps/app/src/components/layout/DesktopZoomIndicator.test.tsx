// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
});
