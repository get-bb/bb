import { describe, expect, it } from "vitest";

import {
  createVelocityTracker,
  projectMomentum,
  rubberbandClamp,
  settleGestureRelease,
} from "./gesture-physics";

describe("createVelocityTracker", () => {
  it("measures across the recent window instead of the last pair", () => {
    const tracker = createVelocityTracker(0, 0);
    tracker.add(16, 30);
    tracker.add(32, 60);
    tracker.add(48, 61);

    expect(tracker.velocityPxPerSec()).toBeCloseTo((61 / 48) * 1000);
  });

  it("forgets movement older than the window", () => {
    const tracker = createVelocityTracker(0, 0);
    tracker.add(16, 200);
    tracker.add(200, 200);
    tracker.add(216, 216);

    expect(tracker.velocityPxPerSec()).toBeCloseTo(1000);
  });

  it("reports no velocity after the finger rests before release", () => {
    const tracker = createVelocityTracker(0, 0);
    tracker.add(16, 40);
    tracker.add(32, 80);
    tracker.add(250, 80);

    expect(tracker.velocityPxPerSec()).toBe(0);
  });

  it("reports no velocity for samples delivered within one instant", () => {
    const tracker = createVelocityTracker(10, 0);
    tracker.add(10, 120);
    tracker.add(10, 160);

    expect(tracker.velocityPxPerSec()).toBe(0);
  });
});

describe("projectMomentum", () => {
  it("uses the scroll-deceleration projection", () => {
    expect(projectMomentum(1000)).toBeCloseTo(499);
    expect(projectMomentum(-400)).toBeCloseTo(-199.6);
  });
});

describe("rubberbandClamp", () => {
  it("passes positions inside the range through", () => {
    expect(rubberbandClamp(40, 0, 100, 300)).toBe(40);
  });

  it("resists progressively past either edge", () => {
    const small = rubberbandClamp(120, 0, 100, 300) - 100;
    const large = rubberbandClamp(300, 0, 100, 300) - 100;

    expect(small).toBeGreaterThan(0);
    expect(small).toBeLessThan(20);
    expect(large).toBeGreaterThan(small);
    expect(large / 200).toBeLessThan(small / 20);
    expect(rubberbandClamp(-20, 0, 100, 300)).toBeCloseTo(-small);
  });
});

describe("settleGestureRelease", () => {
  const targets = [0, 338] as const;

  it("lets a short quick flick reach the far target", () => {
    expect(
      settleGestureRelease({
        position: 303,
        velocityPxPerSec: -400,
        targets,
        maxDurationMs: 220,
      }).target,
    ).toBe(0);
  });

  it("returns to the nearest target when released at rest", () => {
    expect(
      settleGestureRelease({
        position: 238,
        velocityPxPerSec: 0,
        targets,
        maxDurationMs: 220,
      }),
    ).toEqual({ target: 338, durationMs: 220 });
  });

  it("cancels a far drag that the finger reverses before release", () => {
    expect(
      settleGestureRelease({
        position: 120,
        velocityPxPerSec: 900,
        targets,
        maxDurationMs: 220,
      }).target,
    ).toBe(338);
  });

  it("shortens the settle to carry a fast release velocity", () => {
    const slow = settleGestureRelease({
      position: 60,
      velocityPxPerSec: -600,
      targets,
      maxDurationMs: 220,
    });
    const fast = settleGestureRelease({
      position: 60,
      velocityPxPerSec: -2400,
      targets,
      maxDurationMs: 220,
    });

    expect(slow).toEqual({ target: 0, durationMs: 220 });
    expect(fast.target).toBe(0);
    expect(fast.durationMs).toBeLessThan(slow.durationMs);
    expect(fast.durationMs).toBeGreaterThanOrEqual(90);
  });
});
