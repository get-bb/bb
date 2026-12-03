import { describe, expect, it } from "vite-plus/test";

import { leadingIndentColumns, withLineIndents } from "./codeLineIndent";

describe("leadingIndentColumns", () => {
  it("counts the white space a line starts with", () => {
    expect(leadingIndentColumns("    return x")).toBe(4);
    expect(leadingIndentColumns("\tfoo")).toBe(2);
    expect(leadingIndentColumns("foo  bar")).toBe(0);
    expect(leadingIndentColumns("")).toBe(0);
  });
});

describe("withLineIndents", () => {
  it("sets the indent on a line that starts with white space", () => {
    expect(
      withLineIndents(
        '<span class="line"><span style="color:#111">  const</span><span> x</span></span>',
      ),
    ).toBe(
      '<span class="line" style="--line-indent:2"><span style="color:#111">  const</span><span> x</span></span>',
    );
  });

  it("leaves a line at column 0, and an empty one, as they are", () => {
    const html =
      '<span class="line"><span style="color:#111">const</span></span>\n<span class="line"></span>';
    expect(withLineIndents(html)).toBe(html);
  });
});
