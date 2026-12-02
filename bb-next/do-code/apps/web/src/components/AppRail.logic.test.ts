import { describe, expect, it } from "vite-plus/test";

import { railBadgeLabel } from "./AppRail.logic";

describe("a count on an entry", () => {
  it("is drawn above zero only, and as 99+ past 99", () => {
    expect(railBadgeLabel(undefined)).toBeNull();
    expect(railBadgeLabel(0)).toBeNull();
    expect(railBadgeLabel(1)).toBe("1");
    expect(railBadgeLabel(99)).toBe("99");
    expect(railBadgeLabel(100)).toBe("99+");
  });
});
