import { describe, expect, it } from "vite-plus/test";

import {
  resolveSwipe,
  resolveSwipeAction,
  resolveSwipeAxis,
} from "./doCodeSwipe";

const at = (x: number, y: number, time = 0) => ({ x, y, time });

describe("resolveSwipeAxis", () => {
  it("waits for the finger to move before deciding", () => {
    expect(resolveSwipeAxis(at(100, 100), at(104, 103))).toBeNull();
  });

  it("takes sideways movement for a swipe and a scroll or a diagonal for none", () => {
    expect(resolveSwipeAxis(at(100, 100), at(115, 104))).toBe(true);
    expect(resolveSwipeAxis(at(100, 100), at(104, 115))).toBe(false);
    expect(resolveSwipeAxis(at(100, 100), at(112, 111))).toBe(false);
  });
});

describe("resolveSwipe", () => {
  it("names the way the finger went", () => {
    expect(resolveSwipe(at(40, 300), at(160, 310, 180))).toBe("right");
    expect(resolveSwipe(at(300, 300), at(180, 290, 180))).toBe("left");
  });

  it("ignores a short, slow or slanted movement", () => {
    expect(resolveSwipe(at(40, 300), at(80, 300, 100))).toBeNull();
    expect(resolveSwipe(at(40, 300), at(200, 300, 900))).toBeNull();
    expect(resolveSwipe(at(40, 300), at(140, 400, 100))).toBeNull();
  });
});

describe("resolveSwipeAction", () => {
  it("opens the sidebar on the side the swipe comes from", () => {
    expect(
      resolveSwipeAction("right", { leftOpen: false, rightOpen: false }),
    ).toBe("open-left");
    expect(
      resolveSwipeAction("left", { leftOpen: false, rightOpen: false }),
    ).toBe("open-right");
  });

  it("closes an open sidebar with the opposite swipe, and opens nothing over it", () => {
    expect(
      resolveSwipeAction("left", { leftOpen: true, rightOpen: false }),
    ).toBe("close-left");
    expect(
      resolveSwipeAction("right", { leftOpen: true, rightOpen: false }),
    ).toBeNull();
    expect(
      resolveSwipeAction("right", { leftOpen: false, rightOpen: true }),
    ).toBe("close-right");
    expect(
      resolveSwipeAction("left", { leftOpen: false, rightOpen: true }),
    ).toBeNull();
  });

  it("opens no right panel where there is none", () => {
    expect(
      resolveSwipeAction("left", { leftOpen: false, rightOpen: null }),
    ).toBeNull();
    expect(
      resolveSwipeAction("right", { leftOpen: false, rightOpen: null }),
    ).toBe("open-left");
  });
});
