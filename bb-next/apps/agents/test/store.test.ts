/**
 * The store alone: what a page, a send and a reply cost does not depend on how long the thread
 * is. Checked two ways: SQLite's plan for each statement on the path of a call, and the time of a
 * page in a thread of 50 messages and one of 50,000.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Store } from "../src/store.ts";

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

test("every statement on the path of a call finds its rows by an index, never by reading a thread", () => {
  const pages = plan(
    "select * from messages where thread = 't' and seq < 10 order by seq desc limit 50",
  );
  expect(pages).toMatch(/SEARCH messages USING INDEX \S+ \(thread=\? AND seq<\?\)/);
  expect(pages).not.toMatch(/TEMP B-TREE/);
  expect(
    plan("select * from messages where thread = 't' and answered = 0 order by seq limit 1"),
  ).toMatch(/USING INDEX messages_unanswered/);
  expect(plan("select * from messages where reply_to = 'm'")).toMatch(/USING INDEX messages_reply/);
  const threads = plan(
    "select * from threads where (updated_at, id) < (1, 't') order by updated_at desc, id desc limit 51",
  );
  expect(threads).toMatch(/threads_by_update/);
  expect(threads).not.toMatch(/TEMP B-TREE/);
});

test("a page of a 50,000-message thread costs what a page of a 50-message thread costs", () => {
  const short = store.createThread({
    conversation: 1,
    title: "short",
    by: ada,
    requestId: "r-short-1",
    now: 1,
  });
  const long = store.createThread({
    conversation: 2,
    title: "long",
    by: ada,
    requestId: "r-long-1",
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
    requestId: "r-long-2",
    now: 2,
  });
  expect(sent.message.seq).toBe(50_001);
  expect(sent.thread).toMatchObject({ messages: 50_001, state: "working" });
  expect(store.firstUnanswered(long.id)?.id).toBe(sent.message.id);
  const started = store.startReply(long.id, sent.message.id, 3);
  expect(started.message).toMatchObject({ seq: 50_002, state: "writing", text: "", rev: 1 });
  expect(store.appendText(started.message.id, "You ")).toBe(2);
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
        conversation: 10 + i,
        title: `p${i}`,
        by: ada,
        requestId: `r-page-${i}`,
        now: 1000 + i,
      }).id,
    );
  }
  // Touching the oldest moves it to the top.
  store.addMemberMessage({
    thread: ids[0]!,
    by: ada,
    text: "up",
    requestId: "r-page-up",
    now: 2000,
  });
  const first = store.threads(undefined, 2);
  expect(first.threads.map((t) => t.title)).toEqual(["p0", "p4"]);
  const second = store.threads(first.next, 2);
  expect(second.threads.map((t) => t.title)).toEqual(["p3", "p2"]);
  expect(store.threads("not a cursor", 2)).toEqual({ threads: [] });
});
