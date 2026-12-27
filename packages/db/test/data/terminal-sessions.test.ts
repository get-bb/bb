import { describe, expect, it } from "vitest";
import {
  listTerminalSessionsChangedSince,
  pruneExitedTerminalSessions,
} from "../../src/data/terminal-sessions.js";
import { upsertHost } from "../../src/data/hosts.js";
import { noopNotifier } from "../../src/notifier.js";
import { terminalSessions } from "../../src/schema.js";
import { createMigratedConnection } from "../../src/testing.js";

describe("terminal sessions of an older bb", () => {
  it("lists what changed since a time and prunes what exited before one, oldest first", () => {
    const db = createMigratedConnection();
    try {
      const host = upsertHost(db, noopNotifier, { name: "test-host" });
      const add = (
        id: string,
        status: "exited" | "running",
        updatedAt: number,
      ) =>
        db
          .insert(terminalSessions)
          .values({
            id,
            hostId: host.id,
            title: id,
            initialCwd: "/tmp",
            cols: 80,
            rows: 24,
            status,
            createdAt: updatedAt,
            updatedAt,
          })
          .run();
      const ids = (since = 0) =>
        listTerminalSessionsChangedSince(db, since).map(({ id }) => id);
      add("first", "exited", 100);
      add("running", "running", 150);
      add("second", "exited", 200);
      add("third", "exited", 300);
      add("recent", "exited", 1_000);

      expect(ids(200)).toEqual(["third", "recent"]);
      expect(
        pruneExitedTerminalSessions(db, { exitedBefore: 1_000, limit: 2 }),
      ).toEqual({ deleted: 2 });
      expect(ids()).toEqual(["running", "third", "recent"]);
      expect(
        pruneExitedTerminalSessions(db, { exitedBefore: 1_000, limit: 2 }),
      ).toEqual({ deleted: 1 });
      expect(ids()).toEqual(["running", "recent"]);
    } finally {
      db.$client.close();
    }
  });
});
