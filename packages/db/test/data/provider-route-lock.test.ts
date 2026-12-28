import { describe, expect, it } from "vitest";
import type { DbConnection } from "../../src/connection.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { installProviderRouteLock } from "../../src/data/provider-route-lock.js";
import { patchThreadPluginMetadata } from "../../src/data/thread-plugin-metadata.js";
import {
  writeThreadLifecycleStateInTransaction,
  type StoredThreadRunState,
} from "../../src/data/thread-run-state.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

const REFUSAL = "locked to a chosen provider account";
const IDLE: StoredThreadRunState = {
  heldCompletion: null,
  requests: [],
  stop: null,
};

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "lock-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "lock-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/lock" },
  });
  const create = (input: Partial<Parameters<typeof createThread>[2]> = {}) =>
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "claude-code",
      status: "idle",
      ...input,
    });
  const chosen = create({
    originPluginId: "pool",
    pluginMetadata: {
      pluginId: "pool",
      metadata: { "bb.requiredProviderRoute": { providerId: "claude-code" } },
    },
  });
  return { db, hostId: host.id, create, chosen };
}

function olderVersionTurn(
  db: DbConnection,
  threadId: string,
  requestId: string,
): void {
  db.$client
    .prepare(
      "INSERT INTO thread_turn_requests (request_id, thread_id, kind, phase, host_id, sync_title, sent_at) VALUES (?, ?, 'new-turn', 'sent', 'host', 0, 1)",
    )
    .run(requestId, threadId);
}

function olderVersionThread(
  db: DbConnection,
  fromThreadId: string,
  column: "source_thread_id" | "parent_thread_id",
): void {
  const columns = db.$client
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('threads')")
    .all()
    .map(({ name }) => name);
  const values = columns.map((name) =>
    name === "id" ? "'thr_older'" : name === column ? "id" : `"${name}"`,
  );
  db.$client
    .prepare(
      `INSERT INTO threads (${columns.map((name) => `"${name}"`).join(", ")}) SELECT ${values.join(", ")} FROM threads WHERE id = ?`,
    )
    .run(fromThreadId);
}

function rebuildTable(db: DbConnection, table: string): void {
  const { sql } = db.$client
    .prepare<[string], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(table)!;
  db.$client.exec("PRAGMA foreign_keys = OFF");
  db.$client.exec(sql.replace(table, `__new_${table}`));
  db.$client.exec(`INSERT INTO __new_${table} SELECT * FROM ${table}`);
  db.$client.exec(`DROP TABLE ${table}`);
  db.$client.exec(`ALTER TABLE __new_${table} RENAME TO ${table}`);
  db.$client.exec("PRAGMA foreign_keys = ON");
}

describe("provider route lock", () => {
  it("refuses a turn from a version without permits, for locked threads only", () => {
    const { db, create, chosen } = setup();
    expect(() => olderVersionTurn(db, chosen.id, "req-old")).toThrow(REFUSAL);
    expect(() => olderVersionTurn(db, create().id, "req-plain")).not.toThrow();
  });

  it("lets this version run a locked thread and an older one settle that turn", () => {
    const { db, hostId, chosen } = setup();
    const running: StoredThreadRunState = {
      ...IDLE,
      requests: [
        {
          hostId,
          kind: "new-turn",
          phase: "sent",
          requestId: "req-new",
          sentAt: 1,
          syncTitle: false,
        },
      ],
    };
    db.transaction((tx) =>
      writeThreadLifecycleStateInTransaction(tx, {
        failureKind: null,
        next: { ...running, status: "active" },
        previous: IDLE,
        thread: chosen,
      }),
    );
    db.$client.exec("DELETE FROM thread_turn_requests");
    expect(() => olderVersionTurn(db, chosen.id, "req-new")).not.toThrow();
    expect(() => olderVersionTurn(db, chosen.id, "req-next")).toThrow(REFUSAL);
  });

  it("refuses an older version's fork or child of a locked thread", () => {
    const { db, create, chosen } = setup();
    for (const column of ["source_thread_id", "parent_thread_id"] as const)
      expect(() => olderVersionThread(db, chosen.id, column)).toThrow(REFUSAL);
    expect(() =>
      olderVersionThread(db, create().id, "source_thread_id"),
    ).not.toThrow();
  });

  it("locks forks and children this version creates", () => {
    const { db, create, chosen } = setup();
    const fork = create({ originKind: "fork", sourceThreadId: chosen.id });
    const child = create({ parentThreadId: chosen.id });
    for (const { id } of [fork, child])
      expect(() => olderVersionTurn(db, id, `req-${id}`)).toThrow(REFUSAL);
  });

  it("survives migrations that rebuild its tables and is restored at startup", () => {
    const { db, chosen } = setup();
    for (const table of [
      "thread_plugin_metadata",
      "thread_turn_requests",
      "threads",
    ])
      expect(() => rebuildTable(db, table)).not.toThrow();
    db.$client.exec("DELETE FROM provider_route_locks");
    installProviderRouteLock(db);
    installProviderRouteLock(db);
    expect(() => olderVersionTurn(db, chosen.id, "req-old")).toThrow(REFUSAL);
  });

  it("lets a locked thread's account change, also in a database with the first version of the lock", () => {
    const { db, chosen } = setup();
    const change = (account: string) =>
      patchThreadPluginMetadata(db, {
        threadId: chosen.id,
        pluginId: "pool",
        set: {
          account,
          "bb.requiredProviderRoute": { providerId: "claude-code" },
        },
        remove: [],
      });
    expect(change("one")).toMatchObject({ ok: true });

    for (const event of ["insert", "update"])
      db.$client.exec(`
        DROP TRIGGER provider_route_lock_metadata_${event};
        CREATE TRIGGER provider_route_lock_metadata_${event}
        AFTER ${event} ON thread_plugin_metadata
        WHEN instr(NEW.metadata_json, 'bb.requiredProviderRoute') > 0
        BEGIN
          INSERT OR IGNORE INTO provider_route_locks VALUES (NEW.thread_id);
        END;
      `);
    expect(() => change("two")).toThrow("UNIQUE constraint failed");
    installProviderRouteLock(db);
    expect(change("two")).toMatchObject({
      ok: true,
      metadata: { account: "two" },
    });
    expect(() => olderVersionTurn(db, chosen.id, "req-old")).toThrow(REFUSAL);
  });

  it("forgets a deleted thread", () => {
    const { db, create, chosen } = setup();
    create({ parentThreadId: chosen.id });
    db.$client.exec("DELETE FROM threads");
    for (const table of ["provider_route_locks", "provider_route_permits"])
      expect(db.$client.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  });
});
