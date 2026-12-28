import type { PromptHistoryScope } from "@bb/domain";
import { projects, threads } from "@get-bb/plugin/bb-only/tables";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const entries = sqliteTable(
  "prompt_history_entries",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    scope: text("scope").$type<PromptHistoryScope>().notNull(),
    sequence: integer("request_sequence").notNull(),
    input: text("input").notNull(),
    createdAt: integer("created_at").notNull(),
    /** Who sent it. Null for the owner, before others could use the bb. */
    userId: text("user_id"),
  },
  (row) => [
    uniqueIndex("prompt_history_entries_thread_request_idx").on(
      row.threadId,
      row.sequence,
    ),
    index("prompt_history_entries_project_scope_created_idx").on(
      row.projectId,
      row.scope,
      row.createdAt,
      row.sequence,
      row.id,
    ),
    index("prompt_history_entries_created_idx").on(
      row.createdAt,
      row.sequence,
      row.id,
    ),
    index("prompt_history_entries_thread_scope_created_idx").on(
      row.threadId,
      row.scope,
      row.createdAt,
      row.sequence,
      row.id,
    ),
  ],
);
