import { describe, expect, it } from "vite-plus/test";

import { RAIL_PLUGIN_LIMIT, railBadgeCount, railBadgeLabel, splitRailPages } from "./AppRail.logic";

describe("splitRailPages", () => {
  const pages = (n: number) => Array.from({ length: n }, (_, at) => `p${at}`);

  it("draws every entry up to the limit, and none in the menu", () => {
    expect(RAIL_PLUGIN_LIMIT).toBe(6);
    expect(splitRailPages(pages(0))).toEqual({ shown: [], more: [] });
    expect(splitRailPages(pages(6))).toEqual({ shown: pages(6), more: [] });
  });

  it("past the limit draws one fewer, and the rest go in the menu", () => {
    expect(splitRailPages(pages(7))).toEqual({
      shown: ["p0", "p1", "p2", "p3", "p4"],
      more: ["p5", "p6"],
    });
  });
});

describe("a badge's count", () => {
  it("is the answer's `count`, a whole number not below zero", () => {
    expect(railBadgeCount({ count: 3 })).toBe(3);
    expect(railBadgeCount({ count: 2.7 })).toBe(2);
    expect(railBadgeCount({ count: -4 })).toBe(0);
  });

  it("is none for an answer of another shape", () => {
    expect(railBadgeCount(null)).toBeNull();
    expect(railBadgeCount(5)).toBeNull();
    expect(railBadgeCount({ count: "5" })).toBeNull();
    expect(railBadgeCount({ count: Number.NaN })).toBeNull();
    expect(railBadgeCount({ count: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("is drawn above zero only, and as 99+ past 99", () => {
    expect(railBadgeLabel(undefined)).toBeNull();
    expect(railBadgeLabel(0)).toBeNull();
    expect(railBadgeLabel(1)).toBe("1");
    expect(railBadgeLabel(99)).toBe("99");
    expect(railBadgeLabel(100)).toBe("99+");
  });
});
