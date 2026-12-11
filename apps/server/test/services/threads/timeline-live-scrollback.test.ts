import { describe, expect, it } from "vitest";
import {
  buildLoadedTimelineState,
  mergeLoadedTimelineWithLatest,
  prependLoadedTimelinePage,
  resolveLoadedTimelineSurfaceKey,
} from "@bb/client-core";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
} from "@bb/domain";
import {
  isThreadTimelineDelta,
  timelineRowChildren,
} from "@bb/server-contract";
import {
  createThreadTimelineWindows,
  type ThreadTimelineWindowRequest,
} from "../../../src/services/threads/thread-timeline-windows.js";
import { seedEvent, seedThreadFixture } from "../../helpers/seed.js";
import { withTestHarness } from "../../helpers/test-app.js";

describe("live timeline scrollback", () => {
  it("keeps a loaded delegation when its oversized child output updates", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { providerId: "codex", status: "active" },
      });
      const event = {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread",
      };
      const root = turnScope("root");
      const child = turnScope("review");
      const delegationId = "review-task";
      const commandId = "review-command";

      seedEvent(harness.deps, {
        ...event,
        sequence: 1,
        scope: root,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        ...event,
        sequence: 2,
        scope: root,
        type: "item/started",
        data: {
          item: {
            type: "delegation",
            id: delegationId,
            childRef: "reviewer",
            label: "Review",
            status: "pending",
            background: true,
          },
        },
      });
      seedEvent(harness.deps, {
        ...event,
        sequence: 3,
        scope: child,
        type: "turn/started",
        data: { parentToolCallId: delegationId },
      });
      seedEvent(harness.deps, {
        ...event,
        sequence: 4,
        scope: child,
        type: "item/started",
        data: {
          item: {
            type: "commandExecution",
            id: commandId,
            parentToolCallId: delegationId,
            command: "review",
            cwd: "/tmp",
            status: "pending",
            approvalStatus: null,
          },
        },
      });
      const appendOutput = (sequence: number, delta: string) =>
        seedEvent(harness.deps, {
          ...event,
          sequence,
          scope: child,
          type: "item/commandExecution/outputDelta",
          data: { itemId: commandId, parentToolCallId: delegationId, delta },
        });
      appendOutput(5, "0123456789abcdef".repeat(300_000));

      const requestId = encodeClientTurnRequestIdNumber({ value: 1 });
      seedEvent(harness.deps, {
        ...event,
        sequence: 6,
        scope: threadScope(),
        type: "client/turn/requested",
        data: {
          direction: "outbound",
          source: "tell",
          initiator: "user",
          request: { method: "turn/start", params: {} },
          requestId,
          senderThreadId: null,
          input: [{ type: "text", text: "Summarize the result", mentions: [] }],
          target: { kind: "steer", expectedTurnId: "root" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
        },
      });
      seedEvent(harness.deps, {
        ...event,
        sequence: 7,
        scope: root,
        type: "turn/input/accepted",
        data: { clientRequestId: requestId },
      });

      const windows = createThreadTimelineWindows(harness.deps);
      const read = (page: ThreadTimelineWindowRequest["page"]) => {
        const result = windows.read(
          thread,
          {
            deferContent: true,
            includeNestedRows: false,
            page,
          },
          undefined,
        );
        if (isThreadTimelineDelta(result))
          throw new Error("Expected a full window");
        return result;
      };
      const latestPage = { kind: "latest", segmentLimit: 1 } as const;
      const latest = read(latestPage);
      const beforeCursor = latest.timelinePage.olderCursor;
      if (beforeCursor === null) throw new Error("Expected an older page");
      const older = read({ kind: "older", segmentLimit: 1, beforeCursor });
      const delegation = older.rows.find(
        (row) => row.kind === "work" && row.workKind === "delegation",
      );
      if (!delegation) throw new Error("Expected the delegation in scrollback");
      expect(latest.rows.some((row) => row.id === delegation.id)).toBe(false);
      const current = prependLoadedTimelinePage({
        current: buildLoadedTimelineState({
          historySnapshot: latest.timelinePage.historySnapshot,
          latestWindowEndSequence: latest.maxSeq,
          latestRows: latest.rows,
          olderCursor: beforeCursor,
          surfaceKey: resolveLoadedTimelineSurfaceKey(thread.id, latest),
        }),
        olderCursor: older.timelinePage.olderCursor,
        olderRows: older.rows,
      });

      appendOutput(8, "\nreview still running\n");
      const updated = read(latestPage);
      const merged = mergeLoadedTimelineWithLatest({
        current,
        latestTimeline: updated,
        surfaceKey: current.surfaceKey,
      });
      expect(merged.rows.map((row) => row.id)).toEqual(
        current.rows.map((row) => row.id),
      );
      expect(merged.olderCursor).toEqual(current.olderCursor);
      const delegationUpdate = updated.timelinePage.olderRowUpdates?.find(
        (row) => row.id === delegation.id,
      );
      if (!delegationUpdate)
        throw new Error("Expected an in-budget delegation update");
      expect(timelineRowChildren(delegationUpdate)).toEqual([
        expect.objectContaining({
          workKind: "command",
          sourceSeqEnd: 8,
          output: expect.stringContaining("characters omitted from preview"),
        }),
      ]);
    });
  });
});
