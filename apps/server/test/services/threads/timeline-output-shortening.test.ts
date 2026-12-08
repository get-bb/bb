import { describe, expect, it } from "vitest";
import { MAX_INLINE_OUTPUT_CHARS } from "@bb/db";
import { mapTimelineRowTree, type TimelineRow } from "@bb/server-contract";
import { shortenTimelineRowOutput } from "../../../src/services/threads/timeline-output-shortening.js";

function shorten(rows: TimelineRow[], preview: boolean): TimelineRow[] {
  return mapTimelineRowTree(rows, (row) =>
    shortenTimelineRowOutput(row, {
      maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
      preview,
    }),
  );
}

const base = {
  id: "row",
  threadId: "thr_x",
  turnId: "turn_1",
  sourceSeqStart: 1,
  sourceSeqEnd: 2,
  startedAt: 0,
  createdAt: 0,
};

function commandRow(output: string): TimelineRow {
  return {
    ...base,
    kind: "work",
    status: "completed",
    workKind: "command",
    callId: "c1",
    command: "echo",
    description: null,
    cwd: null,
    source: null,
    output,
    exitCode: 0,
    completedAt: 1,
    approvalStatus: null,
    activityIntents: [],
  };
}

describe("shortenTimelineRowOutput", () => {
  it("truncates a command output above the cap and keeps a marker", () => {
    const big = "x".repeat(MAX_INLINE_OUTPUT_CHARS + 5_000);
    const out = shorten([commandRow(big)], false);
    const row = out[0] as Extract<
      TimelineRow,
      { kind: "work"; workKind: "command" }
    >;
    expect(row.output.length).toBeLessThan(big.length);
    expect(row.output).toContain("more characters truncated");
    expect(row.output.startsWith("x".repeat(MAX_INLINE_OUTPUT_CHARS))).toBe(
      true,
    );
  });

  it("does not split a surrogate pair at the cap", () => {
    const head = "x".repeat(MAX_INLINE_OUTPUT_CHARS - 1);
    const out = shorten(
      [commandRow(`${head}\u{1F600}${"y".repeat(10)}`)],
      false,
    );
    const row = out[0] as Extract<
      TimelineRow,
      { kind: "work"; workKind: "command" }
    >;
    expect(row.output).toBe(`${head}\n…[12 more characters truncated]`);
  });

  it("recurses into turn children", () => {
    const big = "y".repeat(MAX_INLINE_OUTPUT_CHARS + 1_000);
    const turn: TimelineRow = {
      ...base,
      kind: "turn",
      turnId: "turn_1",
      status: "completed",
      summaryCount: 1,
      completedAt: 1,
      children: [commandRow(big)],
    };
    const out = shorten([turn], false);
    const turnOut = out[0] as Extract<TimelineRow, { kind: "turn" }>;
    const child = turnOut.children![0] as Extract<
      TimelineRow,
      { kind: "work"; workKind: "command" }
    >;
    expect(child.output).toContain("more characters truncated");
  });

  it("previews an output after truncating it", () => {
    const big = "z".repeat(MAX_INLINE_OUTPUT_CHARS + 2_000);
    const out = shorten([commandRow(big)], true);
    const row = out[0] as Extract<
      TimelineRow,
      { kind: "work"; workKind: "command" }
    >;
    expect(row.output).toContain("characters omitted from preview");
    expect(row.output.endsWith("more characters truncated]")).toBe(true);
  });
});
