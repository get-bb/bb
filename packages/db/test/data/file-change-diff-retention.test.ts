import { turnScope } from "@bb/domain";
import { describe, expect, it } from "vitest";

import {
  copyStoredThreadEventsInTransaction,
  insertEvents,
  listStoredEventRows,
  listStoredTimelineWindowEventRows,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { advanceLiveEventPruning } from "../../src/data/resolved-item-pruning.js";
import { createProject } from "../../src/data/projects.js";
import {
  canHydrateRetainedEventOutputRowsWithinDataByteLimit,
  hydrateRetainedEventOutputRows,
} from "../../src/data/retained-event-outputs.js";
import { migrateNextFileChangeDiffOutput } from "../../src/data/sweeps.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { noopNotifier } from "../../src/notifier.js";
import { COMPLETED_EVENT_OUTPUT_RETENTION_MS } from "../../src/retained-event-output.js";
import { createMigratedConnection } from "../../src/testing.js";

const NOW = 1_800_000_000_000;

interface StoreChangesOptions {
  createdAt: number;
  types: readonly ("item/started" | "item/completed")[];
}

function storeChanges(
  changes: readonly Record<string, unknown>[],
  options: StoreChangesOptions = {
    createdAt: NOW,
    types: ["item/started", "item/completed"],
  },
) {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "file-change-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "file-change-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/file-change" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    status: "idle",
    projectId: project.id,
    providerId: "codex",
  });
  const data = JSON.stringify({
    providerThreadId: "provider-root",
    item: {
      type: "fileChange",
      id: "file-change-1",
      changes,
      status: "completed",
      approvalStatus: null,
    },
  });
  insertEvents(
    db,
    noopNotifier,
    options.types.map((type, index) => ({
      type,
      createdAt: options.createdAt,
      threadId: thread.id,
      sequence: index + 1,
      scope: turnScope("turn-1"),
      itemKind: "fileChange",
      itemId: "file-change-1",
      parentToolCallId: null,
      data,
    })),
  );
  const rows = listStoredEventRows(db, { threadId: thread.id });
  return { db, projectId: project.id, threadId: thread.id, data, rows };
}

function readChanges(data: string): unknown {
  return JSON.parse(data).item.changes;
}

function retainedOutputCount(db: ReturnType<typeof createMigratedConnection>) {
  return db.$client
    .prepare("SELECT count(*) FROM retained_event_outputs")
    .pluck()
    .get();
}

describe("file-change diff retention", () => {
  it("stores the inline head of each oversized diff and retains the originals", () => {
    const large = "plain text\n".repeat(200_000);
    const changes = [
      { path: "generated.txt", kind: "add", diff: large },
      { path: "tiny.txt", kind: "update", diff: "-old\n+new" },
      { path: "deleted.txt", kind: "delete" },
      { path: "no-patch.txt", kind: "update", diff: null },
    ];
    const { db, threadId, data, rows } = storeChanges(changes);

    const cappedChanges = [
      {
        ...changes[0],
        diff: `${large.slice(0, 32_000)}\n…[2,168,000 more characters truncated]`,
        truncation: {
          originalLength: 2_200_000,
          diffStats: { added: 200_000, removed: 0 },
        },
      },
      changes[1],
      changes[2],
      changes[3],
    ];
    expect(rows.map((row) => row.type)).toEqual([
      "item/started",
      "item/completed",
    ]);
    for (const row of rows) {
      expect(readChanges(row.data)).toEqual(cappedChanges);
      expect(Buffer.byteLength(row.data)).toBeLessThan(40_000);
    }

    for (const maxInlineOutputChars of [32_000, null]) {
      const read = listStoredTimelineWindowEventRows(db, {
        threadId,
        sequenceStart: 0,
        maxInlineOutputChars,
      });
      expect(read.map((row) => row.data)).toEqual(rows.map((row) => row.data));
    }

    expect(
      hydrateRetainedEventOutputRows(db, rows, NOW).map((row) => row.data),
    ).toEqual([data, data]);

    const expired = hydrateRetainedEventOutputRows(
      db,
      rows,
      NOW + COMPLETED_EVENT_OUTPUT_RETENTION_MS,
    );
    expect(expired.map((row) => row.data)).toEqual(rows.map((row) => row.data));
    db.$client.close();
  });

  it("counts the retained changes when budgeting a hydrated read", () => {
    const large = "x".repeat(100_000);
    const { db, data, rows } = storeChanges([
      { path: "a.txt", kind: "add", diff: large },
    ]);
    const completed = rows.filter((row) => row.type === "item/completed");
    const hydratedBytes = Buffer.byteLength(data);

    expect(
      canHydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        completed,
        hydratedBytes,
        NOW,
      ),
    ).toBe(true);
    expect(
      canHydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        completed,
        hydratedBytes - 1,
        NOW,
      ),
    ).toBe(false);
    db.$client.close();
  });

  it("cuts a diff on a whole Unicode character", () => {
    const diff = `a${"🐝".repeat(20_000)}`;
    const { db, rows } = storeChanges([{ path: "bees.txt", kind: "add", diff }]);

    expect(readChanges(rows[1]?.data ?? "")).toEqual([
      {
        path: "bees.txt",
        kind: "add",
        diff: `a${"🐝".repeat(15_999)}\n…[8,002 more characters truncated]`,
        truncation: {
          originalLength: 40_001,
          diffStats: { added: 1, removed: 0 },
        },
      },
    ]);
    db.$client.close();
  });

  it("caps legacy oversized diffs when a thread's events are copied", () => {
    const large = "y".repeat(100_000);
    const { db, projectId, threadId, data } = storeChanges([]);
    const legacyData = data.replace('"changes":[]', `"changes":[{"path":"big.txt","kind":"add","diff":"${large}"}]`);
    db.$client
      .prepare("UPDATE events SET data = ? WHERE thread_id = ?")
      .run(legacyData, threadId);
    const sourceRows = listStoredEventRows(db, { threadId });
    expect(sourceRows.map((row) => row.data)).toEqual([legacyData, legacyData]);
    const target = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId,
      providerId: "codex",
    });

    db.transaction(
      (tx) =>
        copyStoredThreadEventsInTransaction(tx, {
          rows: sourceRows,
          targetEnvironmentId: null,
          targetThreadId: target.id,
        }),
      { behavior: "immediate" },
    );

    const copied = listStoredEventRows(db, { threadId: target.id });
    const capped = [
      {
        path: "big.txt",
        kind: "add",
        diff: `${large.slice(0, 32_000)}\n…[68,000 more characters truncated]`,
        truncation: {
          originalLength: 100_000,
          diffStats: { added: 1, removed: 0 },
        },
      },
    ];
    expect(copied.map((row) => readChanges(row.data))).toEqual([capped, capped]);
    expect(
      hydrateRetainedEventOutputRows(db, copied, Date.now()).map(
        (row) => row.data,
      ),
    ).toEqual([legacyData, legacyData]);
    db.$client.close();
  });

  it("leaves fitting diffs untouched even when the whole event is large", () => {
    const changes = Array.from({ length: 4 }, (_, index) => ({
      path: `file-${index}.txt`,
      kind: "add",
      diff: "Ω".repeat(30_000),
    }));
    const { db, data, rows } = storeChanges(changes);

    expect(rows.map((row) => row.data)).toEqual([data, data]);
    expect(retainedOutputCount(db)).toBe(0);
    db.$client.close();
  });

  it("bounds an event of many diffs that each fit on their own", () => {
    const diff = "z".repeat(30_000);
    const changes = Array.from({ length: 10 }, (_, index) => ({
      path: `file-${index}.txt`,
      kind: "add",
      diff,
    }));
    const { db, data, rows } = storeChanges(changes);

    const stored = readChanges(rows[1]?.data ?? "") as {
      diff: string;
      truncation?: unknown;
    }[];
    expect(stored.slice(0, 8).map((change) => change.diff)).toEqual(
      Array.from({ length: 8 }, () => diff),
    );
    const remaining = 256 * 1024 - 8 * 30_000;
    expect(stored[8]?.diff).toBe(
      `${diff.slice(0, remaining)}\n…[${(30_000 - remaining).toLocaleString("en-US")} more characters truncated]`,
    );
    expect(stored[9]?.diff).toBe("\n…[30,000 more characters truncated]");
    for (const change of stored.slice(8)) {
      expect(change.truncation).toEqual({
        originalLength: 30_000,
        diffStats: { added: 1, removed: 0 },
      });
    }
    expect(
      hydrateRetainedEventOutputRows(db, rows, NOW).map((row) => row.data),
    ).toEqual([data, data]);
    db.$client.close();
  });

  it("keeps the full diff of a file change that never completes", () => {
    const large = "q".repeat(50_000);
    const { db, data, rows } = storeChanges(
      [{ path: "pending.txt", kind: "add", diff: large }],
      { createdAt: NOW, types: ["item/started"] },
    );

    expect(rows[0]?.data).not.toBe(data);
    expect(
      hydrateRetainedEventOutputRows(db, rows, NOW).map((row) => row.data),
    ).toEqual([data]);
    db.$client.close();
  });

  it("drops the started event's retained diffs when pruning strips them", () => {
    const large = "p".repeat(50_000);
    const { db, threadId, rows } = storeChanges([
      { path: "done.txt", kind: "add", diff: large },
    ]);
    insertEvents(db, noopNotifier, [
      {
        type: "turn/completed",
        createdAt: NOW,
        threadId,
        sequence: 3,
        scope: turnScope("turn-1"),
        itemKind: null,
        itemId: null,
        parentToolCallId: null,
        data: JSON.stringify({ providerThreadId: "provider-root" }),
      },
    ]);
    expect(retainedOutputCount(db)).toBe(2);

    advanceLiveEventPruning(db, {
      threadId,
      kind: "file-change-diffs",
      limit: 100,
      deadline: Number.POSITIVE_INFINITY,
    });

    const [started, completed] = listStoredEventRows(db, { threadId });
    expect(readChanges(started?.data ?? "")).toEqual([
      { path: "done.txt", kind: "add" },
    ]);
    expect(completed?.data).toBe(rows[1]?.data);
    expect(retainedOutputCount(db)).toBe(1);
    expect(
      hydrateRetainedEventOutputRows(db, [started!], NOW).map(
        (row) => row.data,
      ),
    ).toEqual([started?.data]);
    db.$client.close();
  });

  it("copies already-cut events unchanged with their retained diffs", () => {
    const large = "c".repeat(50_000);
    const { db, projectId, data, rows } = storeChanges([
      { path: "cut.txt", kind: "add", diff: large },
    ]);
    const target = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId,
      providerId: "codex",
    });

    db.transaction(
      (tx) =>
        copyStoredThreadEventsInTransaction(tx, {
          rows,
          targetEnvironmentId: null,
          targetThreadId: target.id,
        }),
      { behavior: "immediate" },
    );

    const copied = listStoredEventRows(db, { threadId: target.id });
    expect(copied.map((row) => row.data)).toEqual(rows.map((row) => row.data));
    expect(
      hydrateRetainedEventOutputRows(db, copied, NOW).map((row) => row.data),
    ).toEqual([data, data]);
    db.$client.close();
  });

  it("does not retain diffs that are already expired when old events are copied", () => {
    const large = "o".repeat(50_000);
    const createdAt = Date.now() - COMPLETED_EVENT_OUTPUT_RETENTION_MS - 1;
    const { db, projectId, threadId, data } = storeChanges([], {
      createdAt,
      types: ["item/started", "item/completed"],
    });
    const legacyData = data.replace(
      '"changes":[]',
      `"changes":[{"path":"old.txt","kind":"add","diff":"${large}"}]`,
    );
    db.$client
      .prepare("UPDATE events SET data = ? WHERE thread_id = ?")
      .run(legacyData, threadId);
    const target = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId,
      providerId: "codex",
    });

    db.transaction(
      (tx) =>
        copyStoredThreadEventsInTransaction(tx, {
          rows: listStoredEventRows(db, { threadId }),
          targetEnvironmentId: null,
          targetThreadId: target.id,
        }),
      { behavior: "immediate" },
    );

    const copied = listStoredEventRows(db, { threadId: target.id });
    for (const row of copied) {
      expect(Buffer.byteLength(row.data)).toBeLessThan(40_000);
    }
    expect(retainedOutputCount(db)).toBe(0);
    db.$client.close();
  });
});

function storeLegacyCompletedChanges(
  changes: readonly Record<string, unknown>[],
  createdAt: number,
) {
  const { db, threadId, rows } = storeChanges([], {
    createdAt,
    types: ["item/completed"],
  });
  const legacyData = JSON.stringify({
    ...JSON.parse(rows[0]?.data ?? "{}"),
    item: { ...JSON.parse(rows[0]?.data ?? "{}").item, changes },
  });
  db.$client
    .prepare("UPDATE events SET data = ? WHERE thread_id = ?")
    .run(legacyData, threadId);
  return { db, threadId, legacyData };
}

function migrateAll(db: ReturnType<typeof createMigratedConnection>, migratedAt: number) {
  const actions: string[] = [];
  for (let advance = 0; advance < 10; advance += 1) {
    const { action } = migrateNextFileChangeDiffOutput(db, {
      limit: 25,
      migratedAt,
    });
    actions.push(action);
    if (action === "complete" || action === "idle") break;
  }
  return actions;
}

describe("legacy file-change diff migration", () => {
  it("cuts an old full diff in place and retains it for the rest of its window", () => {
    const large = "row\n".repeat(20_000);
    const createdAt = NOW - 60_000;
    const { db, threadId, legacyData } = storeLegacyCompletedChanges(
      [{ path: "sheet.json", kind: "add", diff: large }],
      createdAt,
    );

    expect(migrateAll(db, NOW)).toEqual(["migrated", "complete"]);

    const [stored] = listStoredEventRows(db, { threadId });
    expect(readChanges(stored?.data ?? "")).toEqual([
      {
        path: "sheet.json",
        kind: "add",
        diff: `${large.slice(0, 32_000)}\n…[48,000 more characters truncated]`,
        truncation: {
          originalLength: 80_000,
          diffStats: { added: 20_000, removed: 0 },
        },
      },
    ]);
    expect(
      hydrateRetainedEventOutputRows(db, [stored!], NOW).map((row) => row.data),
    ).toEqual([legacyData]);
    db.$client.close();
  });

  it("cuts a diff older than the retention window without retaining it", () => {
    const { db, threadId } = storeLegacyCompletedChanges(
      [{ path: "old.txt", kind: "add", diff: "o".repeat(50_000) }],
      NOW - COMPLETED_EVENT_OUTPUT_RETENTION_MS - 1,
    );

    expect(migrateAll(db, NOW)).toEqual(["migrated", "complete"]);

    const [stored] = listStoredEventRows(db, { threadId });
    expect(Buffer.byteLength(stored?.data ?? "")).toBeLessThan(33_000);
    expect(retainedOutputCount(db)).toBe(0);
    db.$client.close();
  });

  it("leaves already-cut and fitting rows unchanged", () => {
    const cut = storeChanges([
      { path: "cut.txt", kind: "add", diff: "c".repeat(50_000) },
    ]);
    const cutRows = cut.rows.map((row) => row.data);
    expect(migrateAll(cut.db, NOW + 1)).toEqual(["scanned", "complete"]);
    expect(
      listStoredEventRows(cut.db, { threadId: cut.threadId }).map(
        (row) => row.data,
      ),
    ).toEqual(cutRows);
    cut.db.$client.close();

    const fitting = storeLegacyCompletedChanges(
      [
        { path: "a.txt", kind: "add", diff: "a".repeat(20_000) },
        { path: "b.txt", kind: "add", diff: "b".repeat(20_000) },
      ],
      NOW - 60_000,
    );
    expect(migrateAll(fitting.db, NOW)).toEqual(["scanned", "complete"]);
    expect(
      listStoredEventRows(fitting.db, { threadId: fitting.threadId }).map(
        (row) => row.data,
      ),
    ).toEqual([fitting.legacyData]);
    fitting.db.$client.close();
  });
});
