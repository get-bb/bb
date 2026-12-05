import { describe, expect, it } from "vitest";
import { computeMessageActionRowLayout } from "./MessageActionBar";

describe("computeMessageActionRowLayout", () => {
  const metrics = { actionWidth: 20 };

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
});
