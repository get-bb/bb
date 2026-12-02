/**
 * platform.sqlite in the data directory. The platform keeps its own connection; Better Auth
 * opens a second one on the same file (auth.ts), so neither ever joins the other's transaction.
 *
 * Better Auth owns `user`, `session`, `account` and `verification`. A person's membership is the
 * `role` column Better Auth keeps on `user` for us (owner or member), so making an account and
 * making a member are one row. The platform's own tables are below.
 *
 * node:sqlite is synchronous, so each statement here runs to completion without anything else
 * interleaving. A failing statement is a bug, not a case to handle.
 */
import { Context, Effect, Layer } from "effect";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { privateDir, privateFiles } from "./files.ts";
import { Settings } from "./settings.ts";

export interface DbShape {
  readonly file: string;
  readonly all: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) => Array<Row>;
  readonly get: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) => Row | undefined;
  readonly run: (sql: string, ...params: ReadonlyArray<SQLInputValue>) => number;
  readonly exec: (sql: string) => void;
}

/** The platform's tables, made once Better Auth has made `user` (auth.ts). */
export const schema = `
  create table if not exists workspace (
    id text primary key,
    created_at integer not null
  );
  create table if not exists invitation (
    id text primary key,
    token_hash text not null unique,
    created_by text not null references "user" (id) on delete cascade,
    created_at integer not null,
    used_at integer,
    used_by text
  );
  create unique index if not exists user_one_owner on "user" (role) where role = 'owner';
`;

export const open = (file: string) => {
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
  return db;
};

export class Db extends Context.Service<Db, DbShape>()("bb-next/Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const file = join(settings.dataDir, "platform.sqlite");
      const connection = yield* Effect.acquireRelease(
        Effect.sync(() => {
          privateDir(settings.dataDir);
          const db = open(file);
          privateFiles(file, `${file}-wal`, `${file}-shm`);
          return db;
        }),
        (db) => Effect.sync(() => db.close()),
      );
      return Db.of({
        file,
        all: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
          connection.prepare(sql).all(...params) as Array<Row>,
        get: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
          connection.prepare(sql).get(...params) as Row | undefined,
        run: (sql, ...params) => Number(connection.prepare(sql).run(...params).changes),
        exec: (sql) => connection.exec(sql),
      });
    }),
  );
}
