// @vitest-environment jsdom
import { PluginSettingsSections } from "@/components/plugin/PluginSettingsSections";
import {
  setPluginSlotRegistrations,
  resetPluginSlotStoreForTest,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { MemoryRouter } from "react-router-dom";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { MobileAppSection } from "./MobileAppSection";
import {
  buildBridgeInjectionScript,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";

beforeEach(() => {
  vi.spyOn(sdk.system, "config").mockResolvedValue(makeSystemConfig());
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "bb");
  resetNativeShellForTests();
});

it.each(["ios", "android"] as const)(
  "does not offer phone pairing in the %s shell",
  async (platform) => {
    const handshake: NativeShellHandshake = {
      bridgeVersion: 2,
      appVersion: "0.51.0",
      platform,
      profileMode: "connect",
      secureContext: true,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      capabilities: [],
    };
    new Function("window", buildBridgeInjectionScript(handshake))(window);
    vi.spyOn(sdk.system, "mobileAppReleases").mockResolvedValue({
      android: null,
    });

    renderSection();

    expect(
      await screen.findByText(/Release details are unavailable/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Connect your phone" }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Join iOS TestFlight" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Download Android APK" }),
    ).toBeTruthy();
  },
);

it.each([
  { build: 3, latest: 4, status: "Update available" },
  { build: 4, latest: 4, status: "You’re up to date" },
  {
    build: 5,
    latest: 4,
    status: "You’re running a newer build than the latest published release",
  },
  {
    build: undefined,
    latest: 4,
    status:
      "This app does not report its build number. Download the latest APK to check for updates.",
  },
  {
    build: 4,
    latest: null,
    status:
      "Unable to check for updates. You can still download the latest APK.",
  },
])(
  "reports Android update status for build $build and release $latest",
  async ({ build, latest, status }) => {
    const handshake: NativeShellHandshake = {
      bridgeVersion: 2,
      appVersion: "0.39.0",
      ...(build === undefined ? {} : { androidVersionCode: build }),
      platform: "android",
      profileMode: "connect",
      secureContext: true,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      capabilities: [],
    };
    new Function("window", buildBridgeInjectionScript(handshake))(window);
    vi.spyOn(sdk.system, "mobileAppReleases").mockResolvedValue({
      android:
        latest === null
          ? null
          : {
              version: "0.39.0",
              versionCode: latest,
              size: 147311657,
              sha256: "a".repeat(64),
              updatedAt: "2026-09-29T19:28:00Z",
            },
    });
    renderSection();
    expect(await screen.findByText(status)).toBeTruthy();
    expect(
      screen.getByText(
        build === undefined
          ? "Installed: 0.39.0"
          : `Installed: 0.39.0 (build ${build})`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Download Android APK" }),
    ).toBeTruthy();
  },
);

function renderSection() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <MobileAppSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("places mobile plugin sections only on Mobile and removes them when unregistered", async () => {
  vi.spyOn(sdk.system, "mobileAppReleases").mockResolvedValue({
    android: null,
  });
  setPluginSlotRegistrations(
    "connection",
    makePluginRegistrationSet({
      settingsSections: [
        {
          id: "pair",
          experimental_page: "mobile",
          component: () => <p>Pair this phone</p>,
        },
        { id: "manage", component: () => <p>Manage connection</p> },
      ],
    }),
  );
  vi.mocked(sdk.system.config).mockResolvedValue(
    makeSystemConfig({
      serverAccess: {
        effectiveUrl: null,
        urlSource: null,
        localNetwork: {
          bindHost: "127.0.0.1",
          addresses: [],
          listenerError: null,
        },
        providers: [
          {
            id: "relay",
            displayName: "Relay",
            description: "Relay",
            pluginId: "connection",
            routeKind: "relay",
            availability: { status: "available" },
            urls: [],
          },
        ],
      },
    }),
  );
  const mobile = renderSection();
  const plugin = render(
    <MemoryRouter>
      <PluginSettingsSections pluginId="connection" />
    </MemoryRouter>,
  );
  expect(await screen.findByText("Pair this phone")).toBeTruthy();
  expect(mobile.container.textContent).not.toContain("Manage connection");
  expect(plugin.container.textContent).toContain("Manage connection");
  expect(plugin.container.textContent).not.toContain("Pair this phone");
  act(() =>
    setPluginSlotRegistrations("connection", makePluginRegistrationSet()),
  );
  expect(screen.queryByText("Pair this phone")).toBeNull();
});
