import { describe, expect, it } from "vitest";
import {
  abandonScrollCorrection,
  isAbandonedWriteLive,
  isHoldingStaleLanding,
  keepsViewWhenLandingWindowEnds,
  navigateAwayFromLandedWrite,
  observeAbandonedWrite,
  observeScrollCorrection,
  unacknowledgedScrollCorrection,
  type ScrollCorrection,
} from "./scroll-correction";

const correction: ScrollCorrection = {
  source: 440,
  target: 840,
  held: { key: "r3", edge: "top" },
  inputGeneration: 3,
  landsBy: 1_150,
  attempt: "initial",
};

describe("unacknowledgedScrollCorrection", () => {
  it("tracks a write only while its readback still shows the old offset", () => {
    expect(unacknowledgedScrollCorrection(correction, 440)).toBe(correction);
    expect(unacknowledgedScrollCorrection(correction, 440.4)).toBe(correction);
    expect(unacknowledgedScrollCorrection(correction, 840)).toBeNull();
    expect(unacknowledgedScrollCorrection(correction, 700)).toBeNull();
    expect(
      unacknowledgedScrollCorrection({ ...correction, target: 440.6 }, 440),
    ).toBeNull();
  });
});

describe("observeScrollCorrection", () => {
  const context = { inputGeneration: 3, maxScrollTop: 1_900 };

  it.each([
    ["acknowledged", "the write landed", 840, context],
    ["acknowledged", "the write landed on a rounded offset", 840.5, context],
    ["pending", "the write has not landed", 440, context],
    [
      "acknowledged",
      "the browser clamped the write to a shorter extent",
      700,
      { inputGeneration: 3, maxScrollTop: 700 },
    ],
    [
      "abandoned",
      "a native scroll was coalesced with the landing",
      830,
      context,
    ],
    ["abandoned", "the reader moved before the write landed", 410, context],
    [
      "abandoned",
      "a new gesture began, even on the target",
      840,
      { inputGeneration: 4, maxScrollTop: 1_900 },
    ],
  ] as const)("is %s when %s", (expected, _label, scrollTop, observed) => {
    expect(observeScrollCorrection(correction, scrollTop, observed)).toBe(
      expected,
    );
  });
});

describe("abandoned scroll writes", () => {
  const abandoned = abandonScrollCorrection(correction, 4);

  it("keeps the generation of the input that abandoned it", () => {
    expect(abandoned).toEqual({
      target: 840,
      landsBy: 1_150,
      inputGeneration: 4,
      landed: false,
      navigatedFrom: null,
    });
  });

  it("records where the reader navigated away from a landed write, under the navigation's input generation, so its landing still holds the view", () => {
    const navigated = navigateAwayFromLandedWrite(
      { ...abandoned, landed: true },
      6,
      840,
    );
    expect(navigated).toEqual({
      ...abandoned,
      landed: true,
      inputGeneration: 6,
      navigatedFrom: 840,
    });
    expect(
      isHoldingStaleLanding(navigated, 840, {
        inputGeneration: 6,
        maxScrollTop: 1_900,
      }),
    ).toBe(true);
  });

  it("leaves a write that has not landed unchanged when the reader navigates", () => {
    expect(navigateAwayFromLandedWrite(abandoned, 6, 840)).toBe(abandoned);
  });

  it.each([
    [false, "it has not landed", { landed: false }, 840, 4, false],
    [true, "a finger or pointer is down", { landed: true }, 840, 4, true],
    [
      false,
      "the view still sits where it landed",
      { landed: true },
      840,
      4,
      false,
    ],
    [true, "a newer gesture began", { landed: true }, 840, 5, false],
    [
      true,
      "the view moved off where it landed",
      { landed: true },
      830,
      4,
      false,
    ],
    [
      false,
      "the reader navigated and the view has not moved since",
      { landed: true, navigatedFrom: 830 },
      830,
      5,
      false,
    ],
    [
      true,
      "the view moved after the reader navigated",
      { landed: true, navigatedFrom: 840 },
      760,
      4,
      false,
    ],
  ] as const)(
    "keeps the view when its landing window ends is %s when %s",
    (expected, _label, state, scrollTop, inputGeneration, holdingView) => {
      expect(
        keepsViewWhenLandingWindowEnds({ ...abandoned, ...state }, scrollTop, {
          inputGeneration,
          maxScrollTop: 1_900,
          holdingView,
        }),
      ).toBe(expected);
    },
  );

  it.each([
    [true, "the view still sits where it landed", { landed: true }, 840, 4],
    [false, "it has not landed", { landed: false }, 840, 4],
    [false, "a newer gesture began", { landed: true }, 840, 5],
    [false, "the view moved off it", { landed: true }, 830, 4],
  ] as const)(
    "holds a stale landing is %s when %s",
    (expected, _label, state, scrollTop, inputGeneration) => {
      expect(
        isHoldingStaleLanding({ ...abandoned, ...state }, scrollTop, {
          inputGeneration,
          maxScrollTop: 1_900,
        }),
      ).toBe(expected);
    },
  );

  it("stays outstanding only until its landing window ends", () => {
    expect(isAbandonedWriteLive(abandoned, 1_149)).toBe(true);
    expect(isAbandonedWriteLive(abandoned, 1_150)).toBe(false);
  });

  it.each([
    ["same-gesture", "it lands on its target", 840, 4, 1_900, 410],
    ["same-gesture", "it lands on a rounded target", 840.5, 4, 1_900, 410],
    [
      "same-gesture",
      "the browser clamps it to a shorter extent",
      700,
      4,
      700,
      410,
    ],
    ["same-gesture", "nothing has read the view yet", 840, 4, 1_900, null],
    ["newer-gesture", "a newer gesture reaches its target", 840, 5, 1_900, 410],
    ["unseen", "the view is anywhere else", 830, 4, 1_900, 410],
    ["unseen", "the view is still at the old offset", 440, 4, 1_900, 410],
    ["unseen", "a newer gesture moves anywhere else", 830, 5, 1_900, 410],
    ["unseen", "the reader was already on its target", 840, 4, 1_900, 840],
  ] as const)(
    "is %s when %s",
    (
      expected,
      _label,
      scrollTop,
      inputGeneration,
      maxScrollTop,
      previousScrollTop,
    ) => {
      expect(
        observeAbandonedWrite(abandoned, scrollTop, {
          inputGeneration,
          maxScrollTop,
          previousScrollTop,
        }),
      ).toBe(expected);
    },
  );
});
