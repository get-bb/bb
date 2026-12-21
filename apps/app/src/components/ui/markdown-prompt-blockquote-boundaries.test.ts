import { describe, expect, it } from "vitest";
import { normalizePromptBlockquoteBoundaries } from "./markdown-prompt-blockquote-boundaries.js";

describe("normalizePromptBlockquoteBoundaries", () => {
  it("keeps plain paragraphs, fenced quotes and comparisons intact", () => {
    for (const markdown of [
      "one\r\ntwo\n",
      "a > b\nnext",
      "~~~\n> quoted\ntext\n~~~",
    ]) {
      expect(normalizePromptBlockquoteBoundaries(markdown)).toBe(markdown);
    }
  });

  it("still separates an indented quotation from the next paragraph", () => {
    expect(normalizePromptBlockquoteBoundaries("   > quote\nparagraph")).toBe(
      "   > quote\n\nparagraph",
    );
  });
});
