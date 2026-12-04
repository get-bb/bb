import { describe, expect, it } from "vite-plus/test";
import { projectMonogram } from "./projectIdentity";

describe("projectMonogram", () => {
  it.each([
    ["Nebula", "NA"],
    ["Silver Orchard", "SO"],
    ["Quiet Lantern Workshop", "QW"],
    ["m7forge", "M7"],
    ["M7 Forge", "M7"],
    ["X", "XX"],
    ["---", "PR"],
  ])("derives %s as %s", (projectName, expected) => {
    expect(projectMonogram(projectName)).toBe(expected);
  });
});
