import { describe, expect, it } from "vitest";
import type { AccountQuota, LimitWindow } from "./contracts.js";
import { highestUtilization, longestWindowResetAt } from "./quota.js";

const NOW = 1_800_000_000_000;

function window(windowMinutes: number, resetAt: number | null): LimitWindow {
  return {
    slot: windowMinutes === 10_080 ? "secondary" : "primary",
    windowMinutes,
    utilization: 0.5,
    resetAt,
    status: "allowed",
    observedAt: NOW,
    source: "header",
  };
}

function quota(limitWindows: LimitWindow[]): AccountQuota {
  return {
    accountId: "11111111-1111-4111-8111-111111111111",
    usageRestriction: null,
    extraUsage: null,
    representativeClaim: null,
    familyWeekly: {
      fable: null,
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    },
    limitWindows,
    observedAt: NOW,
    heldUntil: null,
    error: null,
  };
}

describe("longestWindowResetAt", () => {
  it("orders by the weekly window even when the five-hour window resets sooner", () => {
    expect(
      longestWindowResetAt(
        quota([window(300, NOW + 3_600_000), window(10_080, NOW + 86_400_000)]),
        NOW,
      ),
    ).toBe(NOW + 86_400_000);
  });

  it("treats a passed or unknown weekly reset as unknown instead of falling back to the five-hour window", () => {
    expect(
      longestWindowResetAt(
        quota([window(300, NOW + 3_600_000), window(10_080, NOW - 1)]),
        NOW,
      ),
    ).toBeNull();
    expect(
      longestWindowResetAt(
        quota([window(300, NOW + 3_600_000), window(10_080, null)]),
        NOW,
      ),
    ).toBeNull();
    expect(longestWindowResetAt(quota([]), NOW)).toBeNull();
  });
});

describe("highestUtilization", () => {
  it("ignores windows that already reset and windows with no reading", () => {
    const passed = { ...window(10_080, NOW - 1), utilization: 0.95 };
    const unknown = { ...window(300, NOW + 3_600_000), utilization: null };
    const current = { ...window(300, NOW + 3_600_000), utilization: 0.4 };
    expect(highestUtilization(quota([passed, unknown]), null, NOW)).toBe(0);
    expect(
      highestUtilization(quota([passed, unknown, current]), null, NOW),
    ).toBe(0.4);
  });
});
