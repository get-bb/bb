import { describe, expect, it } from "vitest";
import {
  mergeLoadedTimelineWithLatest,
  prependOlderTimelineRows,
  resolveLoadedTimelineSurfaceKey,
  type LoadedTimelineState,
} from "@bb/client-core";
import { getThread } from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type Thread,
} from "@bb/domain";
import {
  timelineRowChildren,
  type TimelineRow,
  type TimelinePaginationCursor,
} from "@bb/server-contract";
import { buildThreadTimelineWithProfile } from "../../../src/services/threads/timeline.js";
import { timelineWindowTag } from "../../../src/services/threads/timeline-window-tag.js";
import { seedEvent, seedThreadFixture } from "../../helpers/seed.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const RESPONSE_BYTE_BUDGET = 6_000;

function seedRunningTurn(harness: TestAppHarness, commands: number) {
  const { environment, thread } = seedThreadFixture(harness, {
    thread: { providerId: "codex" },
  });
  let sequence = 0;
  const append = (
    type: Parameters<typeof seedEvent>[1]["type"],
    scope: ReturnType<typeof turnScope> | ReturnType<typeof threadScope>,
    data: Record<string, unknown>,
  ) => {
    sequence += 1;
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "p1",
      scope,
      sequence,
      type,
      data,
    });
  };
  const clientRequestId = encodeClientTurnRequestIdNumber({ value: 1 });
  append("client/turn/requested", threadScope(), {
    direction: "outbound",
    source: "tell",
    initiator: "user",
    request: { method: "turn/start", params: {} },
    requestId: clientRequestId,
    senderThreadId: null,
    input: [{ type: "text", text: "Run the checks", mentions: [] }],
    target: { kind: "thread-start" },
    execution: {
      model: "gpt-5",
      serviceTier: "default",
      reasoningLevel: "medium",
      permissionMode: "full",
      source: "client/turn/requested",
    },
  });
  append("turn/started", turnScope("turn-1"), {});
  append("turn/input/accepted", turnScope("turn-1"), { clientRequestId });
  const appendCommand = (index: number) =>
    append("item/completed", turnScope("turn-1"), {
      item: {
        type: "commandExecution",
        id: `command-${index}`,
        command: `check ${index}`,
        cwd: "/tmp",
        status: "completed",
        approvalStatus: null,
        aggregatedOutput: `check ${index} passed\n`,
        exitCode: 0,
        durationMs: 1,
      },
    });
  for (let index = 0; index < commands; index += 1) appendCommand(index);
  return { appendCommand, threadId: thread.id };
}

function buildPage(
  harness: TestAppHarness,
  thread: Thread,
  cursor: TimelinePaginationCursor | null,
) {
  const window = buildThreadTimelineWithProfile(harness.db, thread, {
    completedTurnDisplay: "collapse",
    deferContent: true,
    eventBudget: 1_500,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    maxInlineOutputChars: 32_000,
    maxSeq: 0,
    page:
      cursor === null
        ? { kind: "latest", segmentLimit: 20 }
        : { kind: "older", beforeCursor: cursor, segmentLimit: 20 },
    responseByteBudget: RESPONSE_BYTE_BUDGET,
    compactionOfferEnabled: false,
    summarizeShellCommands: true,
  }).response;
  return { ...window, tag: timelineWindowTag(window) };
}

function scrolledBackState(
  harness: TestAppHarness,
  thread: Thread,
): LoadedTimelineState {
  const latest = buildPage(harness, thread, null);
  let loaded: LoadedTimelineState = {
    historySnapshot: latest.timelinePage.historySnapshot,
    latestWindowEndSequence: latest.maxSeq,
    olderCursor: latest.timelinePage.olderCursor,
    rows: latest.rows,
    surfaceKey: resolveLoadedTimelineSurfaceKey(thread.id, latest),
  };
  const older = buildPage(harness, thread, loaded.olderCursor);
  loaded = {
    ...loaded,
    olderCursor: older.timelinePage.olderCursor,
    rows: prependOlderTimelineRows({
      loadedRows: loaded.rows,
      olderRows: older.rows,
    }),
  };
  return loaded;
}

describe("scrollback inside a running turn cut by the response byte budget", () => {
  it("reports no older-row updates once the window spends the budget", async () => {
    await withTestHarness(async (harness) => {
      const { threadId } = seedRunningTurn(harness, 40);
      const thread = getThread(harness.db, threadId)!;
      const latest = buildPage(harness, thread, null);

      expect(latest.timelinePage.olderCursor).not.toBeNull();
      expect(latest.timelinePage.olderRowUpdates).toBeUndefined();
      expect(latest.timelinePage.olderRowsSourceSeqEnd).not.toBeNull();
      expect(latest.timelinePage.olderRowsSourceSeqEnd!).toBeLessThanOrEqual(
        latest.maxSeq,
      );
    });
  });

  it("keeps the scrolled-back rows of the turn on a refetch with no new events", async () => {
    await withTestHarness(async (harness) => {
      const { threadId } = seedRunningTurn(harness, 40);
      const thread = getThread(harness.db, threadId)!;
      const loaded = scrolledBackState(harness, thread);
      const refetched = buildPage(harness, thread, null);
      expect(refetched.timelinePage.historySnapshot).toBe(
        loaded.historySnapshot,
      );

      const merged = mergeLoadedTimelineWithLatest({
        current: loaded,
        latestTimeline: refetched,
        surfaceKey: loaded.surfaceKey,
      });

      expect(merged.rows).toBe(loaded.rows);
      expect(merged.olderCursor).toEqual(loaded.olderCursor);
    });
  });

  it("keeps the scrolled-back rows of the turn when a new event arrives", async () => {
    await withTestHarness(async (harness) => {
      const { appendCommand, threadId } = seedRunningTurn(harness, 40);
      const thread = getThread(harness.db, threadId)!;
      const loaded = scrolledBackState(harness, thread);
      appendCommand(40);
      const streamed = buildPage(harness, thread, null);
      expect(streamed.timelinePage.historySnapshot).not.toBe(
        loaded.historySnapshot,
      );

      const merged = mergeLoadedTimelineWithLatest({
        current: loaded,
        latestTimeline: streamed,
        surfaceKey: loaded.surfaceKey,
      });

      const streamedIds = new Set(streamed.rows.map((row) => row.id));
      expect(merged.rows.map((row) => row.id)).toEqual([
        ...loaded.rows
          .map((row) => row.id)
          .filter((id) => !streamedIds.has(id)),
        ...streamed.rows.map((row) => row.id),
      ]);
      expect(merged.olderCursor).toEqual(loaded.olderCursor);
    });
  });
});

it.each(["flat", "collapse"] as const)(
  "keeps diagnostic payload reads bounded in a %s timeline",
  async (completedTurnDisplay) => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { providerId: "codex" },
      });
      const insert = harness.db.$client.prepare(`
        INSERT INTO events (id, thread_id, sequence, scope_kind, turn_id, type, data, created_at, provider_thread_id)
        VALUES (?, ?, ?, 'turn', 'turn-diagnostics', ?, ?, ?, 'provider-diagnostics')
      `);
      const timestamp = Date.now();
      const put = (sequence: number, type: string, data: unknown) =>
        insert.run(
          `event-${sequence}`,
          thread.id,
          sequence,
          type,
          JSON.stringify(data),
          timestamp,
        );
      const diagnosticCount = 700;
      const payload = "x".repeat(16 * 1024);
      harness.db.$client.transaction(() => {
        put(1, "turn/started", {});
        for (let seq = 2; seq < diagnosticCount + 2; seq += 1) {
          put(seq, "provider/unhandled", {
            providerId: "codex",
            rawType: "fixture/diagnostic",
            rawEvent: {
              jsonrpc: "2.0",
              method: "fixture/diagnostic",
              params: { seq, payload },
            },
          });
        }
        put(diagnosticCount + 2, "item/completed", {
          item: { type: "agentMessage", id: "answer", text: "Finished" },
        });
        put(diagnosticCount + 3, "turn/completed", { status: "completed" });
      })();

      const allRows: TimelineRow[] = [];
      let cursor: TimelinePaginationCursor | null = null;
      let largestRead = 0;
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const result = buildThreadTimelineWithProfile(harness.db, thread, {
          completedTurnDisplay,
          compactionOfferEnabled: false,
          deferContent: true,
          eventBudget: 1_500,
          includeClearedContextHistory: false,
          includeDiagnosticOperations: true,
          includeNestedRows: true,
          maxInlineOutputChars: 8_192,
          maxSeq: diagnosticCount + 3,
          page:
            cursor === null
              ? { kind: "latest", segmentLimit: 20 }
              : {
                  kind: "older",
                  beforeCursor: cursor,
                  segmentLimit: 20,
                },
          summarizeShellCommands: false,
        });
        largestRead = Math.max(largestRead, result.profile.eventDataBytes);
        allRows.unshift(...result.response.rows);
        cursor = result.response.timelinePage.olderCursor;
        if (cursor === null) break;
      }
      expect(cursor).toBeNull();
      const leaves = (rows: readonly TimelineRow[]): TimelineRow[] =>
        rows.flatMap((row) => {
          const children = timelineRowChildren(row);
          return children === null ? [row] : leaves(children);
        });
      const diagnostics = leaves(allRows).filter(
        (row) =>
          row.kind === "system" &&
          row.systemKind === "operation" &&
          row.operationKind === "provider-unhandled",
      );
      expect(diagnostics.map((row) => row.sourceSeqStart)).toEqual(
        Array.from({ length: diagnosticCount }, (_, index) => index + 2),
      );
      for (const row of diagnostics) {
        expect(row).toMatchObject({ detail: expect.stringContaining(payload) });
      }
      expect(
        leaves(allRows).filter((row) => row.kind === "conversation"),
      ).toEqual([expect.objectContaining({ text: "Finished" })]);
      if (completedTurnDisplay === "collapse") {
        const summaries = allRows.filter((row) => row.kind === "turn");
        expect(summaries.length).toBeGreaterThan(0);
        expect(
          summaries.every((row) => row.summaryCount === diagnosticCount),
        ).toBe(true);
      }
      expect(largestRead).toBeLessThan(6 * 1024 * 1024);
    });
  },
);
