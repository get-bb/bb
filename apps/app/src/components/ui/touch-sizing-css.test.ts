import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUCH_INPUT_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = withoutComments(readFileSync(join(here, "theme.css"), "utf8"));
const appCss = withoutComments(
  readFileSync(join(here, "..", "..", "app.css"), "utf8"),
);

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "");
}

interface MediaBlock {
  prelude: string;
  body: string;
}

function mediaBlocks(source: string): MediaBlock[] {
  const blocks: MediaBlock[] = [];
  for (const match of source.matchAll(/@media([^{]*)\{/gu)) {
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    while (depth > 0 && index < source.length) {
      if (source[index] === "{") depth += 1;
      if (source[index] === "}") depth -= 1;
      index += 1;
    }
    blocks.push({
      prelude: match[1].trim(),
      body: source.slice(start, index - 1),
    });
  }
  return blocks;
}

function mediaPreludesDeclaring(source: string, property: string): string[] {
  return mediaBlocks(source)
    .filter((block) => block.body.includes(`${property}:`))
    .map((block) => block.prelude);
}

describe("touch sizing follows the input, not the width", () => {
  it.each([
    ["--text-base", themeCss],
    ["--bb-detail-row-icon-size", themeCss],
    ["--bb-sidebar-sticky-row-height", themeCss],
    ["--bb-sidebar-control-size", appCss],
  ])("sets %s on every touch screen", (property, source) => {
    expect(mediaPreludesDeclaring(source, property)).toContain(
      TOUCH_INPUT_QUERY,
    );
  });

  it.each([
    ["theme.css", themeCss],
    ["app.css", appCss],
  ])("never ties a coarse pointer to a width in %s", (_name, source) => {
    const tied = mediaBlocks(source)
      .map((block) => block.prelude)
      .filter(
        (prelude) => prelude.includes("pointer") && /width/u.test(prelude),
      );
    expect(tied).toEqual([]);
  });

  it("gives Tailwind and JavaScript the same definition of a touch screen", () => {
    expect(themeCss).toContain(
      `@custom-variant touch (@media ${TOUCH_INPUT_QUERY});`,
    );
  });
});
