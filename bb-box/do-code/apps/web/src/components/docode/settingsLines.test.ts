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
    const line = scheduleLine({ ...schedule, nextRunAt: at, lastRun: { at, outcome: "failed" } });
    expect(line).toMatch(/^Runs every 2h\. Next .+\. Last run .+ failed\.$/);
    expect(line).not.toContain("·");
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
    ).toBe("server: /home/ada/app. Base main. Setup: pnpm install. The web app.");
    expect(placeLine({ name: "nothing" })).toBe("");
  });
});
