import { describe, expect, it } from "vitest";
import { threadScope, turnScope } from "@bb/domain";
import type { DbConnection } from "../../src/connection.js";
import { getThreadEventRewriteGeneration } from "../../src/data/event-rewrite-generation.js";
import {
  appendDaemonEventsInTransaction,
  deleteThreadEventSuffixInTransaction,
  insertEvents,
  type InsertEventInput,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import {
  getThreadConversationOutlineRecord,
  upsertThreadConversationOutlineRecord,
} from "../../src/data/thread-conversation-outlines.js";
import { createProject } from "../../src/data/projects.js";
import { migrateNextCompletedEventItemOutput } from "../../src/data/sweeps.js";
import {
  advanceThreadPruning,
  type ThreadPruningPolicy,
} from "../../src/data/thread-pruning.js";
import {
  finishThreadTimelineWrite,
  getStoredThreadTimeline,
  startThreadTimelineWrite,
} from "../../src/data/thread-timelines.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../../src/retained-event-output.js";
import { events } from "../../src/schema.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
interface RewriteCase {
  keepsOutline?: boolean;
  between?: (threadId: string) => InsertEventInput[];
  keepsTimeline?: true;
  name: string;
  noop: (db: DbConnection, threadId: string) => number;
  rewrite: (db: DbConnection, threadId: string) => number;
  seed: (threadId: string) => InsertEventInput[];
}

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "rewrite-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "rewrite-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/rewrite" },
  });
  const createCodexThread = () =>
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId: project.id,
      providerId: "codex",
    }).id;
  return {
    db,
    otherThreadId: createCodexThread(),
    threadId: createCodexThread(),
  };
}

function pruneThreadEvents(
  db: DbConnection,
  policy: ThreadPruningPolicy,
): number {
  let removed = 0;
  for (let pass = 0; pass < 100; pass += 1) {
    const result = advanceThreadPruning(db, policy);
    removed += result.removed;
    if (result.action === "cycle-complete") return removed;
  }
  throw new Error("Pruning did not finish a cycle");
}

function expectGenerationBump(
  db: DbConnection,
  threadId: string,
  bumped: boolean,
  mutate: () => void,
  { keepsOutline = !bumped, resetsTimeline = bumped } = {},
): void {
  startThreadTimelineWrite(db, { projectionKey: "stored", threadId });
  finishThreadTimelineWrite(db, {
    liveStatusJson: "{}",
    maxSequence: 1,
    threadId,
  });
  upsertThreadConversationOutlineRecord(db, {
    itemsJson: "[]",
    projectionKey: "stored",
    threadId,
  });
  const before = getThreadEventRewriteGeneration(threadId);
  mutate();
  expect(getThreadEventRewriteGeneration(threadId) !== before).toBe(bumped);
  expect(getThreadConversationOutlineRecord(db, threadId) !== null).toBe(
    keepsOutline,
  );
  expect(getStoredThreadTimeline(db, threadId)?.maxSequence).toBe(
    resetsTimeline ? null : 1,
  );
}

function row(
  threadId: string,
  sequence: number,
  type: InsertEventInput["type"],
  data: Record<string, unknown>,
  overrides: Partial<InsertEventInput> = {},
): InsertEventInput {
  return {
    data: JSON.stringify(data),
    itemId: null,
    itemKind: null,
    parentToolCallId: null,
    scope: turnScope("turn-1"),
    sequence,
    threadId,
    type,
    ...overrides,
  };
}

function message(threadId: string, sequence: number): InsertEventInput {
  return row(
    threadId,
    sequence,
    "system/manager/user_message",
    { text: `message ${sequence}` },
    { scope: threadScope() },
  );
}

function tokenUsage(threadId: string, sequence: number): InsertEventInput {
  return row(threadId, sequence, "thread/tokenUsage/updated", {
    tokenUsage: {
      modelContextWindow: sequence === 1 ? 200_000 : null,
      total: { totalTokens: sequence * 10 },
    },
  });
}

function rateLimits(threadId: string, sequence: number): InsertEventInput {
  return row(
    threadId,
    sequence,
    "provider/rateLimits/updated",
    { rateLimits: { providerId: "codex" } },
    { scope: threadScope() },
  );
}

function turnDiff(threadId: string, sequence: number): InsertEventInput {
  return row(threadId, sequence, "turn/diff/updated", {
    diff: `diff ${sequence}`,
  });
}

function taskProgress(threadId: string, sequence: number): InsertEventInput {
  return row(
    threadId,
    sequence,
    "item/backgroundTask/progress",
    {
      item: {
        description: "fixture workflow",
        id: "task:wf-1",
        skipTranscript: false,
        foreground: false,
        status: "pending",
        taskStatus: "running",
        taskType: "local_workflow",
        type: "backgroundTask",
      },
    },
    { itemId: "task:wf-1", itemKind: "backgroundTask", scope: threadScope() },
  );
}

function deleteSuffix(
  db: DbConnection,
  threadId: string,
  cutoffSequence: number,
): number {
  return db.transaction(
    (tx) =>
      deleteThreadEventSuffixInTransaction(tx, {
        cutoffSequence,
        oldMaxSequence: cutoffSequence + 2,
        threadId,
      }).deletedEventCount,
  );
}

function insertCommandOutput(
  db: DbConnection,
  threadId: string,
  output: string,
) {
  db.insert(events)
    .values({
      createdAt: 1_799_999_940_000,
      data: JSON.stringify({
        item: {
          aggregatedOutput: output,
          id: "cmd-1",
          type: "commandExecution",
        },
      }),
      id: "evt_command_output",
      itemId: "cmd-1",
      itemKind: "commandExecution",
      parentToolCallId: null,
      providerThreadId: null,
      scopeKind: "turn",
      sequence: 1,
      threadId,
      turnId: "turn-1",
      type: "item/completed",
    })
    .run();
  return migrateNextCompletedEventItemOutput(db, {
    itemKind: "commandExecution",
    limit: 10,
    migratedAt: 1_800_000_000_000,
    outputPath: "aggregatedOutput",
  }).action;
}

describe("thread event rewrite generation", () => {
  it.each<RewriteCase>([
    {
      name: "a suffix delete",
      seed: (threadId) =>
        [1, 2, 3].map((sequence) => message(threadId, sequence)),
      noop: (db, threadId) => deleteSuffix(db, threadId, 10),
      rewrite: (db, threadId) => deleteSuffix(db, threadId, 2),
    },
    {
      keepsTimeline: true,
      name: "a rate-limit snapshot prune",
      keepsOutline: true,
      seed: (threadId) => [rateLimits(threadId, 1)],
      noop: (db) => pruneThreadEvents(db, "rate-limits"),
      between: (threadId) =>
        [2, 3, 4].map((sequence) => rateLimits(threadId, sequence)),
      rewrite: (db) => pruneThreadEvents(db, "rate-limits"),
    },
    {
      keepsTimeline: true,
      name: "a resolved delta prune",
      seed: (threadId) =>
        [1, 2, 3].map((sequence) =>
          row(
            threadId,
            sequence,
            "item/agentMessage/delta",
            { delta: `chunk ${sequence}`, itemId: "msg-1" },
            { itemId: "msg-1" },
          ),
        ),
      noop: (db) => pruneThreadEvents(db, "resolved-items"),
      between: (threadId) => [
        row(
          threadId,
          4,
          "item/completed",
          {
            item: {
              id: "msg-1",
              text: "chunk 1chunk 2chunk 3",
              type: "agentMessage",
            },
          },
          { itemId: "msg-1", itemKind: "agentMessage" },
        ),
      ],
      rewrite: (db) => pruneThreadEvents(db, "resolved-items"),
    },
    {
      keepsTimeline: true,
      name: "a resolved reasoning delta prune",
      keepsOutline: true,
      seed: (threadId) =>
        [1, 2, 3].map((sequence) =>
          row(
            threadId,
            sequence,
            "item/reasoning/textDelta",
            { delta: `chunk ${sequence}`, itemId: "thought-1" },
            { itemId: "thought-1" },
          ),
        ),
      noop: (db) => pruneThreadEvents(db, "resolved-items"),
      between: (threadId) => [
        row(
          threadId,
          4,
          "item/completed",
          {
            item: {
              id: "thought-1",
              type: "reasoning",
              summary: [],
              content: [],
            },
          },
          { itemId: "thought-1", itemKind: "reasoning" },
        ),
      ],
      rewrite: (db) => pruneThreadEvents(db, "resolved-items"),
    },
    {
      name: "a scrub of a provider environment value",
      keepsOutline: true,
      seed: (threadId) => [
        row(
          threadId,
          1,
          "provider.env-resolved",
          { entries: [{ name: "TOKEN", source: "plugin" }] },
          { scope: threadScope() },
        ),
      ],
      noop: (db) => pruneThreadEvents(db, "provider-env-values"),
      between: (threadId) => [
        row(
          threadId,
          2,
          "provider.env-resolved",
          { entries: [{ name: "TOKEN", source: "shell", value: "secret" }] },
          { scope: threadScope() },
        ),
      ],
      rewrite: (db) => pruneThreadEvents(db, "provider-env-values"),
    },
    {
      keepsTimeline: true,
      name: "a background task progress prune",
      seed: (threadId) => [taskProgress(threadId, 1)],
      noop: (db) => pruneThreadEvents(db, "resolved-items"),
      between: (threadId) => [taskProgress(threadId, 2)],
      rewrite: (db) => pruneThreadEvents(db, "resolved-items"),
    },
  ])("changes only when $name removes rows", (testCase) => {
    const { db, otherThreadId, threadId } = setup();
    insertEvents(db, noopNotifier, [
      ...testCase.seed(threadId),
      message(otherThreadId, 1),
    ]);

    expectGenerationBump(db, threadId, false, () => {
      expect(testCase.noop(db, threadId)).toBe(0);
    });
    insertEvents(db, noopNotifier, testCase.between?.(threadId) ?? []);
    const otherBefore = getThreadEventRewriteGeneration(otherThreadId);
    expectGenerationBump(
      db,
      threadId,
      true,
      () => {
        expect(testCase.rewrite(db, threadId)).toBeGreaterThan(0);
      },
      {
        keepsOutline: testCase.keepsOutline ?? false,
        resetsTimeline: testCase.keepsTimeline !== true,
      },
    );
    expect(getThreadEventRewriteGeneration(otherThreadId)).toBe(otherBefore);
  });

  it.each([
    {
      name: "usage",
      rows: (threadId: string) =>
        [1, 2, 3, 4].map((sequence) => tokenUsage(threadId, sequence)),
    },
    {
      name: "turn-diffs",
      rows: (threadId: string) =>
        [1, 2, 3, 4].map((sequence) => turnDiff(threadId, sequence)),
    },
  ] as const)(
    "does not change when a $name prune removes rows the timeline never reads",
    ({ name, rows }) => {
      const { db, threadId } = setup();
      insertEvents(db, noopNotifier, [...rows(threadId), message(threadId, 5)]);
      expectGenerationBump(db, threadId, false, () => {
        expect(pruneThreadEvents(db, name)).toBeGreaterThan(0);
      });
    },
  );

  it("changes when a completed output is migrated and not when the scanned output fits", () => {
    const fits = setup();
    expectGenerationBump(fits.db, fits.threadId, false, () => {
      expect(insertCommandOutput(fits.db, fits.threadId, "small")).toBe(
        "scanned",
      );
    });

    const oversized = setup();
    expectGenerationBump(oversized.db, oversized.threadId, true, () => {
      expect(
        insertCommandOutput(
          oversized.db,
          oversized.threadId,
          "x".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 1),
        ),
      ).toBe("migrated");
    });
  });

  it("does not change for daemon appends, increasing inserts or ignored duplicates", () => {
    const { db, threadId } = setup();
    expectGenerationBump(db, threadId, false, () => {
      insertEvents(db, noopNotifier, [
        message(threadId, 1),
        message(threadId, 2),
      ]);
      insertEvents(db, noopNotifier, [message(threadId, 5)]);
      expect(
        insertEvents(db, noopNotifier, [message(threadId, 5)]).insertedCount,
      ).toBe(0);
      db.transaction((tx) => {
        expect(
          appendDaemonEventsInTransaction(tx, [
            {
              data: JSON.stringify({ text: "daemon" }),
              environmentId: null,
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              providerThreadId: null,
              scope: threadScope(),
              threadId,
              type: "system/manager/user_message",
            },
          ]).acceptedEvents,
        ).toEqual([{ sequence: 6, threadId }]);
      });
    });
  });

  it("changes only for the thread whose insert backfills at or below its high-water mark", () => {
    const { db, otherThreadId, threadId } = setup();
    insertEvents(db, noopNotifier, [
      message(threadId, 2),
      message(threadId, 4),
    ]);
    const otherBefore = getThreadEventRewriteGeneration(otherThreadId);
    const otherOutline = {
      itemsJson: "[]",
      projectionKey: "other",
      threadId: otherThreadId,
    };
    upsertThreadConversationOutlineRecord(db, otherOutline);

    expectGenerationBump(db, threadId, true, () => {
      expect(
        insertEvents(db, noopNotifier, [
          message(otherThreadId, 1),
          message(threadId, 3),
        ]).insertedCount,
      ).toBe(2);
    });
    expect(getThreadEventRewriteGeneration(otherThreadId)).toBe(otherBefore);
    expect(getThreadConversationOutlineRecord(db, otherThreadId)).toEqual({
      itemsJson: otherOutline.itemsJson,
      projectionKey: otherOutline.projectionKey,
    });
  });
});
