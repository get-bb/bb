import { describe, expect, it } from "vitest";
import type { PromptTextMention } from "@bb/domain";
import {
  classifyMarkdownLink,
  findReferences,
  markdownParagraphs,
  parseMarkdown,
  referenceLabelsInTree,
  referenceForInlineCode,
  referenceForLink,
  referencesInText,
  type MarkdownParseOptions,
  type MarkdownReferenceLabel,
} from "../src/index.js";

const THREAD_ID = "thr_dcwivn5n8w";
const OTHER_THREAD_ID = "thr_86mb5jjzi9";
const PROJECT_ID = "proj_khiw2za95v";
const SECTION_ID = "sec_k2m3n4p5q6";
const FOLDER_ID = "fld_r7s8t9u2v3";

const AGENT_OPTIONS: MarkdownParseOptions = {
  breaks: false,
  directives: true,
  headingIds: false,
  localFileLinks: true,
  promptMentions: null,
  threadMentions: true,
};

function sourcesOf(text: string, labels: readonly MarkdownReferenceLabel[]) {
  return labels.map((label) => text.slice(label.start, label.end));
}

describe("findReferences", () => {
  it("reads like an agent reply in chat when options are omitted", () => {
    const text = [
      "---",
      "title: x",
      "---",
      `See [the file](/a b/c.ts), \`src/a.ts:3\` and :thr[x] @thread:${THREAD_ID}#msg=1.`,
      "",
      "::page{id=1}",
      "",
      "# Heading",
    ].join("\n");

    expect(findReferences(text)).toEqual(findReferences(text, AGENT_OPTIONS));
    expect(findReferences(text, {})).toEqual(
      findReferences(text, AGENT_OPTIONS),
    );
    expect(markdownParagraphs(text)).toEqual(
      markdownParagraphs(text, AGENT_OPTIONS),
    );
    expect(sourcesOf(text, findReferences(text))).toEqual([
      "[the file](/a b/c.ts)",
      "`src/a.ts:3`",
      `@thread:${THREAD_ID}#msg=1`,
    ]);
    expect(
      findReferences(text, { localFileLinks: false, threadMentions: false }),
    ).toHaveLength(0);
  });

  it("labels links, autolinks, images, code files and mentions with source offsets", () => {
    const text = [
      `See [the docs](https://example.com/docs) and https://bb.test/x.`,
      `![diagram](./diagram.png) <https://example.org>`,
      `Open \`src/app.ts:12\` with @thread:${THREAD_ID}#msg=3 and @${PROJECT_ID}.`,
    ].join("\n\n");

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(
      labels.map(({ syntax, label, reference }) => ({
        syntax,
        label,
        reference,
      })),
    ).toEqual([
      {
        syntax: "link",
        label: "the docs",
        reference: { kind: "url", url: "https://example.com/docs" },
      },
      {
        syntax: "url",
        label: "https://bb.test/x",
        reference: { kind: "url", url: "https://bb.test/x" },
      },
      {
        syntax: "image",
        label: "diagram",
        reference: { kind: "file", path: "./diagram.png", lineRange: null },
      },
      {
        syntax: "url",
        label: "https://example.org",
        reference: { kind: "url", url: "https://example.org" },
      },
      {
        syntax: "code",
        label: "src/app.ts:12",
        reference: {
          kind: "file",
          path: "src/app.ts",
          lineRange: { startLineNumber: 12, endLineNumber: 12 },
        },
      },
      {
        syntax: "text",
        label: `@thread:${THREAD_ID}#msg=3`,
        reference: { kind: "thread", threadId: THREAD_ID, messageSeq: 3 },
      },
      {
        syntax: "text",
        label: `@${PROJECT_ID}`,
        reference: { kind: "project", projectId: PROJECT_ID },
      },
    ]);
    expect(sourcesOf(text, labels)).toEqual([
      "[the docs](https://example.com/docs)",
      "https://bb.test/x",
      "![diagram](./diagram.png)",
      "<https://example.org>",
      "`src/app.ts:12`",
      `@thread:${THREAD_ID}#msg=3`,
      `@${PROJECT_ID}`,
    ]);
  });

  it("keeps offsets in the original text when local file links are repaired", () => {
    const text = `Before [notes](/tmp/my notes.md) after [w](C:\\repo\\a b.ts) then ${THREAD_ID}.`;

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(sourcesOf(text, labels)).toEqual([
      "[notes](/tmp/my notes.md)",
      "[w](C:\\repo\\a b.ts)",
      THREAD_ID,
    ]);
    expect(labels.map((label) => label.reference)).toEqual([
      { kind: "file", path: "/tmp/my notes.md", lineRange: null },
      { kind: "file", path: "C:/repo/a b.ts", lineRange: null },
      { kind: "thread", threadId: THREAD_ID, messageSeq: null },
    ]);
  });

  it("keeps offsets in the original text across frontmatter and math fence rewrites", () => {
    const text = [
      "---",
      "title: Notes",
      "---",
      "$$ x^2",
      "y $$",
      `Then ${THREAD_ID}`,
    ].join("\n");

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(sourcesOf(text, labels)).toEqual([THREAD_ID]);
  });

  it("labels prompt mentions over the serialized text and keeps quote boundaries", () => {
    const text = `> quoted @thread:${OTHER_THREAD_ID}\nplain @src/a.ts`;
    const threadStart = text.indexOf("@thread:");
    const pathStart = text.indexOf("@src/a.ts");
    const mentions: PromptTextMention[] = [
      {
        start: threadStart,
        end: threadStart + `@thread:${OTHER_THREAD_ID}`.length,
        resource: {
          kind: "thread",
          threadId: OTHER_THREAD_ID,
          label: "Other",
        },
      },
      {
        start: pathStart,
        end: pathStart + "@src/a.ts".length,
        resource: {
          kind: "path",
          source: "workspace",
          entryKind: "file",
          path: "src/a.ts",
          label: "a.ts",
        },
      },
    ];

    const labels = findReferences(text, {
      ...AGENT_OPTIONS,
      breaks: true,
      promptMentions: mentions,
    });

    expect(labels).toEqual([
      {
        reference: {
          kind: "thread",
          threadId: OTHER_THREAD_ID,
          messageSeq: null,
        },
        syntax: "text",
        label: `@thread:${OTHER_THREAD_ID}`,
        start: threadStart,
        end: threadStart + `@thread:${OTHER_THREAD_ID}`.length,
        inQuote: true,
      },
      {
        reference: { kind: "file", path: "src/a.ts", lineRange: null },
        syntax: "text",
        label: "@src/a.ts",
        start: pathStart,
        end: pathStart + "@src/a.ts".length,
        inQuote: false,
      },
    ]);
  });

  it("marks references inside quotes, including lazy continuation lines", () => {
    const text =
      "> quoted https://a.test\nlazy https://b.test\n\nfree https://c.test";

    expect(
      findReferences(text, AGENT_OPTIONS).map(({ label, inQuote }) => ({
        label,
        inQuote,
      })),
    ).toEqual([
      { label: "https://a.test", inQuote: true },
      { label: "https://b.test", inQuote: true },
      { label: "https://c.test", inQuote: false },
    ]);
  });

  it("lifts raw thread ids out of link labels the way chat renders them", () => {
    const text = `[continue in ${THREAD_ID} now](https://example.com/x)`;

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(labels.map((label) => label.reference.kind)).toEqual([
      "url",
      "thread",
    ]);
    expect(sourcesOf(text, labels)).toEqual([text, THREAD_ID]);
  });

  it("skips code blocks, raw html and project mentions inside link labels", () => {
    const text = [
      "```",
      "https://in-code.test",
      THREAD_ID,
      "```",
      "",
      `<a href="https://html.test">x</a>`,
      "",
      `[@${PROJECT_ID}](https://example.com)`,
    ].join("\n");

    expect(
      findReferences(text, AGENT_OPTIONS).map((label) => label.reference),
    ).toEqual([{ kind: "url", url: "https://example.com" }]);
  });

  it("resolves reference-style links through their definitions", () => {
    const text =
      "Read [the guide][guide].\n\n[guide]: https://example.com/guide";

    expect(findReferences(text, AGENT_OPTIONS)).toEqual([
      {
        reference: { kind: "url", url: "https://example.com/guide" },
        syntax: "link",
        label: "the guide",
        start: 5,
        end: 23,
        inQuote: false,
      },
    ]);
  });

  it("labels email autolinks that the GFM transform creates without positions", () => {
    const text = "Mail me at someone@example.com today.";

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(labels.map((label) => label.reference)).toEqual([
      { kind: "url", url: "mailto:someone@example.com" },
    ]);
    expect(sourcesOf(text, labels)).toEqual(["someone@example.com"]);
  });

  it("only labels what the enabled settings make clickable", () => {
    const text = `\`src/app.ts\` and ${THREAD_ID}`;

    expect(
      findReferences(text, {
        ...AGENT_OPTIONS,
        localFileLinks: false,
        threadMentions: false,
      }),
    ).toEqual([]);
  });

  it("labels section mentions only when section mentions are on", () => {
    const text = [
      `Move to @section:${SECTION_ID} and @folder:${FOLDER_ID}.`,
      "",
      `\`@section:${SECTION_ID}\` x@section:${SECTION_ID} @section:sec_short`,
      "",
      "```",
      `@section:${SECTION_ID}`,
      "```",
      "",
      `[@section:${SECTION_ID}](https://example.com) a@section:${SECTION_ID}.com`,
      "",
      `@section:${SECTION_ID}/x and @section:${SECTION_ID}`,
    ].join("\n");

    for (const directives of [true, false]) {
      expect(
        findReferences(text, { ...AGENT_OPTIONS, directives }).filter(
          (label) => label.reference.kind === "section",
        ),
      ).toEqual([]);
    }
    for (const directives of [true, false]) {
      const labels = findReferences(text, {
        ...AGENT_OPTIONS,
        directives,
        sectionMentions: true,
      }).filter((label) => label.reference.kind === "section");
      expect(
        labels.map(({ label, reference, syntax }) => ({
          label,
          reference,
          syntax,
        })),
      ).toEqual([
        {
          label: `@section:${SECTION_ID}`,
          reference: { kind: "section", sectionId: SECTION_ID },
          syntax: "text",
        },
        {
          label: `@folder:${FOLDER_ID}`,
          reference: { kind: "section", sectionId: FOLDER_ID },
          syntax: "text",
        },
        {
          label: `@section:${SECTION_ID}`,
          reference: { kind: "section", sectionId: SECTION_ID },
          syntax: "code",
        },
        {
          label: `@section:${SECTION_ID}`,
          reference: { kind: "section", sectionId: SECTION_ID },
          syntax: "text",
        },
      ]);
      expect(sourcesOf(text, labels)).toEqual([
        `@section:${SECTION_ID}`,
        `@folder:${FOLDER_ID}`,
        `\`@section:${SECTION_ID}\``,
        `@section:${SECTION_ID}`,
      ]);
      expect(labels.at(-1)?.start).toBe(text.lastIndexOf("@section:"));
    }
  });

  it("maps offsets through escaped mention text", () => {
    const text = `Ping thr\\_dcwivn5n8w now`;

    const labels = findReferences(text, AGENT_OPTIONS);

    expect(sourcesOf(text, labels)).toEqual(["thr\\_dcwivn5n8w"]);
  });
});

describe("referencesInText", () => {
  it("finds thread, project and section tokens with chat's boundary rules", () => {
    const text = `a @thread:${THREAD_ID}, @thr_86mb5jjzi9#msg=2 ${OTHER_THREAD_ID}. @project:${PROJECT_ID} /x/${THREAD_ID} foo${THREAD_ID} @proj_personal @section:${SECTION_ID} @section:sec_bad x@section:${SECTION_ID}`;

    expect(
      referencesInText(text).map(({ label, reference }) => ({
        label,
        reference,
      })),
    ).toEqual([
      {
        label: `@thread:${THREAD_ID}`,
        reference: { kind: "thread", threadId: THREAD_ID, messageSeq: null },
      },
      {
        label: "@thr_86mb5jjzi9#msg=2",
        reference: { kind: "thread", threadId: OTHER_THREAD_ID, messageSeq: 2 },
      },
      {
        label: OTHER_THREAD_ID,
        reference: {
          kind: "thread",
          threadId: OTHER_THREAD_ID,
          messageSeq: null,
        },
      },
      {
        label: `@project:${PROJECT_ID}`,
        reference: { kind: "project", projectId: PROJECT_ID },
      },
      {
        label: "@proj_personal",
        reference: { kind: "project", projectId: "proj_personal" },
      },
      {
        label: `@section:${SECTION_ID}`,
        reference: { kind: "section", sectionId: SECTION_ID },
      },
    ]);
    for (const label of referencesInText(text)) {
      expect(text.slice(label.start, label.end)).toBe(label.label);
    }
  });
});

describe("referenceForInlineCode", () => {
  it.each([
    ["src/app.ts", { kind: "file", path: "src/app.ts", lineRange: null }],
    ["./bin", { kind: "file", path: "./bin", lineRange: null }],
    [
      "desktop-browser.ts:171",
      {
        kind: "file",
        path: "desktop-browser.ts",
        lineRange: { startLineNumber: 171, endLineNumber: 171 },
      },
    ],
    [
      "C:\\repo\\a.ts",
      { kind: "file", path: "C:\\repo\\a.ts", lineRange: null },
    ],
    [THREAD_ID, { kind: "thread", threadId: THREAD_ID, messageSeq: null }],
    [`@${PROJECT_ID}`, { kind: "project", projectId: PROJECT_ID }],
  ])("recognizes %s", (code, reference) => {
    expect(referenceForInlineCode(code)).toEqual(reference);
  });

  it.each([
    "npm test",
    "README",
    "@thread:custom-id",
    "https://example.com",
    "",
  ])("ignores %s", (code) => {
    expect(referenceForInlineCode(code)).toBeNull();
  });
});

describe("classifyMarkdownLink", () => {
  it.each([
    ["https://example.com", { applicationUrl: false, file: null }],
    ["zoommtg://zoom.us/join", { applicationUrl: true, file: null }],
    [
      "cursor://file/tmp/a.ts:3",
      {
        applicationUrl: false,
        file: {
          path: "/tmp/a.ts",
          lineRange: { startLineNumber: 3, endLineNumber: 3 },
        },
      },
    ],
    [
      "src/",
      { applicationUrl: false, file: { path: "src/", lineRange: null } },
    ],
    ["~/a.ts", { applicationUrl: false, file: null }],
    ["/a.ts?x=1", { applicationUrl: false, file: null }],
  ])("classifies %s as a file and/or an application URL", (href, expected) => {
    expect(classifyMarkdownLink(href)).toEqual(expected);
  });
});

describe("referenceForLink", () => {
  it.each([
    ["https://example.com", { kind: "url", url: "https://example.com" }],
    ["mailto:a@b.test", { kind: "url", url: "mailto:a@b.test" }],
    [
      "file:///tmp/a.ts#L2-L4",
      {
        kind: "file",
        path: "/tmp/a.ts",
        lineRange: { startLineNumber: 2, endLineNumber: 4 },
      },
    ],
    [
      "vscode://file/tmp/a.ts",
      { kind: "file", path: "/tmp/a.ts", lineRange: null },
    ],
    ["docs/guide.md", { kind: "file", path: "docs/guide.md", lineRange: null }],
    ["./src/", { kind: "file", path: "./src/", lineRange: null }],
    [
      "cursor://file/tmp/a.ts",
      { kind: "file", path: "/tmp/a.ts", lineRange: null },
    ],
    ["%20a.ts", { kind: "url", url: "%20a.ts" }],
    ["?tab=1", { kind: "url", url: "?tab=1" }],
    ["zoommtg://zoom.us/join", { kind: "url", url: "zoommtg://zoom.us/join" }],
  ])("classifies %s", (href, reference) => {
    expect(referenceForLink(href)).toEqual(reference);
  });

  it.each(["", "#section", "javascript:alert(1)", "data:text/html,x"])(
    "returns null for %s",
    (href) => {
      expect(referenceForLink(href)).toBeNull();
    },
  );
});

describe("markdownParagraphs", () => {
  it("returns each paragraph's plain text in document order", () => {
    const text = [
      "# Heading",
      "",
      "First **bold** [link](https://x.test) `code`\\_ ![alt](a.png)",
      "next line",
      "",
      "- item one",
      "- item two",
      "",
      "> quoted",
      "",
      "```",
      "not a paragraph",
      "```",
      "",
      "| a | b |",
      "|---|---|",
      "| c | d |",
      "glued to the table",
      "",
      '::page{id="x"}',
      "",
      "Header",
      "===",
    ].join("\n");

    expect(markdownParagraphs(text, AGENT_OPTIONS)).toEqual([
      "First bold link code_ alt\nnext line",
      "item one",
      "item two",
      "quoted",
    ]);
  });

  it("keeps text directives as their source, as chat shows unclaimed ones", () => {
    expect(
      markdownParagraphs(
        "Up on :23048 since 11:21:49, see :badge[new]{tone=x}",
        AGENT_OPTIONS,
      ),
    ).toEqual(["Up on :23048 since 11:21:49, see :badge[new]{tone=x}"]);
  });

  it("reads local file links with spaces as links, like chat", () => {
    expect(
      markdownParagraphs("See [the file](/a b/c.ts) now", AGENT_OPTIONS),
    ).toEqual(["See the file now"]);
  });
});

describe("parseMarkdown", () => {
  it("attaches the same labels findReferences returns to the tree's nodes", () => {
    const text = `See [docs](https://x.test), \`src/a.ts\` and @thread:${THREAD_ID}.`;

    expect(referenceLabelsInTree(parseMarkdown(text, AGENT_OPTIONS))).toEqual(
      findReferences(text, AGENT_OPTIONS),
    );
    expect(findReferences(text, AGENT_OPTIONS)).toHaveLength(3);
  });
});
