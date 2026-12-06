import { threadScope } from "@bb/domain";
import { describe, expect, it } from "vitest";

import {
  findStoredTimelineWindowByteBudgetFloor,
  insertEvents,
  listStoredTimelineWindowEventRows,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

function storeChanges(changes: readonly Record<string, unknown>[]) {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "timeline-test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "timeline-test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/timeline-test" },
  });
  const thread = createThread(db, noopNotifier, {
    status: "idle",
    projectId: project.id,
    providerId: "codex",
  });
  const data = JSON.stringify({
    providerThreadId: "provider-root",
    item: { type: "fileChange", id: "file-change-1", changes },
  });
  insertEvents(
    db,
    noopNotifier,
    (["item/started", "item/completed"] as const).map((type, index) => ({
      type,
      threadId: thread.id,
      sequence: index + 1,
      scope: threadScope(),
      itemKind: "fileChange",
      itemId: "file-change-1",
      parentToolCallId: null,
      data,
    })),
  );
  return { db, threadId: thread.id, data };
}

describe("file-change timeline reads", () => {
  it("caps each oversized diff before returning started and completed rows", () => {
    const limit = 32_000;
    const large = "plain text\n".repeat(200_000);
    const unicode = "🐝".repeat(limit + 9);
    const changes = [
      { path: "generated.txt", kind: "add", diff: large },
      { path: "tiny.txt", kind: "update", diff: "-old\n+new" },
      { path: "moved.txt", movePath: "next.txt", kind: "update", diff: unicode },
      { path: "deleted.txt", kind: "delete" },
      { path: "no-patch.txt", kind: "update", diff: null },
    ];
    const { db, threadId, data } = storeChanges(changes);
    const args = { threadId, sequenceStart: 0, maxInlineOutputChars: limit };

    const full = listStoredTimelineWindowEventRows(db, {
      ...args,
      maxInlineOutputChars: null,
    });
    expect(full.map((row) => row.data === data)).toEqual([true, true]);

    const capped = listStoredTimelineWindowEventRows(db, args);
    expect(capped.map((row) => row.type)).toEqual([
      "item/started",
      "item/completed",
    ]);
    const bytes = capped.map((row) => Buffer.byteLength(row.data));
    expect(Math.max(...bytes)).toBeLessThan(200_000);
    for (const row of capped) {
      expect(JSON.parse(row.data)).toEqual({
        providerThreadId: "provider-root",
        item: {
          type: "fileChange",
          id: "file-change-1",
          changes: [
            {
              ...changes[0],
              diff: `${large.slice(0, limit)}\n…[2,168,000 more characters truncated]`,
            },
            changes[1],
            {
              ...changes[2],
              diff: `${"🐝".repeat(limit)}\n…[9 more characters truncated]`,
            },
            changes[3],
            changes[4],
          ],
        },
      });
    }
    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: Number.MAX_SAFE_INTEGER,
      }).eventDataBytes,
    ).toBe(bytes.reduce((sum, size) => sum + size, 0));
  });

  it("leaves fitting diffs untouched even when their enclosing event exceeds the cap", () => {
    const { db, threadId, data } = storeChanges([
      { path: "text.txt", kind: "add", diff: "Ω".repeat(50) },
    ]);
    const rows = listStoredTimelineWindowEventRows(db, {
      threadId,
      sequenceStart: 0,
      maxInlineOutputChars: 50,
    });
    expect(rows.map((row) => row.data)).toEqual([data, data]);
  });
});
