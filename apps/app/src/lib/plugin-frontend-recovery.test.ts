// @vitest-environment jsdom

import { PLUGIN_SHELL_SUMMARY_VERSION } from "@bb/server-contract";
import { settleLazyModules } from "@/test/lazy-modules";
import { afterEach, expect, it, vi } from "vitest";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { definePluginApp } from "./plugin-app-definition";
import {
  bootPluginFrontends,
  getPluginFrontendDiagnostics,
} from "./plugin-frontend";
import { getPluginSlotSnapshot } from "./plugin-slots";
import { markScreenPainted } from "./screen-paint";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retries exhausted imports on online and visible events until registration succeeds", async () => {
  vi.useFakeTimers();
  markScreenPainted();
  const plugin = makePluginShellSummary({
    app: {
      hasApp: true,
      bundle: {
        jsUrl: "/src/lib/recovery-plugin.js",
        cssUrl: null,
        jsBytes: 100,
        hash: "v1",
        sdkMajor: 0,
        sdkVersion: "0.1.0",
        compatible: true,
        runtimeSlots: [],
        staticChunkUrls: [],
        lazyChunkUrls: [],
        lazyRuntimeSlots: [],
      },
    },
  });
  const inventory = vi.fn(async () =>
    Response.json({ version: PLUGIN_SHELL_SUMMARY_VERSION, plugins: [plugin] }),
  );
  vi.stubGlobal("fetch", inventory);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const visible = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await settleLazyModules();
  };
  const boot = bootPluginFrontends();
  await advance(0);
  await advance(500);
  await advance(2_000);
  await boot;
  expect(warn).toHaveBeenCalledTimes(3);
  expect(getPluginFrontendDiagnostics().get(plugin.id)?.status).toBe("failed");
  expect(getPluginSlotSnapshot().homepageSections).toHaveLength(0);

  document.dispatchEvent(new Event("visibilitychange"));
  await advance(60_000);
  expect(inventory).toHaveBeenCalledTimes(1);

  window.dispatchEvent(new Event("online"));
  await advance(250);
  await advance(500);
  await advance(2_000);
  expect.soft(inventory).toHaveBeenCalledTimes(2);

  vi.doMock("/src/lib/recovery-plugin.js?bb_retry=6", () => ({
    default: definePluginApp((app) => {
      app.slots.homepageSection({
        id: "news",
        title: "News",
        component: () => null,
      });
    }),
  }));
  visible.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await advance(250);
  expect.soft(inventory).toHaveBeenCalledTimes(3);
  expect(
    getPluginSlotSnapshot().homepageSections.map((slot) => slot.pluginId),
  ).toEqual([plugin.id]);

  window.dispatchEvent(new Event("online"));
  document.dispatchEvent(new Event("visibilitychange"));
  await advance(1_000);
  expect(inventory).toHaveBeenCalledTimes(3);
});
