import { type ComposerContextId } from "./types/index.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectComposerContextReferences,
  formatComposerContextHref,
  formatComposerContextReference,
  parseComposerContextHref,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  toComposerContextId,
  toKindScopedComposerContextId,
} from "./composerContextReferences.ts";

const ctx = (value: string) => value as ComposerContextId;

describe("href codec", () => {
  it("round-trips kind and id", () => {
    const href = formatComposerContextHref("review-comment", ctx("ctx_1"));
    expect(href).toBe("do-code-context://v1/review-comment/ctx_1");
    expect(parseComposerContextHref(href)).toEqual({
      kind: "review-comment",
      contextId: "ctx_1",
    });
  });

  it("rejects anything that is not exactly scheme, version, kind and id", () => {
    for (const bad of [
      "do-code-context://v2/image/ctx_1",
      "do-code-context://v1/image",
      "do-code-context://v1/image/ctx_1/extra",
      "do-code-context://v1/image/ctx_1?x=1",
      "do-code-context://v1/image/ctx_1#frag",
      "do-code-context://user@v1/image/ctx_1",
      "do-code-context://v1/Image/ctx_1",
      "do-code-context://v1/image/ctx 1",
      "https://v1/image/ctx_1",
      "do-code-citation://v1/a/b/c",
    ]) {
      expect(parseComposerContextHref(bad), bad).toBeNull();
    }
  });
});

describe("labels and reference links", () => {
  it("normalizes manually entered labels while preserving the original source", () => {
    const text = "[](do-code-context://v1/file/ctx_1)";
    expect(collectComposerContextReferences(text)[0]).toMatchObject({
      label: "file",
      source: text,
    });
    expect(
      collectComposerContextReferences(
        `[${"x".repeat(300)}](do-code-context://v1/file/ctx_1)`,
      )[0]?.label,
    ).toHaveLength(200);
  });
  it("sanitizes labels without touching identity", () => {
    expect(sanitizeComposerContextLabel("a ] b\nc  [d", "file")).toBe(
      "a b c d",
    );
    expect(sanitizeComposerContextLabel("   ", "terminal")).toBe("terminal");
    expect(sanitizeComposerContextLabel("folder\\", "file")).toBe("folder");
    expect(sanitizeComposerContextLabel("x".repeat(500), "file")).toHaveLength(
      200,
    );
  });

  it("formats images with the image form and everything else as a link", () => {
    expect(
      formatComposerContextReference({
        kind: "image",
        contextId: ctx("ctx_1"),
        label: "a.png",
      }),
    ).toBe("![a.png](do-code-context://v1/image/ctx_1)");
    expect(
      formatComposerContextReference({
        kind: "skill",
        contextId: ctx("ctx_2"),
        label: "$x",
      }),
    ).toBe("[$x](do-code-context://v1/skill/ctx_2)");
  });

  it("collects occurrences in document order with offsets, sharing a payload", () => {
    const text =
      "See ![a.png](do-code-context://v1/image/ctx_1) then [T1](do-code-context://v1/terminal/ctx_2) and again [a](do-code-context://v1/image/ctx_1).";
    const occurrences = collectComposerContextReferences(text);
    expect(
      occurrences.map((o) => [o.kind, o.contextId, o.label, o.image]),
    ).toEqual([
      ["image", "ctx_1", "a.png", true],
      ["terminal", "ctx_2", "T1", false],
      ["image", "ctx_1", "a", false],
    ]);
    for (const occurrence of occurrences) {
      expect(text.slice(occurrence.start, occurrence.end)).toBe(
        occurrence.source,
      );
    }
  });

  it("ignores links whose href does not parse", () => {
    expect(
      collectComposerContextReferences(
        "[x](do-code-context://v1/image/ctx_1?y)",
      ),
    ).toEqual([]);
    expect(
      collectComposerContextReferences("[x](https://example.com)"),
    ).toEqual([]);
  });

  it("replaces occurrences in place", () => {
    const text =
      "a [x](do-code-context://v1/skill/ctx_1) b [y](do-code-context://v1/file/ctx_2) c";
    expect(
      replaceComposerContextReferences(text, (o) => `<${o.contextId}>`),
    ).toBe("a <ctx_1> b <ctx_2> c");
  });
});

describe("toComposerContextId", () => {
  it("keeps same-kind raw IDs distinct when one contains the namespace prefix", () => {
    expect(toKindScopedComposerContextId("image", "x")).toBe("image_x");
    expect(toKindScopedComposerContextId("image", "image_x")).toBe(
      "image_image_x",
    );
  });
  it("keeps ids that already fit the grammar and folds the rest deterministically", () => {
    expect(toComposerContextId("file-comment-1700-1")).toBe(
      "file-comment-1700-1",
    );
    const folded = toComposerContextId("pull-request-selection:src/a.ts:4-9");
    expect(folded).toMatch(
      /^pull-request-selection-src-a-ts-4-9-[0-9a-f]{16}$/,
    );
    expect(toComposerContextId("pull-request-selection:src/a.ts:4-9")).toBe(
      folded,
    );
    expect(toComposerContextId("pull-request-selection:src/b.ts:4-9")).not.toBe(
      folded,
    );
    expect(toComposerContextId("::")).toMatch(/^ctx-[0-9a-f]{16}$/);
  });
  it("tells apart producer ids that agree past the slug's truncation point", () => {
    const shared = `pull-request-finding:${"a".repeat(60)}`;
    const first = toComposerContextId(`${shared}:1`);
    const second = toComposerContextId(`${shared}:2`);

    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(128);
  });
});
