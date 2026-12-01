// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import { MobilePanelTabPager } from "./MobilePanelTabPager";
import { buildBridgeInjectionScript } from "@bb/mobile-bridge";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";
import {
  getCompactSecondaryPanelPresentation,
  isCompactSecondaryPanelSwipeOpening,
} from "@/components/ui/secondary-panel-shelf-visibility";
import {
  preloadSidebarMobile,
  Sidebar,
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";

function createTouch(clientX: number, clientY: number, identifier = 1): Touch {
  return { identifier, clientX, clientY } as Touch;
}

function createTouchList(...touches: Touch[]): TouchList {
  const touchList = {
    length: touches.length,
    item: (index: number) => touches[index] ?? null,
  };
  touches.forEach((touch, index) => {
    Object.defineProperty(touchList, index, { value: touch });
  });
  return touchList as unknown as TouchList;
}

function fireTouch(
  target: Element | Window,
  type: "touchstart" | "touchmove" | "touchend",
  touch: Touch,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: {
      value: type === "touchend" ? createTouchList() : createTouchList(touch),
    },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function fireMultiTouch(
  target: Element | Window,
  type: "touchstart" | "touchmove" | "touchend",
  touches: Touch[],
  changedTouches: Touch[],
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList(...touches) },
    changedTouches: { value: createTouchList(...changedTouches) },
  });
  fireEvent(target, event);
}

function firePointer(
  target: Element | Window,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number,
  clientY: number,
  pointerId = 1,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: "touch" },
    isPrimary: { value: true },
    button: { value: 0 },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  fireEvent(target, event);
}

function renderSwipeOpenShelfBesideSidebar() {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 400,
  });
  const onOpen = vi.fn();
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <div data-testid="main-body" />
        </SidebarInset>
        <CompactSecondaryPanelShelf
          open={false}
          onClose={vi.fn()}
          onOpen={onOpen}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
  const inset = document.querySelector<HTMLElement>('[data-sidebar="inset"]');
  if (inset === null) throw new Error("missing inset");
  return {
    body: screen.getByTestId("main-body"),
    inset,
    onOpen,
    shelf: screen.getByTestId("secondary-panel-shelf"),
    sidebarState: () =>
      document.querySelector<HTMLElement>('[data-sidebar="panel"]')?.dataset
        .state,
  };
}

beforeAll(async () => {
  await preloadSidebarMobile();
});

afterEach(() => {
  Reflect.deleteProperty(document.documentElement, "clientWidth");
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
  vi.useRealTimers();
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

function renderShelf(open: boolean, onClose = vi.fn()) {
  const view = render(
    <CompactSecondaryPanelShelf
      open={open}
      onClose={onClose}
      srLabel="Right panel"
    >
      <div data-testid="panel-body" />
    </CompactSecondaryPanelShelf>,
  );
  return { ...view, onClose };
}

describe("CompactSecondaryPanelShelf", () => {
  it("moves the open panel with the finger and cancels a dismissal the finger reverses", () => {
    vi.useFakeTimers();
    const { onClose } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    vi.advanceTimersByTime(100);
    fireTouch(body, "touchmove", createTouch(160, 160));
    vi.advanceTimersByTime(100);
    fireTouch(body, "touchmove", createTouch(260, 160));
    expect(Number.parseFloat(shelf.style.translate)).toBeCloseTo(200);

    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(240, 160));
    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(215, 160));
    vi.advanceTimersByTime(8);
    fireTouch(body, "touchend", createTouch(210, 160));
    expect(onClose).not.toHaveBeenCalled();
    expect(shelf.style.translate).toBe("0px");

    vi.advanceTimersByTime(400);
    expect(shelf.style.translate).toBe("");
    vi.useRealTimers();
  });
  it("keeps a flick-dismissed panel visible and on top until its slide finishes", () => {
    vi.useFakeTimers();
    const { onClose, rerender } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(80, 160));
    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(105, 160));
    vi.advanceTimersByTime(8);
    fireTouch(body, "touchend", createTouch(110, 160));
    expect(onClose).toHaveBeenCalledOnce();
    rerender(
      <CompactSecondaryPanelShelf
        open={false}
        onClose={onClose}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    expect(shelf.dataset.state).toBe("closed");
    expect(shelf.style.visibility).toBe("visible");
    expect(shelf.style.zIndex).toBe(
      String(APP_OVERLAY_LAYER.secondaryPanelFullPage),
    );
    vi.advanceTimersByTime(220);
    expect(shelf.style.visibility).toBe("");
    expect(shelf.style.zIndex).toBe("");
    vi.useRealTimers();
  });

  it("keeps a reopening drag's page position when it starts during a flick-close slide", () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 390,
      });
      function Harness() {
        const [open, setOpen] = useState(true);
        return (
          <>
            <main data-sidebar="inset">
              <div data-testid="main-body" />
            </main>
            <CompactSecondaryPanelShelf
              open={open}
              onClose={() => setOpen(false)}
              onOpen={() => setOpen(true)}
              srLabel="Right panel"
            >
              <div data-testid="panel-body" />
            </CompactSecondaryPanelShelf>
          </>
        );
      }
      render(<Harness />);
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 390 });
      const panelBody = screen.getByTestId("panel-body");

      fireTouch(panelBody, "touchstart", createTouch(95, 160));
      vi.advanceTimersByTime(16);
      fireTouch(panelBody, "touchmove", createTouch(150, 160));
      vi.advanceTimersByTime(16);
      fireTouch(panelBody, "touchmove", createTouch(230, 160));
      vi.advanceTimersByTime(8);
      fireTouch(panelBody, "touchend", createTouch(240, 160));
      expect(shelf.dataset.state).toBe("closed");

      const mainBody = screen.getByTestId("main-body");
      fireTouch(mainBody, "touchstart", createTouch(190, 160));
      fireTouch(window, "touchmove", createTouch(168, 161));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-22);
      vi.advanceTimersByTime(350);

      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-22);
      expect(shelf.style.zIndex).toBe("");
      expect(shelf.style.visibility).toBe("visible");
      fireTouch(window, "touchmove", createTouch(142, 161));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-48);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("plays no open haptic when a second drag stops an opening flick from committing", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    Object.defineProperty(window, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage },
    });
    // eslint-disable-next-line no-new-func
    new Function(
      "window",
      buildBridgeInjectionScript({
        bridgeVersion: 2,
        appVersion: "0.46.1",
        platform: "ios",
        profileMode: "direct",
        secureContext: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        capabilities: ["haptic"],
        nativeDownloads: true,
      }),
    )(window);
    resetNativeShellForTests();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 400,
      });
      const onOpen = vi.fn();
      render(
        <>
          <main data-sidebar="inset">
            <div data-testid="main-body" />
          </main>
          <CompactSecondaryPanelShelf
            open={false}
            onClose={vi.fn()}
            onOpen={onOpen}
            srLabel="Right panel"
          >
            <div data-testid="panel-body" />
          </CompactSecondaryPanelShelf>
        </>,
      );
      const body = screen.getByTestId("main-body");

      fireTouch(body, "touchstart", createTouch(300, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(250, 161));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(150, 161));
      vi.advanceTimersByTime(8);
      fireTouch(window, "touchend", createTouch(140, 161));

      fireTouch(body, "touchstart", createTouch(150, 160));
      vi.advanceTimersByTime(20);
      fireTouch(window, "touchmove", createTouch(130, 161));
      vi.advanceTimersByTime(200);
      fireTouch(window, "touchend", createTouch(130, 161));
      vi.advanceTimersByTime(400);

      expect(onOpen).not.toHaveBeenCalled();
      expect(
        postMessage.mock.calls.filter(([message]) =>
          String(message).includes("haptic"),
        ),
      ).toHaveLength(0);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
      Reflect.deleteProperty(window, "ReactNativeWebView");
      Reflect.deleteProperty(window, "bb");
      resetNativeShellForTests();
    }
  });

  it("dismisses from a short quick flick", () => {
    vi.useFakeTimers();
    const { onClose } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(80, 160));
    vi.advanceTimersByTime(16);
    fireTouch(body, "touchmove", createTouch(105, 160));
    vi.advanceTimersByTime(8);
    fireTouch(body, "touchend", createTouch(110, 160));

    expect(onClose).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(400);
    vi.useRealTimers();
  });

  it("opens from a leftward swipe on the main content and snaps back from a short one", () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 400,
      });
      render(
        <>
          <main data-sidebar="inset">
            <div data-testid="main-body" />
            <textarea data-testid="composer" />
          </main>
          <CompactSecondaryPanelShelf
            open={false}
            onClose={vi.fn()}
            onOpen={onOpen}
            srLabel="Right panel"
          >
            <div data-testid="panel-body" />
          </CompactSecondaryPanelShelf>
        </>,
      );
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      const body = screen.getByTestId("main-body");

      fireTouch(body, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(260, 162));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-40);
      expect(shelf.style.visibility).toBe("visible");
      fireTouch(window, "touchend", createTouch(260, 162));
      vi.advanceTimersByTime(250);
      expect(onOpen).not.toHaveBeenCalled();
      expect(inset.style.translate).toBe("");
      expect(shelf.style.visibility).toBe("");

      fireTouch(body, "touchstart", createTouch(100, 160));
      fireTouch(window, "touchmove", createTouch(300, 162));
      fireTouch(window, "touchend", createTouch(300, 162));
      vi.advanceTimersByTime(250);
      expect(onOpen).not.toHaveBeenCalled();

      inset.setAttribute("data-sidebar-shelf", "open");
      fireTouch(body, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(100, 162));
      expect(inset.style.translate).toBe("");
      fireTouch(window, "touchend", createTouch(100, 162));
      vi.advanceTimersByTime(250);
      expect(onOpen).not.toHaveBeenCalled();
      inset.removeAttribute("data-sidebar-shelf");

      const composer = screen.getByTestId("composer");
      fireTouch(composer, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(100, 162));
      fireTouch(window, "touchend", createTouch(100, 162));
      vi.advanceTimersByTime(250);
      expect(onOpen).not.toHaveBeenCalled();

      fireTouch(body, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(100, 162));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-200);
      expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);
      fireTouch(window, "touchend", createTouch(100, 162));
      expect(onOpen).not.toHaveBeenCalled();
      vi.advanceTimersByTime(250);
      expect(onOpen).toHaveBeenCalledOnce();
      expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);
      expect(inset.style.translate).toBe("");
      expect(shelf.style.visibility).toBe("");
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("releases an opening drag whose pointerup never arrives so the left sidebar still swipes open", () => {
    const { body, inset, shelf, sidebarState } =
      renderSwipeOpenShelfBesideSidebar();

    firePointer(body, "pointerdown", 300, 160);
    firePointer(window, "pointermove", 100, 162);
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);

    fireTouch(body, "touchstart", createTouch(120, 160, 2));
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);
    expect(inset.style.translate).toBe("");
    expect(shelf.style.visibility).toBe("");

    fireTouch(window, "touchmove", createTouch(260, 164, 2));
    expect(sidebarState()).toBe("open");
  });

  it("recovers both swipes after an opening drag misses its touchend", () => {
    vi.useFakeTimers();
    const { body, inset, onOpen, sidebarState } =
      renderSwipeOpenShelfBesideSidebar();

    fireTouch(body, "touchstart", createTouch(300, 160, 1));
    fireTouch(window, "touchmove", createTouch(200, 162, 1));
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);

    fireTouch(body, "touchstart", createTouch(300, 160, 2));
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);
    expect(inset.style.translate).toBe("");
    fireTouch(window, "touchmove", createTouch(100, 162, 2));
    expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-200);
    fireTouch(window, "touchend", createTouch(100, 162, 2));
    vi.advanceTimersByTime(250);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);

    fireTouch(body, "touchstart", createTouch(120, 160, 3));
    fireTouch(window, "touchmove", createTouch(260, 164, 3));
    expect(sidebarState()).toBe("open");
  });

  it("recovers the opening swipe after a pointer session misses its pointerup", () => {
    vi.useFakeTimers();
    const { body, onOpen } = renderSwipeOpenShelfBesideSidebar();

    firePointer(body, "pointerdown", 100, 160, 1);

    firePointer(body, "pointerdown", 300, 160, 2);
    firePointer(window, "pointermove", 100, 162, 2);
    firePointer(window, "pointerup", 100, 162, 2);
    vi.advanceTimersByTime(250);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it.each(["blur", "visibilitychange"])(
    "releases an opening drag when %s interrupts it",
    (interruption) => {
      const { body, inset, shelf } = renderSwipeOpenShelfBesideSidebar();

      fireTouch(body, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(100, 162));
      expect(isCompactSecondaryPanelSwipeOpening()).toBe(true);

      if (interruption === "blur") {
        fireEvent.blur(window);
      } else {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        fireEvent(document, new Event("visibilitychange"));
      }
      expect(isCompactSecondaryPanelSwipeOpening()).toBe(false);
      expect(inset.style.translate).toBe("");
      expect(shelf.style.visibility).toBe("");
    },
  );

  it("swipes open both the right panel and left sidebar when a ghost touch stays stuck in touches after resize", () => {
    vi.useFakeTimers();
    const { body, onOpen, sidebarState } = renderSwipeOpenShelfBesideSidebar();
    const ghost = createTouch(10, 10, 0);

    fireTouch(body, "touchstart", ghost);
    fireEvent(window, new Event("resize"));

    const rightStart = createTouch(300, 160, 1);
    const rightEnd = createTouch(100, 162, 1);
    fireMultiTouch(body, "touchstart", [ghost, rightStart], [rightStart]);
    fireMultiTouch(window, "touchmove", [ghost, rightEnd], [rightEnd]);
    fireMultiTouch(window, "touchend", [ghost], [rightEnd]);
    vi.advanceTimersByTime(250);
    expect(onOpen).toHaveBeenCalledOnce();

    const leftStart = createTouch(60, 160, 2);
    const leftEnd = createTouch(260, 164, 2);
    fireMultiTouch(body, "touchstart", [ghost, leftStart], [leftStart]);
    fireMultiTouch(window, "touchmove", [ghost, leftEnd], [leftEnd]);
    expect(sidebarState()).toBe("open");
    fireMultiTouch(window, "touchend", [ghost], [leftEnd]);
  });

  it("still ignores a real second finger and simultaneous two-finger touches", () => {
    const { body, inset, sidebarState } = renderSwipeOpenShelfBesideSidebar();

    const first = createTouch(300, 160, 10);
    const second = createTouch(120, 160, 11);
    fireMultiTouch(body, "touchstart", [first], [first]);
    fireMultiTouch(body, "touchstart", [first, second], [second]);
    fireMultiTouch(
      window,
      "touchmove",
      [first, createTouch(280, 162, 11)],
      [createTouch(280, 162, 11)],
    );
    expect(sidebarState()).toBe("closed");
    fireMultiTouch(window, "touchend", [], [first, second]);

    const simA = createTouch(80, 160, 12);
    const simB = createTouch(280, 160, 13);
    fireMultiTouch(body, "touchstart", [simA, simB], [simA, simB]);
    fireMultiTouch(
      window,
      "touchmove",
      [createTouch(260, 162, 12), simB],
      [createTouch(260, 162, 12)],
    );
    expect(sidebarState()).toBe("closed");
    expect(inset.style.translate).toBe("");
    fireMultiTouch(window, "touchend", [], [simA, simB]);
  });

  it("still ignores a second finger when a held finger moves after resize", () => {
    const { body, sidebarState } = renderSwipeOpenShelfBesideSidebar();

    const first = createTouch(300, 160, 20);
    const firstMoved = createTouch(302, 164, 20);
    const second = createTouch(120, 160, 21);
    const secondMoved = createTouch(280, 162, 21);

    fireMultiTouch(body, "touchstart", [first], [first]);
    fireEvent(window, new Event("resize"));
    fireMultiTouch(window, "touchmove", [firstMoved], [firstMoved]);
    fireMultiTouch(body, "touchstart", [firstMoved, second], [second]);
    fireMultiTouch(
      window,
      "touchmove",
      [firstMoved, secondMoved],
      [secondMoved],
    );
    expect(sidebarState()).toBe("closed");
    fireMultiTouch(window, "touchend", [], [firstMoved, secondMoved]);
  });

  it("still ignores a real second finger when SidebarInsetSwipe is not mounted", () => {
    vi.useFakeTimers();
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: 400,
    });
    const onOpen = vi.fn();
    render(
      <>
        <div data-testid="outside" />
        <main data-sidebar="inset">
          <div data-testid="main-body" />
        </main>
        <CompactSecondaryPanelShelf
          open={false}
          onClose={vi.fn()}
          onOpen={onOpen}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>
      </>,
    );

    const outside = screen.getByTestId("outside");
    const body = screen.getByTestId("main-body");
    const first = createTouch(50, 50, 30);
    const second = createTouch(300, 160, 31);
    const secondMoved = createTouch(100, 162, 31);

    fireMultiTouch(outside, "touchstart", [first], [first]);
    fireMultiTouch(body, "touchstart", [first, second], [second]);
    fireMultiTouch(window, "touchmove", [first, secondMoved], [secondMoved]);
    fireMultiTouch(window, "touchend", [first], [secondMoved]);
    vi.advanceTimersByTime(250);
    expect(onOpen).not.toHaveBeenCalled();
    fireMultiTouch(window, "touchend", [], [first]);
  });

  it("preserves a non-dragging touch session when pointerdown arrives after touchstart", () => {
    vi.useFakeTimers();
    const { body, onOpen } = renderSwipeOpenShelfBesideSidebar();

    const start = createTouch(300, 160, 40);
    const end = createTouch(100, 162, 40);
    fireMultiTouch(body, "touchstart", [start], [start]);
    firePointer(body, "pointerdown", 300, 160, 41);
    fireMultiTouch(window, "touchmove", [end], [end]);
    fireMultiTouch(window, "touchend", [], [end]);
    vi.advanceTimersByTime(250);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("finishes an opening swipe whose touched node remounts mid-drag", () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 400,
      });
      const view = (version: number) => (
        <>
          <main data-sidebar="inset">
            <div key={version} data-testid="main-body" />
          </main>
          <CompactSecondaryPanelShelf
            open={false}
            onClose={vi.fn()}
            onOpen={onOpen}
            srLabel="Right panel"
          >
            <div data-testid="panel-body" />
          </CompactSecondaryPanelShelf>
        </>
      );
      const { rerender } = render(view(1));
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const body = screen.getByTestId("main-body");

      fireTouch(body, "touchstart", createTouch(300, 160));
      fireTouch(window, "touchmove", createTouch(260, 162));
      rerender(view(2));
      expect(body.isConnected).toBe(false);
      fireTouch(body, "touchmove", createTouch(100, 162));
      fireTouch(body, "touchend", createTouch(100, 162));
      vi.advanceTimersByTime(250);

      expect(onOpen).toHaveBeenCalledOnce();
      expect(inset.style.translate).toBe("");
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("finishes a closing swipe whose touched node remounts mid-drag", () => {
    const onClose = vi.fn();
    const view = (version: number) => (
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <div key={version} data-testid="panel-body" />
      </CompactSecondaryPanelShelf>
    );
    const { rerender } = render(view(1));
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    rerender(view(2));
    expect(body.isConnected).toBe(false);
    fireTouch(body, "touchmove", createTouch(280, 164));
    fireTouch(body, "touchend", createTouch(280, 164));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("navigates tab swipes without dismissing while preserving body dismissal", () => {
    const onClose = vi.fn();
    const tabs = ["README.md", "package.json", "AGENTS.md"].map((label) => ({
      id: label,
      label,
      ariaLabel: label,
      leadingVisual: null,
      onSelect: vi.fn(),
      onClose: null,
    }));
    render(
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <MobilePanelTabPager
          activeTabId="package.json"
          fixedTabs={[]}
          tabs={tabs}
          newTabControl={null}
        />
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });
    const tab = screen.getByRole("button", { name: "package.json" });

    for (const endX of [280, 40]) {
      fireTouch(tab, "touchstart", createTouch(160, 20));
      fireTouch(tab, "touchmove", createTouch(endX, 20));
      fireTouch(tab, "touchend", createTouch(endX, 20));
      expect(onClose).not.toHaveBeenCalled();
    }
    expect(tabs[0].onSelect).toHaveBeenCalledOnce();
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();

    const body = screen.getByTestId("panel-body");
    fireTouch(body, "touchstart", createTouch(60, 160));
    fireTouch(body, "touchmove", createTouch(280, 164));
    fireTouch(body, "touchend", createTouch(280, 164));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["before touch", "after long press"])(
    "preserves text selection established %s instead of dismissing",
    (timing) => {
      const { onClose } = renderShelf(true);
      const shelf = screen.getByTestId("secondary-panel-shelf");
      const body = screen.getByTestId("panel-body");
      body.textContent = "Select this preview text";
      Object.defineProperty(shelf, "clientWidth", { value: 300 });
      const selectText = () => {
        const range = document.createRange();
        range.selectNodeContents(body);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        expect(document.getSelection()?.toString()).toBe(
          "Select this preview text",
        );
      };

      if (timing === "before touch") selectText();
      fireTouch(body, "touchstart", createTouch(60, 160));
      if (timing === "after long press") selectText();
      fireTouch(window, "touchmove", createTouch(240, 164));
      fireTouch(window, "touchend", createTouch(240, 164));

      expect(onClose).not.toHaveBeenCalled();
      expect(window.getSelection()?.toString()).toBe(
        "Select this preview text",
      );

      window.getSelection()?.removeAllRanges();
      fireTouch(body, "touchstart", createTouch(60, 160));
      fireTouch(window, "touchmove", createTouch(240, 164));
      fireTouch(window, "touchend", createTouch(240, 164));
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it("clears only its selected text on close so reopening restores swiping", () => {
    const onClose = vi.fn();
    const view = (open: boolean) => (
      <>
        <div data-testid="outside-selection">Outside selection</div>
        <CompactSecondaryPanelShelf
          open={open}
          onClose={onClose}
          srLabel="Right panel"
        >
          <div data-testid="panel-body">Preview selection</div>
        </CompactSecondaryPanelShelf>
      </>
    );
    const selectContents = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    };
    const { rerender } = render(view(true));

    selectContents(screen.getByTestId("outside-selection"));
    rerender(view(false));
    expect(window.getSelection()?.toString()).toBe("Outside selection");

    rerender(view(true));
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    selectContents(screen.getByTestId("panel-body"));
    rerender(view(false));
    expect(window.getSelection()?.isCollapsed).toBe(true);

    rerender(view(true));
    fireTouch(shelf, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(240, 164));
    fireTouch(window, "touchend", createTouch(240, 164));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a closing swipe from the left browser edge", () => {
    const { onClose } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(shelf, "touchstart", createTouch(12, 160));
    fireTouch(window, "touchmove", createTouch(180, 164));
    fireTouch(window, "touchend", createTouch(180, 164));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("publishes the presentation so the page knows when to move aside", () => {
    const { rerender, unmount } = renderShelf(true);
    expect(getCompactSecondaryPanelPresentation()).toBe("full");

    rerender(
      <CompactSecondaryPanelShelf
        open={false}
        onClose={vi.fn()}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(getCompactSecondaryPanelPresentation()).toBe("closed");

    rerender(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(getCompactSecondaryPanelPresentation()).toBe("full");

    unmount();
    expect(getCompactSecondaryPanelPresentation()).toBe("closed");
  });

  it("closes on Escape only while open", () => {
    const { onClose, rerender } = renderShelf(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("contains focus, yields to nested overlays, and restores the trigger", () => {
    function FocusShelf() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open right panel
          </button>
          <CompactSecondaryPanelShelf
            open={open}
            onClose={() => setOpen(false)}
            srLabel="Right panel"
          >
            <button type="button">First action</button>
            <button type="button">Last action</button>
          </CompactSecondaryPanelShelf>
        </>
      );
    }

    render(<FocusShelf />);
    const trigger = screen.getByRole("button", { name: "Open right panel" });
    trigger.focus();
    fireEvent.click(trigger);
    const shelf = screen.getByRole("dialog", { name: "Right panel" });
    expect(document.activeElement).toBe(shelf);

    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "First action" }),
    );
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Last action" }),
    );

    const nestedAction = document.createElement("button");
    nestedAction.setAttribute("data-bb-portaled-overlay", "");
    nestedAction.addEventListener("keydown", (event) => {
      if (event.key === "Escape") event.preventDefault();
    });
    document.body.appendChild(nestedAction);
    nestedAction.focus();
    fireEvent.keyDown(nestedAction, { key: "Tab" });
    expect(document.activeElement).toBe(nestedAction);
    fireEvent.keyDown(nestedAction, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Right panel" })).not.toBeNull();
    nestedAction.remove();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(shelf.getAttribute("data-state")).toBe("closed");
    expect(shelf.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("renders outside the transformed page so it does not slide with it", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.closest('[data-sidebar="inset"]')).toBeNull();
    expect(shelf.parentElement).toBe(document.body);
  });
});
