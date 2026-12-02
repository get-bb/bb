// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import { MobilePanelTabPager } from "./MobilePanelTabPager";
import { buildBridgeInjectionScript } from "@bb/mobile-bridge";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { claimPageGesture } from "@/components/ui/page-gesture-owner";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";
import {
  getCompactSecondaryPanelPresentation,
  isCompactSecondaryPanelSwipeOpening,
} from "@/components/ui/secondary-panel-shelf-visibility";

function createTouch(clientX: number, clientY: number): Touch {
  return { identifier: 1, clientX, clientY } as Touch;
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

function installHapticBridge() {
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
  return postMessage;
}

function uninstallHapticBridge() {
  Reflect.deleteProperty(window, "ReactNativeWebView");
  Reflect.deleteProperty(window, "bb");
  resetNativeShellForTests();
}

function hapticCount(postMessage: ReturnType<typeof vi.fn>): number {
  return postMessage.mock.calls.filter(([message]) =>
    String(message).includes("haptic"),
  ).length;
}

function ToggleHarness({ initialOpen = true }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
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

function flickShelfClosed(panelBody: Element) {
  fireTouch(panelBody, "touchstart", createTouch(95, 160));
  vi.advanceTimersByTime(16);
  fireTouch(panelBody, "touchmove", createTouch(150, 160));
  vi.advanceTimersByTime(16);
  fireTouch(panelBody, "touchmove", createTouch(230, 160));
  vi.advanceTimersByTime(8);
  fireTouch(panelBody, "touchend", createTouch(240, 160));
}

afterEach(() => {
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

  it("picks up the page where a flick-close left it and keeps it under a still finger", () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 390,
      });
      render(<ToggleHarness />);
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 390 });

      flickShelfClosed(screen.getByTestId("panel-body"));
      expect(shelf.dataset.state).toBe("closed");
      const computedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        (element, pseudo) => {
          const style = computedStyle(element, pseudo);
          return element === inset
            ? ({ ...style, translate: "-60px" } as CSSStyleDeclaration)
            : style;
        },
      );

      const mainBody = screen.getByTestId("main-body");
      fireTouch(mainBody, "touchstart", createTouch(190, 160));
      fireTouch(window, "touchmove", createTouch(168, 161));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-60);
      vi.advanceTimersByTime(350);

      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-60);
      expect(shelf.style.zIndex).toBe("");
      expect(shelf.style.visibility).toBe("visible");
      fireTouch(window, "touchmove", createTouch(142, 161));
      expect(Number.parseFloat(inset.style.translate)).toBeCloseTo(-86);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("leaves the page to a newer gesture even when it writes the same value during a flick-close slide", () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 390,
      });
      render(<ToggleHarness />);
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 390 });

      flickShelfClosed(screen.getByTestId("panel-body"));
      expect(inset.style.translate).toBe("0px");
      claimPageGesture("sidebar");
      inset.style.translate = "0px";
      inset.style.transition = "translate 180ms ease-out";
      vi.advanceTimersByTime(400);

      expect(inset.style.translate).toBe("0px");
      expect(inset.style.transition).toBe("translate 180ms ease-out");
      expect(shelf.style.zIndex).toBe("");
      expect(shelf.style.visibility).toBe("");
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("restores the page to rest on Escape after a swipe-open whose offset a theme capped", () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 390,
      });
      render(<ToggleHarness initialOpen={false} />);
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      const capToThemeShelfWidth = () => {
        if (Number.parseFloat(inset.style.translate) < -335.4) {
          inset.style.translate = "-335.4px";
        }
      };

      const mainBody = screen.getByTestId("main-body");
      fireTouch(mainBody, "touchstart", createTouch(285, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(255, 161));
      capToThemeShelfWidth();
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(210, 161));
      capToThemeShelfWidth();
      vi.advanceTimersByTime(8);
      fireTouch(window, "touchend", createTouch(205, 161));
      capToThemeShelfWidth();
      vi.advanceTimersByTime(400);
      expect(shelf.dataset.state).toBe("full");

      fireEvent.keyDown(document, { key: "Escape" });
      vi.advanceTimersByTime(500);

      expect(shelf.dataset.state).toBe("closed");
      expect(inset.style.translate).toBe("");
      expect(inset.style.transition).toBe("");
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
    }
  });

  it("restores the page to rest on Escape while a theme holds the open page offset", () => {
    vi.useFakeTimers();
    try {
      render(<ToggleHarness />);
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      inset.style.translate = "-335.4px";

      fireEvent.keyDown(document, { key: "Escape" });

      expect(screen.getByTestId("secondary-panel-shelf").dataset.state).toBe(
        "closed",
      );
      expect(inset.style.translate).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("plays exactly one haptic for a flick close and one for a committed swipe open", () => {
    vi.useFakeTimers();
    const postMessage = installHapticBridge();
    try {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 390,
      });
      render(<ToggleHarness />);
      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 390 });

      flickShelfClosed(screen.getByTestId("panel-body"));
      vi.advanceTimersByTime(400);
      expect(shelf.dataset.state).toBe("closed");
      expect(hapticCount(postMessage)).toBe(1);

      const mainBody = screen.getByTestId("main-body");
      fireTouch(mainBody, "touchstart", createTouch(300, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(250, 161));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(150, 161));
      vi.advanceTimersByTime(8);
      fireTouch(window, "touchend", createTouch(140, 161));
      expect(hapticCount(postMessage)).toBe(1);
      vi.advanceTimersByTime(400);

      expect(shelf.dataset.state).toBe("full");
      expect(hapticCount(postMessage)).toBe(2);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
      uninstallHapticBridge();
    }
  });

  it("plays no open haptic when a second drag stops an opening flick from committing", () => {
    vi.useFakeTimers();
    const postMessage = installHapticBridge();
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
      expect(hapticCount(postMessage)).toBe(0);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
      uninstallHapticBridge();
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

  it("keeps portaled panel controls inside the device safe area", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.className).toContain("pt-[env(safe-area-inset-top)]");
    expect(shelf.className).toContain("pr-[env(safe-area-inset-right)]");
    expect(shelf.className).toContain(
      "pb-[var(--bb-safe-area-bottom,env(safe-area-inset-bottom))]",
    );
    expect(shelf.className).toContain("pl-[env(safe-area-inset-left)]");
  });

  it("stacks the full page panel above app chrome and below shared overlays", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.style.getPropertyValue("--secondary-panel-shelf-layer")).toBe(
      String(APP_OVERLAY_LAYER.secondaryPanelFullPage),
    );
    expect(shelf.className).toContain("z-(--secondary-panel-shelf-layer)");
    expect(APP_OVERLAY_LAYER.secondaryPanelFullPage).toBeGreaterThan(
      APP_OVERLAY_LAYER.sidebarTrigger,
    );
    expect(APP_OVERLAY_LAYER.sharedPortaledOverlay).toBeGreaterThan(
      APP_OVERLAY_LAYER.secondaryPanelFullPage,
    );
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

  it("restores the page after a cancelled close even when a tab swipe starts during its settle", () => {
    vi.useFakeTimers();
    try {
      const tabs = ["README.md", "package.json", "AGENTS.md"].map((label) => ({
        id: label,
        label,
        ariaLabel: label,
        leadingVisual: null,
        onSelect: vi.fn(),
        onClose: null,
      }));
      render(
        <>
          <main data-sidebar="inset" />
          <CompactSecondaryPanelShelf
            open
            onClose={vi.fn()}
            srLabel="Right panel"
          >
            <MobilePanelTabPager
              activeTabId="package.json"
              fixedTabs={[]}
              tabs={tabs}
              newTabControl={null}
            />
            <div data-testid="panel-body" />
          </CompactSecondaryPanelShelf>
        </>,
      );
      const inset = document.querySelector<HTMLElement>(
        '[data-sidebar="inset"]',
      );
      if (inset === null) throw new Error("missing inset");
      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 390 });
      const body = screen.getByTestId("panel-body");

      fireTouch(body, "touchstart", createTouch(60, 160));
      vi.advanceTimersByTime(100);
      fireTouch(body, "touchmove", createTouch(160, 160));
      vi.advanceTimersByTime(100);
      fireTouch(body, "touchmove", createTouch(100, 160));
      vi.advanceTimersByTime(100);
      fireTouch(body, "touchend", createTouch(90, 160));
      expect(shelf.dataset.state).toBe("full");
      expect(inset.style.translate).not.toBe("");

      const tab = screen.getByRole("button", { name: "package.json" });
      fireTouch(tab, "touchstart", createTouch(160, 20));
      vi.advanceTimersByTime(16);
      fireTouch(tab, "touchmove", createTouch(120, 20));
      vi.advanceTimersByTime(400);

      expect(inset.style.translate).toBe("");
      expect(inset.style.transition).toBe("");
      fireTouch(tab, "touchend", createTouch(120, 20));
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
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

  it("hides the closed shelf so it cannot cover the sidebar shelf", () => {
    renderShelf(false);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.dataset.state).toBe("closed");
    expect(shelf.style.getPropertyValue("--secondary-panel-shelf-layer")).toBe(
      String(APP_OVERLAY_LAYER.secondaryPanel),
    );
    expect(shelf.className).toContain("data-[state=closed]:invisible");
    expect(shelf.className).toContain("visibility_0s_linear_220ms]");
    expect(shelf.className).toContain("motion-reduce:transition-none!");
  });

  it("marks the shelf inert while closed and interactive while open", () => {
    const { rerender } = renderShelf(false);
    expect(
      screen.getByTestId("secondary-panel-shelf").hasAttribute("inert"),
    ).toBe(true);

    rerender(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(
      screen.getByTestId("secondary-panel-shelf").hasAttribute("inert"),
    ).toBe(false);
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
