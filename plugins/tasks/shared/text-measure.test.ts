import { expect, it } from "vitest";
import { truncateToWidth } from "./text-measure";

it("clips task-key prefixes without splitting a grapheme at the width limit", () => {
  expect(truncateToWidth("BB-10 · Hello", 10)).toBe("BB-10 · He");
  expect(truncateToWidth("A\u0301b", 1)).toBe("A\u0301");
  expect(truncateToWidth("1️⃣x", 1)).toBe("");
  expect(truncateToWidth("中ab", 3)).toBe("中a");
  expect(truncateToWidth("ab\r\nc", 3)).toBe("ab\r\n");
});
