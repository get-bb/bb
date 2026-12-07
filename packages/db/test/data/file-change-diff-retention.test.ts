import { turnScope } from "@bb/domain";
import { describe, expect, it } from "vitest";

import {
  copyStoredThreadEventsInTransaction,
  insertEvents,
  listStoredEventRows,
  listStoredTimelineWindowEventRows,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  canHydrateRetainedEventOutputRowsWithinDataByteLimit,
  hydrateRetainedEventOutputRows,
} from "../../src/data/retained-event-outputs.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { COMPLETED_EVENT_OUTPUT_RETENTION_MS } from "../../src/retained-event-output.js";
import { createMigratedConnection } from "../../src/testing.js";

const NOW = 1_800_000_000_000;

function storeChanges(changes: readonly Record<string, unknown>[]) {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "file-change-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "file-change-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/file-change" },
  });
  const thread = createThread(db, noopNotifier, {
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
    (["item/started", "item/completed"] as const).map((type, index) => ({
      type,
      createdAt: NOW,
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

    const [started, completed] = hydrateRetainedEventOutputRows(db, rows, NOW);
    expect(started?.data).toBe(rows[0]?.data);
    expect(completed?.data).toBe(data);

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
      },
    ];
    expect(copied.map((row) => readChanges(row.data))).toEqual([capped, capped]);
    expect(
      hydrateRetainedEventOutputRows(db, copied, Date.now()).map(
        (row) => row.data,
      ),
    ).toEqual([copied[0]?.data, legacyData]);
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
    expect(
      db.$client.prepare("SELECT count(*) FROM retained_event_outputs").pluck().get(),
    ).toBe(0);
    db.$client.close();
  });
});
