import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createConnection, type DbConnection } from "../../src/connection.js";
import { ensurePersonalProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import {
  advanceThreadPruning,
  pickThreadPruningThread,
  THREAD_PRUNING_POLICIES,
} from "../../src/data/thread-pruning.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

const modes = ["sweep", "live", "pick"] as const;

function exercisePruning(
  db: DbConnection,
  threadId: string,
  mode: (typeof modes)[number],
) {
  for (const policy of THREAD_PRUNING_POLICIES) {
    if (mode === "pick") {
      pickThreadPruningThread(db, { policy, excludedThreadIds: new Set() });
    } else {
      advanceThreadPruning(db, mode === "live" ? { threadId } : policy);
    }
  }
}

function setup(memory: boolean) {
  let db = createMigratedConnection();
  const directory = mkdtempSync(join(tmpdir(), "bb-pruning-overhead-"));
  if (!memory) {
    const path = join(directory, "fixture.db");
    writeFileSync(path, db.$client.serialize());
    db.$client.close();
    db = createConnection(path);
  }
  const project = ensurePersonalProject(db);
  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
    status: "idle",
  });
  return {
    db,
    thread,
    close() {
      db.$client.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

describe.each([true, false])("pruning cursor reuse (memory=%s)", (memory) => {
  it.each(modes)(
    "does not attempt to insert existing cursors during %s",
    (mode) => {
      const fixture = setup(memory);
      try {
        exercisePruning(fixture.db, fixture.thread.id, mode);
        fixture.db.$client.exec(`
        CREATE TRIGGER reject_redundant_cursor_insert
        BEFORE INSERT ON thread_pruning_cursors
        WHEN EXISTS (
          SELECT 1 FROM thread_pruning_cursors
          WHERE policy = NEW.policy AND scope = NEW.scope
        )
        BEGIN SELECT RAISE(ABORT, 'redundant cursor insert'); END
      `);
        expect(() =>
          exercisePruning(fixture.db, fixture.thread.id, mode),
        ).not.toThrow();
      } finally {
        fixture.close();
      }
    },
  );
});

describe("in-memory pruning lock configuration", () => {
  it.each(modes)("does not change busy timeout during %s", (mode) => {
    const fixture = setup(true);
    const pragma = vi.spyOn(fixture.db.$client, "pragma");
    try {
      exercisePruning(fixture.db, fixture.thread.id, mode);
      expect(
        pragma.mock.calls.filter(([statement]) =>
          statement.startsWith("busy_timeout"),
        ),
      ).toEqual([]);
    } finally {
      pragma.mockRestore();
      fixture.close();
    }
  });
});
