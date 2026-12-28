import { sql } from "drizzle-orm";
import { REQUIRED_PROVIDER_ROUTE_METADATA_KEY } from "@bb/domain";
import type { DbConnection, DbTransaction } from "../connection.js";

const CREATE_PERMIT = "create";
const REFUSAL =
  "This thread is locked to a chosen provider account, which this bb version cannot enforce. Open it with the bb version that created it.";

export function installProviderRouteLock(db: DbConnection): void {
  const key = REQUIRED_PROVIDER_ROUTE_METADATA_KEY;
  db.$client.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS provider_route_locks (
      thread_id TEXT PRIMARY KEY NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS provider_route_permits (
      thread_id TEXT NOT NULL,
      permit TEXT NOT NULL,
      PRIMARY KEY (thread_id, permit)
    ) WITHOUT ROWID;
    DROP TRIGGER IF EXISTS provider_route_lock_metadata_insert;
    CREATE TRIGGER provider_route_lock_metadata_insert
    AFTER INSERT ON thread_plugin_metadata
    WHEN instr(NEW.metadata_json, '${key}') > 0
    BEGIN
      INSERT INTO provider_route_locks
        SELECT NEW.thread_id WHERE NOT EXISTS (
          SELECT 1 FROM provider_route_locks WHERE thread_id = NEW.thread_id
        );
    END;
    DROP TRIGGER IF EXISTS provider_route_lock_metadata_update;
    CREATE TRIGGER provider_route_lock_metadata_update
    AFTER UPDATE ON thread_plugin_metadata
    WHEN instr(NEW.metadata_json, '${key}') > 0
    BEGIN
      INSERT INTO provider_route_locks
        SELECT NEW.thread_id WHERE NOT EXISTS (
          SELECT 1 FROM provider_route_locks WHERE thread_id = NEW.thread_id
        );
    END;
    CREATE TRIGGER IF NOT EXISTS provider_route_lock_turn
    BEFORE INSERT ON thread_turn_requests
    WHEN EXISTS (
      SELECT 1 FROM provider_route_locks WHERE thread_id = NEW.thread_id
    ) AND NOT EXISTS (
      SELECT 1 FROM provider_route_permits
      WHERE thread_id = NEW.thread_id AND permit = NEW.request_id
    )
    BEGIN
      SELECT RAISE(ABORT, '${REFUSAL}');
    END;
    CREATE TRIGGER IF NOT EXISTS provider_route_lock_create
    BEFORE INSERT ON threads
    WHEN EXISTS (
      SELECT 1 FROM provider_route_locks
      WHERE thread_id IN (NEW.source_thread_id, NEW.parent_thread_id)
    ) AND NOT EXISTS (
      SELECT 1 FROM provider_route_permits
      WHERE thread_id = NEW.id AND permit = '${CREATE_PERMIT}'
    )
    BEGIN
      SELECT RAISE(ABORT, '${REFUSAL}');
    END;
    CREATE TRIGGER IF NOT EXISTS provider_route_lock_delete
    AFTER DELETE ON threads
    BEGIN
      DELETE FROM provider_route_locks WHERE thread_id = OLD.id;
      DELETE FROM provider_route_permits WHERE thread_id = OLD.id;
    END;
    INSERT OR IGNORE INTO provider_route_locks
      SELECT thread_id FROM thread_plugin_metadata
      WHERE instr(metadata_json, '${key}') > 0;
    COMMIT;
  `);
}

export function permitLockedThreadCreation(
  tx: DbTransaction,
  args: { threadId: string; relatedThreadIds: readonly string[] },
): void {
  if (args.relatedThreadIds.length === 0) return;
  tx.run(sql`
    INSERT OR IGNORE INTO provider_route_permits
    SELECT ${args.threadId}, ${CREATE_PERMIT}
    WHERE EXISTS (
      SELECT 1 FROM provider_route_locks WHERE thread_id IN ${args.relatedThreadIds}
    )
  `);
}

export function permitLockedThreadTurnRequests(
  tx: DbTransaction,
  args: { threadId: string; requestIds: readonly string[] },
): void {
  const locked = tx.get(
    sql`SELECT 1 FROM provider_route_locks WHERE thread_id = ${args.threadId}`,
  );
  if (locked === undefined) return;
  tx.run(
    sql`DELETE FROM provider_route_permits WHERE thread_id = ${args.threadId}`,
  );
  for (const requestId of args.requestIds) {
    tx.run(
      sql`INSERT INTO provider_route_permits VALUES (${args.threadId}, ${requestId})`,
    );
  }
}
