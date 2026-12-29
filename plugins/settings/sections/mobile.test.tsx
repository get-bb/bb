// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import type { ServerAccessStatus } from "@bb/server-contract";
import { defaultAppSettings } from "@bb/domain";
import { Navigate, System } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, expect, it } from "vitest";
import { always, renderSection, testConfig } from "../testing/render-section";

type Provider = ServerAccessStatus["providers"][number];

const route = (
  id: string,
  availability: Provider["availability"],
  overrides: Partial<Provider> = {},
): Provider => ({
  id,
  displayName: id,
  description: `Through ${id}`,
  pluginId: null,
  routeKind: "relay",
  availability,
  urls: [],
  ...overrides,
});

function renderMobile(providers: Provider[], order: string[] = []) {
  return renderSection("mobile", [
    fakeInApp(Navigate, {
      settingsHref: (target) => `/settings/${target?.section}`,
    }),
    fakeInApp(System, {
      mobile: { releases: async () => ({ android: null }) } as never,
      observe: () =>
        always({
          ...testConfig,
          generalSettings: { ...defaultAppSettings, serverAccessOrder: order },
          serverAccess: {
            effectiveUrl: null,
            urlSource: null,
            localNetwork: {
              bindHost: "127.0.0.1",
              addresses: [],
              listenerError: null,
            },
            providers,
          },
        }),
    }),
  ]);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "bb");
});

it("does not offer phone pairing inside the mobile app", async () => {
  Reflect.set(window, "bb", { native: {} });
  await renderMobile([]);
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
});

it("lists the routes that are ready in the order the owner chose", async () => {
  await renderMobile(
    [
      route("relay", { status: "available" }),
      route("vpn", { status: "setup-required", message: "Set it up" }),
      route(
        "lan",
        { status: "available" },
        { urls: ["http://192.168.1.20:3000"] },
      ),
    ],
    ["lan"],
  );
  const routes = await screen.findByRole("list", { name: "Ready routes" });
  expect(
    within(routes)
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["lan", "relay"]);
  expect(
    within(routes).getByRole("button", {
      name: "Copy http://192.168.1.20:3000",
    }),
  ).toBeTruthy();
});

it("points to Machines while no route is ready", async () => {
  await renderMobile([
    route("vpn", { status: "setup-required", message: "Set it up" }),
  ]);
  const link = await screen.findByRole("link", {
    name: "Settings → Machines",
  });
  expect(link.getAttribute("href")).toBe("/settings/machines");
});
