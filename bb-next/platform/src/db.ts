/**
 * platform.sqlite in the data directory: one node:sqlite connection for the whole process,
 * shared with Better Auth, which keeps its tables (`user`, `session`, `account`,
 * `verification`) in the same file.
 *
 * node:sqlite is synchronous, so each statement here runs to completion without anything else
 * interleaving. A failing statement is a bug, not a case to handle.
 */
import { Context, Effect, Layer } from "effect";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Settings } from "./settings.ts";

export interface DbShape {
  /** The connection itself, for Better Auth. Everything else uses the helpers. */
  readonly connection: DatabaseSync;
  readonly all: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) => Array<Row>;
  readonly get: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) => Row | undefined;
  readonly run: (sql: string, ...params: ReadonlyArray<SQLInputValue>) => number;
  /** Runs `f` atomically. Nests, through savepoints. */
  readonly transaction: <A>(f: () => A) => A;
}

/**
 * The platform's own tables. There is one workspace; every member belongs to it.
 * Better Auth's tables are made by Better Auth itself (see auth.ts).
 */
const schema = `
  create table if not exists workspace (
    id text primary key,
    name text not null,
    created_at integer not null
  );
  create table if not exists member (
    id text primary key,
    user_id text not null unique references "user" (id) on delete cascade,
    role text not null check (role in ('owner', 'member')),
    joined_at integer not null
  );
  create unique index if not exists member_one_owner on member (role) where role = 'owner';
  create table if not exists invitation (
    id text primary key,
    token_hash text not null unique,
    created_by text not null references member (id) on delete cascade,
    created_at integer not null,
    used_at integer,
    used_by text references member (id) on delete set null
  );
`;

export class Db extends Context.Service<Db, DbShape>()("bb-next/Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const connection = yield* Effect.acquireRelease(
        Effect.sync(() => {
          mkdirSync(settings.dataDir, { recursive: true, mode: 0o700 });
          const db = new DatabaseSync(join(settings.dataDir, "platform.sqlite"), { timeout: 5000 });
          db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
          return db;
        }),
        (db) => Effect.sync(() => db.close()),
      );
      let depth = 0;
      return Db.of({
        connection,
        all: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
          connection.prepare(sql).all(...params) as Array<Row>,
        get: <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
          connection.prepare(sql).get(...params) as Row | undefined,
        run: (sql, ...params) => Number(connection.prepare(sql).run(...params).changes),
        transaction: <A>(f: () => A): A => {
          const name = `sp${depth++}`;
          connection.exec(`savepoint ${name}`);
          try {
            const result = f();
            connection.exec(`release ${name}`);
            return result;
          } catch (error) {
            connection.exec(`rollback to ${name}; release ${name}`);
            throw error;
          } finally {
            depth--;
          }
        },
      });
    }),
  );

  /** Makes the platform's own tables. Runs after Better Auth has made `user`. */
  static readonly migrate = (db: DbShape) => db.connection.exec(schema);
}
