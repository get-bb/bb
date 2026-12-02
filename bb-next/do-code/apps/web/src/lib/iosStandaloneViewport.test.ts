import { describe, expect, it } from "vite-plus/test";

import { windowStuckShort } from "./iosStandaloneViewport";

const settled = { visualOffsetTop: 0, typing: false } as const;

describe("windowStuckShort", () => {
  it("is false when the window is as tall as it has been", () => {
    expect(
      windowStuckShort({ ...settled, innerHeight: 852, visualHeight: 852, tallest: 852 }),
    ).toBe(false);
  });

  it("is true when the keyboard has gone and left the window short", () => {
    expect(
      windowStuckShort({ ...settled, innerHeight: 720, visualHeight: 720, tallest: 852 }),
    ).toBe(true);
  });

  it("waits while a field has focus", () => {
    expect(
      windowStuckShort({
        ...settled,
        typing: true,
        innerHeight: 720,
        visualHeight: 720,
        tallest: 852,
      }),
    ).toBe(false);
  });

  it("waits while a keyboard still covers part of the window", () => {
    expect(
      windowStuckShort({ ...settled, innerHeight: 720, visualHeight: 420, tallest: 852 }),
    ).toBe(false);
  });

  it("waits while the page is scrolled to show a caret", () => {
    expect(
      windowStuckShort({
        ...settled,
        visualOffsetTop: 40,
        innerHeight: 720,
        visualHeight: 720,
        tallest: 852,
      }),
    ).toBe(false);
  });

  it("ignores a few pixels of rounding", () => {
    expect(
      windowStuckShort({ ...settled, innerHeight: 849, visualHeight: 849, tallest: 852 }),
    ).toBe(false);
  });
});
