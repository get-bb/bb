// @effect-diagnostics nodeBuiltinImport:off - reads the web app's source on disk.
// A focus ring drawn with an outline needs a style: Tailwind's `outline-none` (and
// `outline-hidden`) leaves `--tw-outline-style: none`, which a width such as
// `focus-visible:outline-2` reads, so the ring draws nothing unless the same classes say
// `outline-solid` (or another style) too. Read from the source, a class string at a time (a
// line); the controls themselves are tested in components/OutlineRings.browser.test.tsx.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const SRC = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const NO_OUTLINE = /(?<![\w:-])outline-(none|hidden)(?![\w-])/u;
const A_WIDTH =
  /[\w\]-]:outline(-\d+|-\[[^\]]+\]|-\(length:[^)]+\))?(?![\w-])/u;
const A_STYLE = /outline-(solid|dashed|dotted|double)(?![\w-])/u;

function sourceFiles(dir: string): string[] {
  return NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

describe("Outline focus rings", () => {
  it("give a style wherever outline-none is followed by an outline's width", () => {
    const found = sourceFiles(SRC).flatMap((path) =>
      NodeFS.readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          NO_OUTLINE.test(line) && A_WIDTH.test(line) && !A_STYLE.test(line)
            ? [`${NodePath.relative(SRC, path)}:${index + 1}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
