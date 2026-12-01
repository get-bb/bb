// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { memo, startTransition, useState } from "react";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  Sidebar,
  SidebarCollapsibleBody,
  SidebarContent,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useIsSidebarFramed,
  useIsSidebarShowing,
  useOptionalIsSidebarShowing,
  useSidebar,
  useSidebarKeepsCollapsedRail,
} from "./sidebar";
import { setCompactSecondaryPanelSwipeOpening } from "./secondary-panel-shelf-visibility";
import {
  buildBridgeInjectionScript,
  type NativeCapability,
} from "@bb/mobile-bridge";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";

function installNativeShell(
  capabilities: NativeCapability[] = [],
  postMessage: (message: string) => void = () => {},
) {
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
      capabilities,
      nativeDownloads: true,
    }),
  )(window);
  resetNativeShellForTests();
}

function hapticMessages(postMessage: ReturnType<typeof vi.fn>): string[] {
  return postMessage.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.includes("haptic"));
}

function uninstallNativeShell() {
  Reflect.deleteProperty(window, "ReactNativeWebView");
  Reflect.deleteProperty(window, "bb");
  resetNativeShellForTests();
}

afterEach(() => {
  uninstallNativeShell();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const MOBILE_TOGGLE_SETTLE_MS = 220;

function settleMobileToggle() {
  act(() => {
    vi.advanceTimersByTime(MOBILE_TOGGLE_SETTLE_MS);
  });
}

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
  target: Element | Document | Window,
  type: "touchstart" | "touchmove",
  touch: Touch,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList(touch) },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function fireTouchEnd(target: Element | Document | Window, touch: Touch) {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList() },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function firePointer(
  target: Element | Document | Window,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number,
  clientY: number,
  pointerId = 1,
  isPrimary = true,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: "touch" },
    isPrimary: { value: isPrimary },
    button: { value: 0 },
    buttons: { value: 1 },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  fireEvent(target, event);
}

function renderScrollerSwipeHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <div data-testid="scroller" style={{ overflowX: "auto" }}>
            <div data-sidebar-swipe-selectable>Wide code block</div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
  const scroller = screen.getByTestId("scroller");
  let scrollWidthReads = 0;
  Object.defineProperty(scroller, "scrollWidth", {
    get: () => {
      scrollWidthReads += 1;
      return 500;
    },
  });
  Object.defineProperty(scroller, "clientWidth", { get: () => 100 });
  return {
    prose: screen.getByText("Wide code block"),
    getScrollWidthReads: () => scrollWidthReads,
  };
}

function renderSelectableSwipeHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <div data-sidebar-swipe-selectable>Selectable message prose</div>
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
}

function OptionalSidebarProbe() {
  const isShowing = useOptionalIsSidebarShowing();
  return <div data-sidebar-showing={String(isShowing)} />;
}

describe("useOptionalIsSidebarShowing", () => {
  it("returns null outside SidebarProvider instead of throwing", () => {
    expect(renderToString(<OptionalSidebarProbe />)).toContain(
      'data-sidebar-showing="null"',
    );
  });
});

describe("useIsSidebarShowing", () => {
  it("re-renders its reader only when the visible bit flips, not on every provider commit", () => {
    vi.useFakeTimers();
    const showingRenders: boolean[] = [];
    const ShowingReader = memo(function ShowingReader() {
      const isShowing = useIsSidebarShowing();
      showingRenders.push(isShowing);
      return <output data-testid="showing">{String(isShowing)}</output>;
    });
    function Controls() {
      const {
        openMobileSidebar,
        closeMobileSidebar,
        setSuppressMobileOpenAnimation,
      } = useSidebar();
      return (
        <>
          <button type="button" onClick={openMobileSidebar}>
            open
          </button>
          <button type="button" onClick={closeMobileSidebar}>
            close
          </button>
          <button
            type="button"
            onClick={() => setSuppressMobileOpenAnimation(true)}
          >
            suppress
          </button>
        </>
      );
    }
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <ShowingReader />
          <Controls />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );
    expect(screen.getByTestId("showing").textContent).toBe("false");
    const settled = showingRenders.length;

    fireEvent.click(screen.getByRole("button", { name: "suppress" }));
    expect(showingRenders).toHaveLength(settled);

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    settleMobileToggle();
    expect(screen.getByTestId("showing").textContent).toBe("true");
    const afterOpen = showingRenders.length;
    expect(afterOpen).toBe(settled + 1);

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(showingRenders).toHaveLength(afterOpen);
    settleMobileToggle();
    expect(screen.getByTestId("showing").textContent).toBe("false");
    expect(showingRenders).toHaveLength(afterOpen + 1);
  });
});

function CollapsedRailProbe() {
  const keepsCollapsedRail = useSidebarKeepsCollapsedRail();
  const isShowing = useIsSidebarShowing();
  return (
    <output
      data-testid="collapsed-rail-probe"
      data-keeps-rail={String(keepsCollapsedRail)}
      data-showing={String(isShowing)}
    />
  );
}

function getDesktopSidebarParts(): {
  root: HTMLElement;
  gap: HTMLElement;
  panel: HTMLElement;
} {
  const gap = document.querySelector('[data-sidebar="gap"]');
  const panel = document.querySelector('[data-sidebar="panel"]');
  const root = gap?.parentElement;
  if (
    !(gap instanceof HTMLElement) ||
    !(panel instanceof HTMLElement) ||
    !(root instanceof HTMLElement)
  ) {
    throw new Error("Expected the desktop sidebar root, gap, and panel");
  }
  return { root, gap, panel };
}

describe("desktop collapsed rail", () => {
  it("collapses to the rail width instead of sliding off canvas", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider collapsedRailWidth="52px" defaultOpen>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarTrigger />
          <CollapsedRailProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const { root, gap, panel } = getDesktopSidebarParts();
    const probe = screen.getByTestId("collapsed-rail-probe");
    expect(root.dataset.collapsible).toBe("");
    expect(probe.dataset.keepsRail).toBe("true");
    expect(probe.dataset.showing).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(root.dataset.state).toBe("collapsed");
    expect(root.dataset.collapsible).toBe("rail");
    expect(probe.dataset.showing).toBe("false");
    for (const part of [gap, panel]) {
      expect(part.style.getPropertyValue("--sidebar-rail-width")).toBe("52px");
      expect(part.className).toContain(
        "group-data-[collapsible=rail]:w-(--sidebar-rail-width)",
      );
    }
  });

  it("parks the body beside the rail at its expanded width and takes it out of reach", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider collapsedRailWidth="52px" width="333px" defaultOpen>
          <Sidebar>
            <SidebarCollapsibleBody data-testid="body">
              <button type="button">Thread row</button>
            </SidebarCollapsibleBody>
          </Sidebar>
          <SidebarTrigger />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const body = screen.getByTestId("body");
    const content = screen.getByRole("button", {
      name: "Thread row",
    }).parentElement;
    expect(body.hasAttribute("inert")).toBe(false);
    expect(content?.style.width).toBe("calc(281px)");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(body.hasAttribute("inert")).toBe(true);
    expect(content?.style.width).toBe("calc(281px)");
    expect(body.className).toContain("group-data-[collapsible=rail]:invisible");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(body.hasAttribute("inert")).toBe(false);
  });

  it("slides fully off canvas when no rail width is configured", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider defaultOpen={false}>
          <Sidebar>Sidebar content</Sidebar>
          <CollapsedRailProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const { root, panel } = getDesktopSidebarParts();
    expect(root.dataset.collapsible).toBe("offcanvas");
    expect(panel.style.getPropertyValue("--sidebar-rail-width")).toBe("");
    expect(screen.getByTestId("collapsed-rail-probe").dataset.keepsRail).toBe(
      "false",
    );
  });

  it("drops the rail on compact viewports, where the drawer hides entirely", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider collapsedRailWidth="52px">
          <Sidebar>Sidebar content</Sidebar>
          <CollapsedRailProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const probe = screen.getByTestId("collapsed-rail-probe");
    expect(probe.dataset.keepsRail).toBe("false");
    expect(probe.dataset.showing).toBe("false");
    expect(document.querySelector('[data-sidebar="gap"]')).toBeNull();
    expect(document.querySelector('[data-collapsible="rail"]')).toBeNull();
  });
});

function FramedProbe() {
  return (
    <output data-testid="framed-probe">{String(useIsSidebarFramed())}</output>
  );
}

describe("framed desktop sidebar", () => {
  it("rounds the leading card corner on whichever surface touches the rail", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider
          framed
          collapsedRailWidth="52px"
          data-testid="wrapper"
          defaultOpen
        >
          <Sidebar>
            <SidebarCollapsibleBody data-testid="body">
              Sidebar content
            </SidebarCollapsibleBody>
          </Sidebar>
          <SidebarInset data-testid="inset" />
          <SidebarTrigger />
          <FramedProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const inset = screen.getByTestId("inset");
    const body = screen.getByTestId("body");
    expect(screen.getByTestId("framed-probe").textContent).toBe("true");
    expect(screen.getByTestId("wrapper").dataset.framed).toBe("");
    expect(
      screen
        .getByTestId("wrapper")
        .classList.contains("pl-(--bb-window-frame-leading-lip)"),
    ).toBe(false);
    expect(
      screen
        .getByTestId("wrapper")
        .style.getPropertyValue("--bb-window-card-collapsed-left"),
    ).toBe("52px");
    expect(body.classList.contains("rounded-tl-(--bb-frame-card-radius)")).toBe(
      true,
    );
    expect(body.classList.contains("rounded-bl-(--bb-frame-card-radius)")).toBe(
      true,
    );
    expect(
      inset.classList.contains("before:rounded-tl-(--bb-frame-card-radius)"),
    ).toBe(false);
    expect(
      inset.classList.contains("before:rounded-bl-(--bb-frame-card-radius)"),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(
      inset.classList.contains("before:rounded-tl-(--bb-frame-card-radius)"),
    ).toBe(true);
    expect(
      inset.classList.contains("before:rounded-bl-(--bb-frame-card-radius)"),
    ).toBe(true);
  });

  it("keeps a lip of window frame on both sides of and below the card", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider framed data-testid="wrapper">
          <Sidebar data-testid="panel">Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const inset = screen.getByTestId("inset");
    expect(wrapper.classList.contains("pr-(--bb-window-frame-lip)")).toBe(true);
    expect(wrapper.classList.contains("pb-(--bb-window-frame-lip)")).toBe(true);
    expect(
      wrapper.classList.contains("pl-(--bb-window-frame-leading-lip)"),
    ).toBe(true);
    expect(
      wrapper.style.getPropertyValue("--bb-window-card-collapsed-left"),
    ).toBe("var(--bb-window-frame-leading-lip)");
    expect(screen.getByTestId("panel").className).toContain(
      "left-(--bb-window-frame-leading-lip)",
    );
    expect(screen.getByTestId("panel").className).toContain(
      "var(--bb-shell-height)_-_var(--bb-window-frame-top)_-_var(--bb-window-frame-lip)",
    );
    for (const edge of [
      "before:rounded-tr-(--bb-frame-card-radius)",
      "before:rounded-br-(--bb-frame-card-radius)",
      "px-px",
      "pb-px",
    ]) {
      expect(inset.classList.contains(edge)).toBe(true);
    }
    const insetEdge = inset.lastElementChild;
    expect(insetEdge?.getAttribute("data-sidebar")).toBe("inset-edge");
    for (const edge of [
      "z-50",
      "border",
      "rounded-tr-(--bb-frame-card-radius)",
      "rounded-br-(--bb-frame-card-radius)",
    ]) {
      expect(insetEdge?.classList.contains(edge)).toBe(true);
    }
    expect(inset.classList.contains("-mt-(--bb-window-title-bar-height)")).toBe(
      true,
    );
    expect(screen.getByTestId("window-title-bar-drag-region")).toBeTruthy();
  });

  it("leaves compact viewports and unframed sidebars as they were", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider framed data-testid="wrapper">
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
          <FramedProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(screen.getByTestId("framed-probe").textContent).toBe("false");
    expect(screen.getByTestId("wrapper").dataset.framed).toBeUndefined();
    expect(screen.getByTestId("inset").classList.contains("border-t")).toBe(
      false,
    );
  });
});

describe("SidebarTrigger", () => {
  it("uses the shared sidebar icon on every viewport", () => {
    const markup = renderToString(
      <SidebarProvider>
        <SidebarTrigger />
      </SidebarProvider>,
    );

    expect(markup).toContain('data-icon="PanelLeft"');
    expect(markup).not.toContain('data-icon="AlignLeft"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).not.toContain('aria-pressed="');
  });
});

describe("SidebarContent", () => {
  it("owns the sidebar surface used behind transparent and sticky rows", () => {
    render(<SidebarContent data-testid="content">Rows</SidebarContent>);

    expect(screen.getByTestId("content").classList).toContain("bg-sidebar");
  });

  it("publishes its scrollbar lane and keeps it current when the scrollbar style changes", () => {
    const observers: {
      callback: ResizeObserverCallback;
      instance: ResizeObserver;
      targets: Set<Element>;
    }[] = [];
    class StubResizeObserver {
      private readonly targets = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        observers.push({
          callback,
          instance: this as unknown as ResizeObserver,
          targets: this.targets,
        });
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    }
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(256);
    const clientWidth = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(246);

    render(<SidebarContent data-testid="content">Rows</SidebarContent>);
    const content = screen.getByTestId("content");
    expect(content.style.getPropertyValue("--bb-sidebar-scrollbar-lane")).toBe(
      "10px",
    );

    clientWidth.mockReturnValue(256);
    act(() => {
      for (const { callback, instance, targets } of observers) {
        if (targets.has(content)) {
          callback([], instance);
        }
      }
    });
    expect(content.style.getPropertyValue("--bb-sidebar-scrollbar-lane")).toBe(
      "0px",
    );
  });
});

function getMobilePanel(): HTMLElement | null {
  const panel = document.querySelector('[data-sidebar="panel"]');
  return panel instanceof HTMLElement ? panel : null;
}

const SHELF_OPEN_TRANSLATE = "360px";
const SHELF_CLOSED_TRANSLATE = "0px";

function getShelfRevealTranslate(): string {
  const backdrop = document.querySelector("[data-sidebar-mobile-backdrop]");
  return backdrop instanceof HTMLElement ? backdrop.style.translate : "";
}

function getShelfInsetTranslate(): string {
  const inset = document.querySelector('[data-sidebar="inset"]');
  return inset instanceof HTMLElement ? inset.style.translate : "";
}

const MOBILE_REALIZE_TIMEOUT_MS = 1000;

function settleMobileRealization() {
  act(() => {
    vi.advanceTimersByTime(MOBILE_REALIZE_TIMEOUT_MS);
  });
}

function SidebarWithShelf({ shelfOpen }: { shelfOpen: boolean }) {
  return (
    <>
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            <div data-sidebar-swipe-selectable>Selectable message prose</div>
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>
      <CompactSecondaryPanelShelf
        open={shelfOpen}
        onClose={() => {}}
        srLabel="Right panel"
      >
        <div />
      </CompactSecondaryPanelShelf>
    </>
  );
}

function renderCompactSidebarHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <SidebarTrigger />
          Main content
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
}

describe("mobile sidebar deferred realization", () => {
  it("mounts the closed panel empty at boot and realizes it after the settle window", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();

    const closedPanel = getMobilePanel();
    expect(closedPanel).not.toBeNull();
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.hasAttribute("inert")).toBe(true);
    expect(closedPanel?.textContent).not.toContain("Sidebar content");

    settleMobileRealization();

    expect(getMobilePanel()).toBe(closedPanel);
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.textContent).toContain("Sidebar content");
  });

  it("prefers requestIdleCallback with a bounded timeout when available", () => {
    vi.useFakeTimers();
    let idleCallback: (() => void) | null = null;
    let idleTimeout: number | undefined;
    const cancelIdle = vi.fn();
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      value: (callback: () => void, options?: { timeout?: number }) => {
        idleCallback = callback;
        idleTimeout = options?.timeout;
        return 1;
      },
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      value: cancelIdle,
    });
    try {
      renderCompactSidebarHarness();
      expect(idleCallback).not.toBeNull();
      expect(idleTimeout).toBe(MOBILE_REALIZE_TIMEOUT_MS);
      expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

      act(() => {
        idleCallback?.();
      });
      expect(getMobilePanel()?.textContent).toContain("Sidebar content");
    } finally {
      Reflect.deleteProperty(window, "requestIdleCallback");
      Reflect.deleteProperty(window, "cancelIdleCallback");
    }
  });

  it("realizes the subtree at the start of a deferred open before idle", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const openingPanel = getMobilePanel();
    expect(openingPanel?.dataset.state).toBe("closed");
    expect(openingPanel?.textContent).toContain("Sidebar content");

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");
  });

  it("keeps the realize commit out of the open tap's synchronous flush", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });

    let panelStyledForSlideInTap = false;
    let realizedInTapFlush = true;
    act(() => {
      flushSync(() => {
        trigger.click();
      });
      const panel = getMobilePanel();
      panelStyledForSlideInTap =
        getShelfRevealTranslate() === SHELF_OPEN_TRANSLATE;
      realizedInTapFlush =
        panel?.textContent?.includes("Sidebar content") ?? false;
    });

    expect(panelStyledForSlideInTap).toBe(true);
    expect(realizedInTapFlush).toBe(false);
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("writes the desktop width on the gap and panel, not on the provider wrapper", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider width="333px" data-testid="wrapper">
          <Sidebar>Sidebar content</Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');
    if (!(gap instanceof HTMLElement) || !(panel instanceof HTMLElement)) {
      throw new Error("Expected desktop gap and panel");
    }
    expect(gap.style.getPropertyValue("--sidebar-width")).toBe("333px");
    expect(panel.style.getPropertyValue("--sidebar-width")).toBe("333px");
    expect(wrapper.style.getPropertyValue("--sidebar-width")).toBe("");
  });

  it("renders the desktop sidebar subtree synchronously", () => {
    const markup = renderToString(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(markup).toContain("Sidebar content");
  });
});

describe("mobile sidebar shelf stacking", () => {
  it("keeps the panel beneath the page and moves the page to reveal it", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const panel = getMobilePanel();
    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement) || panel === null) {
      throw new Error("Expected a compact panel and page inset");
    }

    expect(panel.className).toContain("z-0");
    expect(panel.className).toContain("data-[side=left]:border-r");
    expect(inset.className).toContain("max-md:z-30");
    expect(inset.className).toContain("motion-reduce:transition-none!");
    expect(inset.dataset.sidebarShelf).toBe("closed");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    expect(inset.dataset.sidebarShelf).toBe("open");
    expect(getMobilePanel()?.style.translate).toBe("");
  });

  it("keeps the center pane square for both shelves", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    expect(inset.className).not.toContain("data-[sidebar-shelf=open]:rounded");
    expect(inset.className).not.toContain("data-[panel-shelf=full]:rounded");
    expect(inset.className).not.toContain(
      "data-[sidebar-shelf=open]:overflow-hidden",
    );
    expect(inset.className).not.toContain(
      "data-[panel-shelf=full]:overflow-hidden",
    );
    expect(inset.className).not.toContain("data-[sidebar-shelf=open]:shadow");
    expect(inset.className).not.toContain("data-[panel-shelf=full]:shadow");
  });

  it("leaves the page untouched by the shelf on desktop", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>Main content</SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }
    expect(inset.dataset.sidebarShelf).toBeUndefined();
  });
});

describe("mobile sidebar persistence", () => {
  it("closes from an exposed-content swipe after committing the closed state", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }
    const shelfStatesAtDragStyleClear: string[] = [];
    const removeInsetAttribute = inset.removeAttribute.bind(inset);
    vi.spyOn(inset, "removeAttribute").mockImplementation((name) => {
      if (name === "data-vaul-animate") {
        shelfStatesAtDragStyleClear.push(
          inset.dataset.sidebarShelf ?? "missing",
        );
      }
      removeInsetAttribute(name);
    });
    expect(panel?.dataset.state).toBe("open");

    fireTouch(backdrop, "touchstart", createTouch(360, 160));
    fireTouch(window, "touchmove", createTouch(180, 164));
    fireTouchEnd(window, createTouch(180, 164));
    expect(inset.getAttribute("data-vaul-animate")).toBe("false");
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("closed");
    expect(shelfStatesAtDragStyleClear).toEqual(["closed"]);
    act(() => {
      vi.advanceTimersByTime(400);
    });
  });

  it("stays open when a drawer row gesture claims the swipe's touchmoves", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <div data-testid="claimed-row">Dragged row</div>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    settleMobileRealization();

    const panel = getMobilePanel();
    const row = screen.getByTestId("claimed-row");
    row.addEventListener("touchmove", (event) => event.preventDefault());

    fireTouch(row, "touchstart", createTouch(220, 160));
    fireTouch(row, "touchmove", createTouch(120, 164));
    fireTouch(row, "touchmove", createTouch(40, 168));
    fireTouchEnd(row, createTouch(40, 168));
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("open");
  });

  it("ignores a closing swipe from the right browser edge", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const startX = window.innerWidth - 12;

    fireTouch(backdrop, "touchstart", createTouch(startX, 160));
    fireTouch(window, "touchmove", createTouch(startX - 180, 164));
    fireTouchEnd(window, createTouch(startX - 180, 164));
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("open");
  });

  it("keeps closed drawer content mounted, inert, and offscreen", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const closedPanel = getMobilePanel();
    expect(closedPanel).not.toBeNull();
    expect(closedPanel?.textContent).toContain("Sidebar content");
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.hasAttribute("inert")).toBe(true);
    expect(closedPanel?.className).not.toContain("invisible");

    const inset = document.querySelector('[data-sidebar="inset"]');
    expect(inset?.hasAttribute("inert")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const openingPanel = getMobilePanel();
    expect(openingPanel?.dataset.state).toBe("closed");
    expect(getShelfInsetTranslate()).toBe(SHELF_OPEN_TRANSLATE);
    settleMobileToggle();

    const openPanel = getMobilePanel();
    expect(openPanel?.dataset.state).toBe("open");
    expect(openPanel?.hasAttribute("inert")).toBe(false);

    const panelParent = openPanel?.parentElement;
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    for (const sibling of panelParent?.children ?? []) {
      expect(sibling.hasAttribute("inert")).toBe(false);
    }
    expect(inset?.hasAttribute("inert")).toBe(false);

    fireEvent.click(backdrop);
    const closingPanel = getMobilePanel();
    expect(closingPanel?.dataset.state).toBe("open");
    expect(getShelfInsetTranslate()).toBe(SHELF_CLOSED_TRANSLATE);

    settleMobileToggle();

    const reclosedPanel = getMobilePanel();
    expect(reclosedPanel?.dataset.state).toBe("closed");
    expect(reclosedPanel?.hasAttribute("inert")).toBe(true);
    expect(reclosedPanel?.textContent).toContain("Sidebar content");
    expect(inset?.hasAttribute("inert")).toBe(false);
  });

  it("blocks tap-through with the backdrop during the deferred open", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(backdrop.style.pointerEvents).toBe("auto");

    fireEvent.click(backdrop);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(backdrop.style.pointerEvents).toBe("");

    fireEvent.click(backdrop);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(backdrop.style.pointerEvents).not.toBe("auto");
  });

  it("keeps the pinned trigger interactive and closes on a second press", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>Main content</SidebarInset>
          {}
          <div data-testid="trigger-overlay">
            <SidebarTrigger />
          </div>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const overlay = screen.getByTestId("trigger-overlay");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(overlay.hasAttribute("inert")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(trigger);
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getShelfRevealTranslate()).toBe(SHELF_CLOSED_TRANSLATE);

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.hasAttribute("inert")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("slides closed in the commit that shows the destination of a pending navigation", async () => {
    vi.useFakeTimers();
    let isDestinationReady = false;
    let resolveDestination = () => {};
    const destinationReady = new Promise<void>((resolve) => {
      resolveDestination = resolve;
    });
    function Destination() {
      if (!isDestinationReady) throw destinationReady;
      return <p>Destination</p>;
    }
    function NavigationHarness() {
      const { closeMobileSidebar } = useSidebar();
      const [route, setRoute] = useState<"origin" | "destination">("origin");
      return (
        <>
          <Sidebar>
            <button
              type="button"
              onClick={() => {
                closeMobileSidebar();
                startTransition(() => {
                  setRoute("destination");
                });
              }}
            >
              Open destination
            </button>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            {route === "origin" ? <p>Origin</p> : <Destination />}
          </SidebarInset>
        </>
      );
    }
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <NavigationHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    fireEvent.click(screen.getByRole("button", { name: "Open destination" }));

    expect(screen.getByText("Origin")).toBeTruthy();
    expect(getShelfRevealTranslate()).not.toBe(SHELF_CLOSED_TRANSLATE);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");

    isDestinationReady = true;
    await act(async () => {
      resolveDestination();
      await destinationReady;
    });

    expect(screen.getByText("Destination")).toBeTruthy();
    expect(getShelfRevealTranslate()).toBe(SHELF_CLOSED_TRANSLATE);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("traps Tab between the trigger and the open drawer", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <button type="button">Sidebar row</button>
          </Sidebar>
          <SidebarInset>
            <button type="button">Inset action</button>
          </SidebarInset>
          <div data-testid="trigger-overlay">
            <SidebarTrigger />
          </div>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const insetAction = screen.getByRole("button", { name: "Inset action" });

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    const row = screen.getByRole("button", { name: "Sidebar row" });

    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(document.activeElement).toBe(row);

    fireEvent.keyDown(row, { key: "Tab" });
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(row);

    act(() => insetAction.focus());
    fireEvent.keyDown(insetAction, { key: "Tab" });
    expect(document.activeElement).toBe(trigger);
  });

  it("moves focus only when a focus-visible trigger opens the drawer", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const panel = getMobilePanel();
    if (!panel) throw new Error("Expected mobile sidebar panel");
    const focusSpy = vi.spyOn(panel, "focus");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(focusSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    settleMobileToggle();
    trigger.focus();
    const matches = trigger.matches.bind(trigger);
    vi.spyOn(trigger, "matches").mockImplementation((selector) =>
      selector === '[data-sidebar="trigger"]:focus-visible'
        ? true
        : matches(selector),
    );
    fireEvent.click(trigger);
    settleMobileToggle();

    expect(focusSpy).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(panel);
  });
});

describe("mobile sidebar swipe-open touch listener scoping", () => {
  function touchMoveRegistrations(spy: {
    mock: { calls: readonly (readonly unknown[])[] };
  }) {
    return spy.mock.calls.filter(([type]) => type === "touchmove");
  }

  it("registers a passive touchmove for touches that start deep in the content", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const addSpy = vi.spyOn(window, "addEventListener");

    fireTouch(prose, "touchstart", createTouch(120, 160));

    const registrations = touchMoveRegistrations(addSpy);
    expect(registrations).toHaveLength(1);
    expect(registrations[0]?.[2]).toEqual({ passive: true });

    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperties(move, {
      touches: { value: createTouchList(createTouch(260, 164)) },
      changedTouches: { value: createTouchList(createTouch(260, 164)) },
    });
    fireEvent(window, move);
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(move.defaultPrevented).toBe(false);
  });

  it("keeps the non-passive touchmove for edge-zone touches so the swipe can claim the gesture", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const addSpy = vi.spyOn(window, "addEventListener");

    fireTouch(prose, "touchstart", createTouch(40, 160));

    const registrations = touchMoveRegistrations(addSpy);
    expect(registrations).toHaveLength(1);
    expect(registrations[0]?.[2]).toEqual({ passive: false });

    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperties(move, {
      touches: { value: createTouchList(createTouch(180, 164)) },
      changedTouches: { value: createTouchList(createTouch(180, 164)) },
    });
    fireEvent(window, move);
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(move.defaultPrevented).toBe(true);
  });
});

describe("mobile sidebar interrupted swipe sessions", () => {
  it.each(["touch", "pointer"] as const)(
    "finishes a %s swipe whose touched node remounts mid-drag",
    (kind) => {
      vi.useFakeTimers();
      const harness = (version: number) => (
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <Sidebar>Sidebar content</Sidebar>
            <SidebarInset>
              <div key={version} data-sidebar-swipe-selectable>
                Selectable message prose
              </div>
            </SidebarInset>
          </SidebarProvider>
        </CompactViewportOverrideProvider>
      );
      const { rerender } = render(harness(1));
      const prose = screen.getByText("Selectable message prose");
      const inset = document.querySelector('[data-sidebar="inset"]');
      if (!(inset instanceof HTMLElement)) {
        throw new Error("Expected a page inset");
      }

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
      }
      rerender(harness(2));
      expect(prose.isConnected).toBe(false);
      if (kind === "touch") {
        fireTouch(prose, "touchmove", createTouch(240, 160));
        fireTouchEnd(prose, createTouch(240, 160));
      } else {
        firePointer(prose, "pointermove", 240, 160);
        firePointer(prose, "pointerup", 240, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
      expect(inset.style.translate).toBe("");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "recovers a %s swipe after an earlier drag loses its end event",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const inset = document.querySelector('[data-sidebar="inset"]');
      if (!(inset instanceof HTMLElement)) {
        throw new Error("Expected a page inset");
      }

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouch(prose, "touchstart", createTouch(40, 160, 2));
        fireTouch(window, "touchmove", createTouch(240, 160, 2));
        fireTouchEnd(window, createTouch(240, 160, 2));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(prose, "pointerdown", 40, 160, 2);
        firePointer(window, "pointermove", 240, 160, 2);
        firePointer(window, "pointerup", 240, 160, 2);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
      expect(inset.style.translate).toBe("");
    },
  );

  it("recovers a dragged pointer session when the next iOS gesture emits pointer and touch starts", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    firePointer(prose, "pointerdown", 40, 160);
    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(60, 160));

    firePointer(prose, "pointerdown", 40, 160, 2);
    fireTouch(prose, "touchstart", createTouch(40, 160, 2));
    fireTouch(window, "touchmove", createTouch(240, 160, 2));
    fireTouchEnd(window, createTouch(240, 160, 2));

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(inset.style.translate).toBe("");
  });

  it.each(["touch", "pointer"] as const)(
    "opens when a %s swipe travels most of its distance before release",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouchEnd(window, createTouch(240, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(window, "pointerup", 240, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "opens from a short %s flick released without further movement",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        vi.advanceTimersByTime(16);
        fireTouch(window, "touchmove", createTouch(60, 160));
        vi.advanceTimersByTime(16);
        fireTouch(window, "touchmove", createTouch(110, 160));
        vi.advanceTimersByTime(8);
        fireTouchEnd(window, createTouch(110, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        vi.advanceTimersByTime(16);
        firePointer(window, "pointermove", 60, 160);
        vi.advanceTimersByTime(16);
        firePointer(window, "pointermove", 110, 160);
        vi.advanceTimersByTime(8);
        firePointer(window, "pointerup", 110, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "ignores a %s swipe that starts in the browser edge strip",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(8, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouchEnd(window, createTouch(240, 160));
      } else {
        firePointer(prose, "pointerdown", 8, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(window, "pointerup", 240, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).not.toBe("open");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "opens from a %s swipe that starts at the screen edge inside the native shell",
    (kind) => {
      vi.useFakeTimers();
      installNativeShell();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(2, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouchEnd(window, createTouch(240, 160));
      } else {
        firePointer(prose, "pointerdown", 2, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(window, "pointerup", 240, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it("closes a short swipe that pauses before release", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(60, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(110, 160));
    vi.advanceTimersByTime(300);
    fireTouchEnd(window, createTouch(110, 160));

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("keeps tracking when another finger ends during the swipe", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(80, 160));

    const otherFingerEnd = new Event("touchend", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperties(otherFingerEnd, {
      touches: { value: createTouchList(createTouch(80, 160)) },
      changedTouches: { value: createTouchList(createTouch(200, 160, 2)) },
    });
    fireEvent(window, otherFingerEnd);

    fireTouch(window, "touchmove", createTouch(240, 160));
    fireTouchEnd(window, createTouch(240, 160));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it.each([1, 2])(
    "opens after Send detaches the touch target with next identifier %s",
    (identifier) => {
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const send = document.createElement("button");
      prose.parentElement?.append(send);
      send.addEventListener("pointerdown", (event) => event.preventDefault());
      send.addEventListener("pointerup", () => send.remove());

      firePointer(send, "pointerdown", 320, 600);
      fireTouch(send, "touchstart", createTouch(320, 600));
      firePointer(send, "pointerup", 320, 600);
      fireTouchEnd(send, createTouch(320, 600));
      expect(send.isConnected).toBe(false);

      firePointer(prose, "pointerdown", 120, 160, identifier);
      fireTouch(prose, "touchstart", createTouch(120, 160, identifier));
      fireTouch(window, "touchmove", createTouch(260, 164, identifier));
      expect(getMobilePanel()?.dataset.state).toBe("open");
      fireTouchEnd(window, createTouch(260, 164, identifier));
    },
  );

  it.each(["pointer", "touch"] as const)(
    "replaces a %s session when its terminal event never arrives",
    (kind) => {
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      if (kind === "pointer") {
        firePointer(prose, "pointerdown", 320, 600);
        firePointer(prose, "pointerdown", 120, 160, 2);
        firePointer(window, "pointermove", 260, 164, 2);
        firePointer(window, "pointerup", 260, 164, 2);
      } else {
        fireTouch(prose, "touchstart", createTouch(320, 600));
        fireTouch(prose, "touchstart", createTouch(120, 160, 2));
        fireTouch(window, "touchmove", createTouch(260, 164, 2));
        fireTouchEnd(window, createTouch(260, 164, 2));
      }
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it("allows vertical scrolling after replacing an interrupted touch", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    fireTouch(prose, "touchstart", createTouch(320, 600));
    fireTouch(prose, "touchstart", createTouch(120, 160, 2));
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperties(move, {
      touches: { value: createTouchList(createTouch(124, 240, 2)) },
      changedTouches: { value: createTouchList(createTouch(124, 240, 2)) },
    });
    fireEvent(window, move);
    expect(move.defaultPrevented).toBe(false);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    fireTouch(prose, "touchstart", createTouch(120, 160, 3));
    fireTouch(window, "touchmove", createTouch(260, 164, 3));
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("keeps the primary pointer session when a second finger lands", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    firePointer(prose, "pointerdown", 120, 160);
    firePointer(prose, "pointerdown", 320, 600, 2, false);
    firePointer(window, "pointermove", 260, 164);
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});

describe("mobile sidebar text-selection arbitration", () => {
  it("opens from a right swipe that starts over selectable message prose", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(120, 160));
    fireTouch(window, "touchmove", createTouch(260, 164));

    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");
  });

  it("yields a right swipe while the right panel is being swiped open", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    setCompactSecondaryPanelSwipeOpening(true);
    try {
      fireTouch(prose, "touchstart", createTouch(120, 160));
      fireTouch(window, "touchmove", createTouch(260, 164));
      expect(getMobilePanel()?.dataset.state).toBe("closed");
    } finally {
      setCompactSecondaryPanelSwipeOpening(false);
    }
  });

  it("defers the horizontal-scroll-region probe until horizontal intent", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    fireTouch(prose, "touchstart", createTouch(120, 160));

    expect(getScrollWidthReads()).toBe(0);

    fireTouch(window, "touchmove", createTouch(260, 164));
    fireTouch(window, "touchmove", createTouch(280, 164));

    expect(getScrollWidthReads()).toBe(1);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("defers the probe on the pointer path as well", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    firePointer(prose, "pointerdown", 120, 160);

    expect(getScrollWidthReads()).toBe(0);

    firePointer(window, "pointermove", 260, 164);
    firePointer(window, "pointermove", 280, 164);

    expect(getScrollWidthReads()).toBe(1);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("cancels a swipe whose start target detached before the probe", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    fireTouch(prose, "touchstart", createTouch(120, 160));
    prose.remove();
    fireTouch(window, "touchmove", createTouch(260, 164));

    expect(getScrollWidthReads()).toBe(0);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("cancels a pending prose swipe when native text selection begins", () => {
    let hasSelection = false;
    let selectionNode: Node | null = null;
    vi.spyOn(document, "getSelection").mockImplementation(() =>
      hasSelection
        ? ({
            anchorNode: selectionNode,
            focusNode: selectionNode,
            isCollapsed: false,
          } as Selection)
        : null,
    );
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    selectionNode = prose.firstChild;

    fireTouch(prose, "touchstart", createTouch(120, 160));
    hasSelection = true;
    fireEvent(document, new Event("selectionchange"));
    fireTouch(window, "touchmove", createTouch(260, 164));

    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("clears an active drag when native text selection begins", () => {
    vi.useFakeTimers();
    let hasSelection = false;
    let selectionNode: Node | null = null;
    vi.spyOn(document, "getSelection").mockImplementation(() =>
      hasSelection
        ? ({
            anchorNode: selectionNode,
            focusNode: selectionNode,
            isCollapsed: false,
          } as Selection)
        : null,
    );
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const inset = document.querySelector('[data-sidebar="inset"]');
    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }
    selectionNode = prose.firstChild;

    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(60, 160));
    hasSelection = true;
    fireEvent(document, new Event("selectionchange"));

    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(inset.style.translate).toBe("");

    hasSelection = false;
    fireTouch(prose, "touchstart", createTouch(40, 160, 2));
    fireTouch(window, "touchmove", createTouch(240, 160, 2));
    fireTouchEnd(window, createTouch(240, 160, 2));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});

describe("mobile sidebar shelf release physics", () => {
  afterEach(() => {
    act(() => {
      vi.advanceTimersByTime(400);
    });
  });

  function openShelf() {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    return screen.getByTestId("sidebar-mobile-backdrop");
  }

  it("closes from a short quick flick toward closed", () => {
    const backdrop = openShelf();

    fireTouch(backdrop, "touchstart", createTouch(370, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(352, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(335, 160));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(330, 160));
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("plays a selection haptic when a drag commits the close", () => {
    const postMessage = vi.fn();
    installNativeShell(["haptic"], postMessage);
    const backdrop = openShelf();
    postMessage.mockClear();

    fireTouch(backdrop, "touchstart", createTouch(370, 160));
    vi.advanceTimersByTime(100);
    fireTouch(window, "touchmove", createTouch(200, 160));
    vi.advanceTimersByTime(100);
    fireTouchEnd(window, createTouch(120, 160));
    expect(hapticMessages(postMessage)).toHaveLength(0);
    settleMobileToggle();

    const haptics = hapticMessages(postMessage);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(haptics).toHaveLength(1);
    expect(haptics[0]).toContain("selection");
  });

  it("plays a selection haptic when a swipe commits the open", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    installNativeShell(["haptic"], postMessage);
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(60, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(110, 160));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(110, 160));
    expect(hapticMessages(postMessage)).toHaveLength(0);
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(hapticMessages(postMessage)).toHaveLength(1);
  });

  it("plays only the close haptic when a backdrop flick interrupts the opening settle", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    installNativeShell(["haptic"], postMessage);
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(200);
    fireTouch(window, "touchmove", createTouch(200, 160));
    vi.advanceTimersByTime(200);
    fireTouch(window, "touchmove", createTouch(300, 160));
    vi.advanceTimersByTime(200);
    fireTouchEnd(window, createTouch(300, 160));
    vi.advanceTimersByTime(40);
    expect(hapticMessages(postMessage)).toHaveLength(0);

    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    fireTouch(backdrop, "touchstart", createTouch(370, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(300, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(200, 160));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(190, 160));
    settleMobileToggle();
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(hapticMessages(postMessage)).toHaveLength(1);
  });

  it("finishes a backdrop close when the right panel opens programmatically during its settle", () => {
    vi.useFakeTimers();
    const view = render(<SidebarWithShelf shelfOpen={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");

    fireTouch(backdrop, "touchstart", createTouch(370, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(300, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(200, 160));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(190, 160));
    act(() => {
      vi.advanceTimersByTime(40);
    });
    view.rerender(<SidebarWithShelf shelfOpen />);
    settleMobileToggle();
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(backdrop.style.opacity).toBe("");
    expect(getShelfInsetTranslate()).toBe("");
  });

  it("keeps an opening swipe's ownership when the right panel closes because the sidebar opened", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    installNativeShell(["haptic"], postMessage);
    const view = render(<SidebarWithShelf shelfOpen />);
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(140, 160));
    view.rerender(<SidebarWithShelf shelfOpen={false} />);
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(240, 160));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(250, 160));
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getShelfInsetTranslate()).toBe("");
    expect(hapticMessages(postMessage)).toHaveLength(1);
  });

  it("settles closed without a haptic when the OS cancels an opening swipe", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    installNativeShell(["haptic"], postMessage);
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(140, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(240, 160));
    const cancel = new Event("touchcancel", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperties(cancel, {
      touches: { value: createTouchList() },
      changedTouches: { value: createTouchList(createTouch(240, 160)) },
    });
    fireEvent(window, cancel);
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).not.toBe("open");
    expect(hapticMessages(postMessage)).toHaveLength(0);
  });

  it("stays open after a slow short drag that rests before release", () => {
    const backdrop = openShelf();

    fireTouch(backdrop, "touchstart", createTouch(370, 160));
    vi.advanceTimersByTime(200);
    fireTouch(window, "touchmove", createTouch(300, 160));
    vi.advanceTimersByTime(200);
    fireTouch(window, "touchmove", createTouch(270, 160));
    vi.advanceTimersByTime(200);
    fireTouchEnd(window, createTouch(270, 160));
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("resists a drag past the open edge from the exposed page", () => {
    const backdrop = openShelf();

    fireTouch(backdrop, "touchstart", createTouch(300, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(380, 160));
    const overshoot = Number.parseFloat(getShelfInsetTranslate()) - 360;

    expect(overshoot).toBeGreaterThan(0);
    expect(overshoot).toBeLessThan(80);
    vi.advanceTimersByTime(200);
    fireTouchEnd(window, createTouch(380, 160));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});
