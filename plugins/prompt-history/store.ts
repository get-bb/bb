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
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { entries } from "./table.js";

export const MAX_ENTRY_BYTES = 256 * 1024;

export type Row = typeof entries.$inferSelect;
export type Position = Pick<Row, "createdAt" | "sequence" | "id">;

export interface Asking {
  readonly id: string;
  readonly isOwner: boolean;
}
const whose = ({ id, isOwner }: Asking) => ({
  userId: id,
  isOwner: isOwner ? 1 : 0,
});

function prepare(db: PluginDatabase) {
  const short = sql`octet_length(${entries.input}) <= ${MAX_ENTRY_BYTES}`;
  const limit = sql.placeholder("limit");
  const newestFirst = [
    desc(entries.createdAt),
    desc(entries.sequence),
    desc(entries.id),
  ];
  const own = or(
    eq(entries.userId, sql.placeholder("userId")),
    and(isNull(entries.userId), sql`${sql.placeholder("isOwner")}`),
  );
  const newest = (where?: SQL) =>
    db
      .select()
      .from(entries)
      .where(and(where, own, short))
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
          own,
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

  page(person: Asking, before: Position | null, limit: number): Row[] {
    return before === null
      ? this.#queries.newest.all({ ...whose(person), limit })
      : this.#queries.older.all({ ...whose(person), ...before, limit });
  }

  ofProject(person: Asking, projectId: string, limit: number): Row[] {
    return this.#queries.ofProject.all({ ...whose(person), projectId, limit });
  }

  ofThread(person: Asking, threadId: string, limit: number): Row[] {
    return this.#queries.ofThread.all({ ...whose(person), threadId, limit });
  }

  thread(threadId: string) {
    return this.#queries.thread.get({ threadId });
  }
}
