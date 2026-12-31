import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import type Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createStore } from "../api";
import { refreshedTags } from "../test-services";
import plugin from "../server";
import { commentsTag, threadsChangedTags } from "../shared/tags";

interface ExecutedStatement {
  sql: string;
}

function recordStatements(
  db: Database.Database,
  executed: ExecutedStatement[],
): void {
  const prepare = db.prepare.bind(db);
  Object.defineProperty(db, "prepare", {
    configurable: true,
    writable: true,
    value(source: string): Database.Statement {
      const statement = prepare(source);
      const sql = source.replace(/\s+/gu, " ").trim();
      const all = statement.all.bind(statement);
      const get = statement.get.bind(statement);
      const run = statement.run.bind(statement);
      statement.all = (...params: unknown[]) => {
        executed.push({ sql });
        return all(...params);
      };
      statement.get = (...params: unknown[]) => {
        executed.push({ sql });
        return get(...params);
      };
      statement.run = (...params: unknown[]) => {
        executed.push({ sql });
        return run(...params);
      };
      return statement;
    },
  });
}

function fixture(taskCount: number, mappingCount: number) {
  const queries: ExecutedStatement[] = [];
  const batches: string[][] = [];
  const host = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        list: async ({ threadIds = [] }) => {
          batches.push([...threadIds]);
          return threadIds.map((id) =>
            makeThreadResponse({ id, status: "active" }),
          );
        },
      },
    },
  });
  const bb = host.bb;
  const db = bb.storage.database();
  db.pragma("synchronous = OFF");
  recordStatements(db, queries);
  const store = createStore(bb.storage.database());
  const project = store.tasks.createProject({
    name: "Query counts",
    prefix: "QUERY",
    color: "blue",
  });
  const tasks = Array.from({ length: taskCount }, (_, index) =>
    store.tasks.createTask({ projectId: project.id, title: `Task ${index}` }),
  );
  const mappings = tasks.slice(0, mappingCount).map((task, index) =>
    store.tasks.upsertTaskThread({
      taskId: task.id,
      threadId: `thr_worker_${index}`,
      title: `Worker ${index}`,
      presetName: "Default",
      liveStatus: "working",
    }),
  );
  return {
    ...host,
    bb,
    db,
    store,
    tasks,
    mappings,
    batches,
    queries,
    async dispose() {
      await host.harness.dispose();
    },
  };
}

async function emitAllEvents(f: ReturnType<typeof fixture>, threadId: string) {
  const thread = makeThreadResponse({ id: threadId, status: "active" });
  await f.harness.emitThreadEvent("thread.created", { thread });
  await f.harness.emitThreadEvent("thread.active", { thread });
  await f.harness.emitThreadEvent("thread.idle", {
    thread,
    lastAssistantText: null,
  });
  await f.harness.emitThreadEvent("thread.failed", { thread, error: "failed" });
  await f.harness.emitThreadEvent("thread.deleted", { thread });
}

describe("lifecycle SQL scope", () => {
  it("bounds startup reads by distinct worker count", async () => {
    const f = fixture(512, 202);
    try {
      f.store.tasks.updateTaskThreadStatus(f.mappings[201]!.id, "completed");
      for (const task of f.tasks.slice(202, 211)) {
        f.store.tasks.upsertTaskThread({
          taskId: task.id,
          threadId: f.mappings[0]!.threadId,
          liveStatus: "working",
          title: "Second attachment",
          presetName: "Shared",
        });
      }
      f.queries.length = 0;
      await startPlugin(plugin, { bb: f.bb });

      const reads = f.queries.filter(({ sql }) =>
        /FROM (task_threads|tasks|task_list_revision)\b/u.test(sql),
      );
      expect({
        queries: reads.length,
        gets: f.harness.sdk.callsTo("threads.get").length,
        lists: f.harness.sdk.callsTo("threads.list").length,
      }).toEqual({ queries: 1, gets: 0, lists: 2 });
      expect(f.batches.map((ids) => ids.length)).toEqual([200, 1]);
      expect(f.batches.flat().sort()).toEqual(
        f.mappings
          .slice(0, 201)
          .map((row) => row.threadId)
          .sort(),
      );
    } finally {
      await f.dispose();
    }
  });

  it("matches startup results by ID and completes only missing workers", async () => {
    const f = fixture(3, 2);
    try {
      const missing = f.mappings[0]!;
      const worker = f.mappings[1]!;
      f.store.tasks.updateTaskThreadStatus(worker.id, "failed");
      const shared = f.store.tasks.upsertTaskThread({
        taskId: f.tasks[2]!.id,
        threadId: worker.threadId,
        liveStatus: "idle",
        title: "Shared worker",
        presetName: "Shared",
      });
      f.harness.sdk.stub("threads.list", async () => [
        makeThreadResponse({ id: worker.threadId, status: "active" }),
      ]);
      await startPlugin(plugin, { bb: f.bb });
      expect(f.store.tasks.getTaskThread(missing.id)?.liveStatus).toBe(
        "completed",
      );
      expect(f.store.tasks.listComments(missing.taskId)).toHaveLength(1);
      for (const row of [worker, shared]) {
        expect(f.store.tasks.getTaskThread(row.id)?.liveStatus).toBe("working");
        expect(f.store.tasks.listComments(row.taskId)).toHaveLength(0);
      }
    } finally {
      await f.dispose();
    }
  });

  it("leaves an unavailable batch alone and continues reconciliation", async () => {
    const f = fixture(201, 201);
    try {
      let calls = 0;
      f.harness.sdk.stub("threads.list", async () => {
        if (++calls === 1) throw new Error("Temporary outage");
        return [];
      });
      await startPlugin(plugin, { bb: f.bb });
      const statuses = f.mappings.map(
        (row) => f.store.tasks.getTaskThread(row.id)?.liveStatus,
      );
      expect(statuses.filter((s) => s === "working")).toHaveLength(200);
      expect(statuses.filter((s) => s === "completed")).toHaveLength(1);
    } finally {
      await f.dispose();
    }
  });

  it.each([
    [0, 0],
    [1, 0],
    [1, 1],
    [200, 0],
    [200, 200],
    [501, 501],
  ])(
    "uses one lookup per unrelated event with %i tasks and %i mappings",
    async (tasks, mappings) => {
      const f = fixture(tasks, mappings);
      try {
        await startPlugin(plugin, { bb: f.bb });
        f.queries.length = 0;
        await emitAllEvents(f, "thr_unrelated");
        expect(refreshedTags(f.harness)).toEqual([]);
        expect(f.queries).toHaveLength(5);
        expect(
          f.queries.every((q) => q.sql.includes("WHERE thread_id = ?")),
        ).toBe(true);
      } finally {
        await f.dispose();
      }
    },
  );

  it.each([1, 3, 200])(
    "preserves %i matching rows through recovery, comments, idempotence and completion",
    async (count) => {
      const f = fixture(count + 1, count + 1);
      try {
        for (const task of f.tasks.slice(0, count)) {
          f.store.tasks.upsertTaskThread({
            taskId: task.id,
            threadId: "thr_shared",
            title: "Shared",
            presetName: "Default",
            liveStatus: "working",
          });
        }
        await startPlugin(plugin, { bb: f.bb });
        const transition = async (
          status: "active" | "idle" | "error" | "deleted",
          expected: string,
          statementsPerMapping: number,
          comments: number,
        ) => {
          f.queries.length = 0;
          const signalsBefore = refreshedTags(f.harness).length;
          const thread = makeThreadResponse({
            id: "thr_shared",
            status: status === "deleted" ? "idle" : status,
          });
          if (status === "active")
            await f.harness.emitThreadEvent("thread.active", { thread });
          else if (status === "idle")
            await f.harness.emitThreadEvent("thread.idle", {
              thread,
              lastAssistantText: null,
            });
          else if (status === "error")
            await f.harness.emitThreadEvent("thread.failed", {
              thread,
              error: "failed",
            });
          else await f.harness.emitThreadEvent("thread.deleted", { thread });
          expect(f.queries).toHaveLength(1 + count * statementsPerMapping);
          expect(refreshedTags(f.harness).length - signalsBefore).toBe(
            statementsPerMapping === 0 ? 0 : count * 2,
          );
          if (statementsPerMapping > 0) {
            expect(refreshedTags(f.harness).slice(signalsBefore)).toEqual(
              expect.arrayContaining(
                f.tasks
                  .slice(0, count)
                  .flatMap((task) => [
                    threadsChangedTags(task.id),
                    [commentsTag(task.id)],
                  ]),
              ),
            );
          }
          for (const task of f.tasks.slice(0, count)) {
            expect(
              f.store.tasks.getTaskThreadByThreadId(task.id, "thr_shared")
                ?.liveStatus,
            ).toBe(expected);
            const recorded = f.store.tasks.listComments(task.id);
            expect(recorded).toHaveLength(comments);
            expect(
              recorded.every(
                (comment) =>
                  comment.kind === "system" &&
                  comment.threadId === "thr_shared" &&
                  comment.presetName === "Default",
              ),
            ).toBe(true);
            expect(f.store.tasks.getTask(task.id)!.status).toBe("backlog");
          }
          expect(
            f.store.tasks.getTaskThread(f.mappings[count]!.id)?.liveStatus,
          ).toBe("working");
        };
        await transition("active", "working", 0, 0);
        await transition("idle", "idle", 3, 0);
        await transition("error", "failed", 6, 1);
        await transition("error", "failed", 0, 1);
        await transition("active", "working", 3, 1);
        await transition("deleted", "completed", 6, 2);
        await transition("active", "completed", 0, 2);
        await transition("deleted", "completed", 0, 2);
      } finally {
        await f.dispose();
      }
    },
  );

  it.each([
    ["pending", null, "starting", 4],
    ["starting", null, "starting", 4],
    ["active", null, "working", 1],
    ["stopping", null, "working", 1],
    ["idle", null, "idle", 4],
    ["error", null, "failed", 7],
    ["idle", 1, "completed", 7],
    ["error", 1, "failed", 7],
  ] as const)(
    "maps created %s / deletedAt %s to %s",
    async (status, deletedAt, expected, statements) => {
      const f = fixture(1, 1);
      try {
        await startPlugin(plugin, { bb: f.bb });
        f.queries.length = 0;
        await f.harness.emitThreadEvent("thread.created", {
          thread: makeThreadResponse({ id: "thr_worker_0", status, deletedAt }),
        });
        expect(f.queries).toHaveLength(statements);
        expect(f.store.tasks.getTaskThread(f.mappings[0]!.id)?.liveStatus).toBe(
          expected,
        );
      } finally {
        await f.dispose();
      }
    },
  );

  it("tracks workers across task status changes without changing task status", async () => {
    const f = fixture(1, 1);
    try {
      await startPlugin(plugin, { bb: f.bb });
      for (const status of [
        "todo",
        "in_progress",
        "in_review",
        "done",
        "canceled",
      ] as const) {
        f.store.tasks.updateTask(f.tasks[0]!.id, { status });
        f.queries.length = 0;
        await f.harness.emitThreadEvent("thread.idle", {
          thread: makeThreadResponse({ id: "thr_worker_0", status: "idle" }),
          lastAssistantText: null,
        });
        expect(f.queries).toHaveLength(status === "todo" ? 4 : 1);
        expect(f.store.tasks.getTaskThread(f.mappings[0]!.id)?.liveStatus).toBe(
          "idle",
        );
        expect(f.store.tasks.getTask(f.tasks[0]!.id)?.status).toBe(status);
      }
    } finally {
      await f.dispose();
    }
  });

  it("uses the existing non-unique thread index and cascades deleted task mappings", async () => {
    const f = fixture(3, 3);
    try {
      expect(f.db.pragma("foreign_keys", { simple: true })).toBe(1);
      const plan = f.db
        .prepare<[], { detail: string }>(
          "EXPLAIN QUERY PLAN SELECT * FROM task_threads WHERE thread_id = 'thr_worker_0' ORDER BY task_id, id",
        )
        .all();
      expect(
        plan.some((row) =>
          row.detail.includes(
            "USING INDEX idx_task_threads_thread (thread_id=?)",
          ),
        ),
      ).toBe(true);
      f.store.tasks.deleteTask(f.tasks[0]!.id);
      expect(f.store.tasks.getTaskThread(f.mappings[0]!.id)).toBeUndefined();
      await startPlugin(plugin, { bb: f.bb });
      f.queries.length = 0;
      await emitAllEvents(f, "thr_worker_0");
      expect(f.queries).toHaveLength(5);
      expect(refreshedTags(f.harness)).toEqual([]);
    } finally {
      await f.dispose();
    }
  });
});
