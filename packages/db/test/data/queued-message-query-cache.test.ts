import { describe, expect, it, vi } from "vitest";
import type { DbQueryConnection } from "../../src/connection.js";
import {
  hasClaimedQueuedThreadMessages,
  isThreadQueueAutoSendPaused,
  listQueuedThreadMessages,
  listQueuedThreadMessagesWaitingOnKind,
} from "../../src/data/queued-thread-messages.js";
import { createMigratedConnection } from "../../src/testing.js";

const inspections = [
  {
    name: "live queue",
    read: listQueuedThreadMessages,
    expected: [],
  },
  {
    name: "claimed queue",
    read: hasClaimedQueuedThreadMessages,
    expected: false,
  },
  {
    name: "manual-stop pause",
    read: isThreadQueueAutoSendPaused,
    expected: false,
  },
  {
    name: "wait kind",
    read: (db: DbQueryConnection, threadId: string) =>
      listQueuedThreadMessagesWaitingOnKind(db, {
        threadId,
        kind: threadId === "first-thread" ? "thread-busy" : "plugin",
      }),
    expected: [],
  },
];

describe("queue inspection preparation budget", () => {
  it.each(inspections)(
    "$name prepares once per connection across transaction handles and parameters",
    ({ read, expected }) => {
      const connections = [
        createMigratedConnection(),
        createMigratedConnection(),
      ];
      try {
        for (const db of connections) {
          db.transaction((transaction) => {
            const prepare = vi.spyOn(db.$client, "prepare");
            try {
              for (let iteration = 0; iteration < 20; iteration += 1) {
                expect(read(db, "first-thread")).toEqual(expected);
                expect(read(transaction, "second-thread")).toEqual(expected);
              }
              expect(prepare).toHaveBeenCalledTimes(1);
            } finally {
              prepare.mockRestore();
            }
          });
        }
      } finally {
        for (const db of connections) db.$client.close();
      }
    },
  );
});
