// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalSidebarHeaderProps } from "@get-bb/plugin-sdk";
import { SidebarProvider } from "@/components/ui/sidebar";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import type { ExperimentalSidebarNavigationSlot } from "@/lib/plugin-slots";
import {
  getNotifications,
  resetNotificationStore,
} from "@/lib/notifications/notification-store";
import { useSidebarNavigationHeader } from "./SidebarNavigationHeader";
import type { ResolvedSidebarNavigation } from "./sidebarNavigationProvider";

function HeaderHarness({
  resolved,
  fitToContent = false,
}: {
  resolved: ResolvedSidebarNavigation;
  fitToContent?: boolean;
}) {
  const { headerSlot, deferList } = useSidebarNavigationHeader(
    resolved,
    fitToContent,
  );
  return (
    <>
      {headerSlot}
      {!deferList && <div data-testid="list" />}
    </>
  );
}

function HeaderFixture({ width, controlSize }: ExperimentalSidebarHeaderProps) {
  const [crash, setCrash] = useState(false);
  if (crash) throw new Error("header fixture crash");
  return (
    <div data-testid="header-fixture">
      <output data-testid="header-size">
        {width}/{controlSize}
      </output>
      <button type="button" onClick={() => setCrash(true)}>
        Crash header
      </button>
    </div>
  );
}

function navigationSlot(
  headerComponent?: ExperimentalSidebarNavigationSlot["headerComponent"],
): ExperimentalSidebarNavigationSlot {
  return {
    id: "icons",
    title: "Garden icons",
    placement: "list",
    component: () => null,
    ...(headerComponent ? { headerComponent } : {}),
    pluginId: "garden",
    generation: 1,
  };
}

function BundledHeaderFixture() {
  return <div data-testid="bundled-header-fixture" />;
}

const BUNDLED_RAIL: ExperimentalSidebarNavigationSlot = {
  id: "rail",
  title: "Rail",
  placement: "rail",
  component: () => null,
  headerComponent: BundledHeaderFixture,
  pluginId: "navigation",
  generation: 1,
};

function renderHeader(
  slot: ExperimentalSidebarNavigationSlot,
  fallback: ExperimentalSidebarNavigationSlot | null = null,
) {
  return render(
    <Provider store={createStore()}>
      <MemoryRouter>
        <SidebarProvider>
          <HeaderHarness resolved={{ kind: "plugin", slot, fallback }} />
        </SidebarProvider>
      </MemoryRouter>
    </Provider>,
  );
}

const resizeCallbacks: ResizeObserverCallback[] = [];

afterEach(() => {
  resizeCallbacks.length = 0;
  vi.unstubAllGlobals();
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  resetNotificationStore();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("SidebarNavigationHeader", () => {
  it.each([0, 28])(
    "preserves a %ipx compact header while its provider loads",
    (height) => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        240,
      );
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.querySelector("[data-testid=header-fixture]")
            ? height
            : 0;
        },
      );
      const slot = navigationSlot(height ? HeaderFixture : () => null);
      const view = (loading: boolean) => (
        <Provider>
          <MemoryRouter>
            <SidebarProvider>
              <HeaderHarness
                fitToContent
                resolved={
                  loading
                    ? {
                        kind: "loading",
                        placement: "list",
                        providerKey: "garden/icons",
                      }
                    : { kind: "plugin", slot, fallback: null }
                }
              />
            </SidebarProvider>
          </MemoryRouter>
        </Provider>
      );
      const { rerender } = render(view(false));
      const list = screen.getByTestId("list");
      const header = screen.getByTestId("sidebar-header-slot");
      expect(header.classList.contains("min-h-0!")).toBe(true);
      expect(header.offsetHeight).toBe(height);
      rerender(view(true));
      expect(screen.getByTestId("list")).toBe(list);
      expect(list.previousElementSibling?.getAttribute("style") ?? null).toBe(
        height ? "height: 28px;" : null,
      );
      rerender(view(false));
      expect(screen.getByTestId("sidebar-header-slot").offsetHeight).toBe(
        height,
      );
    },
  );

  it("drops a crashing provider and reports it once", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderHeader(navigationSlot(HeaderFixture));

    fireEvent.click(screen.getByRole("button", { name: "Crash header" }));

    expect(screen.queryByTestId("header-fixture")).toBeNull();
    expect(getNotifications()).toEqual([
      expect.objectContaining({
        title: "Sidebar header plugin crashed",
        description: "Garden icons (garden) stopped working.",
      }),
    ]);
  });

  it("draws the bundled header for the same placement when a provider crashes", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderHeader(navigationSlot(HeaderFixture), BUNDLED_RAIL);

    fireEvent.click(screen.getByRole("button", { name: "Crash header" }));

    expect(screen.getByTestId("bundled-header-fixture")).toBeDefined();
    expect(getNotifications()).toEqual([
      expect.objectContaining({
        description:
          "Garden icons (garden) stopped working, so bb drew the Rail header instead.",
      }),
    ]);
  });
});
