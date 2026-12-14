import { definePlugin, testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { followRetryDecisions, type ReadDecision } from "./retry-handoff.js";

async function setup(read?: () => Promise<unknown>) {
  const { bb, harness } = createFakePluginHost({ pluginId: "workflows" });
  let decide!: ReadDecision;
  await testFactory(
    definePlugin({
      apply(ctx) {
        decide = followRetryDecisions(ctx);
      },
    }),
    read ? { "provider-retry:decisions": { read } } : {},
  )(bb);
  return { decide, harness };
}

it("validates local decisions, distinguishes a pending decision and does not retry a retired call over RPC", async () => {
  const decision = {
    requestId: "request",
    decision: { kind: "decline", reason: "pool-unavailable" },
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce(decision)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ requestId: "request" })
    .mockRejectedValueOnce(Error("stale service"));
  const { decide, harness } = await setup(read);
  try {
    expect(await decide("thread")).toEqual(decision);
    expect(await decide("thread")).toBeNull();
    await expect(decide("thread")).rejects.toThrow();
    await expect(decide("thread")).rejects.toThrow("stale service");
    expect(
      harness.sdk.callsTo("plugins.experimental_discoverRpc"),
    ).toHaveLength(0);
  } finally {
    await harness.dispose();
  }
});

it("uses only the expected legacy provider, even with another matching decision method", async () => {
  const { decide, harness } = await setup();
  const other = {
    pluginId: "other",
    displayName: "Other",
    method: "decision.get",
  };
  try {
    harness.sdk.stub("plugins.experimental_discoverRpc", async () => [other]);
    expect(await decide("thread")).toBe("absent");
    expect(harness.sdk.callsTo("plugins.callRpc")).toHaveLength(0);
    harness.sdk.stub("plugins.experimental_discoverRpc", async () => [
      other,
      { ...other, pluginId: "provider-retry" },
    ]);
    harness.sdk.stub("plugins.callRpc", async () => null);
    expect(await decide("thread")).toBeNull();
    expect(harness.sdk.callsTo("plugins.callRpc")[0]?.[0]).toMatchObject({
      pluginId: "provider-retry",
      method: "decision.get",
      input: { threadId: "thread" },
    });
  } finally {
    await harness.dispose();
  }
});
