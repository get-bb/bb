import { describe, expect, it } from "vite-plus/test";

import { mayHaveRawHtml } from "./rawHtmlMarkdown";

describe("mayHaveRawHtml", () => {
  it.each([
    ["plain text", false],
    ["reads `threads/<id>.sqlite` lazily", false],
    ["```ts\nconst a: Array<string> = [];\n```\nafter", false],
    ["```ts\nan unclosed fence <b>\nto the end", false],
    ["~~~\n<div>\n~~~\n", false],
    ["see <https://example.com>", false],
    ["x < y and y>z", false],
  ])("finds no HTML outside code in %j", (markdown, expected) => {
    expect(mayHaveRawHtml(markdown)).toBe(expected);
  });

  it.each([
    "Press <kbd>Enter</kbd>",
    "<details>\n<summary>More</summary>\n</details>",
    "a <br/> b",
    "<!-- a comment -->",
    "</p>",
    "Array<string> in prose is a tag",
    "\\`<b>\\` escaped backticks open no code span",
    "```\ncode\n```\n<div>after the fence</div>",
    "`a` <b>bold</b> `c`",
  ])("finds what may be HTML in %j", (markdown) => {
    expect(mayHaveRawHtml(markdown)).toBe(true);
  });
});
