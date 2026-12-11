import { describe, expect, it, vi } from "vitest";
import { threadScope } from "@bb/domain";
import { createMigratedConnection, listEvents } from "../../src/testing.js";
import { noopNotifier } from "../../src/notifier.js";
import {
  appendStoredThreadEvent,
  insertEvents,
} from "../../src/data/events.js";
import { ensurePersonalProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import {
  markThreadPruningPolicyWork,
  markThreadPruningWork,
} from "../../src/data/thread-pruning-work.js";
import { threadPruningWork } from "../../src/schema.js";

import { getOwnerUserId } from "../../src/data/users.js";
function setup() {
  const db = createMigratedConnection();
  const project = ensurePersonalProject(db);
  const threads = Array.from({ length: 2 }, () =>
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    }),
  );
  return { db, threads };
}

describe("warm event write preparation", () => {
  it.each(["append", "import"] as const)(
    "reuses statements across %s transactions without capturing event values",
    (mode) => {
      const { db, threads } = setup();
      const write = (sequence: number) => {
        for (const thread of threads) {
          const message = `${thread.id}:${sequence}`;
          if (mode === "append") {
            expect(
              appendStoredThreadEvent(db, noopNotifier, {
                threadId: thread.id,
                scope: threadScope(),
                type: "system/error",
                data: { message },
              }),
            ).toBe(sequence);
          } else {
            const input = {
              threadId: thread.id,
              sequence,
              scope: threadScope(),
              type: "system/error" as const,
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: JSON.stringify({ message }),
            };
            expect(
              insertEvents(db, noopNotifier, [input, input]).insertedCount,
            ).toBe(1);
          }
        }
      };
      try {
        write(1);
        const prepare = vi.spyOn(db.$client, "prepare");
        try {
          for (let sequence = 2; sequence <= 4; sequence += 1) write(sequence);
          expect(prepare).not.toHaveBeenCalled();
        } finally {
          prepare.mockRestore();
        }
        for (const thread of threads) {
          expect(
            listEvents(db, { threadId: thread.id }).map((event) => event.data),
          ).toEqual(
            [1, 2, 3, 4].map((sequence) =>
              JSON.stringify({ message: `${thread.id}:${sequence}` }),
            ),
          );
        }
      } finally {
        db.$client.close();
      }
    },
  );

  it.each(["pending", "policy"] as const)(
    "reuses %s pruning statements across root and transaction connections",
    (mode) => {
      const { db, threads } = setup();
      const threadIds = threads.map((thread) => thread.id);
      const mark = (
        connection: Parameters<typeof markThreadPruningWork>[0],
      ) => {
        if (mode === "pending") markThreadPruningWork(connection, threadIds);
        else markThreadPruningPolicyWork(connection, threadIds, "usage");
      };
      try {
        mark(db);
        const prepare = vi.spyOn(db.$client, "prepare");
        try {
          mark(db);
          db.transaction(mark);
          db.transaction(mark);
          expect(prepare).not.toHaveBeenCalled();
        } finally {
          prepare.mockRestore();
        }
        expect(db.select().from(threadPruningWork).all()).toEqual(
          expect.arrayContaining(
            threadIds.map((threadId) => ({
              threadId,
              policy: mode === "pending" ? "pending" : "usage",
              revision: mode === "pending" ? 1 : 4,
            })),
          ),
        );
      } finally {
        db.$client.close();
      }
    },
  );
});
