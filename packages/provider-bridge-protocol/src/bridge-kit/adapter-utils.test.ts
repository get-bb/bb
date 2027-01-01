import { describe, expect, it } from "vitest";
import {
  buildEditDiff,
  buildShellEnvOverrides,
  extractResultText,
  normalizeProviderCommandOutput,
} from "./adapter-utils.js";

describe("adapter-utils", () => {
  function countChangedLines(diff: string | undefined): {
    added: number;
    removed: number;
  } {
    let added = 0;
    let removed = 0;
    for (const line of diff?.split("\n") ?? []) {
      if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
      if (line.startsWith("+")) added += 1;
      if (line.startsWith("-")) removed += 1;
    }
    return { added, removed };
  }

  it("drops environment names a shell would refuse", () => {
    expect(
      buildShellEnvOverrides({
        "BAD.KEY": "ignored",
        API_URL: "https://example.com",
      }),
    ).toEqual({ API_URL: "https://example.com" });
  });

  it("extractResultText returns an empty string for nullish content", () => {
    expect(extractResultText(null)).toBe("");
    expect(extractResultText(undefined)).toBe("");
  });

  it("extractResultText preserves primitive content", () => {
    expect(extractResultText("done")).toBe("done");
    expect(extractResultText(42)).toBe("42");
    expect(extractResultText(false)).toBe("false");
  });

  it("extractResultText unwraps content wrappers", () => {
    expect(
      extractResultText({
        content: [{ type: "text", text: "wrapped result" }],
      }),
    ).toBe("wrapped result");
  });

  it("extractResultText summarizes Claude tool reference blocks", () => {
    expect(
      extractResultText([
        { type: "tool_reference", tool_name: "TodoWrite" },
        { type: "tool_reference", tool_name: "WebSearch" },
        { type: "tool_reference", tool_name: "WebFetch" },
      ]),
    ).toBe("Matched tools: TodoWrite, WebSearch, WebFetch");
  });

  it("extractResultText keeps mixed text and non-text blocks readable", () => {
    expect(
      extractResultText([
        { type: "text", text: "partial output" },
        { type: "image", url: "https://example.com/image.png" },
        { type: "file", path: "src/app.ts" },
      ]),
    ).toBe(
      "partial output\n[image: https://example.com/image.png]\n[file: src/app.ts]",
    );
  });

  it("normalizeProviderCommandOutput strips exact placeholder text", () => {
    expect(
      normalizeProviderCommandOutput({
        text: "(no output)\n",
        emptyPlaceholders: ["(no output)"],
      }),
    ).toBeUndefined();
  });

  it("normalizeProviderCommandOutput preserves real whitespace output", () => {
    expect(
      normalizeProviderCommandOutput({
        text: " \n",
        emptyPlaceholders: ["(no output)"],
      }),
    ).toBe(" \n");
  });

  it("buildEditDiff omits synthetic hunk headers when only snippet text is available", () => {
    const diff = buildEditDiff(
      "src/app.ts",
      "const enabled = false;\n",
      "const enabled = true;\n",
    );

    expect(diff).toContain("--- a/src/app.ts");
    expect(diff).toContain("+++ b/src/app.ts");
    expect(diff).toContain("-const enabled = false;");
    expect(diff).toContain("+const enabled = true;");
    expect(diff).not.toContain("@@");
  });

  it("buildEditDiff avoids reporting unchanged whole-file lines as edits", () => {
    const diff = buildEditDiff(
      "src/app.ts",
      ["alpha", "beta", "gamma", "delta"].join("\n") + "\n",
      ["alpha", "beta", "GAMMA", "delta"].join("\n") + "\n",
    );

    expect(diff).toContain("-gamma");
    expect(diff).toContain("+GAMMA");
    expect(diff).not.toContain("-alpha");
    expect(diff).not.toContain("+alpha");
    expect(countChangedLines(diff)).toEqual({ added: 1, removed: 1 });
  });

  it("writes full replacements in order and preserves a single shared line", () => {
    const before = Array.from({ length: 80 }, (_, i) => "old " + i);
    const after = Array.from({ length: 80 }, (_, i) => "new " + i);
    const diff = () => buildEditDiff("a", before.join("\n"), after.join("\n"));
    expect(diff()).toBe(
      [
        "--- a/a",
        "+++ b/a",
        ...before.map((line) => "-" + line),
        ...after.map((line) => "+" + line),
        "",
      ].join("\n"),
    );
    after[40] = "old 20";
    expect(countChangedLines(diff())).toEqual({ added: 79, removed: 79 });
    expect(diff()).toContain("\n old 20\n");
    expect(diff()).not.toMatch(/^[-+]old 20$/mu);
  });

  it("separates distant edits with three real context lines on each side", () => {
    const diff = buildEditDiff(
      "a",
      "omit\na\nb\nc\nremove\nd\ne\nf\nomit\nomit\ng\nh\ni\nred\nj\nk\nl\nomit",
      "omit\na\nb\nc\nd\ne\nf\nomit\nomit\ng\nh\ni\nblue\nj\nk\nl\nomit",
    );
    expect(diff).toBe(
      "diff --git a/a b/a\n--- a/a\n+++ b/a\n" +
        "@@ -2,7 +2,6 @@ bb snippet (relative lines)\n a\n b\n c\n-remove\n d\n e\n f\n" +
        "@@ -11,7 +10,7 @@ bb snippet (relative lines)\n g\n h\n i\n-red\n+blue\n j\n k\n l\n",
    );
    expect(countChangedLines(diff)).toEqual({ added: 1, removed: 2 });
  });

  it("merges touching windows and stops at the snippet edges", () => {
    const diff = buildEditDiff(
      "a",
      "remove\na\nb\n\nc\nd\ne\nred",
      "a\nb\n\nc\nd\ne\nblue",
    );
    expect(diff).toContain(
      "@@ -1,8 +1,7 @@ bb snippet (relative lines)\n-remove\n a\n b\n \n c\n d\n e\n-red\n+blue\n",
    );
  });

  it("does not pull an oversized unchanged line into the event or join across it", () => {
    const huge = "x".repeat(100_000);
    const diff = buildEditDiff("a", `remove\n${huge}\nred`, `${huge}\nblue`);
    expect(diff).toContain(
      "@@ -1,1 +0,0 @@ bb snippet (relative lines)\n-remove\n",
    );
    expect(diff).toContain(
      "@@ -3,1 +2,1 @@ bb snippet (relative lines)\n-red\n+blue\n",
    );
    expect(diff?.length).toBeLessThan(200);
  });

  it("caps total context without dropping later edits", () => {
    const text = (value: string) =>
      Array.from(
        { length: 12 },
        (_, i) => `${value} ${i}\n${"x".repeat(1000)}`,
      ).join("\n");
    const diff = buildEditDiff("a", text("before"), text("after"));
    expect(
      diff?.split("\n").filter((line) => line.startsWith(" ")),
    ).toHaveLength(8);
    expect(diff).toContain("-before 11\n+after 11\n");
    expect(countChangedLines(diff)).toEqual({ added: 12, removed: 12 });
  });

  it("keeps the replacement fallback above the exact comparison budget", () => {
    const old = Array.from({ length: 1000 }, (_, i) => String(i));
    const next = [...old];
    next[0] = "first";
    next[999] = "last";
    const diff = buildEditDiff("a", old.join("\n"), next.join("\n"));
    expect(diff).not.toContain("@@");
    expect(countChangedLines(diff)).toEqual({ added: 1000, removed: 1000 });
  });

  it("buildEditDiff normalizes CRLF-only differences", () => {
    expect(
      buildEditDiff("src/app.ts", "alpha\r\nbeta\r\n", "alpha\nbeta\n"),
    ).toBeUndefined();
  });

  it("buildEditDiff counts content changes in CRLF files without inflating every line", () => {
    const diff = buildEditDiff(
      "src/app.ts",
      "alpha\r\nbeta\r\ngamma\r\n",
      "alpha\nBETA\ngamma\n",
    );

    expect(diff).toContain("-beta");
    expect(diff).toContain("+BETA");
    expect(countChangedLines(diff)).toEqual({ added: 1, removed: 1 });
  });

  it("buildEditDiff renders pure additions against /dev/null", () => {
    const diff = buildEditDiff(
      "src/new-file.ts",
      undefined,
      "export const enabled = true;\n",
    );

    expect(diff).toContain("--- /dev/null");
    expect(diff).toContain("+++ b/src/new-file.ts");
    expect(diff).toContain("+export const enabled = true;");
    expect(countChangedLines(diff)).toEqual({ added: 1, removed: 0 });
  });

  it("buildEditDiff renders pure deletions to /dev/null", () => {
    const diff = buildEditDiff(
      "src/old-file.ts",
      "export const enabled = false;\n",
      undefined,
    );

    expect(diff).toContain("--- a/src/old-file.ts");
    expect(diff).toContain("+++ /dev/null");
    expect(diff).toContain("-export const enabled = false;");
    expect(countChangedLines(diff)).toEqual({ added: 0, removed: 1 });
  });
});
