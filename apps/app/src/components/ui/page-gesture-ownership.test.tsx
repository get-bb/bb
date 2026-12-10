// @vitest-environment jsdom

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildBridgeInjectionScript } from "@bb/mobile-bridge";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";
import { isWritingPageMotion } from "./page-gesture-owner";
import {
  preloadSidebarMobile,
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "./sidebar";

const SETTLED_MS = 600;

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
  clientX: number,
  clientY: number,
) {
  const touch = createTouch(clientX, clientY);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: {
      value: type === "touchend" ? createTouchList() : createTouchList(touch),
    },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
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
  return () =>
    postMessage.mock.calls.filter(([message]) =>
      String(message).includes("haptic"),
    ).length;
}

type PagePositionWrite = { value: string; owned: boolean };

function trapPagePositionWrites(page: HTMLElement): PagePositionWrite[] {
  const writes: PagePositionWrite[] = [];
  const style = page.style;
  const record = (value: string) => {
    writes.push({ value, owned: isWritingPageMotion() });
  };
  const prototype = Object.getPrototypeOf(style) as CSSStyleDeclaration;
  const translate = Object.getOwnPropertyDescriptor(prototype, "translate");
  Object.defineProperty(style, "translate", {
    configurable: true,
    get: () => style.getPropertyValue("translate"),
    set: (value: string) => {
      record(value);
      if (translate?.set !== undefined) translate.set.call(style, value);
      else style.setProperty("translate", value);
    },
  });
  const setProperty = style.setProperty.bind(style);
  style.setProperty = (name, value, priority) => {
    if (name === "translate" && !isWritingPageMotion()) record(value ?? "");
    setProperty(name, value, priority);
  };
  const removeProperty = style.removeProperty.bind(style);
  style.removeProperty = (name) => {
    if (name === "translate") record("");
    return removeProperty(name);
  };
  return writes;
}

function unownedWrites(writes: PagePositionWrite[]): PagePositionWrite[] {
  return writes.filter((write) => !write.owned);
}

function PageHarness({ initialPanelOpen }: { initialPanelOpen: boolean }) {
  const [panelOpen, setPanelOpen] = useState(initialPanelOpen);
  return (
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <SidebarTrigger />
          <div data-sidebar-swipe-selectable>Selectable message prose</div>
        </SidebarInset>
        <CompactSecondaryPanelShelf
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          onOpen={() => setPanelOpen(true)}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
          <button type="button" onClick={() => setPanelOpen(false)}>
            Hide panel
          </button>
        </CompactSecondaryPanelShelf>
        <button type="button" onClick={() => setPanelOpen((open) => !open)}>
          Toggle panel
        </button>
      </SidebarProvider>
    </CompactViewportOverrideProvider>
  );
}

function renderPage(initialPanelOpen: boolean) {
  vi.useFakeTimers();
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 390,
  });
  render(<PageHarness initialPanelOpen={initialPanelOpen} />);
  const page = document.querySelector<HTMLElement>('[data-sidebar="inset"]');
  if (page === null) throw new Error("missing page");
  const shelf = screen.getByTestId("secondary-panel-shelf");
  Object.defineProperty(shelf, "clientWidth", { value: 390 });
  return { page, shelf, writes: trapPagePositionWrites(page) };
}

function sidebarState(): string | undefined {
  return document.querySelector<HTMLElement>(
    '[data-sidebar="panel"][data-vaul-drawer-direction]',
  )?.dataset.state;
}

function flickPanelClosed() {
  const body = screen.getByTestId("panel-body");
  fireTouch(body, "touchstart", 95, 600);
  advance(16);
  fireTouch(body, "touchmove", 200, 600);
  advance(16);
  fireTouch(body, "touchmove", 310, 600);
  advance(120);
  fireTouch(body, "touchend", 310, 600);
}

beforeAll(async () => {
  await preloadSidebarMobile();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document.documentElement, "clientWidth");
  Reflect.deleteProperty(window, "ReactNativeWebView");
  Reflect.deleteProperty(window, "bb");
  resetNativeShellForTests();
});

describe("page gesture ownership", () => {
  it("records a page position write made without owning the page", () => {
    const { page, writes } = renderPage(false);

    page.style.translate = "12px";

    expect(unownedWrites(writes)).toEqual([{ value: "12px", owned: false }]);
  });

  it("ignores the rest of a swipe after Escape takes the page mid-drag", () => {
    const { page, shelf, writes } = renderPage(true);
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", 95, 600);
    advance(16);
    fireTouch(body, "touchmove", 145, 600);
    expect(page.style.translate).not.toBe("");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(shelf.dataset.state).toBe("closed");
    expect(page.style.translate).toBe("");

    advance(16);
    fireTouch(body, "touchmove", 165, 600);
    advance(150);
    fireTouch(body, "touchend", 165, 600);
    advance(SETTLED_MS);

    expect(shelf.dataset.state).toBe("closed");
    expect(page.style.translate).toBe("");
    expect(page.style.transition).toBe("");
    expect(unownedWrites(writes)).toEqual([]);
  });

  it("closes without the opening haptic when Escape lands during the sidebar's opening settle", () => {
    const hapticCount = installHapticBridge();
    const { page, writes } = renderPage(false);
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", 40, 160);
    advance(200);
    fireTouch(prose, "touchmove", 140, 160);
    advance(200);
    fireTouch(prose, "touchmove", 240, 160);
    advance(120);
    fireTouch(prose, "touchend", 240, 160);
    advance(40);
    fireEvent.keyDown(window, { key: "Escape" });
    advance(SETTLED_MS);

    expect(sidebarState()).toBe("closed");
    expect(page.style.translate).toBe("");
    expect(page.style.transition).toBe("");
    expect(hapticCount()).toBe(0);
    expect(unownedWrites(writes)).toEqual([]);
  });

  it("keeps the sidebar opening when its button is tapped just after the panel was flicked closed", () => {
    const { page, shelf, writes } = renderPage(true);

    flickPanelClosed();
    expect(shelf.dataset.state).toBe("closed");
    advance(80);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    const sidebarOpening = page.style.translate;
    expect(Number.parseFloat(sidebarOpening)).toBeGreaterThan(0);
    advance(170);
    expect(page.style.translate).toBe(sidebarOpening);
    advance(SETTLED_MS);

    expect(sidebarState()).toBe("open");
    expect(page.style.translate).toBe("");
    expect(unownedWrites(writes)).toEqual([]);
  });

  it("writes the page only as its owner across taps, swipes and their interruptions", () => {
    const { page, shelf, writes } = renderPage(false);
    const prose = screen.getByText("Selectable message prose");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    advance(SETTLED_MS);
    expect(sidebarState()).toBe("open");
    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    advance(SETTLED_MS);
    expect(sidebarState()).toBe("closed");

    fireEvent.click(screen.getByRole("button", { name: "Toggle panel" }));
    advance(SETTLED_MS);
    expect(shelf.dataset.state).toBe("full");
    flickPanelClosed();
    advance(40);
    fireTouch(prose, "touchstart", 40, 160);
    advance(16);
    fireTouch(prose, "touchmove", 140, 160);
    advance(16);
    fireTouch(prose, "touchmove", 260, 160);
    advance(8);
    fireTouch(prose, "touchend", 270, 160);
    advance(40);
    fireEvent.keyDown(window, { key: "Escape" });
    advance(SETTLED_MS);
    expect(sidebarState()).toBe("closed");

    fireTouch(prose, "touchstart", 300, 160);
    advance(16);
    fireTouch(prose, "touchmove", 250, 161);
    advance(16);
    fireTouch(prose, "touchmove", 150, 161);
    advance(8);
    fireTouch(prose, "touchend", 140, 161);
    advance(40);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    advance(SETTLED_MS);

    expect(page.style.translate).toBe("");
    expect(page.style.transition).toBe("");
    expect(writes.length).toBeGreaterThan(0);
    expect(unownedWrites(writes)).toEqual([]);
  });

  it("routes every page position write in app source through the owner module", () => {
    const root = join(import.meta.dirname, "..", "..");
    const pageWrite =
      /\b(?:inset|page)\??\.style\.(?:translate|transition)\s*=|\b(?:inset|page)\??\.style\.(?:setProperty|removeProperty)\(/;
    const offenders: string[] = [];
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory)) {
        const path = join(directory, entry);
        if (statSync(path).isDirectory()) {
          visit(path);
        } else if (
          /\.tsx?$/.test(entry) &&
          !/\.test\.tsx?$/.test(entry) &&
          entry !== "page-gesture-owner.ts" &&
          pageWrite.test(readFileSync(path, "utf8"))
        ) {
          offenders.push(relative(root, path));
        }
      }
    };
    visit(root);

    expect(offenders).toEqual([]);
  });
});
