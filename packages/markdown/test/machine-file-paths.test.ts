import { describe, expect, it } from "vitest";
import { findBareFilePaths } from "../src/file-paths.js";
import {
  classifyMarkdownLink,
  findReferences,
  parseLocalFileHref,
  referenceForInlineCode,
  referenceForLink,
  splitMachinePrefix,
  type MarkdownParseOptions,
  type MarkdownReference,
} from "../src/index.js";

const REPORT = "/Users/me/x/REPORT.md";

function fileReferences(
  text: string,
  options: MarkdownParseOptions = {},
): Array<{ reference: MarkdownReference; source: string; syntax: string }> {
  return findReferences(text, options).flatMap((label) =>
    label.reference.kind === "file"
      ? [
          {
            reference: label.reference,
            source: text.slice(label.start, label.end),
            syntax: label.syntax,
          },
        ]
      : [],
  );
}

function written(text: string): Array<[string, string | null]> {
  return findBareFilePaths(text).map((match) => [
    match.written,
    match.file.machine,
  ]);
}

describe("splitMachinePrefix", () => {
  it.each([
    ["M4:/a.md", "M4", "/a.md"],
    ["m4:~/a.md", "m4", "~/a.md"],
    ["host_zrbu2ux2cw:/a.md", "host_zrbu2ux2cw", "/a.md"],
    ["Intel.local:/a.md", "Intel.local", "/a.md"],
    ["build-box-2:/a.md", "build-box-2", "/a.md"],
    ["4090:/a.md", "4090", "/a.md"],
  ])("reads %s as machine %s", (text, machine, rest) => {
    expect(splitMachinePrefix(text)).toEqual({ machine, rest });
  });

  it.each([
    ["C:/Users/me/a.md", "a one-letter name is a drive letter"],
    ["c:/Users/me/a.md", "lower-case drive letters too"],
    ["C:\\Users\\me\\a.md", "Windows backslash paths"],
    ["https://example.com/a.md", "URLs with a scheme"],
    ["https:/example.com/a.md", "URL schemes even with one slash"],
    ["file:///tmp/a.md", "file URLs"],
    ["file:/tmp/a.md", "single-slash file URLs"],
    ["vscode://file/tmp/a.md", "editor URLs"],
    ["vscode:/tmp/a.md", "editor schemes with one slash"],
    ["localhost:3000/a.md", "host:port"],
    ["11:21:49", "times"],
    ["M4://tmp/a.md", "a double slash"],
    ["M4:tmp/a.md", "a relative path"],
    ["M4:~user/a.md", "another user's home"],
    ["my box:/a.md", "names with spaces"],
    [".hidden:/a.md", "names that start with punctuation"],
    [":/a.md", "an empty name"],
  ])("rejects %s (%s)", (text) => {
    expect(splitMachinePrefix(text)).toBeNull();
  });
});

describe("machine-prefixed link targets", () => {
  it("labels the machine as written with the path and line range", () => {
    expect(
      fileReferences(
        `[report](M4:${REPORT}) and [code](Intel:/repo/a.ts#L3-L5) and [plain](${REPORT})`,
      ),
    ).toEqual([
      {
        reference: {
          kind: "file",
          path: REPORT,
          lineRange: null,
          machine: "M4",
        },
        source: `[report](M4:${REPORT})`,
        syntax: "link",
      },
      {
        reference: {
          kind: "file",
          path: "/repo/a.ts",
          lineRange: { startLineNumber: 3, endLineNumber: 5 },
          machine: "Intel",
        },
        source: "[code](Intel:/repo/a.ts#L3-L5)",
        syntax: "link",
      },
      {
        reference: {
          kind: "file",
          path: REPORT,
          lineRange: null,
          machine: null,
        },
        source: `[plain](${REPORT})`,
        syntax: "link",
      },
    ]);
  });

  it("keeps drive paths, URLs and file URLs unprefixed", () => {
    expect(referenceForLink("C:/repo/a.ts")).toEqual({
      kind: "file",
      path: "C:/repo/a.ts",
      lineRange: null,
      machine: null,
    });
    expect(referenceForLink("file:///tmp/a.md")).toEqual({
      kind: "file",
      path: "/tmp/a.md",
      lineRange: null,
      machine: null,
    });
    expect(referenceForLink("https://example.com/a.md")).toEqual({
      kind: "url",
      url: "https://example.com/a.md",
    });
    expect(classifyMarkdownLink("localhost:3000/a.md").file).toBeNull();
    expect(classifyMarkdownLink("11:21:49").file?.machine).toBeNull();
  });

  it("never reads a machine path as an application URL", () => {
    expect(classifyMarkdownLink(`M4:${REPORT}`)).toEqual({
      applicationUrl: false,
      file: { path: REPORT, lineRange: null, machine: "M4" },
    });
    expect(classifyMarkdownLink("slack://open").applicationUrl).toBe(true);
  });

  it("reads ~/ link targets as home files, with or without a machine", () => {
    expect(referenceForLink("~/notes/todo.md:3")).toEqual({
      kind: "file",
      path: "~/notes/todo.md",
      lineRange: { startLineNumber: 3, endLineNumber: 3 },
      machine: null,
    });
    expect(classifyMarkdownLink("M4:~/notes/todo.md")).toEqual({
      applicationUrl: false,
      file: { path: "~/notes/todo.md", lineRange: null, machine: "M4" },
    });
    expect(
      fileReferences("[todo](~/notes/todo.md) [m](M5:~/a.md)").map(
        ({ reference, syntax }) => [syntax, reference],
      ),
    ).toEqual([
      [
        "link",
        {
          kind: "file",
          path: "~/notes/todo.md",
          lineRange: null,
          machine: null,
        },
      ],
      [
        "link",
        { kind: "file", path: "~/a.md", lineRange: null, machine: "M5" },
      ],
    ]);
  });

  it("does not read other ~ link targets as home files", () => {
    expect(classifyMarkdownLink("~/notes/").file).toBeNull();
    expect(classifyMarkdownLink("~user/a.md").file).toBeNull();
  });

  it("only reads paths after the machine in a link", () => {
    for (const href of ["M4:~user/a.md", "M4:/C:/repo/a.ts", "M4:/tmp/"]) {
      expect(classifyMarkdownLink(href).file).toBeNull();
      expect(referenceForLink(href)?.kind).not.toBe("file");
    }
  });
});

describe("parseLocalFileHref with a machine", () => {
  it("keeps the machine on trusted-host links", () => {
    expect(
      parseLocalFileHref({
        absoluteLinks: { kind: "trusted-host" },
        href: "M4:/repo/a.ts:12",
      }),
    ).toEqual({
      path: "/repo/a.ts",
      lineRange: { startLineNumber: 12, endLineNumber: 12 },
      machine: "M4",
      openTargetId: null,
    });
  });

  it("rejects machine links where links stay inside a root", () => {
    expect(
      parseLocalFileHref({
        absoluteLinks: { kind: "contained", rootPath: "/repo" },
        href: "M4:/repo/a.ts",
      }),
    ).toBeNull();
  });
});

describe("machine-prefixed inline code", () => {
  it.each([
    ["M4:/tmp/x.js", { path: "/tmp/x.js", lineRange: null, machine: "M4" }],
    [
      "M4:/repo/a.ts:4:2",
      {
        path: "/repo/a.ts",
        lineRange: { startLineNumber: 4, endLineNumber: 4 },
        machine: "M4",
      },
    ],
    [
      "M4:/Users/me/bb",
      { path: "/Users/me/bb", lineRange: null, machine: "M4" },
    ],
    ["M5:~/.bb/bb.db", { path: "~/.bb/bb.db", lineRange: null, machine: "M5" }],
    ["C:/repo/a.ts", { path: "C:/repo/a.ts", lineRange: null, machine: null }],
  ])("reads %s", (code, file) => {
    expect(referenceForInlineCode(code)).toEqual({ kind: "file", ...file });
  });

  it.each(["localhost:3000/a.md", "11:21:49", "https://x.test/a.md"])(
    "does not read %s as a machine path",
    (code) => {
      const reference = referenceForInlineCode(code);
      expect(reference?.kind === "file" ? reference.machine : null).toBeNull();
    },
  );
});

describe("machine-prefixed bare paths", () => {
  it("finds them at the same boundaries as other bare paths", () => {
    expect(
      written(
        `Report: M4:${REPORT}. Also (Intel:/repo/a.ts:3-7), "M5:~/notes/todo.md" and host_zrbu2ux2cw:/tmp/a.md`,
      ),
    ).toEqual([
      [`M4:${REPORT}`, "M4"],
      ["Intel:/repo/a.ts:3-7", "Intel"],
      ["M5:~/notes/todo.md", "M5"],
      ["host_zrbu2ux2cw:/tmp/a.md", "host_zrbu2ux2cw"],
    ]);
  });

  it("trims trailing punctuation like other bare paths", () => {
    expect(
      written(
        "See M4:/a/b.md, M4:/a/c.md; M4:/a/d.md! (M4:/a/e.md) M4:/a/f.md*",
      ),
    ).toEqual([
      ["M4:/a/b.md", "M4"],
      ["M4:/a/c.md", "M4"],
      ["M4:/a/d.md", "M4"],
      ["M4:/a/e.md", "M4"],
      ["M4:/a/f.md", "M4"],
    ]);
  });

  it("does not start a machine inside a word", () => {
    expect(written("x#M4:/a/b.md éM4:/a/c.md")).toEqual([]);
  });

  it.each([
    ["Windows drive paths", "open C:/Users/me/a.md or C:\\Users\\me\\a.md"],
    ["URLs", "see https://example.com/a.md and vscode://file/tmp/a.md"],
    ["file URLs", "see file:///tmp/a.md"],
    ["host:port", "see localhost:3000/a.md"],
    ["times", "at 11:21:49 /tmp is fine"],
    ["one-letter names", "a:/tmp/a.md"],
  ])("ignores %s", (_case, text) => {
    expect(written(text)).toEqual([]);
  });

  it("labels them in prose with exact offsets and line suffixes", () => {
    const text = `Done.\n\nReport: **M4:${REPORT}:12**, then \`M5:/tmp/x.js\` and [r](Intel:/a/b.md).`;
    expect(fileReferences(text)).toEqual([
      {
        reference: {
          kind: "file",
          path: REPORT,
          lineRange: { startLineNumber: 12, endLineNumber: 12 },
          machine: "M4",
        },
        source: `M4:${REPORT}:12`,
        syntax: "text",
      },
      {
        reference: {
          kind: "file",
          path: "/tmp/x.js",
          lineRange: null,
          machine: "M5",
        },
        source: "`M5:/tmp/x.js`",
        syntax: "code",
      },
      {
        reference: {
          kind: "file",
          path: "/a/b.md",
          lineRange: null,
          machine: "Intel",
        },
        source: "[r](Intel:/a/b.md)",
        syntax: "link",
      },
    ]);
  });

  it("folds a line suffix the directive parser split off", () => {
    expect(
      fileReferences("M4:/tmp/a.ts:12 and M4:/tmp/b.ts:3-7", {
        directives: true,
      }).map(({ reference, source }) => [source, reference]),
    ).toEqual([
      [
        "M4:/tmp/a.ts:12",
        {
          kind: "file",
          path: "/tmp/a.ts",
          lineRange: { startLineNumber: 12, endLineNumber: 12 },
          machine: "M4",
        },
      ],
      [
        "M4:/tmp/b.ts:3-7",
        {
          kind: "file",
          path: "/tmp/b.ts",
          lineRange: { startLineNumber: 3, endLineNumber: 7 },
          machine: "M4",
        },
      ],
    ]);
  });

  it("leaves code blocks alone", () => {
    expect(fileReferences("```\nM4:/tmp/a.md\n```")).toEqual([]);
  });
});
