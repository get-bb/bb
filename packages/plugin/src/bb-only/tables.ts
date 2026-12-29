import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  integer,
  sqliteTable,
  sqliteTableCreator,
  text,
  type SQLiteTable,
} from "drizzle-orm/sqlite-core";
import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import type { NativeEvent } from "../contract.js";
import { core, type CoreService } from "../core.js";
import { tablePrefix } from "../internal/table-names.js";

// Experimental: a plugin's own tables in bb's database, next to threads and
// projects. Define them with Drizzle, which your package has to install. For now
// only the plugins that ship with bb can use this.

/**
 * Makes the tables of one plugin. A table `entries` of the plugin
 * `prompt-history` is `prompt_history__entries` in the database.
 */
export const tablesOf = (pluginId: string) =>
  sqliteTableCreator((name) => tablePrefix(pluginId) + name);

/**
 * Rows of bb's that a plugin's table can point to. With
 * `.references(() => threads.id, { onDelete: "cascade" })`, a row goes when its
 * thread goes, also while the plugin is off. Queries can read these columns.
 */
export const threads = sqliteTable("threads", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  environmentId: text("environment_id"),
  providerId: text("provider_id").notNull(),
  status: text("status").notNull(),
  archivedAt: integer("archived_at"),
  /** When the thread was deleted. Its rows stay until bb has cleaned up. */
  deletedAt: integer("deleted_at"),
});
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
});
export const environments = sqliteTable("environments", {
  id: text("id").primaryKey(),
  hostId: text("host_id").notNull(),
  status: text("status").notNull(),
});
/** What happened in a thread, in order. `data` is JSON, and depends on `type`. */
export const events = sqliteTable("events", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull(),
  sequence: integer("sequence").notNull(),
  type: text("type").notNull(),
  parentToolCallId: text("parent_tool_call_id"),
  data: text("data").notNull(),
  createdAt: integer("created_at").notNull(),
});

type Queries = Pick<
  BetterSQLite3Database,
  "delete" | "insert" | "select" | "selectDistinct" | "update"
>;
/** Reads any table that you can name, and writes only your own. Every call is synchronous. */
export interface PluginDatabase extends Queries {
  /** Save everything in `work`, or nothing when it throws. `work` is synchronous. */
  transaction<T>(work: (tx: PluginDatabase) => T): T;
}

export interface DatabaseApi {
  /**
   * Open these tables during `apply`. bb creates the ones that are missing, and
   * adds new columns and indexes to the others. It never changes or removes a
   * column, so a new column has a default or may be empty.
   */
  open(...tables: readonly SQLiteTable[]): PluginDatabase;
}
/** Tables of this plugin in bb's own database. */
export const Database: CoreService<"database", DatabaseApi> = core(
  "database",
  {},
);

export type MessageSent = Core.MessageSent;
export type ThreadRewound = Core.ThreadRewound;
export type TurnRequested = Core.TurnRequested;
/**
 * What happens to a thread, as part of saving it. Whatever a listener writes to
 * its own tables is saved together with the change, or not at all. So a listener
 * is synchronous and quick. When it throws, bb undoes only what it wrote.
 *
 * bb does not repeat what happened while a plugin was off.
 */
export const ThreadWrites: CoreService<
  "thread-writes",
  {},
  {
    messageSent: NativeEvent<(message: MessageSent) => void>;
    rewound: NativeEvent<(rewind: ThreadRewound) => void>;
    turnRequested: NativeEvent<(request: TurnRequested) => void>;
  }
> = core("thread-writes", {
  messageSent: "event",
  rewound: "event",
  turnRequested: "event",
});
