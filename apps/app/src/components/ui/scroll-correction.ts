const SAME_OFFSET_PX = 1;

export const SCROLL_WRITE_LANDING_MS = 150;

export interface HeldRowEdge {
  key: string;
  edge: "top" | "bottom";
}

export interface ScrollCorrection {
  source: number;
  target: number;
  held: HeldRowEdge | null;
  inputGeneration: number;
  landsBy: number;
  attempt: "initial" | "retry";
}

export interface AbandonedScrollWrite {
  target: number;
  landsBy: number;
  inputGeneration: number;
  landed: boolean;
  navigatedFrom: number | null;
}

export type ScrollCorrectionObservation =
  | "pending"
  | "acknowledged"
  | "abandoned";

export type AbandonedWriteObservation =
  | "same-gesture"
  | "newer-gesture"
  | "unseen";

interface ScrollWriteObservationContext {
  inputGeneration: number;
  maxScrollTop: number;
}

interface LandingWindowEndContext extends ScrollWriteObservationContext {
  holdingView: boolean;
}

interface AbandonedWriteObservationContext extends ScrollWriteObservationContext {
  previousScrollTop: number | null;
}

function sameOffset(first: number, second: number): boolean {
  return Math.abs(first - second) < SAME_OFFSET_PX;
}

function landingOffset(target: number, maxScrollTop: number): number {
  return Math.min(Math.max(target, 0), maxScrollTop);
}

export function unacknowledgedScrollCorrection(
  correction: ScrollCorrection,
  readback: number,
): ScrollCorrection | null {
  if (sameOffset(correction.target, correction.source)) return null;
  return sameOffset(readback, correction.source) ? correction : null;
}

export function observeScrollCorrection(
  correction: ScrollCorrection,
  scrollTop: number,
  { inputGeneration, maxScrollTop }: ScrollWriteObservationContext,
): ScrollCorrectionObservation {
  if (inputGeneration !== correction.inputGeneration) return "abandoned";
  if (sameOffset(scrollTop, landingOffset(correction.target, maxScrollTop))) {
    return "acknowledged";
  }
  if (sameOffset(scrollTop, correction.source)) return "pending";
  return "abandoned";
}

export function abandonScrollCorrection(
  correction: ScrollCorrection,
  inputGeneration: number,
): AbandonedScrollWrite {
  return {
    target: correction.target,
    landsBy: correction.landsBy,
    inputGeneration,
    landed: false,
    navigatedFrom: null,
  };
}

export function navigateAwayFromLandedWrite(
  write: AbandonedScrollWrite,
  inputGeneration: number,
  scrollTop: number,
): AbandonedScrollWrite {
  return write.landed
    ? { ...write, inputGeneration, navigatedFrom: scrollTop }
    : write;
}

export function isAbandonedWriteLive(
  write: AbandonedScrollWrite,
  now: number,
): boolean {
  return now < write.landsBy;
}

export function observeAbandonedWrite(
  write: AbandonedScrollWrite,
  scrollTop: number,
  {
    inputGeneration,
    maxScrollTop,
    previousScrollTop,
  }: AbandonedWriteObservationContext,
): AbandonedWriteObservation {
  const landing = landingOffset(write.target, maxScrollTop);
  if (
    !sameOffset(scrollTop, landing) ||
    (previousScrollTop !== null && sameOffset(previousScrollTop, landing))
  ) {
    return "unseen";
  }
  return inputGeneration === write.inputGeneration
    ? "same-gesture"
    : "newer-gesture";
}

export function isHoldingStaleLanding(
  write: AbandonedScrollWrite,
  scrollTop: number,
  { inputGeneration, maxScrollTop }: ScrollWriteObservationContext,
): boolean {
  return (
    write.landed &&
    inputGeneration === write.inputGeneration &&
    sameOffset(scrollTop, landingOffset(write.target, maxScrollTop))
  );
}

export function keepsViewWhenLandingWindowEnds(
  write: AbandonedScrollWrite,
  scrollTop: number,
  { holdingView, ...context }: LandingWindowEndContext,
): boolean {
  if (!write.landed) return false;
  if (holdingView) return true;
  return write.navigatedFrom === null
    ? !isHoldingStaleLanding(write, scrollTop, context)
    : !sameOffset(scrollTop, write.navigatedFrom);
}
