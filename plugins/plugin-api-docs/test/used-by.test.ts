import { describe, expect, it } from "vitest";
import { scrollEdgeState } from "../src/scroll-edges";
const AT_START = { scrollLeft: 0, scrollWidth: 900, clientWidth: 240 };

describe("scrollEdgeState", () => {
  it("offers no carets for a row that is exactly full, or over by a rounding error", () => {
    expect(
      scrollEdgeState({ scrollLeft: 0, scrollWidth: 240, clientWidth: 240 }),
    ).toEqual({ canScrollLeft: false, canScrollRight: false });
    expect(
      scrollEdgeState({
        scrollLeft: 0,
        scrollWidth: 240.5,
        clientWidth: 240,
      }),
    ).toEqual({ canScrollLeft: false, canScrollRight: false });
  });

  it("offers only the left caret at the end", () => {
    expect(scrollEdgeState({ ...AT_START, scrollLeft: 660 })).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
    });
    expect(scrollEdgeState({ ...AT_START, scrollLeft: 659.4 })).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
    });
  });
});
