import { expect, it } from "vitest";
import { formatUsdCents } from "./usage-format.js";

it("switches between whole dollars and required cents without losing precision", () => {
  for (const [cents, force, digits] of [
    [200, false, 0],
    [200, true, 2],
    [205, false, 2],
    [-200, false, 0],
  ] as const) {
    expect(formatUsdCents(cents, force)).toBe(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: digits,
        maximumFractionDigits: 2,
      }).format(cents / 100),
    );
  }
});
