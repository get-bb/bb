import type { TimelineFileChange } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { getRenderablePatchText } from "../src/diff/renderable-patch.js";

const createdFileContent = [
  "# Plan",
  "",
  "- first bullet",
  "+ plus bullet",
  "",
  "```python",
  "def main():",
  "    return 1",
  "```",
  "",
].join("\n");

function renderedHunk(change: TimelineFileChange): string[] {
  const rendered = getRenderablePatchText(change);
  if (rendered === null) {
    throw new Error("expected a renderable patch");
  }
  const lines = rendered.patch.trimEnd().split("\n");
  return lines.slice(lines.findIndex((line) => line.startsWith("@@")));
}

describe("renderable-patch", () => {
  it("hides snippet-relative ranges without altering the unified patch", () => {
    const patch =
      "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -2,2 +2,1 @@ bb snippet (relative lines)\n-remove\n same\n";
    const change: TimelineFileChange = {
      path: "a",
      kind: "update",
      movePath: null,
      diff: patch,
      diffStats: { added: 0, removed: 1 },
    };
    expect(getRenderablePatchText(change)).toEqual({
      patch,
      disableLineNumbers: true,
    });
    const supplied = patch.replace(
      "bb snippet (relative lines)",
      "function snippet()",
    );
    expect(getRenderablePatchText({ ...change, diff: supplied })).toEqual({
      patch: supplied,
      disableLineNumbers: false,
    });
    expect(
      getRenderablePatchText({
        ...change,
        diff: "--- a/a\n+++ b/a\n-remove\n+new\n",
      }),
    ).toEqual({
      patch:
        "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-remove\n+new\n",
      disableLineNumbers: true,
    });
  });

  it("keeps a supplied patch and its line numbers", () => {
    const patch = "--- a/a\n+++ b/a\n@@ -31,2 +31,1 @@\n-remove\n same\n";
    expect(
      getRenderablePatchText({
        path: "a",
        kind: "update",
        movePath: null,
        diff: patch,
        diffStats: { added: 0, removed: 1 },
      }),
    ).toEqual({ patch, disableLineNumbers: false });
  });

  it("renders every line of plain created-file content as an addition", () => {
    const change: TimelineFileChange = {
      path: "docs/plan.md",
      kind: "add",
      movePath: null,
      diff: createdFileContent,
      diffStats: { added: 0, removed: 0 },
    };

    expect(renderedHunk(change)).toEqual([
      "@@ -1,0 +1,9 @@",
      "+# Plan",
      "+",
      "+- first bullet",
      "++ plus bullet",
      "+",
      "+```python",
      "+def main():",
      "+    return 1",
      "+```",
    ]);
  });

  it("renders every line of plain deleted-file content as a removal", () => {
    const change: TimelineFileChange = {
      path: "docs/plan.md",
      kind: "delete",
      movePath: null,
      diff: createdFileContent,
      diffStats: { added: 0, removed: 0 },
    };

    expect(renderedHunk(change)).toEqual([
      "@@ -1,9 +1,0 @@",
      "-# Plan",
      "-",
      "-- first bullet",
      "-+ plus bullet",
      "-",
      "-```python",
      "-def main():",
      "-    return 1",
      "-```",
    ]);
  });

  it("keeps patch-like lines inside plain created-file content", () => {
    const change: TimelineFileChange = {
      path: "docs/guide.md",
      kind: "add",
      movePath: null,
      diff: "# Guide\n- bullet\n--- not a header\n+++ nor this\n@@ marker @@\nindex of terms\n",
      diffStats: { added: 0, removed: 0 },
    };

    expect(renderedHunk(change)).toEqual([
      "@@ -1,0 +1,6 @@",
      "+# Guide",
      "+- bullet",
      "+--- not a header",
      "++++ nor this",
      "+@@ marker @@",
      "+index of terms",
    ]);
  });

  it("keeps the additions of a created-file patch that carries headers", () => {
    const change: TimelineFileChange = {
      path: "docs/plan.md",
      kind: "add",
      movePath: null,
      diff: "--- /dev/null\n+++ b/docs/plan.md\n+- first bullet\n+    indented\n",
      diffStats: { added: 0, removed: 0 },
    };

    expect(renderedHunk(change)).toEqual([
      "@@ -1,0 +1,2 @@",
      "+- first bullet",
      "+    indented",
    ]);
  });
});
