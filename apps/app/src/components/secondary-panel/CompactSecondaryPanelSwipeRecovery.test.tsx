// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isCompactSecondaryPanelSwipeOpening } from "@/components/ui/secondary-panel-shelf-visibility";
import { SidebarInsetSwipe } from "@/components/ui/sidebar-mobile";
import { getSidebarMobilePanelWidth } from "@/components/ui/sidebar-mobile-motion";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";

function touchList(...touches: Touch[]): TouchList {
  return Object.assign(touches, {
    item: (index: number) => touches[index] ?? null,
  });
}

function touch(
  target: HTMLElement,
  type: "touchstart" | "touchmove" | "touchend",
  identifier: number,
  clientX: number,
) {
  const point = { identifier, clientX, clientY: 140 } as Touch;
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: type === "touchend" ? touchList() : touchList(point) },
    changedTouches: { value: touchList(point) },
  });
  fireEvent(target, event);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(400);
});

afterEach(() => {
  cleanup();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  ["touch", "sidebar"],
  ["touch", "right panel"],
  ["pointer", "sidebar"],
  ["pointer", "right panel"],
] as const)(
  "an interrupted %s drag does not block the next %s swipe",
  (input, panel) => {
    const openRight = vi.fn();
    const setOpenMobile = vi.fn();
    render(
      <>
        <main data-sidebar="inset" data-testid="swipe-target" />
        <SidebarInsetSwipe
          openMobile={false}
          openMobileSidebar={() => setOpenMobile(true)}
          setOpenMobile={setOpenMobile}
          setSuppressMobileOpenAnimation={() => {}}
          setSuppressMobileCloseAnimation={() => {}}
          getMobilePanelWidth={getSidebarMobilePanelWidth}
        />
        <CompactSecondaryPanelShelf
          open={false}
          onClose={() => {}}
          onOpen={openRight}
          srLabel="Right panel"
        >
          Right panel
        </CompactSecondaryPanelShelf>
      </>,
    );
    const target = screen.getByTestId("swipe-target");
    if (input === "touch") {
      touch(target, "touchstart", 1, 300);
      touch(target, "touchmove", 1, 260);
    } else {
      const pointer = {
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
        clientY: 140,
      };
      fireEvent.pointerDown(target, { ...pointer, button: 0, clientX: 300 });
      fireEvent.pointerMove(target, { ...pointer, clientX: 260 });
    }
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);

    const [from, to] = panel === "sidebar" ? [48, 240] : [300, 100];
    touch(target, "touchstart", 2, from);
    touch(target, "touchmove", 2, to);
    touch(target, "touchend", 2, to);
    vi.advanceTimersByTime(250);

    if (panel === "sidebar") {
      expect(setOpenMobile).toHaveBeenCalledWith(true);
    } else {
      expect(openRight).toHaveBeenCalledOnce();
    }
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);
    expect(screen.getByTestId("secondary-panel-shelf").style.visibility).toBe(
      "",
    );
  },
);
