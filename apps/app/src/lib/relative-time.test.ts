import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatScheduledTime } from "./relative-time";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe("formatScheduledTime", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "America/Los_Angeles");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { month: 2, day: 8, hours: 23 },
    { month: 10, day: 1, hours: 25 },
  ])("uses calendar dates on a $hours-hour day", ({ month, day, hours }) => {
    const start = new Date(2026, month, day);
    const next = new Date(2026, month, day + 1);
    expect((next.getTime() - start.getTime()) / HOUR).toBe(hours);

    const now = new Date(2026, month, day, 12).getTime();
    for (const [offset, hour, minute, prefix] of [
      [0, 23, 30, ""],
      [1, 0, 0, "Tomorrow "],
      [1, 0, 30, "Tomorrow "],
      [1, 9, 0, "Tomorrow "],
      [1, 23, 30, "Tomorrow "],
    ] as const) {
      const target = new Date(2026, month, day + offset, hour, minute);
      const clock = target.toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
      expect(formatScheduledTime({ timestamp: target.getTime(), now })).toBe(
        `${prefix}${clock}`,
      );
    }

    for (const offset of [-1, 2]) {
      const target = new Date(2026, month, day + offset, 0, 30);
      const date = target.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      const clock = target.toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
      expect(formatScheduledTime({ timestamp: target.getTime(), now })).toBe(
        `${date} ${clock}`,
      );
    }
  });
});
