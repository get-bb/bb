import { describe, expect, it } from "vitest";
import { prependOlderTimelineRows } from "@bb/client-core";
import {
  applyThreadTimelineDelta,
  isThreadTimelineDelta,
  threadTimelineReadResponseSchema,
  threadTimelineResponseSchema,
  type TimelineRow,
} from "@bb/server-contract";
import { defaultFeatureFlags } from "@bb/domain";
import { createTestAppHarness } from "../../helpers/test-app.js";
import {
  mergeLoadedTimelineWithLatest,
  buildLoadedTimelineState,
} from "@bb/client-core";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
} from "@bb/domain";
import type { ClientTurnRequestId, Thread } from "@bb/domain";
import {
  createConnection,
  createProject,
  createThread,
  insertEvents,
  noopNotifier,
  upsertHost,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { DbConnection } from "@bb/db";
import type {
  ThreadTimelineResponse,
  TimelinePaginationCursor,
} from "@bb/server-contract";
import {
  buildThreadTimelineWithProfile,
  type ThreadTimelineWindow,
} from "../../../src/services/threads/timeline.js";

const LARGE_BUDGET = 1_000_000;

const providerThreadId = "provider-root";
const execution = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "full",
  source: "client/turn/requested",
} as const;

function requestId(value: number): ClientTurnRequestId {
  return encodeClientTurnRequestIdNumber({ value });
}

function setup(connection?: DbConnection): {
  db: DbConnection;
  thread: Thread;
} {
  const db = connection ?? createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "claude-code",
  });
  return { db, thread };
}

function insertTurns(
  db: DbConnection,
  thread: Thread,
  turnCount: number,
  itemsPerTurn: readonly number[] | number,
): void {
  const events: Parameters<typeof insertEvents>[2] = [];
  let sequence = 0;
  for (let turn = 1; turn <= turnCount; turn += 1) {
    const turnId = `turn-${turn}`;
    const clientRequestId = requestId(turn);
    sequence += 1;
    events.push({
      threadId: thread.id,
      sequence,
      type: "client/turn/requested",
      scope: threadScope(),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({
        direction: "outbound",
        source: "tell",
        initiator: "user",
        request: { method: "turn/start", params: {} },
        requestId: clientRequestId,
        senderThreadId: null,
        input: [{ type: "text", text: `User message ${turn}`, mentions: [] }],
        target: turn === 1 ? { kind: "thread-start" } : { kind: "new-turn" },
        execution,
      }),
    });
    sequence += 1;
    events.push({
      threadId: thread.id,
      sequence,
      type: "turn/started",
      scope: turnScope(turnId),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({}),
    });
    sequence += 1;
    events.push({
      threadId: thread.id,
      sequence,
      type: "turn/input/accepted",
      scope: turnScope(turnId),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({ clientRequestId }),
    });
    const items =
      typeof itemsPerTurn === "number"
        ? itemsPerTurn
        : (itemsPerTurn[turn - 1] ?? 1);
    for (let item = 0; item < items; item += 1) {
      sequence += 1;
      events.push({
        threadId: thread.id,
        sequence,
        type: "item/completed",
        scope: turnScope(turnId),
        providerThreadId,
        itemId: `${turnId}-item-${item}`,
        itemKind: "agentMessage",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "agentMessage",
            id: `${turnId}-item-${item}`,
            text: `Turn ${turn} item ${item}`,
          },
        }),
      });
    }
  }
  insertEvents(db, noopNotifier, events);
}

function insertTurnsWithReusedFileChangeItemId(
  db: DbConnection,
  thread: Thread,
  turnCount: number,
  fillerItemsPerTurn: number,
): void {
  const reusedItemId = "acp-fs-write-1";
  const events: Parameters<typeof insertEvents>[2] = [];
  let sequence = 0;
  const push = (
    event: Omit<Parameters<typeof insertEvents>[2][number], "sequence">,
  ): void => {
    sequence += 1;
    events.push({ ...event, sequence });
  };

  for (let turn = 1; turn <= turnCount; turn += 1) {
    const turnId = `turn-${turn}`;
    const clientRequestId = requestId(turn);
    push({
      threadId: thread.id,
      type: "client/turn/requested",
      scope: threadScope(),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({
        direction: "outbound",
        source: "tell",
        initiator: "user",
        request: { method: "turn/start", params: {} },
        requestId: clientRequestId,
        senderThreadId: null,
        input: [{ type: "text", text: `User message ${turn}`, mentions: [] }],
        target: turn === 1 ? { kind: "thread-start" } : { kind: "new-turn" },
        execution,
      }),
    });
    push({
      threadId: thread.id,
      type: "turn/started",
      scope: turnScope(turnId),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({}),
    });
    push({
      threadId: thread.id,
      type: "turn/input/accepted",
      scope: turnScope(turnId),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({ clientRequestId }),
    });
    for (let item = 0; item < fillerItemsPerTurn; item += 1) {
      push({
        threadId: thread.id,
        type: "item/completed",
        scope: turnScope(turnId),
        providerThreadId,
        itemId: `${turnId}-item-${item}`,
        itemKind: "agentMessage",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "agentMessage",
            id: `${turnId}-item-${item}`,
            text: `Turn ${turn} item ${item}`,
          },
        }),
      });
    }
    const changes = [
      {
        path: "src/a.ts",
        kind: "update",
        diff: `@@ -1 +1 @@\n-old\n+${turnId}`,
      },
    ];
    for (const type of ["item/started", "item/completed"] as const) {
      push({
        threadId: thread.id,
        type,
        scope: turnScope(turnId),
        providerThreadId,
        itemId: reusedItemId,
        itemKind: "fileChange",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "fileChange",
            id: reusedItemId,
            changes,
            status: type === "item/completed" ? "completed" : "pending",
            approvalStatus: null,
          },
        }),
      });
    }
  }
  insertEvents(db, noopNotifier, events);
}

function walkAllFileChangeDiffs(
  db: DbConnection,
  thread: Thread,
  eventBudget: number,
): string[] {
  const diffsByPage: string[][] = [];
  let cursor: TimelinePaginationCursor | null = null;
  for (let page = 0; page < 200; page += 1) {
    const response: ThreadTimelineWindow = buildThreadTimelineWithProfile(
      db,
      thread,
      {
        completedTurnDisplay: "collapse",
        eventBudget,
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
        page: cursor
          ? { kind: "older", beforeCursor: cursor, segmentLimit: 20 }
          : { kind: "latest", segmentLimit: 20 },
      },
    ).response;
    diffsByPage.push(
      response.rows
        .filter((row) => row.kind === "work" && row.workKind === "file-change")
        .map((row) =>
          row.kind === "work" && row.workKind === "file-change"
            ? (row.change.diff ?? "")
            : "",
        ),
    );
    if (response.timelinePage.olderCursor === null) {
      break;
    }
    cursor = response.timelinePage.olderCursor;
    expect(cursor).not.toBeNull();
  }
  return diffsByPage.reverse().flat();
}

interface WalkResult {
  pages: number;
  userMessages: string[];
}

function walkAllPages(
  db: DbConnection,
  thread: Thread,
  eventBudget: number,
): WalkResult {
  const messagesByPage: string[][] = [];
  const seenCursors = new Set<string>();
  let cursor: TimelinePaginationCursor | null = null;
  let pages = 0;

  for (;;) {
    const response: ThreadTimelineWindow = buildThreadTimelineWithProfile(
      db,
      thread,
      {
        completedTurnDisplay: "collapse",
        eventBudget,
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
        page: cursor
          ? { kind: "older", beforeCursor: cursor, segmentLimit: 20 }
          : { kind: "latest", segmentLimit: 20 },
      },
    ).response;
    pages += 1;
    messagesByPage.push(
      response.rows
        .filter((row) => row.kind === "conversation" && row.role === "user")
        .map((row) => row.id),
    );
    if (response.timelinePage.olderCursor === null) {
      break;
    }
    const next = response.timelinePage.olderCursor;
    expect(
      next,
      `page ${pages} reported older rows but no cursor`,
    ).not.toBeNull();
    const key = `${next!.anchorSeq}:${next!.anchorId}`;
    expect(seenCursors.has(key), `cursor loop at ${key}`).toBe(false);
    seenCursors.add(key);
    cursor = next;
    expect(pages).toBeLessThan(200);
  }
  return { pages, userMessages: messagesByPage.reverse().flat() };
}

describe("timeline event budget", () => {
  it("walks arbitrary event windows without any request hints", () => {
    const { db, thread } = setup();
    try {
      insertEvents(
        db,
        noopNotifier,
        Array.from({ length: 40 }, (_, index) => ({
          threadId: thread.id,
          sequence: index * 3 + 1,
          type: "system/operation" as const,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            operation: "fixture_output",
            status: "completed",
            operationId: `output-${index}`,
            message: `Output ${index}`,
          }),
        })),
      );
      const options = {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
      } as const;
      const full = buildThreadTimelineWithProfile(db, thread, {
        ...options,
        eventBudget: LARGE_BUDGET,
        page: { kind: "latest", segmentLimit: 20 },
      }).response;
      let rows: TimelineRow[] = [];
      let cursor: TimelinePaginationCursor | null = null;
      const seen = new Set<string>();
      do {
        const page: ThreadTimelineWindow = buildThreadTimelineWithProfile(
          db,
          thread,
          {
            ...options,
            eventBudget: 5,
            page: cursor
              ? { kind: "older", beforeCursor: cursor, segmentLimit: 20 }
              : { kind: "latest", segmentLimit: 20 },
          },
        ).response;
        expect(page.rows.length).toBeGreaterThan(0);
        expect(page.rows.length).toBeLessThanOrEqual(5);
        rows = prependOlderTimelineRows({
          loadedRows: rows,
          olderRows: page.rows,
        });
        cursor = page.timelinePage.olderCursor;
        if (cursor !== null) {
          expect(seen.has(cursor.anchorId)).toBe(false);
          seen.add(cursor.anchorId);
          expect(seen.size).toBeLessThan(40);
        }
      } while (cursor !== null);
      expect(rows).toEqual(full.rows);
      expect(rows).toHaveLength(40);
    } finally {
      db.$client.close();
    }
  });

  it("skips windows containing only hidden requests without losing their earlier visible row", () => {
    const { db, thread } = setup();
    try {
      insertTurns(db, thread, 1, 1);
      insertEvents(
        db,
        noopNotifier,
        Array.from({ length: 40 }, (_, index) => ({
          threadId: thread.id,
          sequence: index + 5,
          type: "client/turn/requested" as const,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            direction: "outbound",
            source: "tell",
            initiator: "system",
            request: { method: "turn/start", params: {} },
            requestId: requestId(index + 2),
            senderThreadId: null,
            input: [{ type: "text", text: "hidden", visibility: "agent-only" }],
            target: { kind: "new-turn" },
            execution,
          }),
        })),
      );
      const options = {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
      } as const;
      const full = buildThreadTimelineWithProfile(db, thread, {
        ...options,
        eventBudget: LARGE_BUDGET,
        page: { kind: "latest", segmentLimit: 100 },
      }).response;
      const latest = buildThreadTimelineWithProfile(db, thread, {
        ...options,
        eventBudget: 10,
        page: { kind: "latest", segmentLimit: 10 },
      }).response;
      expect(latest.rows).toEqual(full.rows);
      expect(latest.rows.length).toBeGreaterThan(0);
      expect(latest.timelinePage.olderCursor).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("preserves canonical rows through the client merge with tiny event windows", () => {
    const { db, thread } = setup();
    insertTurns(db, thread, 3, [10, 120, 10]);
    const options = {
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      includeNestedRows: true,
      maxInlineOutputChars: null,
      maxSeq: 0,
    } as const;
    const canonical = buildThreadTimelineWithProfile(db, thread, {
      completedTurnDisplay: "collapse",
      ...options,
      eventBudget: LARGE_BUDGET,
      page: { kind: "latest", segmentLimit: 100 },
    }).response;
    let rows: TimelineRow[] = [];
    let cursor: TimelinePaginationCursor | null = null;
    for (let index = 0; index < 200; index += 1) {
      const response: ThreadTimelineWindow = buildThreadTimelineWithProfile(
        db,
        thread,
        {
          completedTurnDisplay: "collapse",
          ...options,
          eventBudget: 5,
          page: cursor
            ? { kind: "older", beforeCursor: cursor, segmentLimit: 1 }
            : { kind: "latest", segmentLimit: 1 },
        },
      ).response;
      rows = prependOlderTimelineRows({
        loadedRows: rows,
        olderRows: response.rows,
      });
      cursor = response.timelinePage.olderCursor;
      if (cursor === null) break;
    }
    expect(cursor).toBeNull();
    expect(rows).toEqual(canonical.rows);
    db.$client.close();
  });

  it("excludes later appends and continues endpoint pagination after an edit", async () => {
    const harness = await createTestAppHarness({
      featureFlags: { ...defaultFeatureFlags, timelineWindowEventBudget: 5 },
    });
    try {
      const { db, thread } = setup(harness.db);
      insertTurns(db, thread, 3, [10, 40, 10]);
      const read = async (query: string) => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/timeline?includeNestedRows=true&segmentLimit=1&${query}`,
        );
        expect(response.status).toBe(200);
        return threadTimelineResponseSchema.parse(await response.json());
      };
      const expected = buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: 32_000,
        maxSeq: 0,
        eventBudget: LARGE_BUDGET,
        page: { kind: "latest", segmentLimit: 100 },
      }).response.rows;
      const latest = await read("");
      const originalCursor = latest.timelinePage.olderCursor!;
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: latest.maxSeq + 1,
          type: "item/completed",
          scope: turnScope("turn-1"),
          providerThreadId,
          itemId: "late-response",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              type: "agentMessage",
              id: "late-response",
              text: "A late response",
            },
          }),
        },
      ]);
      let rows = latest.rows;
      let cursor: TimelinePaginationCursor | null = originalCursor;
      let pages = 1;
      while (cursor) {
        const older = await read(
          new URLSearchParams({
            beforeAnchorSeq: String(cursor.anchorSeq),
            beforeAnchorId: cursor.anchorId,
          }).toString(),
        );
        expect(older.maxSeq).toBe(latest.maxSeq);
        expect(older.timelinePage.historySnapshot).toBe(
          latest.timelinePage.historySnapshot,
        );
        rows = prependOlderTimelineRows({
          olderRows: older.rows,
          loadedRows: rows,
        });
        cursor = older.timelinePage.olderCursor;
        expect(++pages).toBeLessThan(100);
      }
      expect(rows).toEqual(expected);
      expect(pages).toBeGreaterThan(3);
      const current = buildLoadedTimelineState({
        latestWindowEndSequence: latest.maxSeq,
        latestRows: rows,
        olderCursor: null,
        surfaceKey: thread.id,
        historySnapshot: latest.timelinePage.historySnapshot,
      });
      const live = await read("");
      expect(
        mergeLoadedTimelineWithLatest({
          current,
          latestTimeline: live,
          surfaceKey: thread.id,
        }).rows,
      ).toEqual(
        buildThreadTimelineWithProfile(db, thread, {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          includeDiagnosticOperations: false,
          compactionOfferEnabled: false,
          summarizeShellCommands: true,
          includeNestedRows: true,
          maxInlineOutputChars: 32_000,
          maxSeq: 0,
          eventBudget: LARGE_BUDGET,
          page: { kind: "latest", segmentLimit: 100 },
        }).response.rows,
      );
      db.$client
        .prepare(
          "UPDATE events SET data = json_set(data, '$.item.text', 'Edited response') WHERE thread_id = ? AND item_id = ?",
        )
        .run(thread.id, "turn-1-item-0");
      const stale = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline?includeNestedRows=true&${new URLSearchParams({ beforeAnchorSeq: String(originalCursor.anchorSeq), beforeAnchorId: originalCursor.anchorId })}`,
      );
      expect(stale.status).toBe(200);
      const continued = threadTimelineResponseSchema.parse(await stale.json());
      expect(continued.timelinePage.historySnapshot).toBe(
        latest.timelinePage.historySnapshot,
      );
      db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
        .run(thread.id, originalCursor.anchorSeq);
      const missingAnchor = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline?includeNestedRows=true&segmentLimit=2&${new URLSearchParams({ beforeAnchorSeq: String(originalCursor.anchorSeq), beforeAnchorId: originalCursor.anchorId })}`,
      );
      expect(missingAnchor.status).toBe(400);
      expect(await missingAnchor.text()).toContain("no longer available");
    } finally {
      await harness.cleanup();
    }
  });

  it("keeps walked history when a latest refresh only appends to the newest group", async () => {
    const harness = await createTestAppHarness({
      featureFlags: { ...defaultFeatureFlags, timelineWindowEventBudget: 5 },
    });
    try {
      const { db, thread } = setup(harness.db);
      insertTurns(db, thread, 3, [10, 40, 10]);
      const read = async (query: string) => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/timeline?includeNestedRows=true&segmentLimit=1&${query}`,
        );
        expect(response.status).toBe(200);
        return threadTimelineResponseSchema.parse(await response.json());
      };
      const latest = await read("");
      let rows = latest.rows;
      let cursor: TimelinePaginationCursor | null =
        latest.timelinePage.olderCursor;
      let pages = 1;
      while (cursor) {
        const older = await read(
          new URLSearchParams({
            beforeAnchorSeq: String(cursor.anchorSeq),
            beforeAnchorId: cursor.anchorId,
          }).toString(),
        );
        rows = prependOlderTimelineRows({
          olderRows: older.rows,
          loadedRows: rows,
        });
        cursor = older.timelinePage.olderCursor;
        expect(++pages).toBeLessThan(100);
      }
      expect(pages).toBeGreaterThan(3);
      const current = buildLoadedTimelineState({
        latestWindowEndSequence: latest.maxSeq,
        latestRows: rows,
        olderCursor: null,
        surfaceKey: thread.id,
        historySnapshot: latest.timelinePage.historySnapshot,
      });
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: latest.maxSeq + 1,
          type: "item/completed",
          scope: turnScope("turn-3"),
          providerThreadId,
          itemId: "streamed-response",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              type: "agentMessage",
              id: "streamed-response",
              text: "A streamed response",
            },
          }),
        },
      ]);

      const live = await read("");

      expect(live.timelinePage.historySnapshot).not.toBe(
        latest.timelinePage.historySnapshot,
      );
      expect(live.timelinePage.olderRowsSourceSeqEnd ?? 0).toBeLessThanOrEqual(
        latest.maxSeq,
      );
      expect(
        mergeLoadedTimelineWithLatest({
          current,
          latestTimeline: live,
          surfaceKey: thread.id,
        }).rows,
      ).toEqual(
        buildThreadTimelineWithProfile(db, thread, {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          includeDiagnosticOperations: false,
          compactionOfferEnabled: false,
          summarizeShellCommands: true,
          includeNestedRows: true,
          maxInlineOutputChars: 32_000,
          maxSeq: 0,
          eventBudget: LARGE_BUDGET,
          page: { kind: "latest", segmentLimit: 100 },
        }).response.rows,
      );
    } finally {
      await harness.cleanup();
    }
  });

  it.each([
    { changedRows: "an older group", turns: [1, 2] },
    {
      changedRows: "the omitted start of the newest group",
      turns: [1],
    },
  ])(
    "merges a late completion that changes $changedRows",
    async ({ turns }) => {
      const harness = await createTestAppHarness({
        featureFlags: { ...defaultFeatureFlags, timelineWindowEventBudget: 5 },
      });
      try {
        const { db, thread } = setup(harness.db);
        type EventInput = Parameters<typeof insertEvents>[2][number];
        const events: EventInput[] = [];
        const push = (event: Omit<EventInput, "sequence">): void => {
          events.push({ ...event, sequence: events.length + 1 });
        };
        const command = (
          status: "pending" | "completed",
        ): Omit<EventInput, "sequence"> => ({
          threadId: thread.id,
          type: status === "pending" ? "item/started" : "item/completed",
          scope: turnScope("turn-1"),
          providerThreadId,
          itemId: "call-1",
          itemKind: "commandExecution",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              type: "commandExecution",
              id: "call-1",
              command: "npm run dev",
              cwd: "/tmp/test",
              status,
              approvalStatus: null,
              ...(status === "completed"
                ? { exitCode: 0, aggregatedOutput: "dev server exited" }
                : {}),
            },
          }),
        });
        for (const turn of turns) {
          const turnId = `turn-${turn}`;
          push({
            threadId: thread.id,
            type: "client/turn/requested",
            scope: threadScope(),
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            data: JSON.stringify({
              direction: "outbound",
              source: "tell",
              initiator: "user",
              request: { method: "turn/start", params: {} },
              requestId: requestId(turn),
              senderThreadId: null,
              input: [
                { type: "text", text: `User message ${turn}`, mentions: [] },
              ],
              target:
                turn === 1 ? { kind: "thread-start" } : { kind: "new-turn" },
              execution,
            }),
          });
          for (const type of ["turn/started", "turn/input/accepted"] as const) {
            push({
              threadId: thread.id,
              type,
              scope: turnScope(turnId),
              providerThreadId,
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: JSON.stringify(
                type === "turn/started"
                  ? {}
                  : { clientRequestId: requestId(turn) },
              ),
            });
          }
          if (turn === 1) push(command("pending"));
          for (let item = 0; item < 10; item += 1) {
            push({
              threadId: thread.id,
              type: "item/completed",
              scope: turnScope(turnId),
              providerThreadId,
              itemId: `${turnId}-item-${item}`,
              itemKind: "agentMessage",
              parentToolCallId: null,
              data: JSON.stringify({
                item: {
                  type: "agentMessage",
                  id: `${turnId}-item-${item}`,
                  text: `Turn ${turn} item ${item}`,
                },
              }),
            });
          }
        }
        insertEvents(db, noopNotifier, events);
        const read = async (query: string) => {
          const response = await harness.app.request(
            `/api/v1/threads/${thread.id}/timeline?segmentLimit=1&${query}`,
          );
          expect(response.status).toBe(200);
          return threadTimelineResponseSchema.parse(await response.json());
        };
        const latest = await read("");
        let rows = latest.rows;
        let cursor: TimelinePaginationCursor | null =
          latest.timelinePage.olderCursor;
        while (cursor) {
          const older = await read(
            new URLSearchParams({
              beforeAnchorSeq: String(cursor.anchorSeq),
              beforeAnchorId: cursor.anchorId,
            }).toString(),
          );
          rows = prependOlderTimelineRows({
            olderRows: older.rows,
            loadedRows: rows,
          });
          cursor = older.timelinePage.olderCursor;
        }
        expect(rows.length).toBeGreaterThan(latest.rows.length);
        insertEvents(db, noopNotifier, [
          { ...command("completed"), sequence: latest.maxSeq + 1 },
        ]);

        const live = await read("");

        expect(
          live.timelinePage.olderRowsSourceSeqEnd ?? 0,
        ).toBeLessThanOrEqual(latest.maxSeq);
        const merged = mergeLoadedTimelineWithLatest({
          current: buildLoadedTimelineState({
            latestWindowEndSequence: latest.maxSeq,
            latestRows: rows,
            olderCursor: null,
            surfaceKey: thread.id,
            historySnapshot: latest.timelinePage.historySnapshot,
          }),
          latestTimeline: live,
          surfaceKey: thread.id,
        });
        expect(merged.rows.map((row) => row.id)).toEqual(
          rows.map((row) => row.id),
        );
        expect(merged.olderCursor).toBeNull();
        let reloadedRows = merged.rows;
        let reloadCursor = merged.olderCursor;
        while (reloadCursor) {
          const older = await read(
            new URLSearchParams({
              beforeAnchorSeq: String(reloadCursor.anchorSeq),
              beforeAnchorId: reloadCursor.anchorId,
            }).toString(),
          );
          reloadedRows = prependOlderTimelineRows({
            olderRows: older.rows,
            loadedRows: reloadedRows,
          });
          reloadCursor = older.timelinePage.olderCursor;
        }
        expect(reloadedRows).toEqual(
          buildThreadTimelineWithProfile(db, thread, {
            completedTurnDisplay: "collapse",
            includeClearedContextHistory: false,
            includeDiagnosticOperations: false,
            compactionOfferEnabled: false,
            summarizeShellCommands: true,
            includeNestedRows: false,
            maxInlineOutputChars: 32_000,
            maxSeq: 0,
            eventBudget: LARGE_BUDGET,
            page: { kind: "latest", segmentLimit: 100 },
          }).response.rows,
        );
      } finally {
        await harness.cleanup();
      }
    },
  );

  it.each(["steer", "new-turn"] as const)(
    "keeps walked history while a background subagent streams under a later %s message",
    async (secondMessage) => {
      const harness = await createTestAppHarness();
      try {
        const { db, thread } = setup(harness.db);
        type EventInput = Parameters<typeof insertEvents>[2][number];
        let sequence = 0;
        const event = (
          type: EventInput["type"],
          scope: EventInput["scope"],
          fields: Partial<EventInput> = {},
        ): EventInput => ({
          threadId: thread.id,
          sequence: ++sequence,
          type,
          scope,
          providerThreadId,
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: "{}",
          ...fields,
        });
        const delegationId = "turn-1-delegation";
        const backgroundTaskId = "background-task";
        const backgroundTask = (progress: number) =>
          JSON.stringify({
            item: {
              type: "backgroundTask",
              id: backgroundTaskId,
              familyId: "background-audit",
              taskType: "local_agent",
              description: "Background audit",
              status: "pending",
              taskStatus: "running",
              skipTranscript: false,
              foreground: false,
              usage: {
                totalTokens: progress,
                toolUses: progress,
                durationMs: 0,
              },
              parentToolCallId: delegationId,
            },
          });
        const delegation = (status: "pending" | "completed") =>
          JSON.stringify({
            item: {
              type: "delegation",
              id: delegationId,
              childRef: "toolu_background",
              label: "Background audit",
              status,
              background: true,
            },
          });
        const message = (
          id: string,
          parentToolCallId: string | null = null,
          turnId = "turn-1",
        ): EventInput =>
          event("item/completed", turnScope(turnId), {
            itemId: id,
            itemKind: "agentMessage",
            parentToolCallId,
            data: JSON.stringify({
              item: {
                type: "agentMessage",
                id,
                text: id,
                ...(parentToolCallId === null ? {} : { parentToolCallId }),
              },
            }),
          });
        const request = (turn: number): EventInput[] => {
          const turnId =
            turn === 2 && secondMessage === "steer" ? "turn-1" : `turn-${turn}`;
          return [
            event("client/turn/requested", threadScope(), {
              providerThreadId: null,
              data: JSON.stringify({
                direction: "outbound",
                source: "tell",
                initiator: "user",
                request: { method: "turn/start", params: {} },
                requestId: requestId(turn),
                senderThreadId: null,
                input: [{ type: "text", text: `User ${turn}`, mentions: [] }],
                target:
                  turn === 1
                    ? { kind: "thread-start" }
                    : secondMessage === "steer"
                      ? { kind: "steer", expectedTurnId: "turn-1" }
                      : { kind: "new-turn" },
                execution,
              }),
            }),
            ...(turnId === `turn-${turn}`
              ? [event("turn/started", turnScope(turnId))]
              : []),
            event("turn/input/accepted", turnScope(turnId), {
              data: JSON.stringify({ clientRequestId: requestId(turn) }),
            }),
          ];
        };
        insertEvents(db, noopNotifier, [
          ...request(1),
          event("item/started", turnScope("turn-1"), {
            itemId: delegationId,
            itemKind: "delegation",
            data: delegation("pending"),
          }),
          event("item/delegation/completed", threadScope(), {
            itemId: delegationId,
            itemKind: "delegation",
            data: delegation("completed"),
          }),
          event("item/started", turnScope("turn-1"), {
            itemId: backgroundTaskId,
            itemKind: "backgroundTask",
            parentToolCallId: delegationId,
            data: backgroundTask(0),
          }),
          message("turn-1-message"),
          ...request(2),
          message(
            "turn-2-message",
            null,
            secondMessage === "steer" ? "turn-1" : "turn-2",
          ),
        ]);
        const read = async (query = "") => {
          const response = await harness.app.request(
            `/api/v1/threads/${thread.id}/timeline?segmentLimit=1&${query}`,
          );
          expect(response.status).toBe(200);
          return threadTimelineResponseSchema.parse(await response.json());
        };
        const readDelta = async (afterTag: string) => {
          const response = await harness.app.request(
            `/api/v1/threads/${thread.id}/timeline?segmentLimit=1&afterTag=${afterTag}`,
          );
          expect(response.status).toBe(200);
          return threadTimelineReadResponseSchema.parse(await response.json());
        };
        const walk = async (latest: ThreadTimelineResponse) => {
          let rows = latest.rows;
          let cursor = latest.timelinePage.olderCursor;
          while (cursor) {
            const older = await read(
              `beforeAnchorSeq=${cursor.anchorSeq}&beforeAnchorId=${cursor.anchorId}`,
            );
            rows = prependOlderTimelineRows({
              olderRows: older.rows,
              loadedRows: rows,
            });
            cursor = older.timelinePage.olderCursor;
          }
          return rows;
        };
        const latest = await read();
        let current = buildLoadedTimelineState({
          latestWindowEndSequence: latest.maxSeq,
          latestRows: await walk(latest),
          olderCursor: null,
          surfaceKey: thread.id,
          historySnapshot: latest.timelinePage.historySnapshot,
        });
        expect(current.rows.length).toBeGreaterThan(latest.rows.length);

        let previous = latest;
        for (const progress of [1, 2]) {
          insertEvents(db, noopNotifier, [
            message(`subagent-${progress}`, delegationId),
            event("item/backgroundTask/progress", threadScope(), {
              itemId: backgroundTaskId,
              itemKind: "backgroundTask",
              parentToolCallId: delegationId,
              data: backgroundTask(progress),
            }),
          ]);
          const response = await readDelta(previous.tag);
          if (!isThreadTimelineDelta(response)) {
            throw new Error("expected a timeline delta");
          }
          const live = applyThreadTimelineDelta(previous, response);
          if (live === null) {
            throw new Error("expected the delta to apply");
          }
          previous = live;
          expect(live.timelinePage.olderRowUpdates?.length).toBeGreaterThan(0);
          current = mergeLoadedTimelineWithLatest({
            current,
            latestTimeline: live,
            surfaceKey: thread.id,
          });
          expect(current.olderCursor).toBeNull();
          expect(current.rows).toEqual(await walk(live));
        }
      } finally {
        await harness.cleanup();
      }
    },
  );

  it("preserves canonical content under a tiny response byte budget", () => {
    const { db, thread } = setup();
    try {
      insertTurns(db, thread, 3, [2, 30, 2]);
      const options = {
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
        eventBudget: LARGE_BUDGET,
      } as const;
      const canonical = buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        ...options,
        page: { kind: "latest", segmentLimit: 100 },
      }).response;
      let rows: TimelineRow[] = [];
      let cursor: TimelinePaginationCursor | null = null;
      let pages = 0;
      do {
        const response: ThreadTimelineWindow = buildThreadTimelineWithProfile(
          db,
          thread,
          {
            completedTurnDisplay: "collapse",
            ...options,
            responseByteBudget: 512,
            page: cursor
              ? { kind: "older", beforeCursor: cursor, segmentLimit: 2 }
              : { kind: "latest", segmentLimit: 2 },
          },
        ).response;
        rows = prependOlderTimelineRows({
          loadedRows: rows,
          olderRows: response.rows,
        });
        cursor = response.timelinePage.olderCursor;
        expect(++pages).toBeLessThan(100);
      } while (cursor);
      expect(rows).toEqual(canonical.rows);
      expect(pages).toBeGreaterThan(3);
    } finally {
      db.$client.close();
    }
  });

  it("continues after suffix replacement but rejects a deleted cursor anchor", () => {
    const { db, thread } = setup();
    try {
      insertTurns(db, thread, 3, 2);
      const options = {
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
        eventBudget: 1,
      } as const;
      const latest = buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        ...options,
        page: { kind: "latest", segmentLimit: 1 },
      }).response;
      const beforeCursor = latest.timelinePage.olderCursor!;
      const copy = createConnection(db.$client.serialize());
      try {
        expect(
          buildThreadTimelineWithProfile(copy, thread, {
            completedTurnDisplay: "collapse",
            ...options,
            page: { kind: "older", beforeCursor, segmentLimit: 1 },
          }).response.timelinePage.historySnapshot,
        ).toBe(latest.timelinePage.historySnapshot);
      } finally {
        copy.$client.close();
      }
      db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
        .run(thread.id, latest.maxSeq);
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: latest.maxSeq,
          type: "item/completed",
          scope: turnScope("turn-3"),
          providerThreadId,
          itemId: "replacement",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              type: "agentMessage",
              id: "replacement",
              text: "Replacement",
            },
          }),
        },
      ]);
      const continued = buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        ...options,
        page: { kind: "older", beforeCursor, segmentLimit: 1 },
      }).response;
      expect(continued.timelinePage.historySnapshot).toBe(
        latest.timelinePage.historySnapshot,
      );
      db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence >= ?")
        .run(thread.id, beforeCursor.anchorSeq);
      expect(
        () =>
          buildThreadTimelineWithProfile(db, thread, {
            completedTurnDisplay: "collapse",
            ...options,
            page: { kind: "older", beforeCursor, segmentLimit: 1 },
          }).response,
      ).toThrow(/no longer available/);
    } finally {
      db.$client.close();
    }
  });

  it("reaches every user message that the unbudgeted build reaches", () => {
    const { db, thread } = setup();
    insertTurns(db, thread, 12, 60);

    const unbudgeted = walkAllPages(db, thread, LARGE_BUDGET);
    const budgeted = walkAllPages(db, thread, 150);

    expect(budgeted.userMessages).toEqual(unbudgeted.userMessages);
    expect(budgeted.userMessages).toHaveLength(12);
    expect(unbudgeted.pages).toBe(1);
    expect(budgeted.pages).toBeGreaterThan(1);
  });

  it("reports older rows when the budget truncates a window that fits in segmentLimit", () => {
    const { db, thread } = setup();
    insertTurns(db, thread, 8, 40);

    const unbudgeted = buildThreadTimelineWithProfile(db, thread, {
      completedTurnDisplay: "collapse",
      eventBudget: LARGE_BUDGET,
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      includeNestedRows: true,
      maxInlineOutputChars: null,
      maxSeq: 0,
      page: { kind: "latest", segmentLimit: 20 },
    }).response;
    expect(unbudgeted.timelinePage.olderCursor).toBeNull();

    const budgeted = buildThreadTimelineWithProfile(db, thread, {
      completedTurnDisplay: "collapse",
      eventBudget: 100,
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      includeNestedRows: true,
      maxInlineOutputChars: null,
      maxSeq: 0,
      page: { kind: "latest", segmentLimit: 20 },
    }).response;
    expect(budgeted.timelinePage.returnedSegmentCount).toBeLessThan(
      unbudgeted.timelinePage.returnedSegmentCount,
    );
    expect(budgeted.timelinePage.olderCursor).not.toBeNull();
  });

  it.each(["agent-only", "empty", "mixed"])(
    "walks across a %s request accepted into an earlier visible turn",
    (visibility) => {
      const { db, thread } = setup();
      insertTurns(db, thread, 1, 1);
      const clientRequestId = requestId(2);
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 5,
          type: "client/turn/requested",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            direction: "outbound",
            source: "tell",
            initiator: "system",
            request: { method: "turn/start", params: {} },
            requestId: clientRequestId,
            senderThreadId: null,
            input:
              visibility === "empty"
                ? []
                : [
                    {
                      type: "text",
                      text: "Hidden workflow update",
                      visibility: "agent-only",
                    },
                    ...(visibility === "mixed"
                      ? [{ type: "text", text: "Visible workflow update" }]
                      : []),
                  ],
            target: { kind: "new-turn" },
            execution,
          }),
        },
        {
          threadId: thread.id,
          sequence: 6,
          type: "turn/input/accepted",
          scope: turnScope("turn-1"),
          providerThreadId,
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ clientRequestId }),
        },
        {
          threadId: thread.id,
          sequence: 7,
          type: "item/completed",
          scope: turnScope("turn-1"),
          providerThreadId,
          itemId: "workflow-response",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              type: "agentMessage",
              id: "workflow-response",
              text: "Visible response",
            },
          }),
        },
      ]);

      const response = buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        eventBudget: 2,
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
        page: { kind: "latest", segmentLimit: 20 },
      }).response;

      expect(response.rows.length).toBeGreaterThan(0);
      expect(
        response.rows.some(
          (row) =>
            row.kind === "conversation" &&
            row.role === "assistant" &&
            row.text === "Visible response",
        ),
      ).toBe(true);
      expect(response.timelinePage.olderCursor).not.toBeNull();
      const options = {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 0,
      } as const;
      const canonical = buildThreadTimelineWithProfile(db, thread, {
        ...options,
        eventBudget: LARGE_BUDGET,
        page: { kind: "latest", segmentLimit: 20 },
      }).response;
      let rows = response.rows;
      let cursor = response.timelinePage.olderCursor;
      let pages = 1;
      while (cursor !== null) {
        const older = buildThreadTimelineWithProfile(db, thread, {
          ...options,
          eventBudget: 2,
          page: { kind: "older", beforeCursor: cursor, segmentLimit: 20 },
        }).response;
        rows = prependOlderTimelineRows({
          loadedRows: rows,
          olderRows: older.rows,
        });
        cursor = older.timelinePage.olderCursor;
        expect(++pages).toBeLessThan(10);
      }
      expect(rows).toEqual(canonical.rows);
      db.$client.close();
    },
  );

  it("still renders a single turn larger than the whole budget", () => {
    const { db, thread } = setup();
    insertTurns(db, thread, 3, [10, 400, 10]);

    const budgeted = buildThreadTimelineWithProfile(db, thread, {
      completedTurnDisplay: "collapse",
      eventBudget: 50,
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      includeNestedRows: true,
      maxInlineOutputChars: null,
      maxSeq: 0,
      page: { kind: "latest", segmentLimit: 20 },
    }).response;
    expect(budgeted.timelinePage.returnedSegmentCount).toBeGreaterThanOrEqual(
      1,
    );
    expect(budgeted.rows.length).toBeGreaterThan(0);

    expect(walkAllPages(db, thread, 50).userMessages).toEqual(
      walkAllPages(db, thread, LARGE_BUDGET).userMessages,
    );
  });

  it("keeps one file change per turn when turns reuse a file-change item id", () => {
    const { db, thread } = setup();
    insertTurnsWithReusedFileChangeItemId(db, thread, 3, 8);

    const unbudgeted = walkAllFileChangeDiffs(db, thread, LARGE_BUDGET);
    expect(unbudgeted).toEqual([
      "@@ -1 +1 @@\n-old\n+turn-1",
      "@@ -1 +1 @@\n-old\n+turn-2",
      "@@ -1 +1 @@\n-old\n+turn-3",
    ]);
    expect(walkAllFileChangeDiffs(db, thread, 10)).toEqual(unbudgeted);
  });

  it("leaves a thread that fits inside the budget byte-identical", () => {
    const { db, thread } = setup();
    insertTurns(db, thread, 4, 5);

    const page = { kind: "latest", segmentLimit: 20 } as const;
    const options = {
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      includeNestedRows: true,
      maxInlineOutputChars: null,
      maxSeq: 0,
      page,
    };
    expect(
      buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        ...options,
        eventBudget: 1_500,
      }).response,
    ).toEqual(
      buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        ...options,
        eventBudget: LARGE_BUDGET,
      }).response,
    );
  });
});

it("does not decode unrelated turn history for a one-group page", () => {
  const { db, thread } = setup();
  insertTurns(db, thread, 200, 3);
  const { response, profile } = buildThreadTimelineWithProfile(db, thread, {
    completedTurnDisplay: "collapse",
    eventBudget: 1500,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    compactionOfferEnabled: false,
    summarizeShellCommands: true,
    maxInlineOutputChars: 32000,
    maxSeq: 0,
    page: { kind: "latest", segmentLimit: 1 },
  });
  expect(
    response.rows.some(
      (row) =>
        row.kind === "conversation" &&
        row.role === "user" &&
        row.text === "User message 200",
    ),
  ).toBe(true);
  expect(profile.decodedEventCount).toBeLessThan(20);
  db.$client.close();
});

it("resolves acceptance after the next conversation boundary", () => {
  const { db, thread } = setup();
  insertTurns(db, thread, 3, 1);
  db.$client
    .prepare(
      "UPDATE events SET sequence = sequence + 1000 WHERE thread_id = ? AND turn_id = 'turn-1'",
    )
    .run(thread.id);
  const expected = buildThreadTimelineWithProfile(db, thread, {
    completedTurnDisplay: "collapse",
    eventBudget: LARGE_BUDGET,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    compactionOfferEnabled: false,
    summarizeShellCommands: true,
    maxInlineOutputChars: 32000,
    maxSeq: 0,
    page: { kind: "latest", segmentLimit: 100 },
  }).response;
  let page = buildThreadTimelineWithProfile(db, thread, {
    completedTurnDisplay: "collapse",
    eventBudget: 5,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    compactionOfferEnabled: false,
    summarizeShellCommands: true,
    maxInlineOutputChars: 32000,
    maxSeq: 0,
    page: { kind: "latest", segmentLimit: 1 },
  }).response;
  let rows = page.rows;
  for (let count = 0; page.timelinePage.olderCursor !== null; count++) {
    expect(count).toBeLessThan(20);
    page = buildThreadTimelineWithProfile(db, thread, {
      completedTurnDisplay: "collapse",
      eventBudget: 5,
      includeClearedContextHistory: false,
      includeDiagnosticOperations: false,
      compactionOfferEnabled: false,
      summarizeShellCommands: true,
      maxInlineOutputChars: 32000,
      maxSeq: 0,
      page: {
        kind: "older",
        segmentLimit: 1,
        beforeCursor: page.timelinePage.olderCursor,
      },
    }).response;
    rows = prependOlderTimelineRows({ loadedRows: rows, olderRows: page.rows });
  }
  expect(rows).toEqual(expected.rows);
  db.$client.close();
});

it("keeps a pending steer off every page and on the latest page until the turn accepts it", () => {
  const { db, thread: idleThread } = setup();
  try {
    insertTurns(db, idleThread, 3, 4);
    db.$client
      .prepare("UPDATE threads SET status = 'active' WHERE id = ?")
      .run(idleThread.id);
    const thread: Thread = { ...idleThread, status: "active" };
    const runningTurn = "turn-4";
    const steerRequestId = requestId(99);
    let sequence = 3 * (3 + 4);
    const turnEvent = (
      type: "turn/started" | "turn/input/accepted",
      data: object,
    ) => ({
      threadId: thread.id,
      sequence: ++sequence,
      type,
      scope: turnScope(runningTurn),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify(data),
    });
    const agentMessage = (item: number) => ({
      threadId: thread.id,
      sequence: ++sequence,
      type: "item/completed" as const,
      scope: turnScope(runningTurn),
      providerThreadId,
      itemId: `${runningTurn}-item-${item}`,
      itemKind: "agentMessage" as const,
      parentToolCallId: null,
      data: JSON.stringify({
        item: {
          type: "agentMessage",
          id: `${runningTurn}-item-${item}`,
          text: `Running item ${item}`,
        },
      }),
    });
    insertEvents(db, noopNotifier, [
      turnEvent("turn/started", {}),
      agentMessage(0),
      {
        threadId: thread.id,
        sequence: ++sequence,
        type: "client/turn/requested",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({
          direction: "outbound",
          source: "tell",
          initiator: "user",
          request: { method: "turn/start", params: {} },
          requestId: steerRequestId,
          senderThreadId: null,
          input: [{ type: "text", text: "Steer while running", mentions: [] }],
          target: { kind: "steer", expectedTurnId: runningTurn },
          execution,
        }),
      },
      agentMessage(1),
      agentMessage(2),
    ]);
    const build = (
      eventBudget: number,
      page: Parameters<typeof buildThreadTimelineWithProfile>[2]["page"],
    ) =>
      buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        eventBudget,
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: sequence,
        page,
      }).response;
    const isSteer = (row: TimelineRow) =>
      row.kind === "conversation" && row.text === "Steer while running";

    const latest = build(LARGE_BUDGET, { kind: "latest", segmentLimit: 20 });
    expect(latest.rows.some(isSteer)).toBe(false);
    expect(latest.rows.at(-1)).toMatchObject({ text: "Running item 2" });
    expect(latest.pendingSteers).toEqual([
      expect.objectContaining({
        text: "Steer while running",
        turnRequest: expect.objectContaining({ status: "pending" }),
      }),
    ]);

    let page = build(3, { kind: "latest", segmentLimit: 1 });
    expect(page.pendingSteers.map((row) => row.id)).toEqual(
      latest.pendingSteers.map((row) => row.id),
    );
    while (page.timelinePage.olderCursor !== null) {
      expect(page.rows.some(isSteer)).toBe(false);
      page = build(3, {
        kind: "older",
        beforeCursor: page.timelinePage.olderCursor,
        segmentLimit: 1,
      });
      expect(page.pendingSteers).toEqual([]);
    }
    expect(page.rows.some(isSteer)).toBe(false);

    insertEvents(db, noopNotifier, [
      turnEvent("turn/input/accepted", { clientRequestId: steerRequestId }),
    ]);
    const accepted = build(LARGE_BUDGET, {
      kind: "latest",
      segmentLimit: 20,
    });
    expect(accepted.pendingSteers).toEqual([]);
    expect(accepted.rows.find(isSteer)).toMatchObject({
      id: latest.pendingSteers[0]!.id,
      turnRequest: { status: "accepted" },
    });
  } finally {
    db.$client.close();
  }
});

it("drops a steer left unacknowledged by an interrupted turn once the next turn starts", () => {
  const { db, thread: idleThread } = setup();
  try {
    insertTurns(db, idleThread, 3, 4);
    db.$client
      .prepare("UPDATE threads SET status = 'active' WHERE id = ?")
      .run(idleThread.id);
    const thread: Thread = { ...idleThread, status: "active" };
    let sequence = 3 * (3 + 4);
    const turnEvent = (
      turnId: string,
      type: "turn/started" | "turn/completed",
      data: object,
    ) => ({
      threadId: thread.id,
      sequence: ++sequence,
      type,
      scope: turnScope(turnId),
      providerThreadId,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify(data),
    });
    const clientRequest = (value: number, text: string, target: object) => ({
      threadId: thread.id,
      sequence: ++sequence,
      type: "client/turn/requested" as const,
      scope: threadScope(),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({
        direction: "outbound",
        source: "tell",
        initiator: "user",
        request: { method: "turn/start", params: {} },
        requestId: requestId(value),
        senderThreadId: null,
        input: [{ type: "text", text, mentions: [] }],
        target,
        execution,
      }),
    });
    const agentMessage = (turnId: string, item: number) => ({
      threadId: thread.id,
      sequence: ++sequence,
      type: "item/completed" as const,
      scope: turnScope(turnId),
      providerThreadId,
      itemId: `${turnId}-item-${item}`,
      itemKind: "agentMessage" as const,
      parentToolCallId: null,
      data: JSON.stringify({
        item: {
          type: "agentMessage",
          id: `${turnId}-item-${item}`,
          text: `Running item ${item}`,
        },
      }),
    });
    insertEvents(db, noopNotifier, [
      turnEvent("turn-4", "turn/started", {}),
      clientRequest(98, "Stale steer", {
        kind: "steer",
        expectedTurnId: "turn-4",
      }),
      turnEvent("turn-4", "turn/completed", { status: "interrupted" }),
      clientRequest(99, "Next task", { kind: "new-turn" }),
      turnEvent("turn-5", "turn/started", {}),
      agentMessage("turn-5", 0),
      agentMessage("turn-5", 1),
    ]);
    const build = (
      eventBudget: number,
      page: Parameters<typeof buildThreadTimelineWithProfile>[2]["page"],
    ) =>
      buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        eventBudget,
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        compactionOfferEnabled: false,
        summarizeShellCommands: true,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: sequence,
        page,
      }).response;

    expect(
      build(LARGE_BUDGET, { kind: "latest", segmentLimit: 20 }).pendingSteers,
    ).toEqual([]);
    expect(build(3, { kind: "latest", segmentLimit: 1 }).pendingSteers).toEqual(
      [],
    );
  } finally {
    db.$client.close();
  }
});
