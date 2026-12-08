import { describe, expect, it } from "vitest";
import { getWrappedImageIndex } from "./image-preview";

describe("getWrappedImageIndex", () => {
  it("leaves the index unchanged when there are no images to navigate", () => {
    expect(
      getWrappedImageIndex({
        currentIndex: 1,
        direction: "next",
        itemCount: 0,
      }),
    ).toBe(1);
  });
});
