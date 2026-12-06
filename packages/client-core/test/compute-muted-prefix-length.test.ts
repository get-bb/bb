import { describe, expect, it } from "vitest";
import { computeMutedPrefixLength } from "../src/timeline/compute-muted-prefix-length.js";

describe("computeMutedPrefixLength", () => {
  it("returns 0 when there is no closing ]", () => {
    expect(computeMutedPrefixLength("system", "[bb system unclosed")).toBe(0);
  });

  it("eats a single space after ] for inline-form messages", () => {
    const text = "[bb system] Thread completed.";
    expect(computeMutedPrefixLength("system", text)).toBe(12);
    expect(text.slice(12)).toBe("Thread completed.");
  });

  it("handles the agent prefix shape", () => {
    const prefix = "[bb message from thread:thr_sender]";
    const text = `${prefix}\n\nHi`;
    expect(computeMutedPrefixLength("agent", text)).toBe(prefix.length + 2);
    expect(text.slice(prefix.length + 2)).toBe("Hi");
  });
});
