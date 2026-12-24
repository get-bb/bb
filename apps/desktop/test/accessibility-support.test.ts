import { describe, expect, it } from "vitest";
import { shouldEnableAccessibilitySupport } from "../src/accessibility-support.js";

describe("shouldEnableAccessibilitySupport", () => {
  it("enables the accessibility tree on platforms where dictation tools need it", () => {
    expect(shouldEnableAccessibilitySupport("darwin")).toBe(true);
    expect(shouldEnableAccessibilitySupport("win32")).toBe(true);
  });

  it("leaves it alone on Linux", () => {
    expect(shouldEnableAccessibilitySupport("linux")).toBe(false);
  });
});
