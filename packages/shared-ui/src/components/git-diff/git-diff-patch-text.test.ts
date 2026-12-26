// @vitest-environment jsdom
import { expect, it } from "vitest";
import {
  enrichGitDiffFileForContext,
  parseGitDiffFiles,
} from "./git-diff-parsing";
import {
  buildDiffDomSelectionText,
  buildDiffLineSelectionText,
} from "./git-diff-patch-text";

it.each([
  { side: "additions", start: 1, end: 2, expected: " context\n+new" },
  { side: "deletions", start: 2, end: 1, expected: " context\n-old" },
  {
    side: "deletions",
    endSide: "additions",
    start: 1,
    end: 2,
    expected: " context\n-old\n+new",
  },
] as const)(
  "quotes expanded split context and only the selected changes: $expected",
  ({ expected, ...range }) => {
    const patchText =
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2 +2 @@\n-old\n+new\n";
    const [file] = parseGitDiffFiles(patchText);
    if (!file) throw new Error("Expected parsed patch");
    const fileDiff = enrichGitDiffFileForContext({
      fileDiff: file,
      oldFile: { name: "f", contents: "context\nold\n" },
      newFile: { name: "f", contents: "context\nnew\n" },
      patchText,
    });
    expect(fileDiff.isPartial).toBe(false);
    const containerElement = document.createElement("div");
    const diff = document.createElement("diffs-container");
    containerElement.append(diff);
    const root = diff.shadowRoot ?? diff.attachShadow({ mode: "open" });
    root.innerHTML = `
    <code data-deletions>
      <div data-selected-line="first" data-line="1" data-line-index="0,0" data-line-type="context">context</div>
      <div data-selected-line="last" data-line="2" data-line-index="1,1" data-line-type="change-deletion">old</div>
    </code>
    <code data-additions>
      <div data-selected-line="first" data-line="1" data-line-index="0,0" data-line-type="context">context</div>
      <div data-selected-line="last" data-line="2" data-line-index="2,1" data-line-type="change-addition">new</div>
    </code>`;
    const selection = {
      fileDiff,
      range,
      displayStyle: "split" as const,
      containerElement,
    };
    expect(buildDiffLineSelectionText(selection)).toBeNull();
    expect(
      buildDiffDomSelectionText(selection)?.split("\n").slice(4).join("\n"),
    ).toBe(expected);
  },
);
