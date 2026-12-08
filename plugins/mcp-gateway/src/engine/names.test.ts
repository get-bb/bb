import { describe, expect, it } from "vitest";
import {
  EXPOSED_NAME_MAX_LENGTH,
  exposedToolName,
  slugOfExposedName,
} from "./names.js";

describe("aggregate tool names", () => {
  it("prefixes a tool with its connection", () => {
    expect(exposedToolName("linear", "create_issue")).toBe(
      "linear__create_issue",
    );
    expect(slugOfExposedName("linear__create_issue")).toBe("linear");
    expect(slugOfExposedName("create_issue")).toBeNull();
    expect(slugOfExposedName("__x")).toBeNull();
  });

  it("keeps long and unusual names distinct and within the limit", () => {
    const long = "a".repeat(80);
    const first = exposedToolName("linear", `${long}_one`);
    const second = exposedToolName("linear", `${long}_two`);
    expect(first.length).toBeLessThanOrEqual(EXPOSED_NAME_MAX_LENGTH);
    expect(first).not.toBe(second);
    expect(slugOfExposedName(first)).toBe("linear");

    const dotted = exposedToolName("fs", "read.file");
    expect(dotted).toMatch(/^fs__read_file_[0-9a-f]{6}$/u);
    expect(dotted).not.toBe(exposedToolName("fs", "read/file"));
  });
});
