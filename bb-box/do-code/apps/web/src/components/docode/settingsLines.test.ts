// do-code: the lines under a row on Do Code's Settings pages are words and sentences, with no
// "·" between their parts (no "·" separators in bb box).
import { describe, expect, it } from "vite-plus/test";

import { placeLine } from "./MemorySettings";
import { scheduleLine } from "./SchedulesSettings";

const schedule = {
  id: "s1",
  title: "Door check",
  prompt: "Check the door",
  schedule: "every 2h",
  enabled: true,
  nextRunAt: null,
  running: false,
  lastRun: null,
  runCount: 0,
  createdBy: null,
};

describe("Settings' lines", () => {
  it("say a schedule in sentences", () => {
    expect(scheduleLine(schedule)).toBe("Runs every 2h. Not run yet.");
    expect(scheduleLine({ ...schedule, enabled: false })).toBe(
      "Runs every 2h. Paused. Not run yet.",
    );
    expect(scheduleLine({ ...schedule, running: true })).toBe(
      "Runs every 2h. Running now. Not run yet.",
    );
    const at = Date.UTC(2026, 11, 4, 7, 29);
    const line = scheduleLine({
      ...schedule,
      nextRunAt: at,
      lastRun: { at, outcome: "failed" },
    });
    expect(line).toMatch(/^Runs every 2h\. Next .+\. Last run .+ failed\.$/);
    expect(line).not.toContain("·");
  });

  // A one-time schedule is spent by running: it says it ran and when, not "Paused".
  it("say a one-time schedule ran, and when", () => {
    const at = Date.UTC(2026, 11, 4, 7, 36);
    const spent = { ...schedule, schedule: "1m", enabled: false, runCount: 1 };
    const ran = scheduleLine({
      ...spent,
      lastRun: { at, outcome: "delivered" },
    });
    expect(ran).toMatch(/^Ran once, .+, and reported\.$/);
    expect(ran).toContain(
      new Date(at).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    );
    expect(ran).not.toContain("Paused");
    expect(
      scheduleLine({ ...spent, lastRun: { at, outcome: "silent" } }),
    ).toMatch(/^Ran once, .+, and had nothing to say\.$/);
    // Its check found nothing, so nothing ran.
    expect(
      scheduleLine({ ...spent, lastRun: { at, outcome: "skipped" } }),
    ).toMatch(/^Was due once, .+, and was skipped\.$/);
    // At a set time, not yet come.
    expect(
      scheduleLine({
        ...schedule,
        schedule: "2026-12-05T09:00:00Z",
        nextRunAt: at,
      }),
    ).toMatch(/^Runs once\. Next .+\. Not run yet\.$/);
    // Paused by someone before its time: that is paused.
    expect(scheduleLine({ ...schedule, schedule: "30m", enabled: false })).toBe(
      "Runs once. Paused. Not run yet.",
    );
    // Repeating ones are as they were.
    expect(
      scheduleLine({
        ...schedule,
        enabled: false,
        lastRun: { at, outcome: "delivered" },
      }),
    ).toMatch(/^Runs every 2h\. Paused\. Last run .+ reported\.$/);
    expect(scheduleLine({ ...schedule, schedule: "0 9 * * 1-5" })).toBe(
      "Runs 0 9 * * 1-5. Not run yet.",
    );
  });

  it("say a remembered place in sentences", () => {
    expect(
      placeLine({
        name: "app",
        machine: "server",
        path: "/home/ada/app",
        base: "main",
        setup: "pnpm install",
        notes: "The web app.",
      }),
    ).toBe(
      "server: /home/ada/app. Base main. Setup: pnpm install. The web app.",
    );
    expect(placeLine({ name: "nothing" })).toBe("");
  });
});
