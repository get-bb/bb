import { describe, expect, it } from "vitest";
import {
  buildThreadTimelineFromEvents,
  buildTimelineRowTitle,
  type ThreadTimelineViewRow,
  type TimelineViewDelegationWorkRow,
} from "../src/index.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";
import { viewRows } from "./timeline-view-rows.js";

const SOURCE = "const found = await lookup();\nreturn found;";

function rowsOf(tool: string, args: Record<string, string>) {
  const event = createTimelineEventFactory({ threadId: "thread-1" });
  const rows = buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events: fromRows([
      event.turnStarted({ seq: 1, turnId: "turn-1" }),
      event.toolCallStarted({
        seq: 2,
        itemId: "outer",
        turnId: "turn-1",
        tool,
        arguments: args,
      }),
      event.commandStarted({
        seq: 3,
        itemId: "inner",
        turnId: "turn-1",
        parentToolCallId: "outer",
        command: "echo one",
      }),
      event.commandCompleted({
        seq: 4,
        itemId: "inner",
        turnId: "turn-1",
        parentToolCallId: "outer",
        command: "echo one",
        aggregatedOutput: "one\n",
        exitCode: 0,
      }),
      event.toolCallCompleted({
        seq: 5,
        itemId: "outer",
        turnId: "turn-1",
        tool,
        arguments: args,
        result: "the outer result",
      }),
      event.turnCompleted({ seq: 6, turnId: "turn-1", status: "completed" }),
    ]),
    options: {
      completedTurnDisplay: "flat",
      includeDiagnosticOperations: false,
      includeNestedRows: true,
      isLatestPage: true,
      omitSettledDelegationChildRows: false,
      summarizeShellCommands: true,
      threadName: "",
      threadStatus: "idle",
      workspaceRoot: null,
    },
  }).rows;
  return viewRows(rows);
}

function withCalls(
  rows: readonly ThreadTimelineViewRow[],
): TimelineViewDelegationWorkRow | null {
  for (const row of rows) {
    if (row.kind === "work" && row.workKind === "delegation") {
      return row;
    }
    const children =
      "children" in row && Array.isArray(row.children) ? row.children : [];
    const found = withCalls(children as ThreadTimelineViewRow[]);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function titleOf(row: ThreadTimelineViewRow): string {
  return buildTimelineRowTitle(row, {
    summaryStyle: "bundle",
    workStyle: "default",
  }).plain;
}

describe("a tool call that made other tool calls", () => {
  it("keeps its arguments, is titled as a tool and holds the calls made inside it", () => {
    const row = withCalls(rowsOf("runner", { code: SOURCE }));
    expect(row?.toolArgs).toEqual({ code: SOURCE });
    expect(row?.output).toBe("the outer result");
    expect(row === null ? "" : titleOf(row)).toBe("Ran tool: runner");
    expect(
      (row?.childRows ?? []).map((child) =>
        child.kind === "work" && child.workKind === "command"
          ? [child.command, child.output]
          : null,
      ),
    ).toEqual([["echo one", "one\n"]]);
  });

  it("is still a subagent, without arguments, where the tool is one that delegates", () => {
    const row = withCalls(rowsOf("Agent", { description: "Look it up" }));
    expect(row?.toolArgs).toBeUndefined();
    expect(row === null ? "" : titleOf(row)).toBe("Ran subagent: Look it up");
  });
});
