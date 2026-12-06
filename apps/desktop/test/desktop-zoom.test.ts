import { describe, expect, it } from "vitest";
import { nextZoomFactor } from "../src/desktop-zoom.js";

describe("nextZoomFactor", () => {
  it("clamps between 50 and 300 percent", () => {
    expect(nextZoomFactor(0.5, "out")).toBe(0.5);
    expect(nextZoomFactor(3, "in")).toBe(3);
    expect(nextZoomFactor(0.3, "in")).toBe(0.5);
  });

  it("snaps an off-grid factor onto the 10 percent grid", () => {
    expect(nextZoomFactor(1.0954451150103321, "in")).toBe(1.2);
    expect(nextZoomFactor(0.9999999999999999, "in")).toBe(1.1);
  });
});
