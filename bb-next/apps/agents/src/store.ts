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
 *
 * node:sqlite is synchronous: a method runs to the end without anything else interleaving.
 */
import type { Infer } from "@bb-next/app-kit";
import { randomBytes } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { message, thread } from "./api.ts";

export type Thread = Infer<typeof thread>;
export type Message = Infer<typeof message>;
export interface Member {
  readonly id: string;
  readonly name: string;
}

export const schema = `
  create table if not exists threads (
    id text primary key,
    conversation integer not null,
    title text not null,
    titled integer not null,
    created_by_id text not null,
    created_by_name text not null,
    created_at integer not null,
    updated_at integer not null,
    messages integer not null default 0,
    pending integer not null default 0
  );
  create index if not exists threads_by_update on threads (updated_at desc, id desc);
  create index if not exists threads_pending on threads (id) where pending > 0;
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
    answered integer not null default 1,
    unique (thread, seq)
  );
  create index if not exists messages_unanswered on messages (thread, seq) where answered = 0;
  create index if not exists messages_reply on messages (reply_to) where reply_to is not null;
  create table if not exists requests (
    member text not null,
    op text not null,
    request_id text not null,
    result text not null,
    primary key (member, op, request_id)
  );
`;

interface ThreadRow {
  id: string;
  conversation: number;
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
  answered: number;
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

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file, { timeout: 5000 });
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

  /** The pi conversation that holds a thread's transcript. */
  conversationOf(id: string): number | undefined {
    return this.threadRow(id)?.conversation;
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

  /** What an earlier request from this member answered with, by id. */
  request(member: string, op: string, requestId: string): string | undefined {
    return this.get<{ result: string }>(
      "select result from requests where member = ? and op = ? and request_id = ?",
      member,
      op,
      requestId,
    )?.result;
  }

  createThread(input: {
    conversation: number;
    title: string | undefined;
    by: Member;
    requestId: string;
    now: number;
  }): Thread {
    const id = newId("t");
    const title = input.title?.trim() ?? "";
    return this.transaction(() => {
      this.run(
        `insert into threads (id, conversation, title, titled, created_by_id, created_by_name,
           created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.conversation,
        title,
        title === "" ? 0 : 1,
        input.by.id,
        input.by.name,
        input.now,
        input.now,
      );
      this.run(
        "insert into requests (member, op, request_id, result) values (?, 'threads.create', ?, ?)",
        input.by.id,
        input.requestId,
        id,
      );
      return threadOf(this.threadRow(id)!);
    });
  }

  /** A member's message, waiting for the agent's answer. */
  addMemberMessage(input: {
    thread: string;
    by: Member;
    text: string;
    requestId: string;
    now: number;
  }): { message: Message; thread: Thread } {
    const id = newId("m");
    return this.transaction(() => {
      const row = this.threadRow(input.thread)!;
      const seq = row.messages + 1;
      this.run(
        `insert into messages (id, thread, seq, author_kind, author_id, author_name, text, state,
           rev, created_at, answered) values (?, ?, ?, 'member', ?, ?, ?, 'done', 1, ?, 0)`,
        id,
        input.thread,
        seq,
        input.by.id,
        input.by.name,
        input.text,
        input.now,
      );
      this.run(
        `update threads set messages = ?, pending = pending + 1, updated_at = ?,
           title = case when titled = 1 then title else ? end, titled = 1 where id = ?`,
        seq,
        input.now,
        titleFrom(input.text),
        input.thread,
      );
      this.run(
        "insert into requests (member, op, request_id, result) values (?, 'messages.send', ?, ?)",
        input.by.id,
        input.requestId,
        id,
      );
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

  /** Threads with member messages not answered yet. */
  threadsWaiting(): string[] {
    return this.all<{ id: string }>("select id from threads where pending > 0").map(
      (row) => row.id,
    );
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
      `insert into messages (id, thread, seq, author_kind, text, state, rev, created_at, reply_to)
         values (?, ?, ?, 'agent', ?, ?, 1, ?, ?)`,
      id,
      thread,
      seq,
      text,
      state,
      now,
      replyTo,
    );
    this.run("update threads set messages = ?, updated_at = ? where id = ?", seq, now, thread);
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

  /** Adds to the end of a reply; answers its new `rev`. */
  appendText(id: string, piece: string): number {
    const row = this.get<{ rev: number }>(
      "update messages set text = text || ?, rev = rev + 1 where id = ? returning rev",
      piece,
      id,
    );
    return row!.rev;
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
          "update messages set text = ?, state = ?, rev = rev + 1 where id = ?",
          input.text,
          input.state,
          id,
        );
      }
      const answered = this.db
        .prepare("update messages set answered = 1 where id = ? and answered = 0")
        .run(input.replyTo).changes;
      this.run(
        "update threads set pending = pending - ?, updated_at = ? where id = ?",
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
