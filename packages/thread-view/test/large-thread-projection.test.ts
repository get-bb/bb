import { describe, expect, it } from "vitest";
import type { ThreadEventRow } from "@bb/domain";
import { buildThreadTimelineFromEvents } from "../src/index.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";

const COMMAND_COUNT = 200_000;

describe("large thread projection", () => {
  it.each(["active", "idle"] as const)(
    "projects a thread with %s status and a very large number of item messages",
    (threadStatus) => {
      const event = createTimelineEventFactory({ threadId: "thread-1" });
      const rows: ThreadEventRow[] = [event.turnStarted({ turnId: "turn-1" })];
      for (let i = 0; i < COMMAND_COUNT; i += 1) {
        rows.push(
          event.commandCompleted({
            aggregatedOutput: "",
            command: "ls",
            exitCode: 0,
            itemId: `command-${i}`,
            turnId: "turn-1",
          }),
        );
      }
      const result = buildThreadTimelineFromEvents({
        acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
        contextWindowEvents: [],
        events: fromRows(rows),
        options: {
          completedTurnDisplay: "collapse",
          includeDiagnosticOperations: false,
          includeNestedRows: true,
          isLatestPage: true,
          omitSettledDelegationChildRows: false,
          summarizeShellCommands: true,
          threadName: "",
          threadStatus,
          workspaceRoot: null,
        },
      });
      expect(result.rows.length).toBeGreaterThan(0);
    },
  );
});
