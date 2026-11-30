import { expect, it, vi } from "vitest";
import { threadScope, turnScope } from "@bb/domain";
import type { DbQueryConnection } from "../../src/connection.js";
import {
  getActiveStoredTurnId,
  getHighWaterMarks,
  getLastStoredTurnRequestEvent,
  getLatestThreadSequence,
  getStoredProviderSession,
  insertEvents,
  isTurnAimedAtByEarlierStop,
  listOpenTurnInputAcceptedRowsByThreadIds,
  type InsertEventInput,
} from "../../src/data/events.js";
import { ensurePersonalProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

const cases: {
  name: string;
  read: (db: DbQueryConnection, threadId: string) => unknown;
  empty: unknown;
  populated: unknown;
}[] = [
  {
    name: "latest sequence",
    read: (db, threadId) => getLatestThreadSequence(db, { threadId }),
    empty: 0,
    populated: 5,
  },
  {
    name: "high-water mark",
    read: (db, threadId) => getHighWaterMarks(db, [threadId])[threadId] ?? 0,
    empty: 0,
    populated: 5,
  },
  {
    name: "active turn",
    read: getActiveStoredTurnId,
    empty: null,
    populated: "turn-preparation",
  },
  {
    name: "earlier stop",
    read: (db, threadId) =>
      isTurnAimedAtByEarlierStop(db, { threadId, turnId: "turn-preparation" }),
    empty: false,
    populated: true,
  },
  {
    name: "latest request",
    read: (db, threadId) =>
      getLastStoredTurnRequestEvent(db, threadId)?.sequence ?? null,
    empty: null,
    populated: 1,
  },
  {
    name: "provider identity",
    read: (db, threadId) => getStoredProviderSession(db, threadId).kind,
    empty: "none",
    populated: "invalid",
  },
  {
    name: "open accepted inputs",
    read: (db, threadId) =>
      listOpenTurnInputAcceptedRowsByThreadIds(db, {
        threadIds: [threadId],
      }).map((row) => row.turnId),
    empty: [],
    populated: ["turn-preparation"],
  },
];

it.each(cases)(
  "reuses compiled $name reads with fresh bindings and transaction data",
  ({ read, empty, populated }) => {
    const db = createMigratedConnection();
    try {
      const project = ensurePersonalProject(db);
      const makeThread = () =>
        createThread(db, noopNotifier, {
          projectId: project.id,
          providerId: "codex",
          status: "idle",
        });
      const thread = makeThread();
      const other = makeThread();
      expect(read(db, thread.id)).toEqual(empty);
      insertEvents(
        db,
        noopNotifier,
        (
          [
            {
              type: "client/turn/requested",
              data: JSON.stringify({ requestId: "creq_23456789ab" }),
              scope: threadScope(),
            },
            {
              type: "system/thread/interrupted",
              data: "{}",
              scope: threadScope(),
            },
            {
              type: "turn/started",
              data: "{}",
              scope: turnScope("turn-preparation"),
            },
            {
              type: "turn/input/accepted",
              data: "{}",
              scope: turnScope("turn-preparation"),
            },
            { type: "thread/identity", data: "{}", scope: threadScope() },
          ] satisfies Pick<InsertEventInput, "type" | "data" | "scope">[]
        ).map((event, index) => ({
          ...event,
          threadId: thread.id,
          sequence: index + 1,
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
        })),
      );
      expect(read(db, thread.id)).toEqual(populated);
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        for (let iteration = 0; iteration < 10; iteration += 1) {
          expect(read(db, thread.id)).toEqual(populated);
          expect(read(db, other.id)).toEqual(empty);
        }
        db.transaction((transaction) => {
          expect(read(transaction, thread.id)).toEqual(populated);
          expect(read(transaction, other.id)).toEqual(empty);
        });
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
      }
    } finally {
      db.$client.close();
    }
  },
);
