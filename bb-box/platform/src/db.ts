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
import { CannotStart } from "./errors.ts";
import { privateDir, privateFiles } from "./files.ts";
import { Settings } from "./settings.ts";

export interface DbShape {
  readonly file: string;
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
  -- The sessions of removed members, so that their next request can say why it is refused.
  create table if not exists removed_session (
    token_hash text primary key,
    workspace text not null,
    removed_at integer not null
  );
  -- Every removal, in order, for backends to learn of (docs/protocol/2-calls.md): a removal
  -- while a backend was not running is still there when it asks.
  create table if not exists member_removed (
    seq integer primary key autoincrement,
    member_id text not null,
    removed_at integer not null
  );
  -- Every member who joined, in order, for backends to learn of, as removals are. Written by
  -- the insert of the member's row itself.
  create table if not exists member_joined (
    seq integer primary key autoincrement,
    member_id text not null,
    joined_at integer not null
  );
  create trigger if not exists member_joined_record after insert on "user"
    when new.role in ('owner', 'member')
  begin
    insert into member_joined (member_id, joined_at)
      values (new.id, cast((julianday('now') - 2440587.5) * 86400000 as integer));
  end;
  -- Members from before the record was kept are recorded once, as they joined.
  insert into member_joined (member_id, joined_at)
    select id, cast((julianday(createdAt) - 2440587.5) * 86400000 as integer) from "user"
    where role in ('owner', 'member') and id not in (select member_id from member_joined)
    order by createdAt, id;
  -- Written by the deletion of the member's row itself, in its statement: whoever deletes it,
  -- the record is there with it or neither is, and a deletion that finds no row records nothing.
  create trigger if not exists member_removed_record after delete on "user"
    when old.role in ('owner', 'member')
  begin
    insert into member_removed (member_id, removed_at)
      values (old.id, cast((julianday('now') - 2440587.5) * 86400000 as integer));
  end;
  -- What names this database, made once: a removals cursor carries it, so that a cursor from
  -- another database (a data folder started again) is not taken for one of this one's.
  create table if not exists platform_meta (
    name text primary key,
    value text not null
  );
  insert or ignore into platform_meta (name, value) values ('database', lower(hex(randomblob(8))));
  -- The workspace's apps (docs/installing-apps.md, "What the platform keeps"): the number of the
  -- live version, none once the app is removed; when that changed and who changed it (no one:
  -- the platform, at start); the name its last live version had, which a removed app is still
  -- called by once its files are deleted.
  create table if not exists apps (
    id text primary key,
    name text,
    live integer,
    changed_at integer not null,
    changed_by text
  );
  -- Each app's versions, numbered from 1, never reused. The source is 'bb-box' (came with bb
  -- box, run in place from the apps folder), 'upload' or 'git' (unpacked to versions/<id>/<n>/;
  -- 'git' was pushed, git_commit is the commit). The state: 'ready' (its files are there),
  -- 'building' (its build is under way, builds.ts), 'refused' (it was not built or did not go
  -- live; output says why) or 'gone' (its files are deleted, or the apps folder no longer has
  -- it). build_output is what its build printed (the last 64 KB). git_commit and build_output
  -- are added to an older table at start (installs.ts).
  create table if not exists versions (
    app text not null references apps (id),
    n integer not null,
    source text not null,
    git_commit text,
    installed_by text,
    installed_at integer not null,
    digest text,
    state text not null,
    output text not null default '',
    build_output text not null default '',
    primary key (app, n)
  );
  -- Tokens that act as a person (tokens.ts): which app asked, for which member, with which label
  -- (Agents: the thread), until when (ms since 1970); ended_at once revoked or its app removed.
  -- A row past its time is deleted at the next token's making.
  create table if not exists agent_tokens (
    jti text primary key,
    app text not null,
    member text not null,
    label text not null,
    issued_at integer not null,
    expires_at integer not null,
    ended_at integer
  );
  create index if not exists agent_tokens_label on agent_tokens (app, label);
  -- A person's own tokens (personal-tokens.ts), made in Settings: never the token, only its
  -- SHA-256 (hash), so that a copy of this file gives no token. Times in ms since 1970;
  -- last_used_at is written at most once an hour; ended_at once it was ended in Settings. A row
  -- is deleted 30 days after its token ended or its time was up, or once its member is gone.
  create table if not exists personal_tokens (
    id text primary key,
    hash text not null unique,
    member text not null,
    name text not null,
    made_at integer not null,
    expires_at integer not null,
    last_used_at integer,
    ended_at integer
  );
  create index if not exists personal_tokens_member on personal_tokens (member);
  -- MCP clients that registered here (oauth.ts): the name each gave, unverified, and the
  -- addresses it may send a person back to (JSON). One never approved is deleted after a day;
  -- one that was, 30 days after its last grant is gone.
  create table if not exists oauth_clients (
    id text primary key,
    name text,
    redirect_uris text not null,
    made_at integer not null
  );
  -- What a person approved for an MCP client: it acts as them on /mcp. client_id is a registered
  -- client's id or the https address of a client's document (document_host its host). It ends
  -- at ended_at, or at expires_at, 90 days after its refresh token was last turned in.
  create table if not exists oauth_grants (
    id text primary key,
    member text not null,
    client_id text not null,
    client_name text not null,
    document_host text,
    redirect_uri text not null,
    made_at integer not null,
    expires_at integer not null,
    last_used_at integer,
    ended_at integer
  );
  create index if not exists oauth_grants_member on oauth_grants (member);
  -- A grant's tokens, by their SHA-256 only: kind 'access' or 'refresh'; used_at once a refresh
  -- token was turned in (a second time ends the grant).
  create table if not exists oauth_tokens (
    hash text primary key,
    grant_id text not null,
    kind text not null,
    expires_at integer not null,
    used_at integer
  );
  create index if not exists oauth_tokens_grant on oauth_tokens (grant_id);
  -- A person's Appearance (appearance.ts): 'light' or 'dark'; no row is as their system is.
  -- Deleted with the person's row, whichever connection deletes it.
  create table if not exists appearance (
    member text primary key,
    choice text not null check (choice in ('light', 'dark'))
  );
  create trigger if not exists appearance_of_removed after delete on "user"
  begin
    delete from appearance where member = old.id;
  end;
`;

export const open = (file: string) => {
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
  return db;
};

export class Db extends Context.Service<Db, DbShape>()("bb-box/Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const file = join(settings.dataDir, "platform.sqlite");
      const connection = yield* Effect.acquireRelease(
        Effect.sync(() => {
          privateDir(settings.dataDir);
          let db: DatabaseSync | undefined;
          try {
            db = open(file);
            // A file that is not a database, or a damaged one, fails here rather than later. The
            // file is small (accounts, sessions, invitations), so the check is quick.
            const check = db.prepare("pragma quick_check").get() as {
              quick_check: string;
            };
            if (check.quick_check !== "ok")
              throw new Error("database disk image is malformed");
          } catch (error) {
            db?.close();
            throw new CannotStart(
              `${file} cannot be used (${(error as Error).message}). Move it away to start ` +
                `with no accounts, or set BB_BOX_DATA to another folder.`,
            );
          }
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
        run: (sql, ...params) =>
          Number(connection.prepare(sql).run(...params).changes),
        exec: (sql) => connection.exec(sql),
      });
    }),
  );
}
