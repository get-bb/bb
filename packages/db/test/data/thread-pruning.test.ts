import { markThreadPruningWork } from "../../src/data/thread-pruning-work.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createConnection } from "../../src/connection.js";
import { events, threadPruningCursors, threadPruningWork, threads } from "../../src/schema.js";
import { noopNotifier } from "../../src/notifier.js";
import { getAppSettings, setAppSettings } from "../../src/data/app-settings.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { archiveThread, createThread, unarchiveThread } from "../../src/data/threads.js";
import {
  advanceThreadPruning,
  findUnprunableThreadEventSequence,
  getNextThreadPruningPolicy,
  PRUNABLE_THREAD_EVENT_TYPES,
  THREAD_PRUNING_POLICIES,
} from "../../src/data/thread-pruning.js";
import type { ThreadPruningPolicy } from "../../src/data/thread-pruning.js";
import {
  appendDaemonEventsInTransaction,
  getHighWaterMarks,
  deleteThreadEventSuffixInTransaction,
  getActiveStoredTurnId,
  getLastStoredProviderThreadId,
  getLatestStoredRateLimitsEvent,
} from "../../src/data/events.js";
import { advanceLiveEventPruning } from "../../src/data/resolved-item-pruning.js";
import { getThreadEventRewriteGeneration } from "../../src/data/event-rewrite-generation.js";
import { THREAD_CONTEXT_CLEAR_OPERATION, turnScope } from "@bb/domain";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
function turnInterruptionState(
  db: Parameters<typeof getActiveStoredTurnId>[0],
  threadId: string,
) {
  return {
    activeTurnId: getActiveStoredTurnId(db, threadId),
    latestProviderThreadId: getLastStoredProviderThreadId(db, threadId),
    threadId,
  };
}


function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "pruning" });
  const { project } = createProject(db, noopNotifier, {
    name: "pruning",
    source: { type: "local_path", hostId: host.id, path: "/tmp/pruning" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    status: "idle",
    projectId: project.id,
    providerId: "codex",
  });
  return { db, thread, project };
}

type Fixture = ReturnType<typeof setup>;
function seed(
  f: Fixture,
  sequence: number,
  values: Partial<typeof events.$inferInsert> = {},
) {
  f.db
    .insert(events)
    .values({
      id: `${f.thread.id}-${sequence}`,
      threadId: f.thread.id,
      sequence,
      scopeKind: "turn",
      turnId: "turn",
      type: "provider/rateLimits/updated",
      data: JSON.stringify({ rateLimits: { providerId: "codex" } }),
      createdAt: 1,
      ...values,
    })
    .run();
  markThreadPruningWork(f.db, [f.thread.id]);
}
function cycle(f: Fixture, policy: ThreadPruningPolicy) {
  const results = [];
  for (let i = 0; i < 2000; i++) {
    const result = advanceThreadPruning(f.db, policy);
    expect(result.scanned).toBeLessThanOrEqual(500);
    expect(result.removed).toBeLessThanOrEqual(500);
    results.push(result);
    if (result.action === "cycle-complete") return results;
  }
  throw new Error("Pruning did not finish a cycle");
}
function sequences(f: Fixture) {
  return f.db
    .select({ sequence: events.sequence })
    .from(events)
    .where(eq(events.threadId, f.thread.id))
    .orderBy(events.sequence)
    .all()
    .map((r) => r.sequence);
}

describe("thread pruning", () => {
  beforeEach(() => {
    vi.spyOn(performance, "now").mockReturnValue(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("queues archive changes for every owned thread and rolls them back together", () => {
    const f = setup();
    try {
      const child = createThread(f.db, noopNotifier, {
        createdByUserId: getOwnerUserId(f.db),
        status: "idle",
        projectId: f.project.id,
        providerId: "codex",
        lifecycleOwnerThreadId: f.thread.id,
      });
      const work = () => f.db.select().from(threadPruningWork).all();
      expect(() => f.db.transaction((tx) => {
        archiveThread(tx, noopNotifier, f.thread.id);
        throw new Error("rollback archive");
      })).toThrow("rollback archive");
      expect(work()).toEqual([]);
      expect(f.db.select().from(threads).all().every((thread) => thread.archivedAt === null)).toBe(true);
      archiveThread(f.db, noopNotifier, f.thread.id);
      expect(work()).toHaveLength(2);
      expect(work()).toEqual(expect.arrayContaining([
        { policy: "rate-limits", threadId: f.thread.id, revision: 1 },
        { policy: "rate-limits", threadId: child.id, revision: 1 },
      ]));
      archiveThread(f.db, noopNotifier, f.thread.id);
      expect(work().every((row) => row.revision === 1)).toBe(true);
      unarchiveThread(f.db, noopNotifier, f.thread.id);
      expect(() => f.db.transaction(() => {
        unarchiveThread(f.db, noopNotifier, child.id);
        throw new Error("rollback unarchive");
      })).toThrow("rollback unarchive");
      expect(work().find((row) => row.threadId === child.id)?.revision).toBe(1);
      expect(f.db.select().from(threads).where(eq(threads.id, child.id)).get()?.archivedAt).not.toBeNull();
      unarchiveThread(f.db, noopNotifier, child.id);
      expect(work().every((row) => row.revision === 2)).toBe(true);
    } finally {
      f.db.$client.close();
    }
  });

  it("advances past a thread that becomes dirty again before its next cycle", () => {
    const f = setup();
    try {
      const other = createThread(f.db, noopNotifier, {
        createdByUserId: getOwnerUserId(f.db),
        status: "idle",
        projectId: f.project.id,
        providerId: "codex",
      });
      const [first, second] = [f.thread, other].sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      if (!first || !second) throw new Error("Missing pruning fixtures");
      seed({ ...f, thread: first }, 1);
      seed({ ...f, thread: second }, 1);
      expect(advanceThreadPruning(f.db, "rate-limits").threadId).toBe(first.id);
      seed({ ...f, thread: first }, 2);
      expect(advanceThreadPruning(f.db, "rate-limits").threadId).toBe(
        second.id,
      );
    } finally {
      f.db.$client.close();
    }
  });

  it("requires output presence only when pruning command output deltas", () => {
    const f = setup();
    try {
      let sequence = 0;
      const retained: number[] = [];
      for (const [itemKind, type] of [
        ["agentMessage", "item/agentMessage/delta"],
        ["reasoning", "item/reasoning/textDelta"],
        ["commandExecution", "item/commandExecution/outputDelta"],
      ] as const) {
        for (const [data, hasOutput] of [
          ["malformed", false],
          ["{}", false],
          ['{"item":{"aggregatedOutput":null}}', true],
          ['{"item":{"aggregatedOutput":42}}', true],
          ['{"item":{"aggregatedOutput":"done"}}', true],
        ] as const) {
          const itemId = `item-${sequence}`;
          seed(f, ++sequence, { type, itemId });
          retained.push(sequence);
          seed(f, ++sequence, { type, itemId });
          if (itemKind === "commandExecution" && !hasOutput)
            retained.push(sequence);
          seed(f, ++sequence, {
            type: "item/completed",
            itemKind,
            itemId,
            data,
          });
          retained.push(sequence);
        }
      }
      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual(retained);
    } finally {
      f.db.$client.close();
    }
  });

  it("deletes a command's first output delta only when its started row precedes it", () => {
    const f = setup();
    try {
      let sequence = 0;
      const retained: number[] = [];
      for (const { started, output, parentToolCallId } of [
        { started: true, output: true, parentToolCallId: null },
        { started: false, output: true, parentToolCallId: null },
        { started: true, output: false, parentToolCallId: null },
        { started: true, output: true, parentToolCallId: "other" },
      ]) {
        const itemId = `cmd-${sequence}`;
        if (started) {
          seed(f, ++sequence, {
            type: "item/started",
            itemId,
            itemKind: "commandExecution",
            parentToolCallId,
            data: "{}",
          });
          retained.push(sequence);
        }
        seed(f, ++sequence, {
          type: "item/commandExecution/outputDelta",
          itemId,
          data: '{"delta":"whole output"}',
        });
        if (!started || !output || parentToolCallId !== null)
          retained.push(sequence);
        seed(f, ++sequence, {
          type: "item/completed",
          itemId,
          itemKind: "commandExecution",
          data: output
            ? '{"item":{"aggregatedOutput":"whole output"}}'
            : '{"item":{}}',
        });
        retained.push(sequence);
      }
      seed(f, ++sequence, { type: "turn/completed" });
      retained.push(sequence);
      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual(retained);
    } finally {
      f.db.$client.close();
    }
  });

  it("strips diffs from started file changes once a completion exists, including late completions", () => {
    const f = setup();
    try {
      archiveThread(f.db, noopNotifier, f.thread.id);
      const changes = [
        { path: "a.ts", kind: "update", diff: "@@ -1 +1 @@\n-a\n+b" },
        { path: "b.ts", kind: "add", movePath: "c.ts", diff: "+new" },
      ];
      const fileChange = (itemId: string, status: string) =>
        JSON.stringify({
          item: { type: "fileChange", id: itemId, changes, status, approvalStatus: null },
        });
      const started = (sequence: number, itemId: string, parentToolCallId: string | null = null) =>
        seed(f, sequence, {
          type: "item/started",
          itemId,
          itemKind: "fileChange",
          parentToolCallId,
          data: fileChange(itemId, "pending"),
        });
      const completed = (sequence: number, itemId: string) =>
        seed(f, sequence, {
          type: "item/completed",
          itemId,
          itemKind: "fileChange",
          data: fileChange(itemId, "completed"),
        });
      started(1, "done");
      completed(2, "done");
      started(3, "open");
      started(4, "nested", "parent");
      completed(5, "nested");
      seed(f, 6, { type: "turn/completed" });
      const dataAt = (sequence: number) =>
        JSON.parse(
          f.db
            .select({ data: events.data })
            .from(events)
            .where(eq(events.id, `${f.thread.id}-${sequence}`))
            .get()?.data ?? "null",
        );
      const stripped = {
        item: {
          type: "fileChange",
          id: "done",
          changes: [
            { path: "a.ts", kind: "update" },
            { path: "b.ts", kind: "add", movePath: "c.ts" },
          ],
          status: "pending",
          approvalStatus: null,
        },
      };

      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(dataAt(1)).toEqual(stripped);
      expect(dataAt(2)).toEqual(JSON.parse(fileChange("done", "completed")));
      expect(dataAt(3)).toEqual(JSON.parse(fileChange("open", "pending")));
      expect(dataAt(4)).toEqual(JSON.parse(fileChange("nested", "pending")));

      completed(7, "open");
      seed(f, 8, { type: "turn/completed" });
      cycle(f, "resolved-items");
      expect(dataAt(3)).toEqual({
        item: { ...stripped.item, id: "open" },
      });
    } finally {
      f.db.$client.close();
    }
  });

  it("revisits threads proven under the previous resolved-item rules", () => {
    const f = setup();
    try {
      seed(f, 1, {
        type: "item/started",
        itemId: "cmd",
        itemKind: "commandExecution",
        data: "{}",
      });
      seed(f, 2, {
        type: "item/commandExecution/outputDelta",
        itemId: "cmd",
        data: '{"delta":"whole output"}',
      });
      seed(f, 3, {
        type: "item/completed",
        itemId: "cmd",
        itemKind: "commandExecution",
        data: '{"item":{"aggregatedOutput":"whole output"}}',
      });
      seed(f, 4, { type: "turn/completed" });
      f.db.delete(threadPruningWork).run();
      f.db
        .insert(threadPruningCursors)
        .values([
          { policy: "resolved-items", scope: "", version: 1, updatedAt: 1 },
          ...(["deltas", "background"] as const).map((policy) => ({
            policy,
            scope: f.thread.id,
            threadId: f.thread.id,
            version: 2,
            sequence: 3,
            upperSequence: 3,
            updatedAt: 1,
          })),
        ])
        .run();
      expect(
        getNextThreadPruningPolicy(
          f.db,
          new Set([
            "rate-limits",
            "usage",
            "turn-diffs",
            "provider-env-values",
            "extension-states",
            "diagnostics",
          ]),
        ),
      ).toBe("resolved-items");
      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual([1, 3, 4]);
    } finally {
      f.db.$client.close();
    }
  });

  it("rotates scoped live policies durably and drains active usage without global idle cleanup", () => {
    let f = setup();
    try {
      f.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, f.thread.id))
        .run();
      for (let i = 1; i <= 200; i++) {
        seed(f, i, {
          type: "thread/contextWindowUsage/updated",
          data: JSON.stringify({
            contextWindowUsage: {
              usedTokens: i,
              modelContextWindow: i === 1 ? 200000 : null,
            },
          }),
        });
      }
      seed(f, 201, { type: "turn/completed" });
      const policies = [];
      for (let i = 0; i < 160; i++) {
        const policy = getNextThreadPruningPolicy(f.db, new Set(), f.thread.id);
        if (policy === null) throw new Error("Missing policy");
        policies.push(policy);
        const result = advanceThreadPruning(f.db, { threadId: f.thread.id });
        expect(result.scanned).toBeLessThanOrEqual(32);
        expect(result.removed).toBeLessThanOrEqual(32);
        if (i === 6) {
          const saved = f.db.$client.serialize();
          f.db.$client.close();
          f = { ...f, db: createConnection(saved) };
        }
      }
      expect(policies.slice(0, 8)).toEqual([
        "rate-limits",
        "usage",
        "turn-diffs",
        "resolved-items",
        "rate-limits",
        "usage",
        "turn-diffs",
        "resolved-items",
      ]);
      expect(sequences(f)).toEqual([1, 200, 201]);
      expect(
        f.db
          .select()
          .from(threadPruningCursors)
          .all()
          .every((row) => row.scope === f.thread.id),
      ).toBe(true);
    } finally {
      f.db.$client.close();
    }
  });

  it("reaches resolved deltas beyond unrelated history in one scoped advance", () => {
    const f = setup();
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 2000; i++)
          seed(f, i, { type: "provider/warning" });
        seed(f, 2001, { type: "item/agentMessage/delta", itemId: "message" });
        seed(f, 2002, { type: "item/agentMessage/delta", itemId: "message" });
        seed(f, 2003, {
          type: "item/completed",
          itemKind: "agentMessage",
          itemId: "message",
        });
      });
      for (let i = 0; i < 3; i++)
        advanceThreadPruning(f.db, { threadId: f.thread.id });
      const result = advanceThreadPruning(f.db, { threadId: f.thread.id });
      expect(result.policy).toBe("resolved-items");
      expect(result.scanned).toBe(2);
      expect(result.removed).toBe(1);
      expect(sequences(f)).toContain(2001);
      expect(sequences(f)).not.toContain(2002);
      expect(sequences(f)).toContain(2003);
    } finally {
      f.db.$client.close();
    }
  });

  it("rolls back scoped live progress and deletion and restores the busy timeout", () => {
    const f = setup();
    try {
      seed(f, 1);
      seed(f, 2);
      f.db.run(
        sql`CREATE TRIGGER fail_live_advance BEFORE UPDATE ON thread_pruning_cursors BEGIN SELECT RAISE(ABORT, 'live advance failed'); END`,
      );
      const generation = getThreadEventRewriteGeneration(f.thread.id);
      expect(() =>
        advanceThreadPruning(f.db, { threadId: f.thread.id }),
      ).toThrow("live advance failed");
      expect(f.db.$client.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(sequences(f)).toEqual([1, 2]);
      expect(f.db.select().from(threadPruningCursors).all()).toEqual([]);
      expect(getThreadEventRewriteGeneration(f.thread.id)).toBe(generation);
      f.db.run(sql`DROP TRIGGER fail_live_advance`);
      expect(
        advanceThreadPruning(f.db, { threadId: f.thread.id }).removed,
      ).toBe(1);
      expect(getThreadEventRewriteGeneration(f.thread.id)).toBe(generation + 1);
    } finally {
      f.db.$client.close();
    }
  });

  it("isolates live progress by thread and preserves global progress on thread deletion", () => {
    const f = setup();
    try {
      const other = {
        ...f,
        thread: createThread(f.db, noopNotifier, {
          createdByUserId: getOwnerUserId(f.db),
          status: "idle",
          projectId: f.project.id,
          providerId: "codex",
        }),
      };
      for (const fixture of [f, other]) {
        fixture.db.transaction(() => {
          for (let i = 1; i <= 600; i++)
            seed(fixture, i, { type: "item/agentMessage/delta" });
        });
        for (let i = 0; i < 4; i++)
          advanceThreadPruning(f.db, { threadId: fixture.thread.id });
      }
      advanceThreadPruning(f.db, "rate-limits");
      const before = f.db.select().from(threadPruningCursors).all();
      expect(
        before
          .filter((row) => row.policy === "deltas")
          .map((row) => row.scope)
          .sort(),
      ).toEqual([f.thread.id, other.thread.id].sort());
      const hasUnfinishedLiveDeltaPass = () =>
        f.db
          .select()
          .from(threadPruningCursors)
          .all()
          .some(
            (row) =>
              row.policy === "deltas" &&
              row.scope === f.thread.id &&
              row.sequence < row.upperSequence,
          );
      for (let i = 0; i < 1000 && hasUnfinishedLiveDeltaPass(); i++)
        advanceThreadPruning(f.db, { threadId: f.thread.id });
      expect(hasUnfinishedLiveDeltaPass()).toBe(false);
      const remaining = f.db.select().from(threadPruningCursors).all();
      expect(remaining.filter((row) => row.scope !== f.thread.id)).toEqual(
        before.filter((row) => row.scope !== f.thread.id),
      );
      f.db.delete(threads).where(eq(threads.id, other.thread.id)).run();
      expect(
        f.db
          .select()
          .from(threadPruningCursors)
          .all()
          .filter((row) => row.scope !== f.thread.id),
      ).toEqual(before.filter((row) => row.scope === ""));
    } finally {
      f.db.$client.close();
    }
  });

  it("keeps only the latest thread snapshot across restart and late arrivals", () => {
    let f = setup();
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 1100; i++)
          seed(f, i, {
            data: JSON.stringify({
              rateLimits: { providerId: "codex" },
            }),
          });
        for (const [i, data] of [
          "{broken",
          "{}",
          '{"rateLimits":{"providerId":3}}',
          '{"rateLimits":{"providerId":""}}',
        ].entries())
          seed(f, 1101 + i, { data });
      });
      advanceThreadPruning(f.db, "rate-limits");
      expect(
        advanceThreadPruning(f.db, "rate-limits").scanned,
      ).toBeLessThanOrEqual(64);
      seed(f, 1105);
      const saved = f.db.$client.serialize();
      f.db.$client.close();
      f = { ...f, db: createConnection(saved) };
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([1105]);
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([1105]);
      expect(
        getLatestStoredRateLimitsEvent(f.db, {
          threadId: f.thread.id,
        })?.sequence,
      ).toBe(1105);
      expect(cycle(f, "rate-limits").reduce((n, r) => n + r.removed, 0)).toBe(
        0,
      );
    } finally {
      f.db.$client.close();
    }
  });

  it("advances live cleanup past retained first deltas and revisits late completions", () => {
    const f = setup();
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 125; i++) {
          seed(f, i, { type: "item/agentMessage/delta", itemId: `item-${i}` });
          seed(f, 126 + i, {
            type: "item/completed",
            itemKind: "agentMessage",
            itemId: `item-${i}`,
          });
        }
        seed(f, 126, { type: "item/agentMessage/delta", itemId: "item-1" });
        seed(f, 252, { type: "turn/completed" });
      });
      f.db.run(
        sql`CREATE TRIGGER fail_live_insert BEFORE INSERT ON thread_pruning_cursors WHEN NEW.policy = 'deltas' BEGIN SELECT RAISE(ABORT, 'live insert failed'); END`,
      );
      expect(() => advanceThreadPruning(f.db, "resolved-items")).toThrow(
        "live insert failed",
      );
      expect(sequences(f)).toContain(126);
      expect(f.db.select().from(threadPruningCursors).all()).toEqual([]);
      f.db.run(sql`DROP TRIGGER fail_live_insert`);
      expect(
        cycle(f, "resolved-items").reduce((n, r) => n + r.removed, 0),
      ).toBe(1);
      expect(sequences(f)).not.toContain(126);
      expect(sequences(f).filter((sequence) => sequence <= 125)).toHaveLength(
        125,
      );
      seed(f, 253, { type: "item/agentMessage/delta", itemId: "late" });
      seed(f, 254, { type: "item/agentMessage/delta", itemId: "late" });
      cycle(f, "resolved-items");
      expect(sequences(f)).toContain(254);
      seed(f, 255, {
        type: "item/completed",
        itemKind: "agentMessage",
        itemId: "late",
      });
      cycle(f, "resolved-items");
      expect(sequences(f)).toContain(253);
      expect(sequences(f)).not.toContain(254);
    } finally {
      f.db.$client.close();
    }
  });

  it("persists unfinished live probes across restart and rolls progress back with deletion", () => {
    let f = setup();
    try {
      seed(f, 1, {
        type: "item/agentMessage/delta",
        itemId: "reused",
        parentToolCallId: "target",
      });
      seed(f, 2, {
        type: "item/agentMessage/delta",
        itemId: "reused",
        parentToolCallId: "target",
      });
      f.db.transaction(() => {
        for (let i = 3; i <= 1202; i++)
          seed(f, i, {
            type: "item/completed",
            itemKind: "agentMessage",
            itemId: "reused",
            parentToolCallId: `other-${i}`,
          });
        seed(f, 1203, {
          type: "item/completed",
          itemKind: "agentMessage",
          itemId: "reused",
          parentToolCallId: "target",
        });
      });
      expect(advanceThreadPruning(f.db, "resolved-items").removed).toBe(0);
      const before = f.db.select().from(threadPruningCursors).all();
      expect(
        before.find((row) => row.policy === "deltas")?.probeSequence,
      ).toBeGreaterThan(0);
      f.db.run(
        sql`CREATE TRIGGER fail_live_cursor BEFORE UPDATE ON thread_pruning_cursors BEGIN SELECT RAISE(ABORT, 'live cursor failed'); END`,
      );
      expect(() => advanceThreadPruning(f.db, "resolved-items")).toThrow(
        "live cursor failed",
      );
      expect(f.db.select().from(threadPruningCursors).all()).toEqual(before);
      f.db.run(sql`DROP TRIGGER fail_live_cursor`);
      const saved = f.db.$client.serialize();
      f.db.$client.close();
      f = { ...f, db: createConnection(saved) };
      cycle(f, "resolved-items");
      expect(sequences(f)).toContain(1);
      expect(sequences(f)).not.toContain(2);
      f.db.delete(threads).where(eq(threads.id, f.thread.id)).run();
      expect(
        f.db
          .select()
          .from(threadPruningCursors)
          .all()
          .filter((row) => row.scope !== ""),
      ).toEqual([]);
    } finally {
      f.db.$client.close();
    }
  });

  it("finishes unarchived cleanup in the background and advances past retained task progress", () => {
    const f = setup();
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 510; i++)
          seed(f, i, {
            type: "item/backgroundTask/progress",
            itemId: `task-${i}`,
          });
        seed(f, 511, {
          type: "item/backgroundTask/progress",
          itemId: "task-1",
        });
        seed(f, 512, { type: "turn/completed" });
      });
      cycle(f, "resolved-items");
      expect(sequences(f)).not.toContain(1);
      expect(sequences(f)).toContain(511);
      seed(f, 513, { type: "item/agentMessage/delta", itemId: "message" });
      seed(f, 514, { type: "item/agentMessage/delta", itemId: "message" });
      seed(f, 515, {
        type: "item/completed",
        itemId: "message",
        itemKind: "agentMessage",
      });
      cycle(f, "resolved-items");
      expect(sequences(f)).toContain(513);
      expect(sequences(f)).not.toContain(514);
    } finally {
      f.db.$client.close();
    }
  }, 15_000);

  it("deletes exactly the event types listed as prunable and never the rows a timeline window can start at", () => {
    const f = setup();
    try {
      const seeded: { sequence: number; type: string }[] = [];
      const add = (values: Partial<typeof events.$inferInsert>) => {
        const sequence = seeded.length + 1;
        seed(f, sequence, values);
        seeded.push({ sequence, type: values.type ?? "provider/rateLimits/updated" });
      };
      f.db.transaction(() => {
        for (let i = 0; i < 3; i++) add({ type: "provider/rateLimits/updated" });
        for (const modelContextWindow of [200000, null, null])
          add({
            type: "thread/contextWindowUsage/updated",
            data: JSON.stringify({ contextWindowUsage: { modelContextWindow } }),
          });
        for (let i = 0; i < 3; i++)
          add({ type: "thread/tokenUsage/updated", data: "{}" });
        for (let i = 0; i < 3; i++)
          add({ type: "turn/diff/updated", data: '{"diff":"x"}' });
        for (const [type, itemKind, output] of [
          ["item/agentMessage/delta", "agentMessage", "{}"],
          ["item/reasoning/textDelta", "reasoning", "{}"],
          ["item/reasoning/summaryTextDelta", "reasoning", "{}"],
          [
            "item/commandExecution/outputDelta",
            "commandExecution",
            '{"aggregatedOutput":"x"}',
          ],
        ] as const) {
          const itemId = `${type}-item`;
          add({ type: "item/started", itemId, itemKind, data: "{}" });
          for (let i = 0; i < 3; i++)
            add({ type, itemId, data: '{"delta":"x"}' });
          add({
            type: "item/completed",
            itemId,
            itemKind,
            data: `{"item":${output}}`,
          });
        }
        for (let i = 0; i < 2; i++)
          add({ type: "item/backgroundTask/progress", itemId: "task" });
        for (let i = 0; i < 3; i++)
          add({
            type: "thread/extensionState/updated",
            data: JSON.stringify({
              kind: "bb/provider-commands",
              payload: { commands: [{ name: "cmd" }] },
            }),
          });
        add({
          type: "provider/unhandled",
          data: JSON.stringify({
            providerId: "codex",
            rawType: "sdk/noise",
            rawEvent: { method: "sdk/noise" },
          }),
        });
        add({ type: "turn/completed", data: "{}" });
      });
      for (const policy of THREAD_PRUNING_POLICIES) cycle(f, policy);

      const remaining = new Set(sequences(f));
      const deletedTypes = new Set(
        seeded
          .filter((row) => !remaining.has(row.sequence))
          .map((row) => row.type),
      );
      expect([...deletedTypes].sort()).toEqual(
        [...PRUNABLE_THREAD_EVENT_TYPES].sort(),
      );
      const firstDelta = seeded.find(
        (row) => row.type === "item/agentMessage/delta",
      )!;
      expect(
        findUnprunableThreadEventSequence(f.db, {
          beforeSequence: seeded.length + 1,
          sequenceStart: 1,
          threadId: f.thread.id,
        }),
      ).toBe(firstDelta.sequence - 1);
    } finally {
      f.db.$client.close();
    }
  });

  it("prunes oversized snapshots without parsing their payloads", () => {
    const f = setup();
    try {
      const data = JSON.stringify({
        rateLimits: { providerId: "codex" },
        padding: "x".repeat(2 * 1024 * 1024),
      });
      seed(f, 1, { data });
      seed(f, 2, { data });
      const first = advanceThreadPruning(f.db, "rate-limits");
      expect(first.scanned).toBe(2);
      expect(first.removed).toBe(1);
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([2]);
    } finally {
      f.db.$client.close();
    }
  });

  it("rolls back the cursor and deletions together without publishing a rewrite generation", () => {
    const f = setup();
    try {
      seed(f, 1);
      f.db
        .insert(threadPruningCursors)
        .values({ policy: "rate-limits", version: 1, updatedAt: 1 })
        .run();
      seed(f, 2);
      const before = f.db.select().from(threadPruningCursors).all();
      const generation = getThreadEventRewriteGeneration(f.thread.id);
      f.db.run(
        sql`CREATE TRIGGER fail_pruning BEFORE UPDATE ON thread_pruning_cursors BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
      );
      expect(() => advanceThreadPruning(f.db, "rate-limits")).toThrow(
        "injected failure",
      );
      expect(sequences(f)).toEqual([1, 2]);
      expect(f.db.select().from(threadPruningCursors).all()).toEqual(before);
      expect(getThreadEventRewriteGeneration(f.thread.id)).toBe(generation);
      f.db.run(sql`DROP TRIGGER fail_pruning`);
      expect(advanceThreadPruning(f.db, "rate-limits").removed).toBe(1);
      expect(getThreadEventRewriteGeneration(f.thread.id)).toBe(generation + 1);
    } finally {
      f.db.$client.close();
    }
  });

  it("resumes after a competing writer and preserves the current latest snapshot after truncation", () => {
    let f = setup();
    const directory = mkdtempSync(join(tmpdir(), "bb-pruning-concurrent-"));
    const path = join(directory, "fixture.db");
    let writer: ReturnType<typeof createConnection> | undefined;
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 600; i++) seed(f, i);
      });
      writeFileSync(path, f.db.$client.serialize());
      f.db.$client.close();
      f = { ...f, db: createConnection(path) };
      writer = createConnection(path);
      advanceThreadPruning(f.db, "rate-limits");
      writer.$client.exec("BEGIN IMMEDIATE");
      expect(() =>
        advanceThreadPruning(f.db, { threadId: f.thread.id }),
      ).toThrow("database is locked");
      expect(f.db.$client.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(() => advanceThreadPruning(f.db, "rate-limits")).toThrow(
        "database is locked",
      );
      expect(f.db.$client.pragma("busy_timeout", { simple: true })).toBe(5000);
      writer.$client.exec("ROLLBACK");
      const batch = advanceThreadPruning(f.db, "rate-limits");
      const nextSurvivor = 599;
      expect(batch.removed).toBeLessThanOrEqual(64);
      writer.delete(events).where(eq(events.sequence, 600)).run();
      markThreadPruningWork(writer, [f.thread.id]);
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([nextSurvivor]);
      expect(
        getLatestStoredRateLimitsEvent(f.db, {
          threadId: f.thread.id,
        })?.sequence,
      ).toBe(nextSurvivor);
    } finally {
      writer?.$client.close();
      f.db.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("revisits new thread IDs behind the traversal cursor", () => {
    const f = setup();
    try {
      seed(f, 1);
      seed(f, 2);
      cycle(f, "rate-limits");
      const added = createThread(f.db, noopNotifier, {
        createdByUserId: getOwnerUserId(f.db),
        status: "idle",
        projectId: f.project.id,
        providerId: "claude",
      });
      f.db
        .update(threads)
        .set({ id: "aaa-pruning" })
        .where(eq(threads.id, added.id))
        .run();
      const newer = { ...f, thread: { ...added, id: "aaa-pruning" } };
      seed(newer, 1);
      seed(newer, 2);
      cycle(f, "rate-limits");
      expect(sequences(newer)).toEqual([2]);
    } finally {
      f.db.$client.close();
    }
  });

  it("retains the latest historical row and skips incoming diffs without allocating sequences", () => {
    const f = setup();
    try {
      seed(f, 1, { type: "turn/started", providerThreadId: "old", data: "{}" });
      seed(f, 2, {
        type: "item/completed",
        itemId: "edit",
        itemKind: "fileChange",
        data: '{"item":{"type":"fileChange","id":"edit","changes":[]}}',
      });
      seed(f, 3, {
        type: "turn/diff/updated",
        providerThreadId: "new",
        data: '{"diff":"large"}',
      });
      cycle(f, "turn-diffs");
      expect(sequences(f)).toEqual([1, 2, 3]);
      expect(getHighWaterMarks(f.db, [f.thread.id])[f.thread.id]).toBe(3);
      expect(getLastStoredProviderThreadId(f.db, f.thread.id)).toBeNull();
      expect(
        [turnInterruptionState(f.db, f.thread.id)][0]?.latestProviderThreadId,
      ).toBeNull();
      const result = f.db.transaction((tx) =>
        appendDaemonEventsInTransaction(tx, [
          {
            threadId: f.thread.id,
            environmentId: null,
            scope: turnScope("turn"),
            providerThreadId: "newer",
            type: "turn/diff/updated",
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            data: '{"diff":"never stored"}',
          },
          {
            threadId: f.thread.id,
            environmentId: null,
            scope: turnScope("turn"),
            providerThreadId: "newer",
            type: "item/completed",
            itemId: "edit2",
            itemKind: "fileChange",
            parentToolCallId: null,
            data: '{"item":{"type":"fileChange","id":"edit2","changes":[]}}',
          },
        ]),
      );
      expect(result.acceptedEvents.map((r) => r.sequence)).toEqual([4]);
      expect(result.insertedInputIndexes).toEqual([1]);
      expect(sequences(f)).toEqual([1, 2, 3, 4]);
      expect(getLastStoredProviderThreadId(f.db, f.thread.id)).toBeNull();
      cycle(f, "turn-diffs");
      expect(sequences(f)).toEqual([1, 2, 4]);
      expect(getHighWaterMarks(f.db, [f.thread.id])[f.thread.id]).toBe(4);
    } finally {
      f.db.$client.close();
    }
  });

  it("preserves the current latest row when resuming after truncation", () => {
    const f = setup();
    try {
      f.db.transaction(() => {
        for (let i = 1; i <= 1200; i++)
          seed(f, i, { type: "turn/diff/updated", data: "{}" });
      });
      expect(advanceThreadPruning(f.db, "turn-diffs").removed).toBe(500);
      f.db.transaction((tx) =>
        deleteThreadEventSuffixInTransaction(tx, {
          threadId: f.thread.id,
          cutoffSequence: 1000,
          oldMaxSequence: 1200,
        }),
      );
      expect(getHighWaterMarks(f.db, [f.thread.id])[f.thread.id]).toBe(999);
      cycle(f, "turn-diffs");
      expect(sequences(f)).toEqual([999]);
      expect(getHighWaterMarks(f.db, [f.thread.id])[f.thread.id]).toBe(999);
    } finally {
      f.db.$client.close();
    }
  });

  it("recovers identity from retained lifecycle events and respects context clearing", () => {
    const f = setup();
    try {
      seed(f, 1, {
        type: "thread/identity",
        providerThreadId: "old",
        data: "{}",
      });
      seed(f, 2, { type: "turn/started", providerThreadId: "old", data: "{}" });
      seed(f, 3, {
        type: "turn/diff/updated",
        providerThreadId: "old",
        data: "{}",
      });
      seed(f, 4, {
        type: "thread/identity",
        providerThreadId: "new",
        data: "{}",
      });
      seed(f, 5, {
        type: "turn/diff/updated",
        providerThreadId: "new",
        data: "{}",
      });
      seed(f, 6, {
        type: "turn/completed",
        providerThreadId: "new",
        data: "{}",
      });
      seed(f, 7, { type: "system/error", providerThreadId: null, data: "{}" });
      cycle(f, "turn-diffs");
      expect(sequences(f)).toEqual([1, 2, 4, 6, 7]);
      expect(getLastStoredProviderThreadId(f.db, f.thread.id)).toBe("new");
      expect(
        [turnInterruptionState(f.db, f.thread.id)][0]?.latestProviderThreadId,
      ).toBe("new");
      seed(f, 8, {
        type: "system/operation",
        data: JSON.stringify({
          operation: THREAD_CONTEXT_CLEAR_OPERATION,
          status: "completed",
        }),
      });
      expect(getLastStoredProviderThreadId(f.db, f.thread.id)).toBeNull();
      seed(f, 9, {
        type: "thread/identity",
        providerThreadId: "replacement",
        data: "{}",
      });
      expect(getLastStoredProviderThreadId(f.db, f.thread.id)).toBe(
        "replacement",
      );
    } finally {
      f.db.$client.close();
    }
  });

  it("drains more than 500 resolved deltas and preserves scope, first-delta and output guards", () => {
    const f = setup();
    try {
      archiveThread(f.db, noopNotifier, f.thread.id);
      f.db.transaction(() => {
        for (let i = 1; i <= 1200; i++)
          seed(f, i, {
            type: "item/commandExecution/outputDelta",
            itemId: "cmd",
            itemKind: "commandExecution",
            data: '{"delta":"x"}',
          });
        seed(f, 1201, {
          type: "item/completed",
          itemId: "cmd",
          itemKind: "commandExecution",
          data: '{"item":{"aggregatedOutput":"x"}}',
        });
        for (let i = 1202; i <= 1203; i++)
          seed(f, i, {
            type: "item/commandExecution/outputDelta",
            itemId: "cmd",
            turnId: "other",
            data: '{"delta":"keep"}',
          });
        for (let i = 1204; i <= 1205; i++)
          seed(f, i, {
            type: "item/commandExecution/outputDelta",
            itemId: "cmd",
            parentToolCallId: "nested",
            data: '{"delta":"keep"}',
          });
        for (let i = 1206; i <= 1207; i++)
          seed(f, i, {
            type: "item/commandExecution/outputDelta",
            itemId: "no-output",
            data: '{"delta":"keep"}',
          });
        seed(f, 1208, {
          type: "item/completed",
          itemId: "no-output",
          itemKind: "commandExecution",
          data: '{"item":{}}',
        });
      });
      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual([
        1, 1201, 1202, 1203, 1204, 1205, 1206, 1207, 1208,
      ]);
    } finally {
      f.db.$client.close();
    }
  });

  it("preserves the first delta of each type across batches with reversed storage order", () => {
    const f = setup();
    try {
      const types = [
        "item/agentMessage/delta",
        "item/commandExecution/outputDelta",
        "item/reasoning/summaryTextDelta",
        "item/reasoning/textDelta",
      ] as const;
      for (const [index, itemKind] of (
        ["agentMessage", "commandExecution", "reasoning"] as const
      ).entries()) {
        seed(f, 13 + index, {
          type: "item/completed",
          itemId: "item",
          itemKind,
          data: '{"item":{"aggregatedOutput":"complete"}}',
        });
      }
      for (let sequence = 12; sequence > 0; sequence--) {
        seed(f, sequence, {
          type: types[(sequence - 1) % types.length],
          itemId: "item",
        });
      }
      seed(f, 16, { type: "turn/completed" });
      let complete = false;
      let removed = 0;
      for (let i = 0; i < 30; i++) {
        const batch = f.db.transaction((tx) =>
          advanceLiveEventPruning(tx, {
            threadId: f.thread.id,
            kind: "deltas",
            limit: 5,
            deadline: Number.POSITIVE_INFINITY,
          }),
        );
        expect(batch.scanned).toBeLessThanOrEqual(5);
        removed += batch.removed;
        if (batch.complete) {
          complete = true;
          break;
        }
      }
      expect(complete).toBe(true);
      expect(removed).toBe(8);
      expect(sequences(f)).toEqual([1, 2, 3, 4, 13, 14, 15, 16]);
    } finally {
      f.db.$client.close();
    }
  });

  it("rechecks archive status and the latest-event safeguard between rate batches", () => {
    const f = setup();
    try {
      for (let i = 1; i <= 130; i++) seed(f, i);
      seed(f, 131, { type: "turn/completed" });
      archiveThread(f.db, noopNotifier, f.thread.id);
      expect(advanceThreadPruning(f.db, "rate-limits").removed).toBe(64);
      unarchiveThread(f.db, noopNotifier, f.thread.id);
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([130, 131]);
      archiveThread(f.db, noopNotifier, f.thread.id);
      f.db.delete(events).where(eq(events.sequence, 131)).run();
      markThreadPruningWork(f.db, [f.thread.id]);
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([130]);
      seed(f, 131, { type: "turn/completed" });
      cycle(f, "rate-limits");
      expect(sequences(f)).toEqual([131]);
    } finally {
      f.db.$client.close();
    }
  });

  it.each([null, 1])(
    "keeps only root usage and capacity witnesses with archivedAt=%s",
    (archivedAt) => {
      const f = setup();
      try {
        if (archivedAt !== null) archiveThread(f.db, noopNotifier, f.thread.id);
        for (let sequence = 1; sequence <= 6; sequence++) {
          seed(f, sequence, {
            type: "thread/contextWindowUsage/updated",
            data: JSON.stringify({
              contextWindowUsage: {
                usedTokens: sequence * 100,
                modelContextWindow: sequence === 2 ? 200000 : null,
              },
            }),
          });
          seed(f, sequence + 6, {
            type: "thread/tokenUsage/updated",
            data: JSON.stringify({
              tokenUsage: {
                modelContextWindow: sequence === 1 ? 200000 : null,
              },
            }),
          });
        }
        seed(f, 13, {
          type: "turn/started",
          turnId: "nested",
          parentToolCallId: "parent",
        });
        seed(f, 14, {
          type: "thread/contextWindowUsage/updated",
          turnId: "nested",
          data: '{"contextWindowUsage":{"modelContextWindow":1000}}',
        });
        seed(f, 15, { type: "thread/tokenUsage/updated", turnId: "nested" });
        cycle(f, "usage");
        expect(sequences(f)).toEqual([2, 6, 12, 13, 15]);
        seed(f, 16, { type: "turn/completed" });
        cycle(f, "usage");
        expect(sequences(f)).toEqual([2, 6, 12, 13, 16]);
      } finally {
        f.db.$client.close();
      }
    },
  );

  it("retains the latest context snapshot boundary through pruning between estimates", () => {
    const f = setup();
    try {
      const usage = (sequence: number, values: object) =>
        seed(f, sequence, {
          type: "thread/contextWindowUsage/updated",
          data: JSON.stringify({
            contextWindowUsage: { estimated: true, ...values },
          }),
        });
      usage(1, {
        usedTokens: 128000,
        modelContextWindow: 256000,
        snapshot: {
          contextWindowTokens: 256000,
          autoCompactAtTokens: 223000,
        },
      });
      usage(2, { usedTokens: 140000, modelContextWindow: 1000000 });
      usage(3, { usedTokens: 150000, modelContextWindow: 1000000 });
      cycle(f, "usage");
      expect(sequences(f)).toEqual([1, 3]);
      usage(4, { usedTokens: null, modelContextWindow: null });
      usage(5, { usedTokens: 160000, modelContextWindow: 1000000 });
      cycle(f, "usage");
      expect(sequences(f)).toEqual([4, 5]);
    } finally {
      f.db.$client.close();
    }
  });

  it("reports exact removed UTF-8 bytes while retaining usage keepers", () => {
    const f = setup();
    try {
      const context = (modelContextWindow: number | null) =>
        JSON.stringify({
          contextWindowUsage: { modelContextWindow },
          text: "é🙂",
        });
      const payloads = [
        context(200000),
        context(null),
        context(null),
        "",
        "é🙂\0x",
        "{}",
        "malformed",
      ];
      for (const [index, data] of payloads.entries())
        seed(f, index + 1, {
          type:
            index < 3
              ? "thread/contextWindowUsage/updated"
              : "thread/tokenUsage/updated",
          data,
        });
      seed(f, 8, {
        type: "turn/started",
        turnId: "nested",
        parentToolCallId: "tool",
      });
      seed(f, 9, {
        type: "thread/tokenUsage/updated",
        turnId: "nested",
        data: "{}",
      });
      seed(f, 10, { type: "turn/completed" });
      const results = cycle(f, "usage");
      expect(sequences(f)).toEqual([1, 3, 7, 8, 10]);
      expect(results.reduce((total, result) => total + result.removed, 0)).toBe(
        5,
      );
      expect(
        results.reduce((total, result) => total + result.removedBytes, 0),
      ).toBe(
        Buffer.byteLength(context(null)) + Buffer.byteLength("é🙂\0x") + 4,
      );
      expect(
        results
          .filter((result) => result.removed === 0)
          .every((result) => result.removedBytes === 0),
      ).toBe(true);
    } finally {
      f.db.$client.close();
    }
  });

  it("restarts usage keeper discovery after a keeper disappears during a visit", () => {
    const f = setup();
    try {
      archiveThread(f.db, noopNotifier, f.thread.id);
      f.db.transaction(() => {
        for (let i = 1; i <= 600; i++)
          seed(f, i, {
            type: "thread/contextWindowUsage/updated",
            data: JSON.stringify({
              contextWindowUsage: {
                modelContextWindow: i === 1 ? 200000 : null,
              },
            }),
          });
        seed(f, 1000, {
          type: "system/error",
          scopeKind: "thread",
          turnId: null,
          data: "{}",
        });
      });
      advanceThreadPruning(f.db, "usage");
      advanceThreadPruning(f.db, "usage");
      f.db.delete(events).where(eq(events.sequence, 600)).run();
      markThreadPruningWork(f.db, [f.thread.id]);
      expect(advanceThreadPruning(f.db, "usage").removed).toBe(0);
      cycle(f, "usage");
      cycle(f, "usage");
      expect(sequences(f)).toEqual([1, 599, 1000]);
    } finally {
      f.db.$client.close();
    }
  });

  it("revisits deltas whose completion arrives after their candidate window", () => {
    const f = setup();
    try {
      archiveThread(f.db, noopNotifier, f.thread.id);
      f.db.transaction(() => {
        for (let i = 1; i <= 800; i++)
          seed(f, i, {
            type: "item/agentMessage/delta",
            itemId: "late",
            data: '{"delta":"part"}',
          });
      });
      for (let i = 0; i < 10; i++) {
        const result = advanceThreadPruning(f.db, "resolved-items");
        if (result.scanned > 0) break;
      }
      seed(f, 801, {
        type: "item/completed",
        itemId: "late",
        itemKind: "agentMessage",
        data: '{"item":{"text":"complete"}}',
      });
      cycle(f, "resolved-items");
      expect(sequences(f)).toContain(1);
      cycle(f, "resolved-items");
      expect(sequences(f)).toEqual([1, 801]);
    } finally {
      f.db.$client.close();
    }
  });

  it("resumes bounded support probes through adversarial reused-item scopes", () => {
    let f = setup();
    try {
      archiveThread(f.db, noopNotifier, f.thread.id);
      seed(f, 1, {
        type: "item/agentMessage/delta",
        itemId: "reused",
        parentToolCallId: "target",
      });
      seed(f, 2, {
        type: "item/agentMessage/delta",
        itemId: "reused",
        parentToolCallId: "target",
      });
      f.db.transaction(() => {
        for (let i = 3; i <= 1202; i++)
          seed(f, i, {
            type: "item/completed",
            itemId: "reused",
            itemKind: "agentMessage",
            parentToolCallId: `other-${i}`,
            data: '{"item":{"text":"unrelated"}}',
          });
        seed(f, 1203, {
          type: "item/completed",
          itemId: "reused",
          itemKind: "agentMessage",
          parentToolCallId: "target",
          data: '{"item":{"text":"complete"}}',
        });
      });
      let pending = false;
      for (let i = 0; i < 30; i++) {
        advanceThreadPruning(f.db, "resolved-items");
        if (
          f.db
            .select()
            .from(threadPruningCursors)
            .all()
            .some((row) => row.probeEventId !== null && row.probeSequence > 0)
        ) {
          pending = true;
          break;
        }
      }
      expect(pending).toBe(true);
      const saved = f.db.$client.serialize();
      f.db.$client.close();
      f = { ...f, db: createConnection(saved) };
      expect(sequences(f)).toContain(2);
      const results = cycle(f, "resolved-items");
      expect(results.reduce((sum, r) => sum + r.removed, 0)).toBe(1);
      expect(sequences(f)).toContain(1);
      expect(sequences(f)).not.toContain(2);
    } finally {
      f.db.$client.close();
    }
  });

  it("enqueues every thread when a policy is new or its version changes", () => {
    const f = setup();
    try {
      const other = createThread(f.db, noopNotifier, {
        createdByUserId: getOwnerUserId(f.db),
        status: "idle",
        projectId: f.project.id,
        providerId: "codex",
      });
      const fixtures = [f, { ...f, thread: other }];
      const insertUnqueuedDiffs = (from: number, through: number) => {
        for (const fixture of fixtures)
          for (let sequence = from; sequence <= through; sequence++)
            fixture.db
              .insert(events)
              .values({
                id: `${fixture.thread.id}-${sequence}`,
                threadId: fixture.thread.id,
                sequence,
                scopeKind: "turn",
                turnId: "turn",
                type: "turn/diff/updated",
                data: "{}",
                createdAt: 1,
              })
              .run();
      };
      const others = new Set<string>([
        "rate-limits",
        "usage",
        "resolved-items",
        "provider-env-values",
        "extension-states",
        "diagnostics",
      ]);
      insertUnqueuedDiffs(1, 3);
      expect(f.db.select().from(threadPruningWork).all()).toEqual([]);
      expect(getNextThreadPruningPolicy(f.db, others)).toBe("turn-diffs");
      cycle(f, "turn-diffs");
      expect(fixtures.map(sequences)).toEqual([[3], [3]]);

      insertUnqueuedDiffs(4, 6);
      expect(getNextThreadPruningPolicy(f.db, others)).toBeNull();
      f.db
        .update(threadPruningCursors)
        .set({ version: 0 })
        .where(eq(threadPruningCursors.policy, "turn-diffs"))
        .run();
      expect(getNextThreadPruningPolicy(f.db, others)).toBe("turn-diffs");
      cycle(f, "turn-diffs");
      expect(fixtures.map(sequences)).toEqual([[6], [6]]);
      expect(getNextThreadPruningPolicy(f.db, others)).toBeNull();
    } finally {
      f.db.$client.close();
    }
  });

  it("cycles past disappeared threads and resets independent versioned policies", () => {
    const f = setup();
    try {
      for (let i = 1; i <= 501; i++) seed(f, i);
      advanceThreadPruning(f.db, "rate-limits");
      f.db.delete(threads).where(eq(threads.id, f.thread.id)).run();
      expect(advanceThreadPruning(f.db, "rate-limits").action).toBe(
        "missing-thread",
      );
      cycle(f, "rate-limits");
      f.db
        .update(threadPruningCursors)
        .set({ version: 0, lastThreadId: "zzz" })
        .run();
      cycle(f, "rate-limits");
      expect(f.db.select().from(threadPruningCursors).get()?.version).toBe(1);
      expect(f.db.select().from(threadPruningCursors).all()).toHaveLength(1);
      cycle(f, "turn-diffs");
      expect(f.db.select().from(threadPruningCursors).all()).toHaveLength(2);
    } finally {
      f.db.$client.close();
    }
  });

  it("prunes repeated extension state snapshots without changing the state at any point of the thread", () => {
    const f = setup();
    const kinds = ["bb/provider-commands", "bb/session-options"];
    const stateAt = (sequence: number) => {
      const state: Record<string, string> = {};
      for (const row of f.db
        .select({ data: events.data, sequence: events.sequence })
        .from(events)
        .where(eq(events.threadId, f.thread.id))
        .orderBy(events.sequence)
        .all()) {
        const kind = JSON.parse(row.data).kind;
        if (row.sequence <= sequence && kinds.includes(kind))
          state[kind] = row.data;
      }
      return state;
    };
    try {
      const snapshots = [
        [0, "a"],
        [1, "x"],
        [0, "a"],
        [0, "a"],
        [0, "b"],
        [1, "x"],
        [0, "a"],
        [0, "a"],
        [0, "a"],
      ] as const;
      snapshots.forEach(([kind, name], index) =>
        seed(f, index + 1, {
          type: "thread/extensionState/updated",
          data: JSON.stringify({ kind: kinds[kind], payload: { name } }),
        }),
      );
      seed(f, 10, { type: "turn/completed" });
      const before = snapshots.map((_, index) => stateAt(index + 1));

      cycle(f, "extension-states");

      expect(sequences(f)).toEqual([1, 2, 5, 6, 7, 9, 10]);
      expect(snapshots.map((_, index) => stateAt(index + 1))).toEqual(before);
    } finally {
      f.db.$client.close();
    }
  });

  it("keeps diagnostic events while the user has them shown", () => {
    const f = setup();
    try {
      const settings = getAppSettings(f.db);
      setAppSettings(f.db, { ...settings, showDiagnosticEvents: true });
      seed(f, 1, {
        type: "provider/unhandled",
        data: JSON.stringify({ providerId: "codex", rawType: "sdk/noise" }),
      });
      seed(f, 2, { type: "turn/completed" });
      cycle(f, "diagnostics");
      expect(sequences(f)).toEqual([1, 2]);

      setAppSettings(f.db, settings);
      markThreadPruningWork(f.db, [f.thread.id]);
      cycle(f, "diagnostics");
      expect(sequences(f)).toEqual([2]);
    } finally {
      f.db.$client.close();
    }
  });

  it("prunes diagnostic provider/unhandled rows while preserving model fallbacks and imageGeneration items", () => {
    const f = setup();
    try {
      seed(f, 1, {
        type: "provider/unhandled",
        data: JSON.stringify({
          providerId: "codex",
          rawType: "sdk/noise",
          rawEvent: { method: "sdk/noise" },
        }),
      });
      seed(f, 2, {
        type: "provider/unhandled",
        data: JSON.stringify({
          providerId: "claude-code",
          rawType: "sdk/message",
          rawEvent: {
            jsonrpc: "2.0",
            method: "sdk/message",
            params: {
              message: {
                subtype: "model_fallback",
                original_model: "claude-opus",
                fallback_model: "claude-sonnet",
              },
            },
          },
        }),
      });
      seed(f, 3, {
        type: "provider/unhandled",
        data: JSON.stringify({
          providerId: "codex",
          rawType: "item/completed",
          rawEvent: {
            method: "item/completed",
            params: {
              item: {
                type: "imageGeneration",
                result: "small",
              },
            },
          },
        }),
      });
      seed(f, 4, {
        type: "provider/unhandled",
        data: JSON.stringify({
          providerId: "codex",
          rawType: "sdk/noise-2",
          rawEvent: { method: "sdk/noise-2" },
        }),
      });

      cycle(f, "diagnostics");
      expect(sequences(f)).toEqual([2, 3, 4]);

      seed(f, 5, { type: "turn/completed", data: "{}" });
      cycle(f, "diagnostics");
      expect(sequences(f)).toEqual([2, 3, 5]);
    } finally {
      f.db.$client.close();
    }
  });
});
