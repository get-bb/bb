// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { TailscaleStatus } from "@/src/types";

const app = await loadPluginApp(() => import("./app"));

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
      { openUrl: () => true, rpc: { status: () => served("adopted") } },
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
        rpc: {
          status: () => {
            const value = served("adopted");
            return {
              ...value,
              message: "Tailscale Funnel is on for this address",
              serve: value.serve && { ...value.serve, funnel: true },
            };
          },
        },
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
        rpc: {
          status: () => ({
            ...served("bb"),
            https: {
              result: "other-server",
              error:
                "https://mini.tail1234.ts.net answers, but it is a different bb server",
              checkedAt: 1_700_000_000_000,
            },
          }),
        },
      },
    );
    await other.findByText("Reaches a different bb server");
    expect(other.queryByText("Reachable on your tailnet")).toBeNull();
  });
});
