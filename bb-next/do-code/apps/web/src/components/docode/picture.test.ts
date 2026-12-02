import { describe, expect, it } from "vite-plus/test";
import { middleSquare } from "./picture";

describe("middleSquare", () => {
  it("is the middle of a wide or tall picture, and all of a square one", () => {
    expect(middleSquare(600, 300)).toEqual({ x: 150, y: 0, side: 300 });
    expect(middleSquare(300, 601)).toEqual({ x: 0, y: 150, side: 300 });
    expect(middleSquare(256, 256)).toEqual({ x: 0, y: 0, side: 256 });
  });
});
