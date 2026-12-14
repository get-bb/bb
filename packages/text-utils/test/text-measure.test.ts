import { describe, expect, it } from "vitest";
import {
  countWords,
  displayWidth,
  truncateToWidth,
  truncateWithEllipsis,
  truncateToWidthAtWordBoundary,
} from "../src/index.js";

describe("text measure", () => {
  it.each(["🇺🇸", "❤️", "✈️", "1️⃣", "⌚"])(
    "measures %s as a two-column grapheme",
    (emoji) => {
      expect(displayWidth(emoji)).toBe(2);
      expect(truncateToWidth(emoji.repeat(3), 5)).toBe(emoji.repeat(2));
    },
  );

  it("keeps text-presentation symbols narrow", () => {
    expect(displayWidth("❤✈1©")).toBe(4);
  });

  it("reserves space for an ellipsis only after exceeding the width", () => {
    expect(truncateWithEllipsis("abcd字", 6)).toBe("abcd字");
    expect(truncateWithEllipsis("abcd字x", 6)).toBe("abc...");
    expect(truncateWithEllipsis("ab👨‍👩‍👧cd", 5, "…")).toBe("ab👨‍👩‍👧…");
    expect(truncateWithEllipsis("字abcd", 4)).toBe("...");
  });

  it("can stop counting at a word threshold without counting punctuation", () => {
    expect(countWords("one, two, three", { limit: 2 })).toBe(2);
    expect(countWords("one!", { limit: 2 })).toBe(1);
    expect(countWords("one!", { limit: 0 })).toBe(0);
  });

  it("counts words in scripts that do not separate them with spaces", () => {
    expect(countWords("fix the flaky login bug")).toBe(5);
    expect(
      countWords("请帮我修复侧边栏线程行在分叉之后显示错误环境标记的问题"),
    ).toBeGreaterThanOrEqual(5);
    expect(
      countWords("サイドバーのスレッド行が誤った環境バッジを表示する"),
    ).toBeGreaterThanOrEqual(5);
  });

  it("charges wide characters two columns and narrow characters one", () => {
    expect(displayWidth("abc")).toBe(3);
    expect(displayWidth("修复")).toBe(4);
    expect(displayWidth("포크")).toBe(4);
    expect(displayWidth("修复 bug")).toBe(8);
  });

  it("treats an astral ideograph as a single wide character", () => {
    expect("𠮷".length).toBe(2);
    expect(displayWidth("𠮷")).toBe(2);
  });

  it("treats a joined emoji sequence as one cluster", () => {
    expect(displayWidth("👨‍👩‍👧")).toBe(2);
    expect(truncateToWidth("👨‍👩‍👧x", 2)).toBe("👨‍👩‍👧");
  });

  it("never emits a lone surrogate when truncating", () => {
    expect(truncateToWidth("𠮷𠮷𠮷", 3)).toBe("𠮷");
    expect(truncateToWidth("𠮷𠮷𠮷", 3)).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u,
    );
  });

  it("breaks at the last word boundary that fits the budget", () => {
    expect(truncateToWidthAtWordBoundary("alpha beta gamma delta", 14)).toBe(
      "alpha beta",
    );
    expect(truncateToWidthAtWordBoundary("alpha beta", 40)).toBe("alpha beta");
  });

  it("keeps a cluster that starts at the ASCII cutoff intact", () => {
    expect(truncateToWidth("ab\u0301c", 2)).toBe("ab\u0301");
    expect(truncateToWidth("a1️⃣c", 2)).toBe("a");
    expect(displayWidth("ab\r\ncd")).toBe(5);
    expect(truncateToWidth("abcd", -1)).toBe("");
  });

  it("measures the prefix without treating a partial word as complete", () => {
    expect(truncateToWidthAtWordBoundary("修复 flaky tests", 8)).toBe("修复");
    expect(truncateToWidthAtWordBoundary("ok 👍🏽 done", 8)).toBe("ok");
    expect(truncateToWidthAtWordBoundary("abc def", 5)).toBe("abc");
  });

  it("hard-cuts when the first word alone exceeds the budget", () => {
    expect(truncateToWidthAtWordBoundary("abcdefghij", 4)).toBe("abcd");
  });
});
