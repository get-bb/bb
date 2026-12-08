import { describe, expect, it } from "vitest";
import { resolveGitDiffDisplayMode } from "./useResponsiveGitDiffPanelDisplay.js";

describe("resolveGitDiffDisplayMode", () => {
  it("resolves display mode from viewport, preference, and width", () => {
    const resolve = (
      isCompactViewport: boolean,
      compactDisplayMode: "unified" | "split" | null,
      displayModePreference: "unified" | "split" | null,
      isWideEnoughForSplit: boolean | null,
    ) =>
      resolveGitDiffDisplayMode({
        isCompactViewport,
        compactDisplayMode,
        displayModePreference,
        isWideEnoughForSplit,
      });

    expect(resolve(true, null, "split", true)).toBe("unified");
    expect(resolve(true, "split", "unified", false)).toBe("split");
    expect(resolve(true, "unified", "split", true)).toBe("unified");

    expect(resolve(false, null, null, null)).toBe("unified");
    expect(resolve(false, null, null, false)).toBe("unified");
    expect(resolve(false, null, null, true)).toBe("split");
    expect(resolve(false, "split", null, false)).toBe("unified");
    expect(resolve(false, null, "split", false)).toBe("split");
    expect(resolve(false, null, "unified", true)).toBe("unified");
  });
});
