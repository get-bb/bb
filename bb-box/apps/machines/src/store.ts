/**
 * `machines.sqlite` in the app's data folder: every computer, the requests that made them, whom
 * each is shared with, the computers waiting to be paired, and a few named values (the removals
 * cursor, which machine is the server's). node:sqlite is
 * synchronous, so each statement runs to its end with nothing in between.
 *
 * Tokens are kept only as hashes: whoever reads the file cannot connect as a computer.
 */
import { Context, Effect, Layer } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Settings } from "./settings.ts";

const schema = `
  create table if not exists machine (
    id text primary key,
    name text not null,
    -- The member it belongs to, or the app (an app's own); one of the two.
    owner text,
    app text,
    -- The computer bb box runs on, enrolled by Machines itself.
    server integer not null default 0,
    shared integer not null default 0,
    read_only integer not null default 0,
    enroll_hash text,
    enroll_expires integer,
    token_hash text,
    home text,
    -- What its daemon said of itself when it last connected (JSON).
    hello text,
    created_at integer not null
  );
  create unique index if not exists machine_name on machine (name collate nocase);
  create unique index if not exists machine_token on machine (token_hash);
  create unique index if not exists machine_enroll on machine (enroll_hash);
  create table if not exists request (
    caller text not null,
    request_id text not null,
    machine text not null,
    primary key (caller, request_id)
  );
  create table if not exists meta (name text primary key, value text not null);
  -- The members a computer is shared with, one by one (beside \`shared\`: with everyone).
  create table if not exists share (
    machine text not null,
    member text not null,
    primary key (machine, member)
  );
  -- A computer asking to be paired: its daemon waits with the poll token (kept as a hash) while a
  -- member confirms the code. \`machine\` is set when they do.
  create table if not exists pairing (
    code text primary key,
    poll_hash text not null unique,
    name text not null,
    platform text not null,
    hostname text not null,
    home text not null,
    read_only integer not null,
    expires_at integer not null,
    machine text,
    -- Who asked, as \`addressKey\` counts them: one address has at most 5 waiting.
    address text,
    -- Cancelled on the confirm page: no longer waiting, and its daemon's next poll is told.
    refused integer not null default 0
  );
  -- Jobs an app asked to be told the end of (\`jobs.watch\`), by the scope on the machine and
  -- the app's own: asked of the daemon again each time it connects, until the end is told.
  create table if not exists watch (
    machine text not null,
    on_machine text not null,
    app text not null,
    scope text not null,
    job text not null,
    at integer not null,
    primary key (machine, on_machine, job)
  );
  -- Every job start sent, so that the same (machine, scope, job) is never started twice; with
  -- the member it was started for (none for an app as itself), stopped when they are removed.
  create table if not exists job (
    machine text not null,
    scope text not null,
    id text not null,
    at integer not null,
    member text,
    primary key (machine, scope, id)
  );
  -- Work to stop on a computer: one member's (\`member\`), or everyone's (''), for \`why\`. Written
  -- before it is done, done at once where the daemon is connected and otherwise when it next
  -- connects, before anything else; removed once done.
  create table if not exists stop (
    machine text not null,
    member text not null,
    why text not null,
    at integer not null
  );
  -- Why a computer can no longer be used: removed (\`member\` ''), or no longer shared with a
  -- member. What a call about it is told for a day.
  create table if not exists gone (
    machine text not null,
    member text not null,
    name text not null,
    at integer not null,
    primary key (machine, member)
  );
`;

export interface MachineRow {
  readonly id: string;
  readonly name: string;
  readonly owner: string | null;
  readonly app: string | null;
  readonly server: number;
  readonly shared: number;
  readonly read_only: number;
  readonly enroll_hash: string | null;
  readonly enroll_expires: number | null;
  readonly token_hash: string | null;
  readonly home: string | null;
  readonly hello: string | null;
  readonly changed_at: number | null;
  readonly created_at: number;
}

export interface StoreShape {
  readonly all: <Row>(
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => Array<Row>;
  readonly get: <Row>(
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => Row | undefined;
  readonly run: (
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => number;
  readonly machine: (id: string) => MachineRow | undefined;
  readonly meta: (name: string) => string | undefined;
  readonly setMeta: (name: string, value: string) => void;
  /** Runs `work` in one transaction. */
  readonly transaction: <T>(work: () => T) => T;
}

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");
export const newId = (prefix: string) =>
  `${prefix}_${randomBytes(9).toString("base64url")}`;

export class Store extends Context.Service<Store, StoreShape>()(
  "machines/Store",
) {
  static readonly layer = Layer.effect(
    Store,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => {
          mkdirSync(settings.dataDir, { recursive: true });
          const file = join(settings.dataDir, "machines.sqlite");
          const db = new DatabaseSync(file, { timeout: 5000 });
          db.exec("pragma journal_mode = wal;");
          db.exec(schema);
          if (
            !db
              .prepare("pragma table_info(machine)")
              .all()
              .some((c) => c.name === "changed_at")
          )
            db.exec("alter table machine add column changed_at integer");
          // A pairing table from before `address`: its rows count under no address.
          const columns = db
            .prepare("pragma table_info(pairing)")
            .all() as Array<{ name: string }>;
          if (!columns.some((column) => column.name === "address")) {
            db.exec("alter table pairing add column address text");
          }
          if (!columns.some((column) => column.name === "refused")) {
            db.exec(
              "alter table pairing add column refused integer not null default 0",
            );
          }
          chmodSync(file, 0o600);
          return db;
        }),
        (db) => Effect.sync(() => db.close()),
      );
      const all = <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
        db.prepare(sql).all(...params) as Array<Row>;
      const get = <Row>(sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
        db.prepare(sql).get(...params) as Row | undefined;
      const run = (sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
        Number(db.prepare(sql).run(...params).changes);
      return Store.of({
        all,
        get,
        run,
        machine: (id) =>
          get<MachineRow>("select * from machine where id = ?", id),
        meta: (name) =>
          get<{ value: string }>("select value from meta where name = ?", name)
            ?.value,
        setMeta: (name, value) =>
          void run(
            "insert into meta (name, value) values (?, ?) on conflict (name) do update set value = excluded.value",
            name,
            value,
          ),
        transaction: (work) => {
          db.exec("begin immediate");
          try {
            const result = work();
            db.exec("commit");
            return result;
          } catch (error) {
            db.exec("rollback");
            throw error;
          }
        },
      });
    }),
  );
}
