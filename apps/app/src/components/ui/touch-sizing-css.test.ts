import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(join(here, "theme.css"), "utf8");
const appCss = readFileSync(join(here, "..", "..", "app.css"), "utf8");

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function mediaPreludesDeclaring(source: string, property: string): string[] {
  const text = withoutComments(source);
  const preludes: string[] = [];
  const media = /@media([^{]*)\{/gu;
  for (const match of text.matchAll(media)) {
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    while (depth > 0 && index < text.length) {
      if (text[index] === "{") depth += 1;
      if (text[index] === "}") depth -= 1;
      index += 1;
    }
    if (text.slice(start, index).includes(`${property}:`)) {
      preludes.push(match[1].trim());
    }
  }
  return preludes;
}

describe("touch sizing follows the input, not the width", () => {
  it.each([
    ["--text-base", themeCss],
    ["--bb-detail-row-icon-size", themeCss],
    ["--bb-sidebar-sticky-row-height", themeCss],
    ["--bb-sidebar-control-size", appCss],
  ])("sets %s on every touch screen", (property, source) => {
    const preludes = mediaPreludesDeclaring(source, property);
    expect(preludes).toContain("(hover: none) and (pointer: coarse)");
    for (const prelude of preludes) {
      expect(prelude).not.toMatch(/width/u);
    }
  });

  it("defines the touch variant without a width condition", () => {
    expect(withoutComments(themeCss)).toContain(
      "@custom-variant touch (@media (hover: none) and (pointer: coarse));",
    );
  });
});

describe("foldable layout", () => {
  it("ends the sidebar at the trailing viewport segment when folded like a book", () => {
    const preludes = mediaPreludesDeclaring(appCss, "--sidebar-width");
    expect(preludes).toContain("(horizontal-viewport-segments: 2)");
    expect(withoutComments(appCss)).toMatch(
      /--sidebar-width:\s*env\(viewport-segment-left 1 0\)\s*!important/u,
    );
  });
});
