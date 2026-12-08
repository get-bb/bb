import { describe, expect, it } from "vitest";
import { isIconName } from "./icon-map";

describe("ICON_MAP", () => {
  it("isIconName narrows strings without walking the prototype", () => {
    expect(isIconName("Plus")).toBe(true);
    expect(isIconName("toString")).toBe(false);
    expect(isIconName("")).toBe(false);
    expect(isIconName(42)).toBe(false);
  });
});
