import { createMigratedConnection } from "../src/testing.js";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { getHost, getNonDestroyedHost } from "../src/data/hosts.js";
import {
  createThread,
  getThread,
  getThreadStartupContext,
  getThreadStatus,
  isThreadCopyingForkHistory,
  listActiveHostThreads,
  upsertThreadSearchSegments,
} from "../src/data/threads.js";
import type { DbConnection } from "../src/connection.js";
import { ensurePersonalProject, getProject } from "../src/data/projects.js";
import { createEnvironment, getEnvironment } from "../src/data/environments.js";
import {
  hasThreadStartTurnRequest,
  readThreadRunState,
} from "../src/data/thread-run-state.js";
import { noopNotifier } from "../src/notifier.js";
import { describe, expect, it, vi } from "vitest";
import { hosts, threadSearchSegments, threads } from "../src/schema.js";
import { eq } from "drizzle-orm";

import { getOwnerUserId } from "../src/data/users.js";
describe("connection prepared queries", () => {
  it.each([
    { lookup: getHost, missing: null },
    { lookup: getNonDestroyedHost, missing: null },
    { lookup: getThread, missing: null },
    { lookup: getThreadStatus, missing: null },
    { lookup: getThreadStartupContext, missing: null },
    { lookup: isThreadCopyingForkHistory, missing: false },
    { lookup: getProject, missing: null },
    { lookup: getEnvironment, missing: null },
    {
      lookup: (db: DbConnection, hostId: string) =>
        listActiveHostThreads(db, { hostId }),
      missing: [],
    },
    {
      lookup: readThreadRunState,
      missing: { heldCompletion: null, requests: [], stop: null },
    },
    { lookup: hasThreadStartTurnRequest, missing: false },
  ])(
    "does not rebuild or prepare SQL for warm $lookup.name lookups",
    ({ lookup, missing }) => {
      const db = createMigratedConnection();
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        expect(lookup(db, "missing-first")).toEqual(missing);
        expect(compile).toHaveBeenCalled();
        expect(prepare).toHaveBeenCalled();
        compile.mockClear();
        prepare.mockClear();
        for (let index = 0; index < 10; index++) {
          expect(lookup(db, `missing-${index}`)).toEqual(missing);
        }
        expect.soft(compile).not.toHaveBeenCalled();
        expect.soft(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
        compile.mockRestore();
        db.$client.close();
      }
    },
  );

  it.each([false, true])(
    "reuses search indexing SQL across writes (transactional: %s)",
    (transactional) => {
      const db = createMigratedConnection();
      try {
        const project = ensurePersonalProject(db);
        const thread = createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
        });
        const write = (index: number) => {
          const operation = (
            connection: Parameters<typeof upsertThreadSearchSegments>[0],
          ) => {
            for (const text of [
              ` original ${index} `,
              ` revised ${index} `,
              "  ",
            ]) {
              upsertThreadSearchSegments(connection, {
                updatedAt: 100 + index,
                segments: [
                  {
                    threadId: thread.id,
                    sourceKind: "user_message",
                    sourceKey: `message-${index}`,
                    sourceSeq: index === 0 ? null : index,
                    text,
                  },
                ],
              });
            }
            upsertThreadSearchSegments(connection, {
              updatedAt: 200 + index,
              segments: [
                {
                  threadId: thread.id,
                  sourceKind: "user_message",
                  sourceKey: "retained",
                  sourceSeq: index === 0 ? null : index,
                  text: ` retained ${index} `,
                },
              ],
            });
          };
          if (transactional) db.transaction(operation);
          else operation(db);
        };
        write(0);
        const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
        const prepare = vi.spyOn(db.$client, "prepare");
        try {
          for (let index = 1; index <= 3; index++) write(index);
          expect.soft(compile).not.toHaveBeenCalled();
          expect.soft(prepare).not.toHaveBeenCalled();
        } finally {
          prepare.mockRestore();
          compile.mockRestore();
        }
        expect(() =>
          db.transaction((tx) => {
            upsertThreadSearchSegments(tx, {
              segments: [
                {
                  threadId: thread.id,
                  sourceKind: "user_message",
                  sourceKey: "retained",
                  sourceSeq: null,
                  text: "rolled back",
                },
              ],
            });
            throw new Error("rollback");
          }),
        ).toThrow("rollback");
        expect(
          db
            .select()
            .from(threadSearchSegments)
            .where(eq(threadSearchSegments.threadId, thread.id))
            .all(),
        ).toEqual([
          expect.objectContaining({
            sourceKey: "retained",
            sourceSeq: 3,
            text: "retained 3",
            createdAt: 200,
            updatedAt: 203,
          }),
        ]);
      } finally {
        db.$client.close();
      }
    },
  );

  it("keeps cached lifecycle lookups parameterized and observes database changes", () => {
    const db = createMigratedConnection();
    const other = createMigratedConnection();
    try {
      const project = ensurePersonalProject(db);
      db.insert(hosts)
        .values(
          ["first", "second"].map((id) => ({
            id,
            name: id,
            type: "persistent" as const,
            createdAt: 1,
            updatedAt: 1,
          })),
        )
        .run();
      const environment = createEnvironment(db, noopNotifier, {
        projectId: project.id,
        hostId: "first",
        providerOwnsPath: false,
      });
      const startupContext = JSON.stringify({ historyCopy: "copying" });
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
        startupContext,
      });
      expect(getThreadStartupContext(db, thread.id)).toBe(startupContext);
      expect(getThreadStartupContext(db, "missing")).toBeNull();
      expect(isThreadCopyingForkHistory(db, thread.id)).toBe(true);
      expect(isThreadCopyingForkHistory(db, "missing")).toBe(false);
      expect(getThreadStartupContext(other, thread.id)).toBeNull();
      expect(isThreadCopyingForkHistory(other, thread.id)).toBe(false);
      expect(getNonDestroyedHost(db, "first")?.id).toBe("first");
      expect(getNonDestroyedHost(db, "second")?.id).toBe("second");
      expect(getThreadStatus(db, thread.id)).toBe("active");
      expect(getThreadStatus(db, "missing")).toBeNull();
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([thread]);
      expect(listActiveHostThreads(db, { hostId: "second" })).toEqual([]);
      expect(getNonDestroyedHost(other, "first")).toBeNull();
      expect(getThreadStatus(other, thread.id)).toBeNull();
      expect(listActiveHostThreads(other, { hostId: "first" })).toEqual([]);

      db.update(hosts)
        .set({ destroyedAt: 2 })
        .where(eq(hosts.id, "first"))
        .run();
      db.update(threads)
        .set({ deletedAt: 2 })
        .where(eq(threads.id, thread.id))
        .run();
      expect(getNonDestroyedHost(db, "first")).toBeNull();
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([]);
      expect(getThreadStatus(db, thread.id)).toBe("active");
      expect(isThreadCopyingForkHistory(db, thread.id)).toBe(false);
      db.update(threads)
        .set({ status: "idle", deletedAt: null, startupContext: null })
        .where(eq(threads.id, thread.id))
        .run();
      expect(getThreadStatus(db, thread.id)).toBe("idle");
      expect(getThreadStartupContext(db, thread.id)).toBeNull();
      expect(isThreadCopyingForkHistory(db, thread.id)).toBe(false);
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([]);
    } finally {
      other.$client.close();
      db.$client.close();
    }
  });

  it("reuses compiled lookups across transactions while seeing writes and rollbacks", () => {
    const db = createMigratedConnection();
    const other = createMigratedConnection();
    try {
      db.insert(hosts)
        .values({
          id: "host",
          name: "original",
          type: "persistent",
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
      expect(getHost(db, "host")?.name).toBe("original");
      expect(getHost(other, "host")).toBeNull();
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
      try {
        for (let i = 0; i < 3; i++) {
          expect(() =>
            db.transaction((tx) => {
              db.$client
                .prepare("UPDATE hosts SET name = ? WHERE id = ?")
                .run(`changed-${i}`, "host");
              expect(getHost(tx, "host")?.name).toBe(`changed-${i}`);
              throw new Error("rollback");
            }),
          ).toThrow("rollback");
          expect(getHost(db, "host")?.name).toBe("original");
        }
        expect(compile).not.toHaveBeenCalled();
      } finally {
        compile.mockRestore();
      }
    } finally {
      other.$client.close();
      db.$client.close();
    }
  });
});
