import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { openTables } from "../internal/tables.js";
import {
  Database as DatabaseService,
  environments,
  projects,
  threads,
  type PluginDatabase,
} from "../bb-only/tables.js";
import { fakeService, type FakeService } from "./index.js";

export interface TestDatabase {
  /** Pass it in `services` of `startPlugin`. */
  readonly service: FakeService<typeof DatabaseService>;
  /** Writes to every table, so a test can add a thread or read what the plugin saved. */
  readonly db: PluginDatabase;
  /** Add a thread, and its project when it is new. With `hostId`, it runs on that machine. */
  addThread(
    id: string,
    options?: { readonly projectId?: string; readonly hostId?: string },
  ): void;
  close(): void;
}

/** A database in memory with bb's threads and projects, for one plugin. */
export function testDatabase(
  pluginId: string,
  options: { readonly adopted?: readonly string[] } = {},
): TestDatabase {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle({ client: sqlite });
  sqlite.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE environments (id TEXT PRIMARY KEY, host_id TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
      provider_id TEXT NOT NULL,
      status TEXT NOT NULL,
      archived_at INTEGER,
      deleted_at INTEGER
    );
    CREATE TABLE events (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      parent_tool_call_id TEXT,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  return {
    service: fakeService(
      DatabaseService,
      openTables({ ...options, pluginId, database: db, assertLive() {} }),
    ),
    db: db as unknown as PluginDatabase,
    addThread(
      id,
      {
        projectId = "proj_test",
        hostId,
      }: { readonly projectId?: string; readonly hostId?: string } = {},
    ) {
      db.insert(projects).values({ id: projectId }).onConflictDoNothing().run();
      const environmentId = hostId === undefined ? null : "env_" + id;
      if (hostId !== undefined && environmentId !== null)
        db.insert(environments)
          .values({ id: environmentId, hostId, status: "ready" })
          .run();
      db.insert(threads)
        .values({
          id,
          projectId,
          environmentId,
          providerId: "test",
          status: "idle",
        })
        .run();
    },
    close: () => void sqlite.close(),
  };
}
