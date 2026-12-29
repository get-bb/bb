import {
  environments,
  threads,
  type PluginDatabase,
} from "@get-bb/plugin/bb-only/tables";
import {
  and,
  between,
  desc,
  eq,
  getTableColumns,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import { entries } from "./table.js";

export const MAX_ENTRY_BYTES = 256 * 1024;

export type Row = typeof entries.$inferSelect;
export type Position = Pick<Row, "createdAt" | "sequence" | "id">;

function prepare(db: PluginDatabase) {
  const short = sql`octet_length(${entries.input}) <= ${MAX_ENTRY_BYTES}`;
  const limit = sql.placeholder("limit");
  const newestFirst = [
    desc(entries.createdAt),
    desc(entries.sequence),
    desc(entries.id),
  ];
  const newest = (where?: SQL) =>
    db
      .select()
      .from(entries)
      .where(and(where, short))
      .orderBy(...newestFirst)
      .limit(limit)
      .prepare();
  return {
    newest: newest(),
    older: newest(
      sql`(${entries.createdAt}, ${entries.sequence}, ${entries.id}) < (${sql.placeholder("createdAt")}, ${sql.placeholder("sequence")}, ${sql.placeholder("id")})`,
    ),
    ofThread: newest(
      and(
        eq(entries.threadId, sql.placeholder("threadId")),
        eq(entries.scope, "thread"),
      ),
    ),
    ofProject: db
      .select(getTableColumns(entries))
      .from(entries)
      .innerJoin(threads, eq(threads.id, entries.threadId))
      .where(
        and(
          eq(entries.projectId, sql.placeholder("projectId")),
          eq(entries.scope, "project"),
          isNull(threads.deletedAt),
          short,
        ),
      )
      .orderBy(...newestFirst)
      .limit(limit)
      .prepare(),
    thread: db
      .select({ projectId: threads.projectId, hostId: environments.hostId })
      .from(threads)
      .leftJoin(environments, eq(environments.id, threads.environmentId))
      .where(eq(threads.id, sql.placeholder("threadId")))
      .prepare(),
  };
}

export class HistoryStore {
  readonly #db: PluginDatabase;
  readonly #queries: ReturnType<typeof prepare>;

  constructor(db: PluginDatabase) {
    this.#db = db;
    this.#queries = prepare(db);
  }

  add(row: Row): void {
    this.#db.insert(entries).values(row).run();
  }

  remove(threadId: string, from: number, to: number): void {
    this.#db
      .delete(entries)
      .where(
        and(
          eq(entries.threadId, threadId),
          between(entries.sequence, from, to),
        ),
      )
      .run();
  }

  page(before: Position | null, limit: number): Row[] {
    return before === null
      ? this.#queries.newest.all({ limit })
      : this.#queries.older.all({ ...before, limit });
  }

  ofProject(projectId: string, limit: number): Row[] {
    return this.#queries.ofProject.all({ projectId, limit });
  }

  ofThread(threadId: string, limit: number): Row[] {
    return this.#queries.ofThread.all({ threadId, limit });
  }

  thread(threadId: string) {
    return this.#queries.thread.get({ threadId });
  }
}
