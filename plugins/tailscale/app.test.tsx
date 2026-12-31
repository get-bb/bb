// @vitest-environment jsdom
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { TailscaleService } from "@/src/rpc";
import type { TailscaleStatus } from "@/src/types";

const PLUGIN_ID = "bb--tailscale";
const app = await loadPluginApp(() => import("./app"), { pluginId: PLUGIN_ID });

afterEach(() => {
  cleanup();
});

function status(overrides: Partial<TailscaleStatus> = {}): TailscaleStatus {
  return {
    state: "not-served",
    message:
      "Set up Tailscale Serve for bb in Settings → Tailscale, or run bb tailscale setup",
    adminUrl: null,
    cliPath: "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    version: "1.104.7",
    tailnet: "tail1234.ts.net",
    dnsName: "mini.tail1234.ts.net",
    target: "http://127.0.0.1:38886",
    serve: null,
    https: null,
    checkedAt: 1_700_000_000_000,
    ...overrides,
  };
}

const served = (owner: "bb" | "adopted") =>
  status({
    state: "served",
    message: null,
    serve: {
      port: 443,
      url: "https://mini.tail1234.ts.net",
      owner,
      funnel: false,
    },
    https: { result: "ok", error: null, checkedAt: 1_700_000_000_000 },
  });

describe("tailscale settings section", () => {
  it("never offers to remove a mapping made outside bb", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        pluginId: PLUGIN_ID,
        openUrl: () => true,
        services: [
          fakeService(TailscaleService, {
            status: async () => served("adopted"),
          }),
        ],
      },
    );
    await slot.findByText(/Set up outside bb/u);
    expect(slot.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(slot.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("warns instead of showing reachable when the address is public or reaches another bb", async () => {
    const funnel = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        openUrl: () => true,
        services: [
          fakeService(TailscaleService, {
            status: async () => {
              const value = served("adopted");
              return {
                ...value,
                message: "Tailscale Funnel is on for this address",
                serve: value.serve && { ...value.serve, funnel: true },
              };
            },
          }),
        ],
      },
    );
    await funnel.findByText("Public on the internet (Funnel is on)");
    expect(funnel.queryByText("Reachable on your tailnet")).toBeNull();
    cleanup();

    const other = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        openUrl: () => true,
        services: [
          fakeService(TailscaleService, {
            status: async () => ({
              ...served("bb"),
              https: {
                result: "other-server",
                error:
                  "https://mini.tail1234.ts.net answers, but it is a different bb server",
                checkedAt: 1_700_000_000_000,
              },
            }),
          }),
        ],
      },
    );
    await other.findByText("Reaches a different bb server");
    expect(other.queryByText("Reachable on your tailnet")).toBeNull();
  });

  it("follows a status the server announces", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        pluginId: PLUGIN_ID,
        openUrl: () => true,
        services: [
          fakeService(TailscaleService, { status: async () => status() }),
        ],
      },
    );
    await slot.findByText("Not set up");
    await slot.emitRealtime("svc.bb--tailscale.changed", served("bb"));
    await slot.findByText("Reachable on your tailnet");
  });

  it("sets up Serve and shows the new address", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        pluginId: PLUGIN_ID,
        openUrl: () => true,
        services: [
          fakeService(TailscaleService, {
            status: async () => status(),
            setup: async () => served("bb"),
          }),
        ],
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Set up" }));
    await slot.findByText("https://mini.tail1234.ts.net");
  });
});
