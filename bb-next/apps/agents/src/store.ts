/**
 * What the API reads: threads, their messages and the requests already answered, in
 * `agents.sqlite` under `BB_DATA_DIR`. pi keeps the transcript the model sees in its own file
 * (agent.ts); this store is the index that lets every read and write touch only what it needs.
 *
 * - A page of messages is a range of `(thread, seq)`, the table's unique index: its cost does not
 *   grow with the thread.
 * - A thread's header (`messages`, `pending`, `updated_at`) is kept on its row, changed in the same
 *   transaction as the message that changes it, so nothing ever counts a thread's messages.
 * - `pending` counts member messages the agent has not answered yet; a member message has
 *   `answered = 0` until its reply ends.
 * - `unpublished` marks what has changed since its last event went out: a message in a final
 *   state, and a thread's header. live.ts clears the mark once the event is published, so what
 *   was stored but not published when the backend stopped is published at the next start.
 * - A request remembers what it was for (`input`, a hash of the input), so an id used again for
 *   something else is told apart from a retry.
 *
 * node:sqlite is synchronous: a method runs to the end without anything else interleaving.
 */
import type { Infer } from "@bb-next/app-kit";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { message, thread } from "./api.ts";

export type Thread = Infer<typeof thread>;
export type Message = Infer<typeof message>;
export interface Member {
  readonly id: string;
  readonly name: string;
}
/** A client's `requestId`, and a hash of the input it came with. */
export interface Request {
  readonly id: string;
  readonly input: string;
}

export const schema = `
  create table if not exists threads (
    id text primary key,
    conversation integer,
    title text not null,
    titled integer not null,
    created_by_id text not null,
    created_by_name text not null,
    created_at integer not null,
    updated_at integer not null,
    messages integer not null default 0,
    pending integer not null default 0,
    unpublished integer not null default 1
  );
  create index if not exists threads_by_update on threads (updated_at desc, id desc);
  create index if not exists threads_pending on threads (id) where pending > 0;
  create index if not exists threads_unpublished on threads (id) where unpublished = 1;
  create table if not exists messages (
    id text primary key,
    thread text not null references threads (id),
    seq integer not null,
    author_kind text not null,
    author_id text,
    author_name text,
    text text not null,
    state text not null,
    rev integer not null,
    created_at integer not null,
    reply_to text,
    request_id text,
    answered integer not null default 1,
    unpublished integer not null default 0,
    unique (thread, seq)
  );
  create index if not exists messages_unanswered on messages (thread, seq) where answered = 0;
  create index if not exists messages_reply on messages (reply_to) where reply_to is not null;
  create index if not exists messages_unpublished_by_thread on messages (thread, seq)
    where unpublished = 1;
  create table if not exists requests (
    member text not null,
    op text not null,
    request_id text not null,
    input text not null,
    result text not null,
    primary key (member, op, request_id)
  );
`;

interface ThreadRow {
  id: string;
  conversation: number | null;
  title: string;
  titled: number;
  created_by_id: string;
  created_by_name: string;
  created_at: number;
  updated_at: number;
  messages: number;
  pending: number;
}

interface MessageRow {
  id: string;
  thread: string;
  seq: number;
  author_kind: string;
  author_id: string | null;
  author_name: string | null;
  text: string;
  state: string;
  rev: number;
  created_at: number;
  reply_to: string | null;
  request_id: string | null;
  answered: number;
  unpublished: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

const threadOf = (row: ThreadRow): Thread => ({
  id: row.id,
  title: row.title,
  createdBy: { id: row.created_by_id, name: row.created_by_name },
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  messages: row.messages,
  state: row.pending > 0 ? "working" : "idle",
});

const messageOf = (row: MessageRow): Message => ({
  id: row.id,
  thread: row.thread,
  seq: row.seq,
  author:
    row.author_kind === "agent"
      ? { kind: "agent" }
      : { kind: "member", id: row.author_id ?? "", name: row.author_name ?? "" },
  text: row.text,
  state: row.state as Message["state"],
  rev: row.rev,
  createdAt: iso(row.created_at),
  ...(row.request_id === null ? {} : { requestId: row.request_id }),
});

/** An opaque id. Letters, digits and `-` only, so it is also a topic key. */
export const newId = (prefix: string) => `${prefix}-${randomBytes(10).toString("hex")}`;

/** A title from the start of a message: its first 60 characters, on one line. */
const titleFrom = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length <= 60 ? line : `${chars.slice(0, 60).join("").trimEnd()}...`;
};

/** A cursor for `threads.list`: where the page ended, in the list's order. */
const cursorOf = (row: ThreadRow) => `${row.updated_at}.${row.id}`;
const parseCursor = (cursor: string) => {
  const match = /^(\d{1,15})\.([A-Za-z0-9-]{1,100})$/.exec(cursor);
  return match === null ? undefined : { at: Number(match[1]), id: match[2]! };
};

/** Every table's columns, in order: what a store's layout is. */
const layoutOf = (db: DatabaseSync) =>
  JSON.stringify(
    db
      .prepare(
        `select m.name as tbl, p.name, p.type, p."notnull", p.dflt_value, p.pk
         from sqlite_master m, pragma_table_info(m.name) p
         where m.type = 'table' order by m.name, p.cid`,
      )
      .all(),
  );

let thisLayout: string | undefined;
const layout = () => {
  if (thisLayout === undefined) {
    const db = new DatabaseSync(":memory:");
    db.exec(schema);
    thisLayout = layoutOf(db);
    db.close();
  }
  return thisLayout;
};

/** Whether this database holds tables, and they are not the ones `schema` makes. */
const otherLayout = (db: DatabaseSync) =>
  db.prepare("select 1 from sqlite_master where type = 'table'").get() !== undefined &&
  layoutOf(db) !== layout();

/**
 * Whether the store file was written by another layout of this store: one this code cannot read.
 * There are no migrations; the answer to old data is to delete it. A missing file is fine.
 */
export const isOtherLayout = (file: string) => {
  if (!existsSync(file)) return false;
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    return otherLayout(db);
  } finally {
    db.close();
  }
};

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file, { timeout: 5000 });
    if (otherLayout(this.db)) {
      this.db.close();
      throw new Error(
        `${file} was written by another version of Agents, which this one cannot read. ` +
          `Delete the folder it is in to start Agents again with no threads.`,
      );
    }
    this.db.exec("pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on;");
    this.db.exec(schema);
  }

  close() {
    this.db.close();
  }

  private get<Row>(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }
  private all<Row>(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).all(...params) as Row[];
  }
  private run(sql: string, ...params: SQLInputValue[]) {
    this.db.prepare(sql).run(...params);
  }
  private transaction<T>(body: () => T): T {
    this.db.exec("begin immediate");
    try {
      const result = body();
      this.db.exec("commit");
      return result;
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }
  private threadRow(id: string) {
    return this.get<ThreadRow>("select * from threads where id = ?", id);
  }
  private messageRow(id: string) {
    return this.get<MessageRow>("select * from messages where id = ?", id);
  }

  thread(id: string): Thread | undefined {
    const row = this.threadRow(id);
    return row === undefined ? undefined : threadOf(row);
  }

  /** The pi conversation that holds a thread's transcript, once it has one. */
  conversationOf(id: string): number | undefined {
    return this.threadRow(id)?.conversation ?? undefined;
  }

  setConversation(id: string, conversation: number) {
    this.run("update threads set conversation = ? where id = ?", conversation, id);
  }

  /** Most recently updated first. */
  threads(before: string | undefined, limit: number): { threads: Thread[]; next?: string } {
    let rows: ThreadRow[];
    if (before === undefined) {
      rows = this.all<ThreadRow>(
        "select * from threads order by updated_at desc, id desc limit ?",
        limit + 1,
      );
    } else {
      const cursor = parseCursor(before);
      // A cursor this store did not make is the end of the list.
      if (cursor === undefined) return { threads: [] };
      rows = this.all<ThreadRow>(
        `select * from threads where (updated_at, id) < (?, ?)
         order by updated_at desc, id desc limit ?`,
        cursor.at,
        cursor.id,
        limit + 1,
      );
    }
    const page = rows.slice(0, limit);
    return {
      threads: page.map(threadOf),
      ...(rows.length > limit ? { next: cursorOf(page[page.length - 1]!) } : {}),
    };
  }

  /** The last `limit` messages, or the last `limit` before `before`, in ascending `seq`. */
  messages(thread: string, before: number | undefined, limit: number): Message[] {
    const rows = this.all<MessageRow>(
      "select * from messages where thread = ? and seq < ? order by seq desc limit ?",
      thread,
      before ?? Number.MAX_SAFE_INTEGER,
      limit,
    );
    return rows.reverse().map(messageOf);
  }

  message(id: string): Message | undefined {
    const row = this.messageRow(id);
    return row === undefined ? undefined : messageOf(row);
  }

  /** An earlier request from this member: what it was for, and the id of what it made. */
  request(
    member: string,
    op: string,
    requestId: string,
  ): { input: string; result: string } | undefined {
    return this.get<{ input: string; result: string }>(
      "select input, result from requests where member = ? and op = ? and request_id = ?",
      member,
      op,
      requestId,
    );
  }

  private addRequest(member: string, op: string, request: Request, result: string) {
    this.run(
      "insert into requests (member, op, request_id, input, result) values (?, ?, ?, ?, ?)",
      member,
      op,
      request.id,
      request.input,
      result,
    );
  }

  createThread(input: {
    title: string | undefined;
    by: Member;
    request: Request;
    now: number;
  }): Thread {
    const id = newId("t");
    const title = input.title?.trim() ?? "";
    return this.transaction(() => {
      this.run(
        `insert into threads (id, title, titled, created_by_id, created_by_name, created_at,
           updated_at) values (?, ?, ?, ?, ?, ?, ?)`,
        id,
        title,
        title === "" ? 0 : 1,
        input.by.id,
        input.by.name,
        input.now,
        input.now,
      );
      this.addRequest(input.by.id, "threads.create", input.request, id);
      return threadOf(this.threadRow(id)!);
    });
  }

  /** A member's message, waiting for the agent's answer. */
  addMemberMessage(input: {
    thread: string;
    by: Member;
    text: string;
    request: Request;
    now: number;
  }): { message: Message; thread: Thread } {
    const id = newId("m");
    return this.transaction(() => {
      const row = this.threadRow(input.thread)!;
      const seq = row.messages + 1;
      this.run(
        `insert into messages (id, thread, seq, author_kind, author_id, author_name, text, state,
           rev, created_at, request_id, answered, unpublished)
           values (?, ?, ?, 'member', ?, ?, ?, 'done', 1, ?, ?, 0, 1)`,
        id,
        input.thread,
        seq,
        input.by.id,
        input.by.name,
        input.text,
        input.now,
        input.request.id,
      );
      this.run(
        // The first message with something in it titles an untitled thread.
        `update threads set messages = ?1, pending = pending + 1, updated_at = ?2, unpublished = 1,
           title = case when titled = 1 or ?3 = '' then title else ?3 end,
           titled = case when ?3 = '' then titled else 1 end where id = ?4`,
        seq,
        input.now,
        titleFrom(input.text),
        input.thread,
      );
      this.addRequest(input.by.id, "messages.send", input.request, id);
      return {
        message: messageOf(this.messageRow(id)!),
        thread: threadOf(this.threadRow(input.thread)!),
      };
    });
  }

  /** The oldest member message the agent has not answered yet. */
  firstUnanswered(thread: string): Message | undefined {
    const row = this.get<MessageRow>(
      "select * from messages where thread = ? and answered = 0 order by seq limit 1",
      thread,
    );
    return row === undefined ? undefined : messageOf(row);
  }

  /** Threads with member messages not answered yet, a page at a time, by id. */
  threadsWaiting(after: string, limit: number): string[] {
    return this.all<{ id: string }>(
      "select id from threads where pending > 0 and id > ? order by id limit ?",
      after,
      limit,
    ).map((row) => row.id);
  }

  /** Threads with messages whose final state has not been published yet, a page at a time. */
  threadsUnpublished(after: string, limit: number): string[] {
    return this.all<{ thread: string }>(
      `select distinct thread from messages where unpublished = 1 and thread > ?
         order by thread limit ?`,
      after,
      limit,
    ).map((row) => row.thread);
  }

  /** A thread's messages whose final state has not been published yet, the first `limit` by seq. */
  unpublishedMessages(thread: string, limit: number): string[] {
    return this.all<{ id: string }>(
      "select id from messages where thread = ? and unpublished = 1 order by seq limit ?",
      thread,
      limit,
    ).map((row) => row.id);
  }

  /** A message to publish, and whether its final state still waits to be published. */
  outgoing(id: string): { message: Message; unpublished: boolean } | undefined {
    const row = this.messageRow(id);
    return row === undefined
      ? undefined
      : { message: messageOf(row), unpublished: row.unpublished === 1 };
  }

  /** Threads whose header changed since their last `changed` event, the first `limit` by id. */
  unpublishedThreads(limit: number): string[] {
    return this.all<{ id: string }>(
      "select id from threads where unpublished = 1 order by id limit ?",
      limit,
    ).map((row) => row.id);
  }

  /** The event for this message's final state went out, at `rev`: a newer state stays marked. */
  messagePublished(id: string, rev: number) {
    this.run(
      "update messages set unpublished = 0 where id = ? and rev = ? and unpublished = 1",
      id,
      rev,
    );
  }

  /** A `changed` for this thread went out after its last change. */
  threadPublished(id: string) {
    this.run("update threads set unpublished = 0 where id = ? and unpublished = 1", id);
  }

  /** The agent's reply to a member message, once it has one. */
  replyTo(messageId: string): Message | undefined {
    const row = this.get<MessageRow>("select * from messages where reply_to = ?", messageId);
    return row === undefined ? undefined : messageOf(row);
  }

  private insertReply(thread: string, replyTo: string, text: string, state: string, now: number) {
    const id = newId("m");
    const row = this.threadRow(thread)!;
    const seq = row.messages + 1;
    this.run(
      `insert into messages (id, thread, seq, author_kind, text, state, rev, created_at, reply_to,
         unpublished) values (?, ?, ?, 'agent', ?, ?, 1, ?, ?, ?)`,
      id,
      thread,
      seq,
      text,
      state,
      now,
      replyTo,
      state === "writing" ? 0 : 1,
    );
    this.run(
      "update threads set messages = ?, updated_at = ?, unpublished = 1 where id = ?",
      seq,
      now,
      thread,
    );
    return id;
  }

  /** The agent starts answering: its reply appears, empty, being written. */
  startReply(thread: string, replyTo: string, now: number): { message: Message; thread: Thread } {
    return this.transaction(() => {
      const id = this.insertReply(thread, replyTo, "", "writing", now);
      return {
        message: messageOf(this.messageRow(id)!),
        thread: threadOf(this.threadRow(thread)!),
      };
    });
  }

  /** Adds to the end of a reply; answers its `seq` and new `rev`. */
  appendText(id: string, piece: string): { seq: number; rev: number } {
    return this.get<{ seq: number; rev: number }>(
      "update messages set text = text || ?, rev = rev + 1 where id = ? returning seq, rev",
      piece,
      id,
    )!;
  }

  /** Replaces a reply's text, as when the model starts its answer again. */
  replaceText(id: string, text: string): Message {
    this.run("update messages set text = ?, rev = rev + 1 where id = ?", text, id);
    return messageOf(this.messageRow(id)!);
  }

  /**
   * The agent's reply to `replyTo` ends, `done` or `failed`, with its whole text; the member
   * message is answered. Makes the reply if it never started.
   */
  finishReply(input: {
    thread: string;
    replyTo: string;
    state: "done" | "failed";
    text: string;
    now: number;
  }): { message: Message; thread: Thread } {
    return this.transaction(() => {
      const existing = this.get<{ id: string }>(
        "select id from messages where reply_to = ?",
        input.replyTo,
      );
      let id: string;
      if (existing === undefined) {
        id = this.insertReply(input.thread, input.replyTo, input.text, input.state, input.now);
      } else {
        id = existing.id;
        this.run(
          "update messages set text = ?, state = ?, rev = rev + 1, unpublished = 1 where id = ?",
          input.text,
          input.state,
          id,
        );
      }
      const answered = this.db
        .prepare("update messages set answered = 1 where id = ? and answered = 0")
        .run(input.replyTo).changes;
      this.run(
        "update threads set pending = pending - ?, updated_at = ?, unpublished = 1 where id = ?",
        Number(answered),
        input.now,
        input.thread,
      );
      return {
        message: messageOf(this.messageRow(id)!),
        thread: threadOf(this.threadRow(input.thread)!),
      };
    });
  }
}
