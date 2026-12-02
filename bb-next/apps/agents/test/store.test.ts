/**
 * The store alone: what a page, a send and a reply cost does not depend on how long the thread
 * is. Checked two ways: SQLite's plan for every statement the store runs, and the time of a
 * page in a thread of 50 messages and one of 50,000.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, test } from "vitest";
import { isOtherLayout, Store } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "bb-next-agents-store-"));
const store = new Store(join(dir, "agents.sqlite"));
afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const ada = { id: "u-ada", name: "Ada" };

/** `count` answered messages, inserted straight into the table. */
const seed = (thread: string, count: number) => {
  store.db.exec("begin");
  const insert = store.db.prepare(
    `insert into messages (id, thread, seq, author_kind, author_id, author_name, text, state, rev,
       created_at) values (?, ?, ?, 'member', 'u-ada', 'Ada', ?, 'done', 1, ?)`,
  );
  for (let seq = 1; seq <= count; seq++)
    insert.run(`${thread}-${seq}`, thread, seq, `Message ${seq}`, seq);
  store.db.prepare("update threads set messages = ? where id = ?").run(count, thread);
  store.db.exec("commit");
};

const plan = (sql: string) =>
  (store.db.prepare(`explain query plan ${sql}`).all() as Array<{ detail: string }>)
    .map((row) => row.detail)
    .join("; ");

test("every statement the store runs finds its rows by an index, never by reading a table", () => {
  // Every statement the store prepares while it does all it does, recorded.
  const statements = new Set<string>();
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = (sql: string) => {
    statements.add(sql);
    return prepare(sql);
  };
  try {
    const thread = store.createThread({ title: undefined, by: ada, request: request(), now: 1 });
    store.setConversation(thread.id, 1);
    store.conversationOf(thread.id);
    store.request(ada.id, "messages.send", "r-none");
    const sent = store.addMemberMessage({
      thread: thread.id,
      by: ada,
      text: "hi",
      request: request(),
      now: 2,
    });
    const second = store.addMemberMessage({
      thread: thread.id,
      by: ada,
      text: "again",
      request: request(),
      now: 2,
    });
    store.threadsWaiting("", 10);
    store.firstUnanswered(thread.id);
    const reply = store.startReply(thread.id, sent.message.id, 3).message;
    store.appendText(reply.id, "You");
    store.replaceText(reply.id, "You said");
    store.replyTo(sent.message.id);
    store.finishReply({
      thread: thread.id,
      replyTo: sent.message.id,
      state: "done",
      text: "You said: hi",
      now: 4,
    });
    store.finishReply({
      thread: thread.id,
      replyTo: second.message.id,
      state: "failed",
      text: "",
      now: 5,
    });
    store.message(reply.id);
    store.thread(thread.id);
    store.messages(thread.id, undefined, 50);
    store.messages(thread.id, 3, 50);
    const first = store.threads(undefined, 1);
    store.threads(first.next, 1);
    store.threadsUnpublished("", 10);
    store.unpublishedMessages(thread.id, 10);
    store.outgoing(reply.id);
    store.unpublishedThreads(10);
    store.messagePublished(reply.id, 3);
    store.threadPublished(thread.id);
  } finally {
    store.db.prepare = prepare;
  }
  expect(statements.size).toBeGreaterThan(20);
  for (const sql of statements) {
    const detail = plan(sql);
    // A scan only in an index's order, and only up to a limit: the first page of threads.
    if (/SCAN (threads|messages|requests)\b/.test(detail)) {
      expect(detail, sql).toMatch(/SCAN \w+ USING (COVERING )?INDEX/);
      expect(sql, sql).toMatch(/\blimit \?$/);
    }
    expect(detail, sql).not.toMatch(/TEMP B-TREE/);
  }
});

let requests = 0;
const request = () => ({ id: `r-plan-${++requests}`, input: "" });

test("a first message with nothing in it leaves the thread untitled; the next one titles it", () => {
  const thread = store.createThread({ title: undefined, by: ada, request: request(), now: 1 });
  store.addMemberMessage({ thread: thread.id, by: ada, text: " \n ", request: request(), now: 2 });
  expect(store.thread(thread.id)!.title).toBe("");
  store.addMemberMessage({
    thread: thread.id,
    by: ada,
    text: "A real start",
    request: request(),
    now: 3,
  });
  expect(store.thread(thread.id)!.title).toBe("A real start");
  store.addMemberMessage({ thread: thread.id, by: ada, text: "Later", request: request(), now: 4 });
  expect(store.thread(thread.id)!.title).toBe("A real start");
});

test("a page of a 50,000-message thread costs what a page of a 50-message thread costs", () => {
  const short = store.createThread({
    title: "short",
    by: ada,
    request: { id: "r-short-1", input: "" },
    now: 1,
  });
  const long = store.createThread({
    title: "long",
    by: ada,
    request: { id: "r-long-1", input: "" },
    now: 1,
  });
  seed(short.id, 50);
  seed(long.id, 50_000);

  const time = (read: () => unknown) => {
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const started = performance.now();
      read();
      times.push(performance.now() - started);
    }
    return times.sort((a, b) => a - b)[100]!;
  };
  const shortPage = time(() => store.messages(short.id, undefined, 50));
  const lastPage = time(() => store.messages(long.id, undefined, 50));
  const middlePage = time(() => store.messages(long.id, 25_000, 50));
  const firstPage = time(() => store.messages(long.id, 51, 50));
  console.log(
    "Store page times (median of 200, ms):",
    JSON.stringify({ shortPage, lastPage, middlePage, firstPage }),
  );
  for (const page of [lastPage, middlePage, firstPage])
    expect(page).toBeLessThan(shortPage * 3 + 0.5);
  expect(store.messages(long.id, 51, 50).map((m) => m.seq)).toEqual(
    Array.from({ length: 50 }, (_, i) => i + 1),
  );

  // A send and a reply to the long thread touch only their own rows.
  const sent = store.addMemberMessage({
    thread: long.id,
    by: ada,
    text: "hi",
    request: { id: "r-long-2", input: "" },
    now: 2,
  });
  expect(sent.message.seq).toBe(50_001);
  expect(sent.thread).toMatchObject({ messages: 50_001, state: "working" });
  expect(store.firstUnanswered(long.id)?.id).toBe(sent.message.id);
  const started = store.startReply(long.id, sent.message.id, 3);
  expect(started.message).toMatchObject({ seq: 50_002, state: "writing", text: "", rev: 1 });
  expect(store.appendText(started.message.id, "You ")).toEqual({ seq: 50_002, rev: 2 });
  const finished = store.finishReply({
    thread: long.id,
    replyTo: sent.message.id,
    state: "done",
    text: "You said: hi",
    now: 4,
  });
  expect(finished.message).toMatchObject({ id: started.message.id, state: "done", rev: 3 });
  expect(finished.thread).toMatchObject({ messages: 50_002, state: "idle" });
  expect(store.firstUnanswered(long.id)).toBeUndefined();
});

test("threads.list pages by most recently updated, with an opaque cursor", () => {
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    ids.push(
      store.createThread({
        title: `p${i}`,
        by: ada,
        request: { id: `r-page-${i}`, input: "" },
        now: 1000 + i,
      }).id,
    );
  }
  // Touching the oldest moves it to the top.
  store.addMemberMessage({
    thread: ids[0]!,
    by: ada,
    text: "up",
    request: { id: "r-page-up", input: "" },
    now: 2000,
  });
  const first = store.threads(undefined, 2);
  expect(first.threads.map((t) => t.title)).toEqual(["p0", "p4"]);
  const second = store.threads(first.next, 2);
  expect(second.threads.map((t) => t.title)).toEqual(["p3", "p2"]);
  expect(store.threads("not a cursor", 2)).toEqual({ threads: [] });
});

test("a store written by another layout is refused with a sentence and left as it was", () => {
  const file = join(dir, "old.sqlite");
  expect(isOtherLayout(file)).toBe(false);
  // The first layout's requests table, without `input`.
  const old = new DatabaseSync(file);
  old.exec(
    `create table requests (member text not null, op text not null, request_id text not null,
       result text not null, primary key (member, op, request_id))`,
  );
  old.close();
  const before = readFileSync(file);
  expect(isOtherLayout(file)).toBe(true);
  expect(() => new Store(file)).toThrow(
    `${file} was written by another version of Agents, which this one cannot read. ` +
      `Delete the folder it is in to start Agents again with no threads.`,
  );
  expect(readFileSync(file).equals(before)).toBe(true);
  // This layout's own file, and an empty one, are not.
  expect(isOtherLayout(join(dir, "agents.sqlite"))).toBe(false);
  new DatabaseSync(join(dir, "empty.sqlite")).close();
  expect(isOtherLayout(join(dir, "empty.sqlite"))).toBe(false);
});
