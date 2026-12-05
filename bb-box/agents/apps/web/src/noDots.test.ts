// @effect-diagnostics nodeBuiltinImport:off - reads the web app's source on disk.
// Nothing a person reads in Agents is set apart by "·" or "•" (bb box's words: a space, a
// comma, "in", or brackets where a dot was). Most of it is drawn in components with no test of
// their own words, so the source itself is read: a line of code with either is a line a person
// may read. Comments may name them.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { fileLinkLabel } from "@bb-box/agents-shared/fileLinks";

import { summarizeSubagentStatuses } from "./model/state/subagentDisplay";
import {
  getQuestionAnswerPreview,
  getQuestionTextPreview,
} from "./model/work-log/userInput";
import { reviewCommentWhere } from "./reviewCommentContext";

const SRC = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
// The web app's own source, and the packages whose words it draws as they are.
const ROOTS = [
  SRC,
  ...["shared", "client"].map((name) =>
    NodePath.join(SRC, `../../../packages/${name}/src`),
  ),
];
const DOTS = /·|\\u00b7|&middot;|&#183;|&#xb7;| • |\\u2022|&bull;/iu;

function sourceFiles(dir: string): string[] {
  return NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

describe("No dots", () => {
  it("has none in the web app's code or the packages it draws, only in their comments", () => {
    const found = ROOTS.flatMap(sourceFiles).flatMap((path) =>
      NodeFS.readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) => {
          const code = line.trim();
          if (
            code.startsWith("//") ||
            code.startsWith("*") ||
            code.startsWith("/*")
          )
            return [];
          return DOTS.test(line)
            ? [
                `${NodePath.relative(NodePath.join(SRC, "../../.."), path)}:${index + 1}: ${code}`,
              ]
            : [];
        }),
    );
    expect(found).toEqual([]);
  });

  it("words the thread's summaries without them", () => {
    expect(
      summarizeSubagentStatuses(["running", "running", "completed", "failed"]),
    ).toBe("2 working, 1 done, 1 failed");
    const answered = {
      questionTextById: { scope: "Which repository?", name: "What name?" },
      answers: { scope: "bb", name: "Ada" },
      attachmentsByQuestionId: {},
    } as unknown as Parameters<typeof getQuestionAnswerPreview>[0];
    expect(getQuestionTextPreview(answered)).toBe(
      "Which repository? What name?",
    );
    expect(getQuestionAnswerPreview(answered)).toBe("bb, Ada");
    const twin = "/tmp/project/src/index.ts";
    expect(
      fileLinkLabel({ path: twin, line: 42 }, new Map([[twin, "project/src"]])),
    ).toBe("index.ts in project/src, L42");
    expect(fileLinkLabel({ path: "/tmp/file.ts" }, new Map())).toBe("file.ts");
    expect(
      reviewCommentWhere({
        sectionTitle: "Uncommitted",
        rangeLabel: "L12 to L18",
      }),
    ).toBe("Uncommitted, L12 to L18");
  });
});
