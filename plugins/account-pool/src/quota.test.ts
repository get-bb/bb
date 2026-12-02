import { describe, expect, it } from "vitest";
import type { AccountQuota, LimitWindow } from "./contracts.js";
import { longestWindowPace, longestWindowResetAt } from "./quota.js";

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

describe("longestWindowPace", () => {
  const DAY = 86_400_000;
  const weekly = (utilization: number, daysLeft: number) => ({
    ...window(10_080, NOW + daysLeft * DAY),
    utilization,
  });

  it("ranks an account with less used but a distant reset below one that resets soon", () => {
    const soon = longestWindowPace(quota([weekly(0.4, 1)]), NOW);
    const distant = longestWindowPace(quota([weekly(0.2, 6)]), NOW);
    expect(soon).toBeCloseTo(0.6 * 7);
    expect(distant).toBeCloseTo((0.8 * 7) / 6);
    expect(soon).toBeGreaterThan(distant);
  });

  it("treats an unknown, unread or passed weekly window as on pace", () => {
    expect(longestWindowPace(quota([]), NOW)).toBe(1);
    expect(
      longestWindowPace(
        quota([{ ...window(10_080, NOW + DAY), utilization: null }]),
        NOW,
      ),
    ).toBe(1);
    expect(longestWindowPace(quota([weekly(0.9, -1)]), NOW)).toBe(1);
  });
});
