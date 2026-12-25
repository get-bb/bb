// @vitest-environment jsdom
import { processFile } from "@pierre/diffs";
import { expect, it } from "vitest";
import { buildDiffLineSelectionText } from "./git-diff-patch-text";

function settingsDiff() {
  const name = "settings.ts";
  const contents = "start\ncache: {\n  enabled: true,\n  ttl: 60,\n},\nend\n";
  const fileDiff = processFile(
    [
      "diff --git a/settings.ts b/settings.ts",
      "--- a/settings.ts",
      "+++ b/settings.ts",
      "@@ -1,2 +1,3 @@",
      " start",
      "+added",
      " cache: {",
      "@@ -5,2 +6,2 @@",
      " },",
      "-end",
      "+done",
      "",
    ].join("\n"),
    {
      oldFile: { name, contents },
      newFile: {
        name,
        contents: contents
          .replace("start", "start\nadded")
          .replace("end", "done"),
      },
    },
  );
  if (!fileDiff) throw new Error("expected a parsed diff");

  return fileDiff;
}

it("quotes only revealed context when a selection spans two hunks", () => {
  const fileDiff = settingsDiff();
  const containerElement = document.createElement("div");
  const diff = document.createElement("diffs-container");
  containerElement.append(diff);
  const root = diff.shadowRoot ?? diff.attachShadow({ mode: "open" });
  const quote = () =>
    buildDiffLineSelectionText({
      containerElement,
      fileDiff,
      displayStyle: "unified",
      range: { start: 3, end: 6, side: "additions" },
    });
  const reveal = (line: number) => {
    const row = document.createElement("div");
    row.dataset.lineType = "context-expanded";
    row.dataset.line = String(line);
    row.dataset.altLine = String(line - 1);
    row.dataset.lineIndex = `${line - 1},${line - 1}`;
    root.append(row);
  };

  expect(quote()).toContain("@@ -2 +3 @@\n cache: {\n@@ -5 +6 @@\n },");
  reveal(4);
  expect(quote()).toContain(
    "@@ -2,2 +3,2 @@\n cache: {\n   enabled: true,\n@@ -5 +6 @@\n },",
  );
  reveal(5);
  expect(quote()).toContain(
    "@@ -2,4 +3,4 @@\n cache: {\n   enabled: true,\n   ttl: 60,\n },",
  );
});

it.each([
  {
    side: "additions",
    start: 5,
    end: 7,
    expected: "@@ -4,2 +5,3 @@\n   ttl: 60,\n },\n+done",
  },
  {
    side: "deletions",
    start: 6,
    end: 4,
    expected: "@@ -4,3 +5,2 @@\n   ttl: 60,\n },\n-end",
  },
  { side: "deletions", start: 4, end: 4, expected: "@@ -4 +5 @@\n   ttl: 60," },
] as const)(
  "quotes expanded split context once on $side from $start to $end",
  ({ expected, ...range }) => {
    const containerElement = document.createElement("div");
    const diff = document.createElement("diffs-container");
    containerElement.append(diff);
    const root = diff.shadowRoot ?? diff.attachShadow({ mode: "open" });
    root.innerHTML = `
    <code data-deletions>
      <div data-line-type="context-expanded" data-line="4" data-alt-line="5" data-line-index="4,4"></div>
    </code>
    <code data-additions>
      <div data-line-type="context-expanded" data-line="5" data-alt-line="4" data-line-index="4,4"></div>
    </code>`;
    const quote = buildDiffLineSelectionText({
      containerElement,
      fileDiff: settingsDiff(),
      displayStyle: "split",
      range,
    });
    expect(quote?.split("\n").slice(3).join("\n")).toBe(expected);
  },
);
