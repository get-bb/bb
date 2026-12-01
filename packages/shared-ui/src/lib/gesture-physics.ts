const VELOCITY_WINDOW_MS = 100;
const MIN_VELOCITY_SPAN_MS = 5;
const DECELERATION_RATE = 0.998;
const RUBBERBAND_CONSTANT = 0.55;
const MIN_SETTLE_MS = 90;

const SETTLE_EASING_POINTS = [0.32, 0.72, 0, 1] as const;

export const GESTURE_SETTLE_EASING = `cubic-bezier(${SETTLE_EASING_POINTS.join(", ")})`;

const SETTLE_EASING_INITIAL_SLOPE =
  SETTLE_EASING_POINTS[1] / SETTLE_EASING_POINTS[0];

type Sample = { timeMs: number; position: number };

export interface VelocityTracker {
  add(timeMs: number, position: number): void;
  velocityPxPerSec(): number;
}

export function createVelocityTracker(
  timeMs: number,
  position: number,
): VelocityTracker {
  const samples: Sample[] = [{ timeMs, position }];
  return {
    add(nextTimeMs, nextPosition) {
      samples.push({ timeMs: nextTimeMs, position: nextPosition });
      const cutoff = nextTimeMs - VELOCITY_WINDOW_MS;
      while (samples.length > 2 && samples[1]!.timeMs <= cutoff) {
        samples.shift();
      }
    },
    velocityPxPerSec() {
      const newest = samples[samples.length - 1]!;
      const cutoff = newest.timeMs - VELOCITY_WINDOW_MS;
      const oldest = samples.find((sample) => sample.timeMs >= cutoff);
      if (oldest === undefined) return 0;
      const spanMs = newest.timeMs - oldest.timeMs;
      if (spanMs < MIN_VELOCITY_SPAN_MS) return 0;
      return ((newest.position - oldest.position) / spanMs) * 1000;
    },
  };
}

export function projectMomentum(velocityPxPerSec: number): number {
  return (
    ((velocityPxPerSec / 1000) * DECELERATION_RATE) / (1 - DECELERATION_RATE)
  );
}

function rubberband(overshoot: number, dimension: number): number {
  return (
    (overshoot * dimension * RUBBERBAND_CONSTANT) /
    (dimension + RUBBERBAND_CONSTANT * Math.abs(overshoot))
  );
}

export function rubberbandClamp(
  position: number,
  min: number,
  max: number,
  dimension: number,
): number {
  if (position < min) return min + rubberband(position - min, dimension);
  if (position > max) return max + rubberband(position - max, dimension);
  return position;
}

export interface GestureRelease<Target extends number> {
  target: Target;
  durationMs: number;
}

export function settleGestureRelease<Target extends number>({
  position,
  velocityPxPerSec,
  targets,
  maxDurationMs,
}: {
  position: number;
  velocityPxPerSec: number;
  targets: readonly [Target, ...Target[]];
  maxDurationMs: number;
}): GestureRelease<Target> {
  const projected = position + projectMomentum(velocityPxPerSec);
  let target = targets[0];
  for (const candidate of targets) {
    if (Math.abs(candidate - projected) < Math.abs(target - projected)) {
      target = candidate;
    }
  }
  const remaining = target - position;
  const speedTowardTarget =
    Math.sign(remaining) === Math.sign(velocityPxPerSec)
      ? Math.abs(velocityPxPerSec)
      : 0;
  const velocityMatchedMs =
    speedTowardTarget === 0
      ? maxDurationMs
      : ((SETTLE_EASING_INITIAL_SLOPE * Math.abs(remaining)) /
          speedTowardTarget) *
        1000;
  return {
    target,
    durationMs: Math.round(
      Math.min(maxDurationMs, Math.max(MIN_SETTLE_MS, velocityMatchedMs)),
    ),
  };
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
