import { describe, expect, it } from "vitest";
import { findBareFilePaths, parseBareFilePath } from "../src/file-paths.js";
import {
  findReferences,
  referenceForInlineCode,
  type MarkdownParseOptions,
  type MarkdownReferenceLabel,
} from "../src/index.js";

const REPORT = "/Users/me/.bb/thread-storage/thr_dcwivn5n8w/REPORT.md";

function written(text: string): string[] {
  return findBareFilePaths(text).map((match) => match.written);
}

function fileLabels(
  text: string,
  options: MarkdownParseOptions = {},
): Array<{
  lineRange: unknown;
  path: string;
  source: string;
  syntax: MarkdownReferenceLabel["syntax"];
}> {
  return findReferences(text, options).flatMap((label) =>
    label.reference.kind === "file"
      ? [
          {
            path: label.reference.path,
            lineRange: label.reference.lineRange,
            source: text.slice(label.start, label.end),
            syntax: label.syntax,
          },
        ]
      : [],
  );
}

describe("findBareFilePaths", () => {
  it("finds absolute and home paths that end in a file name", () => {
    expect(
      written(`Report: ${REPORT}\nsee ~/.bb/bb.db and /tmp/a.test.ts`),
    ).toEqual([REPORT, "~/.bb/bb.db", "/tmp/a.test.ts"]);
  });

  it("needs a file name with an extension", () => {
    expect(
      written(
        "dirs /Users/me/Projects/bb, ~/.bb, /Users/me/.zshrc, /tmp/v1.2 and /tmp/build/",
      ),
    ).toEqual([]);
    expect(written("/repo/.env.local and /a/Dockerfile.dev")).toEqual([
      "/repo/.env.local",
      "/a/Dockerfile.dev",
    ]);
  });

  it("starts only at a word boundary", () => {
    expect(
      written(
        "a/b.ts, src/app/x.ts, example.com/api/v1/foo.json, x~/a.md, key=/tmp/a.md, //host/a.md",
      ),
    ).toEqual([]);
    expect(written(`(${REPORT}) [${REPORT}] "${REPORT}" '${REPORT}'`)).toEqual([
      REPORT,
      REPORT,
      REPORT,
      REPORT,
    ]);
  });

  it("trims trailing punctuation and unbalanced closing brackets", () => {
    expect(
      written(
        "/a/b.ts. /a/c.ts, /a/d.ts: /a/e.ts; /a/f.ts! /a/g.ts? (/a/h.ts) “/a/i.ts” /a/j.ts…",
      ),
    ).toEqual([
      "/a/b.ts",
      "/a/c.ts",
      "/a/d.ts",
      "/a/e.ts",
      "/a/f.ts",
      "/a/g.ts",
      "/a/h.ts",
      "/a/i.ts",
    ]);
    expect(written("(see /tmp/a(1).ts)")).toEqual(["/tmp/a(1).ts"]);
  });

  it("keeps chat's line suffixes", () => {
    const lineRanges = findBareFilePaths(
      "/a/b.ts:12, /a/b.ts:3-7. /a/b.ts:4:2 /a/b.ts#L9 /a/b.ts#L2-L5 /a/b.md#usage",
    ).map((match) => [match.written, match.file]);
    expect(lineRanges).toEqual([
      [
        "/a/b.ts:12",
        {
          path: "/a/b.ts",
          lineRange: { startLineNumber: 12, endLineNumber: 12 },
          machine: null,
        },
      ],
      [
        "/a/b.ts:3-7",
        {
          path: "/a/b.ts",
          lineRange: { startLineNumber: 3, endLineNumber: 7 },
          machine: null,
        },
      ],
      [
        "/a/b.ts:4:2",
        {
          path: "/a/b.ts",
          lineRange: { startLineNumber: 4, endLineNumber: 4 },
          machine: null,
        },
      ],
      [
        "/a/b.ts#L9",
        {
          path: "/a/b.ts",
          lineRange: { startLineNumber: 9, endLineNumber: 9 },
          machine: null,
        },
      ],
      [
        "/a/b.ts#L2-L5",
        {
          path: "/a/b.ts",
          lineRange: { startLineNumber: 2, endLineNumber: 5 },
          machine: null,
        },
      ],
      ["/a/b.md#usage", { path: "/a/b.md", lineRange: null, machine: null }],
    ]);
  });

  it("stops at whitespace and ignores Windows and query paths", () => {
    expect(
      written(
        "/Users/me/My Files/a.md C:\\repo\\a.ts C:/repo/a.ts /C:/repo/a.ts /tmp/a\\b.ts /tmp/a.md?x=1",
      ),
    ).toEqual([]);
  });

  it("matches only inside the given range", () => {
    const text = "x /a/b.ts y /c/d.ts";
    expect(
      findBareFilePaths(text, 2, 10).map((match) => match.written),
    ).toEqual(["/a/b.ts"]);
    expect(findBareFilePaths(text, 2, 7)).toEqual([]);
  });
});

describe("parseBareFilePath", () => {
  it("keeps the home prefix on home paths", () => {
    expect(parseBareFilePath("~/.bb/bb.db:3")).toEqual({
      path: "~/.bb/bb.db",
      lineRange: { startLineNumber: 3, endLineNumber: 3 },
      machine: null,
    });
    expect(parseBareFilePath("~//a.md")).toBeNull();
    expect(parseBareFilePath("~user/a.md")).toBeNull();
  });
});

describe("findReferences with bare file paths", () => {
  it("labels prose paths as text file references with source offsets", () => {
    const text = `Report: ${REPORT}.\n\n- see /tmp/a.ts:12, then ~/notes/todo.md`;
    expect(fileLabels(text)).toEqual([
      { path: REPORT, lineRange: null, source: REPORT, syntax: "text" },
      {
        path: "/tmp/a.ts",
        lineRange: { startLineNumber: 12, endLineNumber: 12 },
        source: "/tmp/a.ts:12",
        syntax: "text",
      },
      {
        path: "~/notes/todo.md",
        lineRange: null,
        source: "~/notes/todo.md",
        syntax: "text",
      },
    ]);
  });

  it("keeps line suffixes that the directive syntax reads as directives", () => {
    const text = "See /tmp/a.ts:12:3, /tmp/b.ts:3-7. and /tmp/c.ts:9";
    expect(
      fileLabels(text).map((label) => [label.source, label.lineRange]),
    ).toEqual([
      ["/tmp/a.ts:12:3", { startLineNumber: 12, endLineNumber: 12 }],
      ["/tmp/b.ts:3-7", { startLineNumber: 3, endLineNumber: 7 }],
      ["/tmp/c.ts:9", { startLineNumber: 9, endLineNumber: 9 }],
    ]);
    expect(fileLabels("See /tmp/a.ts:12", { directives: false })).toEqual([
      {
        path: "/tmp/a.ts",
        lineRange: { startLineNumber: 12, endLineNumber: 12 },
        source: "/tmp/a.ts:12",
        syntax: "text",
      },
    ]);
  });

  it("skips a path glued to another directive", () => {
    expect(
      fileLabels("See /tmp/a.ts:note, /tmp/b.ts:x[y] and :note/tmp/c.ts"),
    ).toEqual([]);
  });

  it("maps offsets through escapes and emphasis", () => {
    const text = "Open **/tmp/my\\_notes.md** now";
    expect(fileLabels(text)).toEqual([
      {
        path: "/tmp/my_notes.md",
        lineRange: null,
        source: "/tmp/my\\_notes.md",
        syntax: "text",
      },
    ]);
  });

  it("leaves code, links, URLs, HTML, math and directives alone", () => {
    const text = [
      "```",
      "/tmp/in-fence.ts",
      "```",
      "",
      "    /tmp/indented.ts",
      "",
      "[/tmp/label.ts](https://example.com) <https://x.test/api/v1/foo.json>",
      "https://example.com/api/v1/foo.json and www.example.com/a/b.json",
      '<a href="/tmp/html.ts">x</a> $x = /tmp/math.ts$',
      "",
      "$$",
      "/tmp/display.ts",
      "$$",
      "",
      ":badge[/tmp/directive.ts]",
    ].join("\n");
    expect(fileLabels(text)).toEqual([]);
  });

  it("does not split a path across markup", () => {
    expect(fileLabels("/tmp/*a*.md and /tmp/`a`.md")).toEqual([]);
  });

  it("keeps inline-code paths as code labels", () => {
    expect(fileLabels(`\`${REPORT}\``)).toEqual([
      {
        path: REPORT,
        lineRange: null,
        source: `\`${REPORT}\``,
        syntax: "code",
      },
    ]);
  });

  it("labels paths in headings, tables and quotes", () => {
    const text = [
      "# Notes in /tmp/a.md",
      "",
      "| file |",
      "| --- |",
      "| /tmp/b.md |",
      "",
      "> /tmp/c.md",
    ].join("\n");
    const labels = findReferences(text).filter(
      (label) => label.reference.kind === "file",
    );
    expect(
      labels.map((label) => [
        text.slice(label.start, label.end),
        label.inQuote,
      ]),
    ).toEqual([
      ["/tmp/a.md", false],
      ["/tmp/b.md", false],
      ["/tmp/c.md", true],
    ]);
  });

  it("keeps raw thread ids inside a path as part of the path", () => {
    expect(
      findReferences(`See ${REPORT}`).map((label) => label.reference.kind),
    ).toEqual(["file"]);
  });

  it("is off when local file links are off", () => {
    expect(findReferences(`See ${REPORT}`, { localFileLinks: false })).toEqual(
      [],
    );
  });
});

describe("referenceForInlineCode with home paths", () => {
  it("reads ~/ paths like absolute ones", () => {
    expect(referenceForInlineCode("~/.bb/bb.db:4")).toEqual({
      kind: "file",
      path: "~/.bb/bb.db",
      lineRange: { startLineNumber: 4, endLineNumber: 4 },
      machine: null,
    });
    expect(referenceForInlineCode("~/.claude")).toEqual({
      kind: "file",
      path: "~/.claude",
      lineRange: null,
      machine: null,
    });
    expect(referenceForInlineCode("~user/a.md")).toBeNull();
  });
});
