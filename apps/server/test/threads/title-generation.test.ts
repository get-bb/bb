import { describe, expect, it } from "vitest";
import type { PromptInput } from "@bb/domain";
import {
  deriveForkTitle,
  deriveTitleFallback,
  sanitizeGeneratedTitle,
} from "../../src/services/threads/title-generation.js";

function textInput(text: string): PromptInput {
  return {
    type: "text",
    text,
    mentions: [],
  };
}

describe("thread title generation", () => {
  it("bounds unspaced generated titles instead of passing them through", () => {
    const title = sanitizeGeneratedTitle(
      "调查侧边栏线程行分叉后显示错误环境标记的问题并提出修复方案以及根本原因",
    );

    expect(title).not.toBeNull();
    expect(title?.length).toBeLessThanOrEqual(24);
    expect(
      "调查侧边栏线程行分叉后显示错误环境标记的问题并提出修复方案以及根本原因".startsWith(
        title ?? "",
      ),
    ).toBe(true);
  });

  it("falls back to a hard cut when the first word exceeds the budget", () => {
    expect(sanitizeGeneratedTitle("A".repeat(120))).toBe("A".repeat(48));
  });

  it("elides long latin fallbacks at eighty characters", () => {
    const input = [textInput("word ".repeat(40).trim())];

    expect(deriveTitleFallback(input)).toBe(
      `${"word ".repeat(40).trim().slice(0, 77)}...`,
    );
  });

  it("elides wide-script fallbacks by display width, not code units", () => {
    const text = "调".repeat(60);
    const fallback = deriveTitleFallback([textInput(text)]);

    expect(fallback).toBe(`${"调".repeat(38)}...`);
  });

  it("never splits a surrogate pair when eliding a fallback", () => {
    const fallback = deriveTitleFallback([textInput("𠮷".repeat(60))]);

    expect(fallback).toBe(`${"𠮷".repeat(38)}...`);
    expect(fallback).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("deriveForkTitle", () => {
  it.each([
    [{ title: "foo", titleFallback: null }, "(1) foo"],
    [{ title: "(1) foo", titleFallback: null }, "(2) foo"],
    [{ title: "(41) foo (1) bar", titleFallback: null }, "(42) foo (1) bar"],
    [{ title: "(1)foo", titleFallback: null }, "(1) (1)foo"],
    [{ title: "(1) ", titleFallback: null }, "(1) (1)"],
    [{ title: "(x) foo", titleFallback: null }, "(1) (x) foo"],
    [{ title: "  ", titleFallback: "from prompt" }, "(1) from prompt"],
    [
      { title: "(99999999999999999999) foo", titleFallback: null },
      "(100000000000000000000) foo",
    ],
  ])("numbers %j as %s", (source, expected) => {
    expect(deriveForkTitle(source)).toBe(expected);
  });
});
