import { threadScope } from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  createTimelineEventFactory,
  renderTimelineFixture,
} from "./timeline-test-harness.js";

describe("MCP sign-in warnings", () => {
  it("stay visible outside a collapsed turn while other warnings fold into it", () => {
    const event = createTimelineEventFactory({
      threadId: "thr_mcp_warning",
      turnId: "turn-1",
    });
    const plainWarning = event.providerWarning({
      seq: 15,
      summary: "Plain turn warning",
    });
    const signInWarning = event.providerWarning({
      seq: 20,
      summary: 'MCP server "linear" needs you to sign in again',
    });

    const rendered = renderTimelineFixture({
      completedTurnDisplay: "collapse",
      events: [
        event.turnStarted({ seq: 10 }),
        { ...plainWarning, scope: threadScope() },
        {
          ...signInWarning,
          scope: threadScope(),
          data: { ...signInWarning.data, mcpSignIn: { server: "linear" } },
        },
        event.commandCompleted({
          seq: 25,
          command: "git status",
          aggregatedOutput: "clean",
          exitCode: 0,
        }),
        event.assistantCompleted({ seq: 30, text: "Checked workspace." }),
        event.turnCompleted({ seq: 40 }),
      ],
      projectionOptions: {
        threadStatus: "idle",
        turnMessageDetail: "full",
      },
    });

    const topLevelWarnings = rendered.rows.flatMap((row) =>
      row.kind === "system" &&
      row.systemKind === "operation" &&
      row.operationKind === "warning"
        ? [{ title: row.title, mcpSignIn: row.mcpSignIn }]
        : [],
    );
    expect(topLevelWarnings).toEqual([
      {
        title: 'MCP server "linear" needs you to sign in again',
        mcpSignIn: { server: "linear", scope: null, bbSignIn: false },
      },
    ]);
  });
});
