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
  return { append, appendCommand, threadId: thread.id };
}

function buildPage(
  harness: TestAppHarness,
  thread: Thread,
  cursor: TimelinePaginationCursor | null,
  options: { responseByteBudget: number; segmentLimit: number } = {
    responseByteBudget: RESPONSE_BYTE_BUDGET,
    segmentLimit: 20,
  },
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
        ? { kind: "latest", segmentLimit: options.segmentLimit }
        : {
            kind: "older",
            beforeCursor: cursor,
            segmentLimit: options.segmentLimit,
          },
    responseByteBudget: options.responseByteBudget,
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
  it.each(["partial", "full"] as const)(
    "keeps %s history while an older Codex delegation receives child events",
    async (history) => {
      await withTestHarness(async (harness) => {
        const { append, appendCommand, threadId } = seedRunningTurn(harness, 2);
        const appendUser = (value: number) => {
          const requestId = encodeClientTurnRequestIdNumber({ value });
          append("client/turn/requested", threadScope(), {
            direction: "outbound",
            source: "tell",
            initiator: "user",
            request: { method: "turn/start", params: {} },
            requestId,
            senderThreadId: null,
            input: [
              { type: "text", text: "Continue the checks", mentions: [] },
            ],
            target: { kind: "steer", expectedTurnId: "turn-1" },
            execution: {
              model: "gpt-5",
              serviceTier: "default",
              reasoningLevel: "medium",
              permissionMode: "full",
              source: "client/turn/requested",
            },
          });
          append("turn/input/accepted", turnScope("turn-1"), {
            clientRequestId: requestId,
          });
        };
        appendUser(2);
        const delegationId = "older-delegation";
        append("item/started", turnScope("turn-1"), {
          item: {
            type: "delegation",
            id: delegationId,
            childRef: "child-agent",
            label: "Background checks",
            status: "pending",
            background: true,
          },
        });
        append("turn/started", turnScope("child-turn"), {
          parentToolCallId: delegationId,
        });
        append("item/started", turnScope("child-turn"), {
          item: {
            type: "commandExecution",
            id: "large-child-command",
            parentToolCallId: delegationId,
            command: "long-running check",
            cwd: "/tmp",
            status: "pending",
            approvalStatus: null,
          },
        });
        append("item/commandExecution/outputDelta", turnScope("child-turn"), {
          itemId: "large-child-command",
          parentToolCallId: delegationId,
          delta: "large output\n".repeat(450_000),
        });
        appendUser(3);
        appendCommand(2);
        const thread = {
          ...getThread(harness.db, threadId)!,
          status: "active" as const,
        };
        const read = (cursor: TimelinePaginationCursor | null) =>
          buildPage(harness, thread, cursor, {
            responseByteBudget: 4 * 1024 * 1024,
            segmentLimit: 1,
          });
        const latest = read(null);
        let loaded: LoadedTimelineState = {
          historySnapshot: latest.timelinePage.historySnapshot,
          latestWindowEndSequence: latest.maxSeq,
          olderCursor: latest.timelinePage.olderCursor,
          rows: latest.rows,
          surfaceKey: resolveLoadedTimelineSurfaceKey(thread.id, latest),
        };
        const findDelegation = (state: LoadedTimelineState) =>
          state.rows.find(
            (row) => row.kind === "work" && row.workKind === "delegation",
          );
        for (let pages = 0; loaded.olderCursor !== null; pages += 1) {
          if (history === "partial" && findDelegation(loaded)) break;
          expect(pages).toBeLessThan(100);
          const older = read(loaded.olderCursor);
          loaded = {
            ...loaded,
            olderCursor: older.timelinePage.olderCursor,
            rows: prependOlderTimelineRows({
              loadedRows: loaded.rows,
              olderRows: older.rows,
            }),
          };
        }
        const delegation = findDelegation(loaded);
        expect(delegation).toBeDefined();
        if (history === "partial") expect(loaded.olderCursor).not.toBeNull();
        else expect(loaded.olderCursor).toBeNull();
        const loadedIds = loaded.rows.map((row) => row.id);

        for (const progress of [1, 2]) {
          const marker = `latest progress ${progress}\n`;
          append("item/commandExecution/outputDelta", turnScope("child-turn"), {
            itemId: "large-child-command",
            parentToolCallId: delegationId,
            delta: marker,
          });
          const streamed = read(null);
          const merged = mergeLoadedTimelineWithLatest({
            current: loaded,
            latestTimeline: streamed,
            surfaceKey: loaded.surfaceKey,
          });

          expect(merged.rows.map((row) => row.id)).toEqual(
            expect.arrayContaining(loadedIds),
          );
          expect(merged.olderCursor).toEqual(loaded.olderCursor);
          const children = timelineRowChildren(findDelegation(merged)!);
          const command = children?.find((row) =>
            row.id.endsWith("large-child-command"),
          );
          expect(command?.sourceSeqEnd).toBe(streamed.maxSeq);
          expect(new Set(merged.rows.map((row) => row.id)).size).toBe(
            merged.rows.length,
          );
          loaded = merged;
        }
      });
    },
  );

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
