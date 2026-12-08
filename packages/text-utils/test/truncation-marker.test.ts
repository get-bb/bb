import { describe, expect, it } from "vitest";
import { endsWithTruncationMarker, truncateWithMarker } from "../src/index.js";

describe("truncateWithMarker", () => {
  it("leaves text within the limit unchanged", () => {
    expect(truncateWithMarker("abc", 3)).toBe("abc");
  });

  it("counts dropped characters with thousands separators", () => {
    const cut = truncateWithMarker("x".repeat(1_250), 50);
    expect(cut).toBe(`${"x".repeat(50)}\n…[1,200 more characters truncated]`);
    expect(endsWithTruncationMarker(cut)).toBe(true);
  });

  it("does not split a surrogate pair at the cut", () => {
    expect(truncateWithMarker("a𠮷bc", 2)).toBe(
      "a\n…[4 more characters truncated]",
    );
  });
});
