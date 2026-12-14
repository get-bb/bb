import { describe, expect, it, vi } from "vitest";
import {
  formatClockTime,
  formatFullDate,
  formatMonthDay,
  formatTimeTitle,
} from "./date-format";

describe("date labels", () => {
  it("uses the default time zone of the current batch", async () => {
    const date = new Date("2026-01-01T03:00:00Z");
    try {
      for (const zone of ["UTC", "America/Los_Angeles"]) {
        vi.stubEnv("TZ", zone);
        await Promise.resolve();
        for (const instant of [date, new Date(date.getTime() + 60000)]) {
          expect(formatMonthDay(instant)).toBe(
            instant.toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            }),
          );
          expect(formatClockTime(instant)).toBe(
            instant.toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit",
            }),
          );
          expect(formatFullDate(instant)).toBe(
            instant.toLocaleDateString(undefined, {
              year: "numeric",
              month: "short",
              day: "numeric",
            }),
          );
          expect(formatTimeTitle(instant)).toBe(
            instant.toLocaleString(undefined, {
              dateStyle: "full",
              timeStyle: "long",
            }),
          );
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the invalid-date fallback", () => {
    const date = new Date(NaN);
    expect(formatMonthDay(date)).toBe(date.toLocaleDateString());
    expect(formatClockTime(date)).toBe(date.toLocaleTimeString());
  });
});
