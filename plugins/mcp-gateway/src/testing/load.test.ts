import { describe, expect, it } from "vitest";
import { runLoad } from "./load.js";

describe("the load test", () => {
  it("runs a small shape cleanly: listing, calls, session caps, fan-out, list changes and churn", async () => {
    const report = await runLoad({
      connections: 5,
      toolsPerConnection: 40,
      threads: 4,
      stormMs: 1_000,
      legacySessions: 260,
      upstreamCallers: 70,
      subscribers: 4,
      updates: 3,
      listChanges: 20,
      churnMs: 300,
      sessionIdleMs: 800,
      seed: 85,
      maxShortCallP99Ms: null,
      maxHeapGrowth: null,
    });
    expect(report.failures).toEqual([]);
    expect(report.shape.tools).toBe(200);
    expect(report.legacySessions).toMatchObject({
      opened: 256,
      refused: 4,
      reopenedAfterIdle: true,
    });
    expect(report.calls.short).toBeGreaterThan(0);
    expect(report.fanOut.missing).toBe(0);
  }, 60_000);
});
