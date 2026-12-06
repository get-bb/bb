import { describe, expect, it } from "vitest";
import { getCompactHomeLeadingSpace } from "./RootComposeHome";
import { MOBILE_RECENT_ROW_HEIGHT_PX } from "./RootComposeMobileRecents";

describe("getCompactHomeLeadingSpace", () => {
  it("keeps one row of leading space when the region is too short for the band", () => {
    expect(
      getCompactHomeLeadingSpace({
        regionHeight: 420,
        composerHeight: 188,
      }),
    ).toBe(MOBILE_RECENT_ROW_HEIGHT_PX);
  });
});
