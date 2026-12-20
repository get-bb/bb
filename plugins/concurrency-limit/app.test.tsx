// @vitest-environment jsdom
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { testFactory } from "@get-bb/plugin-sdk/next";
import server from "./server.js";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

async function renderSettings(
  rpc: Record<string, (input: unknown) => unknown>,
) {
  const calls: { method: string; input: unknown }[] = [];
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "concurrency-limit",
    remote: {
      signal: new AbortController().signal,
      async call(owner, method, input) {
        expect(owner).toBe("concurrency-limit");
        calls.push({ method, input });
        return rpc[method](input);
      },
    },
  });
  return { ...renderSlot(app.settingsSections[0]!, {}), rpcCalls: calls };
}

afterEach(cleanup);

const hosts = [
  {
    id: "host-a",
    name: "Laptop",
    status: "connected" as const,
    availableParallelism: 8,
    automaticLimit: 8,
    effectiveLimit: 8,
    override: null,
  },
  {
    id: "host-b",
    name: "Studio",
    status: "disconnected" as const,
    availableParallelism: null,
    automaticLimit: 1,
    effectiveLimit: 1,
    override: null,
  },
];

interface ConfigurationInput {
  globalLimit: number | null;
  hostOverrides: Array<{ hostId: string; limit: number }>;
}

function configurationInput(input: unknown): ConfigurationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Expected configuration input");
  }
  const globalLimit = Reflect.get(input, "globalLimit");
  const rawOverrides = Reflect.get(input, "hostOverrides");
  if (
    (globalLimit !== null && typeof globalLimit !== "number") ||
    !Array.isArray(rawOverrides)
  ) {
    throw new Error("Expected configuration input");
  }
  const hostOverrides = rawOverrides.map((rawOverride) => {
    if (typeof rawOverride !== "object" || rawOverride === null) {
      throw new Error("Expected host override");
    }
    const hostId = Reflect.get(rawOverride, "hostId");
    const limit = Reflect.get(rawOverride, "limit");
    if (typeof hostId !== "string" || typeof limit !== "number") {
      throw new Error("Expected host override");
    }
    return { hostId, limit };
  });
  return { globalLimit, hostOverrides };
}

describe("Concurrency limit settings", () => {
  it("reflects CLI and old-client writes while mounted and stops reading after unmount", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "concurrency-limit",
      sdk: { hosts: { list: async () => [] } },
    });
    const owner = new AbortController();
    let reads = 0;
    try {
      await testFactory(server)(bb);
      const app = await loadPluginApp(() => import("./app"), {
        pluginId: "concurrency-limit",
        remote: {
          signal: owner.signal,
          call: (_id, method, input) => {
            if (method === "getConfiguration") reads++;
            return harness.callRpc(method, input);
          },
          onInvalidate: (_id, listener) =>
            harness.experimental_onRpcInvalidation(() => {
              listener(harness.experimental_rpcInvalidations.at(-1) ?? null);
            }),
        },
      });
      const slot = renderSlot(app.settingsSections[0]!, {});
      const field = await slot.findByRole("spinbutton", {
        name: "Overall thread limit",
      });
      await act(async () => {
        await harness.runCli(["global", "0"]);
      });
      await waitFor(() => expect(field.getAttribute("value")).toBe("0"));
      await act(async () => {
        await harness.callRpc("setConfiguration", {
          globalLimit: 7,
          hostOverrides: [],
        });
      });
      await waitFor(() => expect(field.getAttribute("value")).toBe("7"));
      expect(harness.realtimeSignals.map((s) => s.channel)).toEqual([
        "configuration-changed",
        "configuration-changed",
      ]);
      slot.unmount();
      const before = reads;
      await harness.runCli(["global", "unlimited"]);
      expect(reads).toBe(before);
    } finally {
      owner.abort();
      await harness.dispose();
    }
  });
  it("saves overall and per-host limits without accepting invalid numbers", async () => {
    const slot = await renderSettings({
      getConfiguration: () => ({
        globalLimit: null,
        hostOverrides: [],
        hosts,
      }),
      setConfiguration: (input) => {
        const configuration = configurationInput(input);
        return {
          ...configuration,
          hosts: hosts.map((host) => {
            const override = configuration.hostOverrides.find(
              (candidate) => candidate.hostId === host.id,
            );
            return override === undefined
              ? host
              : {
                  ...host,
                  effectiveLimit: override.limit,
                  override: override.limit,
                };
          }),
        };
      },
    });

    const overall = await slot.findByRole("spinbutton", {
      name: "Overall thread limit",
    });
    fireEvent.change(overall, { target: { value: "1.5" } });
    fireEvent.blur(overall);
    expect((await slot.findByRole("alert")).textContent).toBe(
      "Use a whole number from 0 to 10000, or leave blank.",
    );
    expect(
      slot.rpcCalls.filter((call) => call.method === "setConfiguration"),
    ).toHaveLength(0);

    fireEvent.change(overall, { target: { value: "3" } });
    fireEvent.blur(overall);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: { globalLimit: 3, hostOverrides: [] },
      }),
    );

    const laptop = slot.getByRole("spinbutton", {
      name: "Laptop thread limit",
    });
    fireEvent.change(laptop, { target: { value: "2" } });
    fireEvent.blur(laptop);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: 3,
          hostOverrides: [{ hostId: "host-a", limit: 2 }],
        },
      }),
    );
  });
});
