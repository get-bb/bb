import { expect, it } from "vitest";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  buildThreadTimelineFromEvents,
  startThreadTimelineProjectionFold,
} from "../src/index.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";

it.each(["full", "fold"] as const)(
  "keeps conversation sequences in order beyond the call argument limit (%s)",
  (mode) => {
    const factory = createTimelineEventFactory({ threadId: "history" });
    const count = 131_072;
    const events = fromRows([
      factory.turnStarted({ turnId: "turn-1" }),
      ...Array.from({ length: count }, (_, i) =>
        factory.assistantCompleted({ text: String(i) }),
      ),
    ]);
    const args = {
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      options: {
        completedTurnDisplay: "collapse",
        includeDiagnosticOperations: false,
        includeNestedRows: true,
        isLatestPage: true,
        omitSettledDelegationChildRows: false,
        summarizeShellCommands: true,
        threadName: "",
        threadStatus: "idle",
        workspaceRoot: null,
      },
    } as const;
    const { rows } = buildThreadTimelineFromEvents({
      ...args,
      contextWindowEvents: [],
      fold:
        mode === "fold" ? startThreadTimelineProjectionFold(args) : undefined,
    });

    expect(rows).toHaveLength(count);
    expect(
      rows.every(
        (row, i) => row.kind === "conversation" && row.messageSeq === i + 2,
      ),
    ).toBe(true);
  },
  20_000,
);
