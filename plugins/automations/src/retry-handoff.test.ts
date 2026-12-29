import { definePlugin } from "@get-bb/plugin/server";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { ProviderRetry } from "@get-bb/plugins/provider-retry";
import { expect, it, vi } from "vitest";
import { followRetryDecisions, type ReadDecision } from "./retry-handoff.js";

async function follow(
  services: NonNullable<Parameters<typeof startPlugin>[1]>["services"],
) {
  const { bb } = createFakePluginHost({ pluginId: "automations" });
  let decide!: ReadDecision;
  const plugin = await startPlugin(
    definePlugin({
      optional: [ProviderRetry],
      apply(ctx) {
        decide = followRetryDecisions(ctx);
      },
    }),
    { bb, services },
  );
  return { decide, plugin };
}

it("tells a pending decision from a missing Provider Retry", async () => {
  const decision = vi.fn(async () => null);
  const present = await follow([fakeService(ProviderRetry, { decision })]);
  expect(await present.decide("thread")).toBeNull();
  expect(decision).toHaveBeenCalledWith("thread", expect.anything());
  await present.plugin.stop();
  expect(await present.decide("thread")).toBe("absent");

  const absent = await follow([]);
  expect(await absent.decide("thread")).toBe("absent");
});

it("reports a decision that could not be read", async () => {
  const { decide } = await follow([
    fakeService(ProviderRetry, {
      decision: async () => {
        throw new Error("stale service");
      },
    }),
  ]);
  await expect(decide("thread")).rejects.toThrow("stale service");
});
