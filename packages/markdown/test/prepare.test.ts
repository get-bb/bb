import { describe, expect, it } from "vitest";
import {
  normalizeLocalFileMarkdownLinks,
  normalizeMathFences,
  normalizePromptBlockquoteBoundaries,
  prepareMarkdown,
  splitMarkdownFrontmatter,
  substitutePromptMentions,
} from "../src/index.js";
import { mapOffsetThroughEdits } from "../src/source-offsets.js";

describe("prepareMarkdown", () => {
  it("produces the same body as running chat's preparation steps in order", () => {
    const content = [
      "---",
      "a: b",
      "---",
      "> quote [x](/tmp/a b.md)",
      "after quote @thread:thr_dcwivn5n8w",
      "$$ x",
      "y $$",
    ].join("\n");
    const mention = {
      start: content.indexOf("@thread:"),
      end: content.indexOf("@thread:") + "@thread:thr_dcwivn5n8w".length,
      resource: {
        kind: "thread" as const,
        threadId: "thr_dcwivn5n8w",
        label: "T",
      },
    };

    const prepared = prepareMarkdown(content, {
      localFileLinks: true,
      promptMentions: [mention],
    });

    const substituted = substitutePromptMentions(content, [mention]);
    const split = splitMarkdownFrontmatter(
      normalizePromptBlockquoteBoundaries(
        normalizeLocalFileMarkdownLinks(substituted.content),
      ),
    );
    expect(prepared.body).toBe(normalizeMathFences(split.body));
    expect(prepared.frontmatter).toBe(split.frontmatter);
    expect(prepared.promptMentions).toEqual(substituted.mentions);
  });

  it("maps every unchanged character back to its original offset", () => {
    const content = "---\nk: v\n---\nA [x](/tmp/a b.md) B\n> q\nC";
    const prepared = prepareMarkdown(content, {
      localFileLinks: true,
      promptMentions: [],
    });

    const lastC = prepared.body.lastIndexOf("C");
    const b = prepared.body.indexOf(" B");
    expect(prepared.toSourceOffset(lastC, "start")).toBe(
      content.lastIndexOf("C"),
    );
    expect(prepared.toSourceOffset(b, "start")).toBe(content.indexOf(" B"));
  });
});

describe("mapOffsetThroughEdits", () => {
  const edits = [
    { start: 2, end: 4, replacement: "XYZ" },
    { start: 6, end: 6, replacement: "!" },
  ];

  it.each([
    [0, "start", 0],
    [2, "start", 2],
    [3, "start", 2],
    [3, "end", 4],
    [5, "end", 4],
    [5, "start", 4],
    [6, "start", 5],
    [7, "start", 6],
    [7, "end", 6],
    [8, "start", 6],
    [9, "end", 7],
  ] as const)("maps output offset %i (%s) to %i", (offset, bias, expected) => {
    expect(mapOffsetThroughEdits(edits, offset, bias)).toBe(expected);
  });
});
