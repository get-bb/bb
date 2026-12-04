import { describe, expect, it } from "vitest";
import {
  EMPTY_FAMILY_WEEKLY,
  type AccountQuota,
  type LimitWindow,
} from "./contracts.js";
import {
  isQuotaExhausted,
  longestWindowPace,
  longestWindowResetAt,
  quotaFromHeaders,
} from "./quota.js";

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

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const HEADER_NOW = Date.parse("2026-11-06T02:05:00Z");
const FUTURE_RESET = Date.parse("2026-11-06T04:00:00Z");
const SEVEN_DAY_RESET = Date.parse("2026-11-10T00:00:00Z");

function headerQuota(limitWindows: LimitWindow[]): AccountQuota {
  return {
    accountId: ACCOUNT_ID,
    usageRestriction: null,
    extraUsage: null,
    representativeClaim: null,
    familyWeekly: EMPTY_FAMILY_WEEKLY,
    limitWindows,
    observedAt: 1,
    heldUntil: null,
    error: null,
  };
}

function headerWindow(
  slot: LimitWindow["slot"],
  utilization: number,
  resetAt: number,
  status: string,
): LimitWindow {
  return {
    slot,
    windowMinutes: slot === "primary" ? 300 : 10_080,
    utilization,
    resetAt,
    status,
    observedAt: 1,
    source: "header",
  };
}

describe("quotaFromHeaders", () => {
  it("drops a stale 5h window when unified rate-limit headers omit 5h", () => {
    const previous = headerQuota([
      headerWindow("primary", 1, FUTURE_RESET, "rejected"),
      headerWindow("secondary", 0.2, SEVEN_DAY_RESET, "allowed"),
    ]);
    const next = quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "anthropic-ratelimit-unified-7d-utilization": "0.4",
        "anthropic-ratelimit-unified-7d-reset": String(SEVEN_DAY_RESET / 1_000),
        "anthropic-ratelimit-unified-7d-status": "allowed",
      }),
      previous,
      "sonnet",
      HEADER_NOW,
    );
    expect(next.limitWindows).toEqual([
      {
        slot: "secondary",
        windowMinutes: 10_080,
        utilization: 0.4,
        resetAt: SEVEN_DAY_RESET,
        status: "allowed",
        observedAt: HEADER_NOW,
        source: "header",
      },
    ]);
    expect(next.observedAt).toBe(HEADER_NOW);
    expect(isQuotaExhausted(previous, null, HEADER_NOW)).toBe(true);
    expect(isQuotaExhausted(next, null, HEADER_NOW)).toBe(false);
  });

  it("keeps windows when unified headers report no window at all", () => {
    const previous = headerQuota([
      headerWindow("primary", 0.5, FUTURE_RESET, "allowed"),
      headerWindow("secondary", 1, SEVEN_DAY_RESET, "rejected"),
    ]);
    const next = quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "anthropic-ratelimit-unified-status": "rejected",
        "anthropic-ratelimit-unified-representative-claim": "seven_day",
      }),
      previous,
      "sonnet",
      HEADER_NOW,
    );
    expect(next.limitWindows).toEqual(previous.limitWindows);
    expect(next.observedAt).toBe(HEADER_NOW);
    expect(isQuotaExhausted(next, null, HEADER_NOW)).toBe(true);
  });

  it("preserves existing windows when a response has no unified rate-limit headers", () => {
    const previous = headerQuota([
      headerWindow("primary", 0.5, FUTURE_RESET, "allowed"),
      headerWindow("secondary", 0.3, SEVEN_DAY_RESET, "allowed"),
    ]);
    const next = quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({ "content-type": "application/json" }),
      previous,
      "sonnet",
      HEADER_NOW,
    );
    expect(next.limitWindows).toEqual(previous.limitWindows);
    expect(next.observedAt).toBe(1);
  });
});
