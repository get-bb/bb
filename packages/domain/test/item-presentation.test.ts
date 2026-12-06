import { describe, expect, it } from "vitest";
import { isPresentationTintColor } from "../src/index.js";

describe("isPresentationTintColor", () => {
  it("refuses anything that is not a colour token", () => {
    for (const value of [
      "url(javascript:1)",
      "var(--ink)",
      "expression(alert(1))",
      "#ggg",
      "red; background: url(x)",
      "",
      "a",
    ]) {
      expect(isPresentationTintColor(value), value).toBe(false);
    }
  });
});
