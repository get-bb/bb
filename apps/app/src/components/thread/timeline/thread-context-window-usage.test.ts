import { describe, expect, it } from "vitest";
import {
  calculateContextWindowUsagePercent,
  formatUsageCost,
} from "./thread-context-window-usage";

it("keeps precision and currency separate across successive usage updates", () => {
  for (const currency of ["USD", "JPY", "EUR", "USD"]) {
    for (const amount of [1, 0.0123, 19.995, 0.025]) {
      expect(formatUsageCost({ amount, currency })).toBe(
        new Intl.NumberFormat(undefined, {
          style: "currency",
          currency,
          minimumFractionDigits: 2,
          maximumFractionDigits: amount < 1 ? 4 : 2,
        }).format(amount),
      );
    }
  }
  expect(formatUsageCost({ amount: 4, currency: "invalid" })).toBe("4 invalid");
});

describe("calculateContextWindowUsagePercent", () => {
  it.each([
    { usedTokens: 1000, modelContextWindow: 10000, expected: 10 },
    { usedTokens: 1234, modelContextWindow: 10000, expected: 12 },
    { usedTokens: 15000, modelContextWindow: 10000, expected: 100 },
    { usedTokens: 1000, modelContextWindow: 0, expected: 0 },
  ])(
    "reports $usedTokens of $modelContextWindow tokens as $expected%",
    ({ usedTokens, modelContextWindow, expected }) => {
      expect(
        calculateContextWindowUsagePercent({
          usedTokens,
          modelContextWindow,
          estimated: false,
        }),
      ).toBe(expected);
    },
  );
});
