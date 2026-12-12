// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobilePanelTabPager } from "./MobilePanelTabPager";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createTabs(labels = ["README.md", "package.json", "AGENTS.md"]) {
  return labels.map((label) => ({
    id: label,
    label,
    ariaLabel: label,
    leadingVisual: null,
    onSelect: vi.fn(),
    onClose: vi.fn(),
  }));
}

function createFixedTabs() {
  return ["Info", "Diff"].map((label) => ({
    id: label,
    label,
    ariaLabel: label,
    leadingVisual: null,
    onSelect: vi.fn(),
  }));
}

function createTouch(
  clientX: number,
  clientY: number,
  identifier: number,
): Touch {
  return { identifier, clientX, clientY } as Touch;
}

function createTouchList(...touches: Touch[]): TouchList {
  return Object.assign(touches, {
    item: (index: number) => touches[index] ?? null,
    length: touches.length,
  }) as unknown as TouchList;
}

function fireMultiTouch(
  target: Element | Window,
  type: "touchstart" | "touchmove" | "touchend",
  touches: Touch[],
  changedTouches: Touch[],
  timeStamp?: number,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList(...touches) },
    changedTouches: { value: createTouchList(...changedTouches) },
    ...(timeStamp === undefined ? {} : { timeStamp: { value: timeStamp } }),
  });
  fireEvent(target, event);
}

describe("MobilePanelTabPager", () => {
  it("shows the fixed buttons and one content tab while navigating a narrow header", () => {
    const tabs = createTabs();
    const { rerender } = render(
      <MobilePanelTabPager
        activeTabId="package.json"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={<button>Add tab</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Info" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Diff" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "README.md" })).toBeNull();
    expect(screen.queryByRole("button", { name: "AGENTS.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next tab" }));
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Previous tab" }));
    expect(tabs[0].onSelect).toHaveBeenCalledOnce();
    rerender(
      <MobilePanelTabPager
        activeTabId="README.md"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    expect(
      screen
        .getByRole("button", { name: "Previous tab" })
        .hasAttribute("disabled"),
    ).toBe(true);
    rerender(
      <MobilePanelTabPager
        activeTabId="AGENTS.md"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Next tab" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("uses wider headers for neighboring tabs and keeps selection visible through resize and removal", () => {
    let width = 460;
    let measure = () => {};
    const disconnect = vi.fn();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width + 108,
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const label = this.querySelector("button[aria-pressed]")?.getAttribute(
          "aria-label",
        );
        const widths: Record<string, number> = {
          "README.md": 109,
          "package.json": 114,
          "AGENTS.md": 108,
          "MobilePanelTabPager.tsx": 144,
          "ThreadSecondaryPanel.tsx": 144,
        };
        return DOMRect.fromRect({
          width: this.hasAttribute("data-panel-tab-measure")
            ? widths[label ?? ""]
            : 32,
          height: 32,
        });
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: ResizeObserverEntry[]) => void) {
          measure = () => callback([]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const tabs = createTabs([
      "README.md",
      "package.json",
      "AGENTS.md",
      "MobilePanelTabPager.tsx",
      "ThreadSecondaryPanel.tsx",
    ]);
    const panel = (activeTabId: string, currentTabs = tabs) => (
      <MobilePanelTabPager
        activeTabId={activeTabId}
        fixedTabs={createFixedTabs()}
        tabs={currentTabs}
        newTabControl={<button>Add tab</button>}
      />
    );
    const { rerender, unmount } = render(panel("package.json"));
    for (const tab of tabs.slice(1, 4)) {
      expect(screen.getByRole("button", { name: tab.label })).toBeDefined();
    }
    expect(screen.queryByRole("button", { name: "README.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next tab" }));
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    expect(tabs[4].onSelect).not.toHaveBeenCalled();

    rerender(panel("ThreadSecondaryPanel.tsx"));
    expect(screen.queryByRole("button", { name: "package.json" })).toBeNull();
    expect(screen.getByRole("button", { name: "AGENTS.md" })).toBeDefined();
    act(() => {
      width = 180;
      measure();
    });
    expect(screen.queryByRole("button", { name: "AGENTS.md" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "ThreadSecondaryPanel.tsx" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    act(() => {
      width = 310;
      measure();
    });
    expect(
      screen.getByRole("button", { name: "MobilePanelTabPager.tsx" }),
    ).toBeDefined();
    rerender(panel("MobilePanelTabPager.tsx", tabs.slice(0, 4)));
    expect(screen.getByRole("button", { name: "AGENTS.md" })).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "ThreadSecondaryPanel.tsx" }),
    ).toBeNull();
    const disconnects = disconnect.mock.calls.length;
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(disconnects + 1);
  });

  it("keeps the last content tab available while Info or Diff is selected", () => {
    const tabs = createTabs();
    const fixedTabs = createFixedTabs();
    const { rerender } = render(
      <MobilePanelTabPager
        activeTabId="package.json"
        fixedTabs={fixedTabs}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    for (const fixedTab of fixedTabs) {
      fireEvent.click(screen.getByRole("button", { name: fixedTab.label }));
      expect(fixedTab.onSelect).toHaveBeenCalledOnce();
      rerender(
        <MobilePanelTabPager
          activeTabId={fixedTab.id}
          fixedTabs={fixedTabs}
          tabs={tabs}
          newTabControl={null}
        />,
      );
      expect(screen.getByText(fixedTab.label).className).toContain("sr-only");
      expect(
        screen
          .getByRole("button", { name: fixedTab.label })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      const contentTab = screen.getByRole("button", { name: "package.json" });
      expect(contentTab.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(contentTab);
    }
    expect(tabs[1].onSelect).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Next tab" }));
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    rerender(
      <MobilePanelTabPager
        activeTabId="Info"
        fixedTabs={fixedTabs}
        tabs={[tabs[0], tabs[2]]}
        newTabControl={null}
      />,
    );
    expect(screen.getByRole("button", { name: "README.md" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "package.json" })).toBeNull();
  });

  it("advances once for a horizontal swipe and suppresses the resulting close click", () => {
    const tabs = createTabs();
    render(
      <MobilePanelTabPager
        activeTabId="package.json"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    const close = screen.getByRole("button", { name: "Close package.json" });
    fireEvent.touchStart(close, { touches: [{ clientX: 160, clientY: 20 }] });
    fireEvent.touchEnd(close, {
      changedTouches: [{ clientX: 40, clientY: 25 }],
    });
    fireEvent.click(close);
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    expect(tabs[1].onClose).not.toHaveBeenCalled();
    fireEvent.touchStart(close, { touches: [{ clientX: 80, clientY: 20 }] });
    fireEvent.touchEnd(close, {
      changedTouches: [{ clientX: 80, clientY: 20 }],
    });
    fireEvent.click(close);
    expect(tabs[1].onClose).toHaveBeenCalledOnce();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    fireEvent.touchStart(close, { touches: [{ clientX: 160, clientY: 20 }] });
    fireEvent.touchEnd(close, {
      changedTouches: [{ clientX: 40, clientY: 25 }],
    });
    clock.mockReturnValue(now + 501);
    fireEvent.click(close);
    expect(tabs[1].onClose).toHaveBeenCalledTimes(2);
  });

  it("ignores vertical drags and short movements", () => {
    const tabs = createTabs();
    render(
      <MobilePanelTabPager
        activeTabId="package.json"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    const tab = screen.getByRole("button", { name: "package.json" });
    for (const end of [
      { clientX: 140, clientY: 22 },
      { clientX: 120, clientY: 120 },
    ]) {
      fireEvent.touchStart(tab, { touches: [{ clientX: 160, clientY: 20 }] });
      fireEvent.touchEnd(tab, { changedTouches: [end] });
    }
    expect(tabs[0].onSelect).not.toHaveBeenCalled();
    expect(tabs[2].onSelect).not.toHaveBeenCalled();
  });

  it.each([5, 16, 80])(
    "keeps the tab and delivers the close click for a short untracked touch released after %ims",
    (releaseMs) => {
      const tabs = createTabs();
      render(
        <MobilePanelTabPager
          activeTabId="package.json"
          fixedTabs={createFixedTabs()}
          tabs={tabs}
          newTabControl={null}
        />,
      );
      const close = screen.getByRole("button", { name: "Close package.json" });
      const start = createTouch(160, 20, 1);
      const end = createTouch(140, 22, 1);
      fireMultiTouch(close, "touchstart", [start], [start], 1000);
      fireMultiTouch(close, "touchend", [], [end], 1000 + releaseMs);
      fireEvent.click(close);
      expect(tabs[0].onSelect).not.toHaveBeenCalled();
      expect(tabs[2].onSelect).not.toHaveBeenCalled();
      expect(tabs[1].onClose).toHaveBeenCalledOnce();
    },
  );

  it("swipes tabs with a stuck ghost touch after resize while still ignoring a real second finger", () => {
    const tabs = createTabs();
    render(
      <MobilePanelTabPager
        activeTabId="package.json"
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    const viewport = screen.getByTestId("mobile-panel-tab-viewport");
    const ghost = createTouch(10, 10, 0);
    fireMultiTouch(viewport, "touchstart", [ghost], [ghost]);
    fireEvent(window, new Event("resize"));

    const start = createTouch(160, 20, 1);
    const end = createTouch(80, 25, 1);
    fireMultiTouch(viewport, "touchstart", [ghost, start], [start]);
    fireMultiTouch(viewport, "touchend", [ghost], [end]);
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();

    const realFirst = createTouch(40, 20, 2);
    const realSecondStart = createTouch(160, 20, 3);
    const realSecondEnd = createTouch(80, 25, 3);
    fireMultiTouch(viewport, "touchstart", [ghost, realFirst], [realFirst]);
    fireMultiTouch(
      viewport,
      "touchstart",
      [ghost, realFirst, realSecondStart],
      [realSecondStart],
    );
    fireMultiTouch(viewport, "touchend", [ghost, realFirst], [realSecondEnd]);
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    fireMultiTouch(viewport, "touchend", [ghost], [realFirst]);
  });
});

describe("MobilePanelTabPager paging physics", () => {
  function renderPager(activeTabId: string) {
    vi.useFakeTimers();
    const tabs = createTabs();
    render(
      <MobilePanelTabPager
        activeTabId={activeTabId}
        fixedTabs={createFixedTabs()}
        tabs={tabs}
        newTabControl={null}
      />,
    );
    const viewport = screen.getByTestId("mobile-panel-tab-viewport");
    const strip = viewport.firstElementChild as HTMLElement;
    return { tabs, viewport, strip };
  }

  function stripOffset(strip: HTMLElement): number {
    return Number(
      /translateX\((-?[\d.]+)px\)/.exec(strip.style.transform)?.[1],
    );
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves the tab strip with the finger and pages on a short quick flick", () => {
    const { tabs, viewport, strip } = renderPager("package.json");
    const rest = stripOffset(strip);

    fireEvent.touchStart(viewport, {
      touches: [{ clientX: 160, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(16);
    });
    fireEvent.touchMove(viewport, { touches: [{ clientX: 145, clientY: 20 }] });
    expect(stripOffset(strip)).toBeCloseTo(rest - 15);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    fireEvent.touchMove(viewport, { touches: [{ clientX: 132, clientY: 20 }] });
    act(() => {
      vi.advanceTimersByTime(8);
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ clientX: 128, clientY: 20 }],
    });

    expect(tabs[2].onSelect).toHaveBeenCalledOnce();
    expect(tabs[0].onSelect).not.toHaveBeenCalled();
  });

  it("recentres the strip when a new finger replaces a paging touch orphaned by resize", () => {
    const { tabs, viewport, strip } = renderPager("package.json");
    const rest = strip.style.transform;
    const orphanStart = createTouch(160, 20, 1);
    const orphanMoved = createTouch(125, 20, 1);
    fireMultiTouch(viewport, "touchstart", [orphanStart], [orphanStart], 1000);
    fireMultiTouch(viewport, "touchmove", [orphanMoved], [orphanMoved], 1020);
    expect(strip.style.transform).not.toBe(rest);
    fireEvent(window, new Event("resize"));

    const tap = createTouch(165, 20, 2);
    fireMultiTouch(viewport, "touchstart", [orphanMoved, tap], [tap], 1050);
    fireMultiTouch(viewport, "touchend", [orphanMoved], [tap], 1150);
    act(() => {
      vi.advanceTimersByTime(350);
    });

    expect(strip.style.transform).toBe(rest);
    expect(tabs[0].onSelect).not.toHaveBeenCalled();
    expect(tabs[2].onSelect).not.toHaveBeenCalled();
  });

  it("settles the strip back when a second finger interrupts a drag", () => {
    const { tabs, viewport, strip } = renderPager("package.json");
    const rest = stripOffset(strip);

    fireEvent.touchStart(viewport, {
      touches: [{ identifier: 1, clientX: 160, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(16);
    });
    fireEvent.touchMove(viewport, {
      touches: [{ identifier: 1, clientX: 195, clientY: 20 }],
    });
    expect(stripOffset(strip)).toBeCloseTo(rest + 35);

    fireEvent.touchStart(viewport, {
      touches: [
        { identifier: 1, clientX: 195, clientY: 20 },
        { identifier: 2, clientX: 120, clientY: 20 },
      ],
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ identifier: 2, clientX: 120, clientY: 20 }],
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ identifier: 1, clientX: 195, clientY: 20 }],
    });

    expect(stripOffset(strip)).toBeCloseTo(rest);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(stripOffset(strip)).toBeCloseTo(rest);
    expect(tabs.every((tab) => tab.onSelect.mock.calls.length === 0)).toBe(
      true,
    );
  });

  it("ends paging when a tap interrupts a reduced-motion settle", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }));
    const { tabs, viewport, strip } = renderPager("package.json");
    const rest = stripOffset(strip);
    const visibleTabCount = () =>
      [...strip.children].filter(
        (child) =>
          child instanceof HTMLElement && child.style.visibility !== "hidden",
      ).length;
    const restingTabCount = visibleTabCount();

    fireEvent.touchStart(viewport, {
      touches: [{ identifier: 1, clientX: 160, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.touchMove(viewport, {
      touches: [{ identifier: 1, clientX: 195, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ identifier: 1, clientX: 195, clientY: 20 }],
    });
    expect(visibleTabCount()).toBeGreaterThan(restingTabCount);

    fireEvent.touchStart(viewport, {
      touches: [{ identifier: 2, clientX: 160, clientY: 20 }],
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ identifier: 2, clientX: 160, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(stripOffset(strip)).toBeCloseTo(rest);
    expect(strip.style.transition).toBe("");
    expect(visibleTabCount()).toBe(restingTabCount);
    expect(tabs.every((tab) => tab.onSelect.mock.calls.length === 0)).toBe(
      true,
    );
  });

  it("resists a drag past the last tab and settles back without paging", () => {
    const { tabs, viewport, strip } = renderPager("AGENTS.md");
    const rest = stripOffset(strip);

    fireEvent.touchStart(viewport, {
      touches: [{ clientX: 160, clientY: 20 }],
    });
    act(() => {
      vi.advanceTimersByTime(16);
    });
    fireEvent.touchMove(viewport, { touches: [{ clientX: 60, clientY: 20 }] });
    const pulled = rest - stripOffset(strip);
    expect(pulled).toBeGreaterThan(0);
    expect(pulled).toBeLessThan(100);

    act(() => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.touchEnd(viewport, {
      changedTouches: [{ clientX: 60, clientY: 20 }],
    });
    expect(stripOffset(strip)).toBeCloseTo(rest);
    expect(tabs.every((tab) => tab.onSelect.mock.calls.length === 0)).toBe(
      true,
    );
  });
});
