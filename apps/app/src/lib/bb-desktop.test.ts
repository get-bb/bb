import { describe, expect, it } from "vitest";
import { RAIL_PADDING_PX, type BbDesktopInfo } from "@bb/desktop-contract";
import { createBbDesktopApi } from "@/test/bb-desktop-test-utils";
import {
  DEFAULT_WINDOW_FIND_TOP_OFFSET,
  applyAppFrameGeometry,
  resolveWindowFindTopOffset,
  shouldReserveMacosTrafficLights,
} from "./bb-desktop";

const desktopInfo: BbDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

const macosDesktopApi = createBbDesktopApi(desktopInfo);

function applyGeometry(
  desktopApi: Parameters<typeof applyAppFrameGeometry>[1],
): Map<string, string> {
  const properties = new Map<string, string>();
  applyAppFrameGeometry(
    {
      style: {
        setProperty: (name: string, value: string) =>
          properties.set(name, value),
      },
    },
    desktopApi,
  );
  return properties;
}

describe("desktop chrome geometry", () => {
  it("reserves macOS traffic-light space only when lights are visible", () => {
    expect(
      shouldReserveMacosTrafficLights({
        desktopInfo: macosDesktopApi,
        windowState: { isFullScreen: false },
      }),
    ).toBe(true);
    expect(
      shouldReserveMacosTrafficLights({
        desktopInfo: macosDesktopApi,
        windowState: { isFullScreen: true },
      }),
    ).toBe(false);
    expect(
      shouldReserveMacosTrafficLights({
        desktopInfo: null,
        windowState: { isFullScreen: false },
      }),
    ).toBe(false);
  });

  it("writes the frame sizes everywhere but the title bar only on macOS", () => {
    const properties = applyGeometry(null);

    expect(properties.get("--bb-frame-rail-padding")).toBe(
      `${RAIL_PADDING_PX}px`,
    );
    expect(properties.has("--bb-window-title-bar-height")).toBe(false);
  });
});

describe("resolveWindowFindTopOffset", () => {
  it.each([
    { chromeRowHeight: "3rem", rootFontSize: "20px", expected: 60 },
    {
      chromeRowHeight: "",
      rootFontSize: "16px",
      expected: DEFAULT_WINDOW_FIND_TOP_OFFSET,
    },
    {
      chromeRowHeight: "4vh",
      rootFontSize: "16px",
      expected: DEFAULT_WINDOW_FIND_TOP_OFFSET,
    },
  ])(
    "resolves $chromeRowHeight against a $rootFontSize root to $expected",
    ({ chromeRowHeight, rootFontSize, expected }) => {
      expect(resolveWindowFindTopOffset(chromeRowHeight, rootFontSize)).toBe(
        expected,
      );
    },
  );
});
