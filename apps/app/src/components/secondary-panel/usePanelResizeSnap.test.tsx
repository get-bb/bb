// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRef, useRef } from "react";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelGroupHandle,
  type ImperativePanelHandle,
} from "react-resizable-panels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { splitWidthLimits } from "@/lib/split-layout/sizing";
import { usePanelResizeSnap } from "./usePanelResizeSnap";

vi.mock(
  "react-resizable-panels",
  () => import("@/test/react-resizable-panels-browser"),
);

const frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 0;

beforeEach(() => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = ++nextFrameId;
    frames.set(id, callback);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
});

afterEach(() => {
  cleanup();
  frames.clear();
  vi.restoreAllMocks();
});

function advanceFrame() {
  const callbacks = [...frames.values()];
  frames.clear();
  act(() => callbacks.forEach((callback) => callback(0)));
}

function rect(left: number, width: number): DOMRect {
  return new DOMRect(left, 0, width, 600);
}

function setup(secondarySize = 50, width = 800) {
  const limits = splitWidthLimits(width);
  const group = createRef<ImperativePanelGroupHandle>();
  const onResize = vi.fn();
  const onDragging = vi.fn();
  const onReset = vi.fn();
  function Harness() {
    const panel = useRef<ImperativePanelHandle>(null);
    const hitTargetRef = usePanelResizeSnap({
      onResize: (fraction) => {
        onResize(fraction);
        panel.current?.resize((1 - fraction) * 100);
      },
      onDragging,
      onReset,
    });
    return (
      <PanelGroup
        ref={group}
        direction="horizontal"
        data-split-resize-grid-root=""
        data-testid="grid"
      >
        <Panel
          id="leading"
          minSize={limits.min * 100}
          defaultSize={100 - secondarySize}
          data-testid="previous"
        />
        <PanelResizeHandle
          data-panel-resize-snap-handle=""
          data-testid="divider"
          hitAreaMargins={{ coarse: 0, fine: 0 }}
          tabIndex={-1}
        >
          <span ref={hitTargetRef} />
        </PanelResizeHandle>
        <Panel
          ref={panel}
          id="trailing"
          minSize={(1 - limits.max) * 100}
          maxSize={limits.max * 100}
          defaultSize={secondarySize}
          data-testid="next"
        />
      </PanelGroup>
    );
  }
  const { unmount } = render(<Harness />);
  const previous = screen.getByTestId("previous");
  const divider = screen.getByTestId("divider");
  Object.defineProperties(divider, {
    setPointerCapture: { value: vi.fn() },
    hasPointerCapture: { value: () => true },
    releasePointerCapture: { value: vi.fn() },
  });
  const next = screen.getByTestId("next");
  const grid = screen.getByTestId("grid");
  grid.getBoundingClientRect = () => rect(100, width);
  previous.getBoundingClientRect = () =>
    rect(100, ((group.current?.getLayout()[0] ?? 0) * width) / 100);
  divider.getBoundingClientRect = () =>
    rect(previous.getBoundingClientRect().right, 0);
  next.getBoundingClientRect = () =>
    rect(
      divider.getBoundingClientRect().right,
      ((group.current?.getLayout()[1] ?? 0) * width) / 100,
    );
  const down = () =>
    fireEvent.pointerDown(divider, {
      clientX: divider.getBoundingClientRect().left,
      clientY: 100,
      button: 0,
      buttons: 1,
      pointerId: 40,
    });
  const move = (clientX: number, buttons = 1) =>
    fireEvent.pointerMove(document.body, {
      buttons,
      clientX,
      pointerId: 40,
    });
  const release = () => fireEvent.pointerUp(window, { pointerId: 40 });
  const expectLayout = (leading: number, trailing: number) => {
    const layout = group.current?.getLayout();
    expect(layout?.[0]).toBeCloseTo(leading);
    expect(layout?.[1]).toBeCloseTo(trailing);
    expect(Number(previous.style.flexGrow)).toBeCloseTo(leading, 0);
    expect(Number(next.style.flexGrow)).toBeCloseTo(trailing, 0);
  };
  return {
    divider,
    down,
    expectLayout,
    grid,
    previous,
    next,
    group,
    move,
    onDragging,
    onResize,
    release,
    unmount,
  };
}

describe("usePanelResizeSnap", () => {
  it("updates the panel library once per frame without a separate DOM preview", () => {
    const h = setup();
    h.down();
    h.move(450);
    h.move(440);
    h.expectLayout(50, 50);
    expect(h.onResize).not.toHaveBeenCalled();
    advanceFrame();
    h.expectLayout(42.5, 57.5);
    expect(h.onResize).toHaveBeenCalledExactlyOnceWith(0.425);

    h.move(430);
    h.move(420);
    h.move(410);
    expect(h.onResize).toHaveBeenCalledOnce();
    advanceFrame();
    h.expectLayout(38.75, 61.25);
    expect(h.onResize).toHaveBeenCalledTimes(2);
    expect(h.onResize).toHaveBeenLastCalledWith(0.3875);
    h.release();
    expect(h.onResize).toHaveBeenCalledTimes(2);
  });

  it.each([
    { width: 800, secondary: 70, outside: 100, inside: 420, leading: 40 },
    { width: 800, secondary: 30, outside: 1000, inside: 628, leading: 66 },
    { width: 2400, secondary: 90, outside: 100, inside: 388, leading: 12 },
    { width: 400, secondary: 50, outside: 100, inside: 200, leading: 50 },
  ])(
    "keeps the $secondary% limit and follows the pointer back inside",
    ({ width, secondary, outside, inside, leading }) => {
      const h = setup(secondary, width);
      h.down();
      h.move(outside);
      advanceFrame();
      h.expectLayout(100 - secondary, secondary);
      h.move(inside);
      advanceFrame();
      h.expectLayout(leading, 100 - leading);
      h.release();
      h.expectLayout(leading, 100 - leading);
    },
  );

  it.each([false, true])(
    "preserves a newer external layout after a pointer update: %s",
    (moveFirst) => {
      const h = setup();
      h.down();
      if (moveFirst) {
        h.move(450);
        h.move(440);
        advanceFrame();
      }
      act(() => h.group.current?.setLayout([60, 40]));
      h.release();
      advanceFrame();
      h.expectLayout(60, 40);
    },
  );

  it.each([
    "pointerup",
    "pointercancel",
    "mouseup",
    "blur",
    "buttons",
    "lostpointercapture",
  ])("flushes the last position before %s cleanup", (end) => {
    const h = setup();
    h.previous.style.setProperty("transition-duration", "120ms", "important");
    h.next.style.transitionDuration = "320ms";
    const expectDragDurations = () => {
      for (const element of [h.previous, h.divider, h.next]) {
        expect(element.style.transitionDuration).toBe("0ms");
      }
      expect(h.grid.style.getPropertyValue("--panel-collapse-duration")).toBe(
        "",
      );
    };
    h.down();
    expectDragDurations();
    h.move(450);
    h.move(440);
    h.onResize.mockImplementation(expectDragDurations);
    if (end === "buttons") h.move(440, 0);
    else if (end === "lostpointercapture")
      fireEvent(
        h.divider,
        new PointerEvent("lostpointercapture", { pointerId: 40 }),
      );
    else if (end === "blur") fireEvent.blur(window);
    else if (end === "mouseup") fireEvent.mouseUp(window);
    else if (end === "pointercancel")
      fireEvent.pointerCancel(window, { pointerId: 40 });
    else h.release();
    h.expectLayout(42.5, 57.5);
    expect(h.onResize).toHaveBeenCalledExactlyOnceWith(0.425);
    expect(h.onDragging.mock.calls).toEqual([[true], [false]]);
    expect(h.onResize.mock.invocationCallOrder[0]).toBeLessThan(
      h.onDragging.mock.invocationCallOrder[1],
    );
    expect(h.previous.style.transitionDuration).toBe("120ms");
    expect(h.previous.style.getPropertyPriority("transition-duration")).toBe(
      "important",
    );
    expect(h.divider.style.transitionDuration).toBe("");
    expect(h.next.style.transitionDuration).toBe("320ms");
    expect(h.next.style.getPropertyPriority("transition-duration")).toBe("");
    advanceFrame();
    expect(h.onResize).toHaveBeenCalledOnce();
  });

  it("owns pointer input without starting the library drag session", () => {
    const h = setup();
    const rawDown = vi.fn();
    const rawMove = vi.fn();
    document.body.addEventListener("pointermove", rawMove, true);
    document.body.addEventListener("pointerdown", rawDown, true);
    try {
      h.down();
      h.move(450);
      h.move(440);
      expect(rawMove).not.toHaveBeenCalled();
      expect(rawDown).not.toHaveBeenCalled();
      expect(h.divider.getAttribute("data-resize-handle-state")).not.toBe(
        "drag",
      );
      advanceFrame();
      h.expectLayout(42.5, 57.5);
      h.release();
      h.move(440, 0);
      expect(rawMove).toHaveBeenCalledOnce();
    } finally {
      document.body.removeEventListener("pointermove", rawMove, true);
      document.body.removeEventListener("pointerdown", rawDown, true);
    }
  });

  it("keeps the pointer-only divider out of focus", () => {
    const h = setup();
    h.down();
    expect(h.divider.tabIndex).toBe(-1);
    expect(document.activeElement).not.toBe(h.divider);
    h.release();
  });

  it("drops queued updates when the owner unmounts", () => {
    const h = setup();
    h.down();
    h.move(450);
    h.move(440);
    h.unmount();
    advanceFrame();
    expect(h.onResize).not.toHaveBeenCalled();
  });

  it("keeps the shared snap guide until the gesture ends", () => {
    const h = setup(60);
    h.down();
    h.move(560);
    advanceFrame();
    h.expectLayout(50, 50);
    expect(
      document.querySelector("[data-split-resize-snap-guide]"),
    ).not.toBeNull();
    h.release();
    expect(document.querySelector("[data-split-resize-snap-guide]")).toBeNull();
  });
});
