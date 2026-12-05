import { describe, expect, it } from "vitest";
import { parseEnvironmentValue } from "./environment-picker-value";

describe("provider environment values", () => {
  it("rejects malformed provider values", () => {
    expect(parseEnvironmentValue("provider:")).toBeNull();
    expect(parseEnvironmentValue("provider:a/b")).toBeNull();
    expect(parseEnvironmentValue("provider:bad*id")).toBeNull();
    expect(parseEnvironmentValue(`provider:${"a".repeat(65)}`)).toBeNull();
  });
});
