import { placeholder } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it, vi } from "vitest";
import { upsertHost } from "../src/data/hosts.js";
import { ensurePersonalProject } from "../src/data/projects.js";
import { createThread } from "../src/data/threads.js";
import {
  hasThreadStartTurnRequest,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
  type StoredThreadRunState,
} from "../src/data/thread-run-state.js";
import { noopNotifier } from "../src/notifier.js";
import { threadRunStates, threadTurnRequests } from "../src/schema.js";
import { createMigratedConnection } from "../src/testing.js";

it("reuses lifecycle statements across thread IDs and transactions while observing writes", () => {
  const db = createMigratedConnection();
  try {
    const project = ensurePersonalProject(db);
    const host = upsertHost(db, noopNotifier, { name: "lifecycle-test" });
    const threadIds = Array.from(
      { length: 2 },
      () =>
        createThread(db, noopNotifier, {
          projectId: project.id,
          providerId: "codex",
          status: "idle",
        }).id,
    );
    const empty: StoredThreadRunState = {
      heldCompletion: null,
      requests: [],
      stop: null,
    };
    const populated: StoredThreadRunState = {
      heldCompletion: { status: "completed", turnId: "turn" },
      requests: [
        {
          hostId: host.id,
          kind: "thread-start",
          phase: "sent",
          requestId: "request",
          sentAt: 1,
          syncTitle: true,
        },
      ],
      stop: null,
    };
    const insertRequest = db
      .insert(threadTurnRequests)
      .values({ ...populated.requests[0]!, threadId: placeholder("threadId") })
      .prepare();
    const insertRun = db
      .insert(threadRunStates)
      .values({
        threadId: placeholder("threadId"),
        heldTurnId: "turn",
        heldTurnStatus: "completed",
        updatedAt: 1,
      })
      .prepare();
    const exercise = (threadId: string) => {
      expect(readThreadRunState(db, threadId)).toEqual(empty);
      expect(hasThreadStartTurnRequest(db, threadId)).toBe(false);
      insertRequest.run({ threadId });
      insertRun.run({ threadId });
      db.transaction((tx) => {
        expect(readThreadRunState(tx, threadId)).toEqual(populated);
        expect(hasThreadStartTurnRequest(tx, threadId)).toBe(true);
        expect(
          writeThreadLifecycleStateInTransaction(tx, {
            threadId,
            expectedStatus: "idle",
            failureKind: null,
            previous: populated,
            next: { ...empty, status: "idle" },
          }),
        ).toMatchObject({ kind: "written", statusChanged: false });
      });
      expect(readThreadRunState(db, threadId)).toEqual(empty);
      expect(hasThreadStartTurnRequest(db, threadId)).toBe(false);
    };
    exercise(threadIds[0]!);
    const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
    const prepare = vi.spyOn(db.$client, "prepare");
    try {
      for (const threadId of [...threadIds, ...threadIds]) exercise(threadId);
      expect({
        compilations: compile.mock.calls.length,
        preparations: prepare.mock.calls.length,
      }).toEqual({ compilations: 0, preparations: 0 });
    } finally {
      prepare.mockRestore();
      compile.mockRestore();
    }
  } finally {
    db.$client.close();
  }
});
