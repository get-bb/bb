import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUCH_INPUT_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { BOOK_FOLD_QUERY } from "@/lib/book-fold";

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

function outsideMedia(source: string, prelude: string): string {
  let rest = source;
  for (const block of mediaBlocks(source)) {
    if (block.prelude === prelude) rest = rest.replace(block.body, "");
  }
  return rest;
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

function rulePreludes(source: string): string[] {
  return [...source.matchAll(/(?:^|[;{}])\s*([^;{}@]+)\{/gu)].map((match) =>
    match[1].trim(),
  );
}

describe("two-page layout", () => {
  const foldBody =
    mediaBlocks(appCss).find((block) => block.prelude === BOOK_FOLD_QUERY)
      ?.body ?? "";

  it("meets at the middle of the screen unless the browser reports a hinge", () => {
    expect(outsideMedia(appCss, BOOK_FOLD_QUERY)).toMatch(
      /:root\s*\{\s*--bb-fold-start: 50vw;\s*--bb-fold-end: 50vw;/u,
    );
    expect(foldBody).toMatch(
      /--bb-fold-start: env\(viewport-segment-right 0 0\);\s*--bb-fold-end: env\(viewport-segment-left 1 0\);/u,
    );
    expect(outsideMedia(appCss, BOOK_FOLD_QUERY)).not.toMatch(
      /env\(viewport-segment/u,
    );
  });

  it("places the pages for WebKit too, which reports no hinge", () => {
    expect(foldBody).not.toMatch(/data-fold-spread|data-fold-settling/u);
    expect(appCss).toMatch(/\[data-fold-spread="panel"\]/u);
  });

  it("leaves the stored sidebar width alone", () => {
    expect(mediaPreludesDeclaring(appCss, "--sidebar-width")).toEqual([]);
  });

  it("ends the panel's page at a status strip on the trailing edge", () => {
    expect(appCss).toMatch(
      /\[data-fold-spread="panel"\]\s+\[data-secondary-panel-layout="split"\]\s+>\s+\[data-panel\]:last-of-type\s*\{\s*flex: 0 0\s+calc\(100vw - var\(--bb-fold-end\) - env\(safe-area-inset-right, 0px\)\)\s*!important;/u,
    );
  });

  it("keeps a screen with no panel layout yet on the leading page, at the thread's final width", () => {
    expect(appCss).toMatch(
      /\[data-fold-spread="panel"\]\s+\[data-sidebar="inset"\]:not\(:has\(\[data-secondary-panel-layout\]\)\)\s*\{\s*margin-right: calc\(\s*100vw - var\(--bb-fold-start\) - env\(safe-area-inset-right, 0px\)\s*\);/u,
    );
  });

  it("swaps spreads without sliding the thread across the hinge, and paints the first one in place", () => {
    expect(appCss).toMatch(
      /\[data-fold-spread\]\s+\[data-sidebar="gap"\]\s*\{\s*transition: none;/u,
    );
    expect(appCss).toMatch(
      /\[data-fold-settling\]\s+\*\s*\{\s*transition: none !important;/u,
    );
  });

  it("only moves the panel split it is told is a split", () => {
    const panelRules = rulePreludes(appCss)
      .filter((prelude) => prelude.includes("data-fold-spread"))
      .flatMap((prelude) => [
        ...prelude.matchAll(
          /(?<!:has\()\[data-secondary-panel-layout[^\]]*\]/gu,
        ),
      ])
      .map((match) => match[0]);
    expect(panelRules.length).toBeGreaterThan(0);
    for (const selector of panelRules) {
      expect(selector).toBe('[data-secondary-panel-layout="split"]');
    }
  });
});
