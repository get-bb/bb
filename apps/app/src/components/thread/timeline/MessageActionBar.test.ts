import { describe, expect, it } from "vitest";
import {
  computeMessageActionRowLayout,
  DESKTOP_MESSAGE_ACTION_ROW_METRICS,
  TOUCH_MESSAGE_ACTION_ROW_METRICS,
} from "./MessageActionBar";

describe("computeMessageActionRowLayout", () => {
  const metrics = { metrics: DESKTOP_MESSAGE_ACTION_ROW_METRICS };

  it("reserves space for the always-present menu trigger", () => {
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 100,
        ...metrics,
      }),
    ).toEqual({ inlineCount: 3, overflowCount: 0 });
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 99,
        ...metrics,
      }),
    ).toEqual({ inlineCount: 2, overflowCount: 1 });
  });

  it("moves candidates into overflow from the end", () => {
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 72,
        ...metrics,
      }),
    ).toEqual({ inlineCount: 2, overflowCount: 1 });
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 71,
        ...metrics,
      }),
    ).toEqual({ inlineCount: 1, overflowCount: 2 });
  });

  it("fits touch actions at their 40px hit-area pitch", () => {
    const touch = { metrics: TOUCH_MESSAGE_ACTION_ROW_METRICS };
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 148,
        ...touch,
      }),
    ).toEqual({ inlineCount: 3, overflowCount: 0 });
    expect(
      computeMessageActionRowLayout({
        actionCount: 3,
        availableWidth: 147,
        ...touch,
      }),
    ).toEqual({ inlineCount: 2, overflowCount: 1 });
  });
});
