import Sqlite from "better-sqlite3";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteColumnBuilderBase,
} from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTables } from "../internal/tables.js";
import { definePlugin } from "../server.js";
import { Database, projects, tablesOf, threads } from "../bb-only/tables.js";
import { startPlugin } from "../testing/index.js";
import { testDatabase } from "../testing/tables.js";

const table = tablesOf("my-notes");
const threadId = () =>
  text("thread_id")
    .notNull()
    .references(() => threads.id, { onDelete: "cascade" });
const notes = table(
  "notes",
  {
    id: text("id").primaryKey(),
    threadId: threadId(),
    body: text("body").notNull(),
    kind: text("kind", { enum: ["idea", "task"] })
      .notNull()
      .default("idea"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    tags: text("tags", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: integer("created_at")
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (row) => [
    index("my_notes__notes_thread").on(row.threadId, row.createdAt),
    check("my_notes__notes_body", sql`length(${row.body}) > 0`),
  ],
);

describe("a plugin's tables", () => {
  let sqlite: Sqlite.Database;
  let live = true;
  const database = (adopted?: string[], pluginId = "my-notes") =>
    openTables({
      pluginId,
      adopted,
      database: drizzle({ client: sqlite }),
      assertLive() {
        if (!live) throw new Error("the plugin stopped");
      },
    });
  beforeEach(() => {
    live = true;
    sqlite = new Sqlite(":memory:");
    sqlite.pragma("foreign_keys = ON");
    sqlite.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at INTEGER);
      INSERT INTO projects VALUES ('proj_1');
      INSERT INTO threads VALUES ('thr_1', 'proj_1', NULL), ('thr_2', 'proj_1', 5);
    `);
  });
  afterEach(() => void sqlite.close());

  it("creates them with their defaults, checks and indexes", () => {
    const db = database().open(notes);
    db.insert(notes).values({ id: "a", threadId: "thr_1", body: "hi" }).run();
    expect(db.select().from(notes).get()).toMatchObject({
      kind: "idea",
      pinned: false,
      tags: [],
      createdAt: expect.any(Number),
    });
    expect(() =>
      db.insert(notes).values({ id: "b", threadId: "thr_1", body: "" }).run(),
    ).toThrow(/CHECK/);
    expect(sqlite.pragma("index_list('my_notes__notes')")).toContainEqual(
      expect.objectContaining({ name: "my_notes__notes_thread" }),
    );
  });

  it("keeps the rows when it opens them again", () => {
    database()
      .open(notes)
      .insert(notes)
      .values({ id: "a", threadId: "thr_1", body: "hi" })
      .run();
    expect(database().open(notes).select().from(notes).all()).toHaveLength(1);
  });

  it("joins bb's threads, and loses its rows with the thread without the plugin", () => {
    const db = database().open(notes);
    for (const id of ["thr_1", "thr_2"])
      db.insert(notes).values({ id, threadId: id, body: "hi" }).run();
    expect(
      db
        .select({ id: notes.id, projectId: threads.projectId })
        .from(notes)
        .innerJoin(threads, eq(threads.id, notes.threadId))
        .where(sql`${threads.deletedAt} IS NULL`)
        .all(),
    ).toEqual([{ id: "thr_1", projectId: "proj_1" }]);
    live = false;
    sqlite.exec("DELETE FROM threads WHERE id = 'thr_1'");
    expect(sqlite.prepare("SELECT id FROM my_notes__notes").all()).toEqual([
      { id: "thr_2" },
    ]);
  });

  it("adds columns and indexes to a table that has rows", () => {
    database()
      .open(notes)
      .insert(notes)
      .values({ id: "a", threadId: "thr_1", body: "hi" })
      .run();
    const more = table(
      "notes",
      {
        id: text("id").primaryKey(),
        threadId: threadId(),
        body: text("body").notNull(),
        color: text("color").notNull().default("red"),
        project: text("project").references(() => projects.id, {
          onDelete: "set null",
        }),
      },
      (row) => [
        index("my_notes__notes_thread_only").on(row.threadId),
        uniqueIndex("my_notes__notes_project").on(row.project),
      ],
    );
    const db = database().open(more);
    expect(db.select().from(more).all()).toEqual([
      { id: "a", threadId: "thr_1", body: "hi", color: "red", project: null },
    ]);
    db.insert(more).values({ id: "b", threadId: "thr_1", body: "ho" }).run();
    expect(database().open(notes).select().from(notes).all()).toHaveLength(2);
  });

  it("says what it cannot change, and then changes nothing", () => {
    database().open(notes);
    const open = (changed: Record<string, SQLiteColumnBuilderBase>) => () => {
      const next = table("notes", changed, (row) => [
        index("my_notes__notes_thread_only").on(row.threadId!),
      ]);
      database().open(table("other", { id: text("id").primaryKey() }), next);
    };
    const base = {
      id: text("id").primaryKey(),
      threadId: threadId(),
      body: text("body").notNull(),
    };
    expect(open({ ...base, body: integer("body").notNull() })).toThrow(
      '"my_notes__notes.body" changed',
    );
    expect(open({ ...base, body: text("body") })).toThrow("changed");
    expect(open({ ...base, size: integer("size").notNull() })).toThrow(
      "it needs a default",
    );
    expect(open({ ...base, slug: text("slug").unique() })).toThrow(
      "cannot be a key",
    );
    expect(open({ id: base.id, threadId: base.threadId })).toThrow(
      '"my_notes__notes.body" is required',
    );
    expect(() =>
      database().open(
        table("notes", base, (row) => [
          index("my_notes__notes_thread").on(row.threadId),
        ]),
      ),
    ).toThrow('The index "my_notes__notes_thread" changed');
    expect(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name LIKE 'my_notes__other'",
        )
        .all(),
    ).toEqual([]);
  });

  it("refuses a reference that would hold up or slow down a delete", () => {
    expect(() =>
      database().open(
        table("a", { thread: text("thread_id").references(() => threads.id) }),
      ),
    ).toThrow("would stop bb from deleting rows");
    expect(() => database().open(table("b", { thread: threadId() }))).toThrow(
      "needs an index",
    );
  });

  it("opens only its own tables, and those that bb gave it", () => {
    const old = sqliteTable("old_notes", { id: text("id").primaryKey() });
    expect(() => database().open(old)).toThrow(
      'Make it with tablesOf("my-notes")',
    );
    expect(() => database().open(threads)).toThrow("is not a table of");
    expect(() => database([], "my").open(notes)).toThrow("is not a table of");
    expect(() =>
      database([], "my").open(
        tablesOf("my--notes")("a", { id: text("id").primaryKey() }),
      ),
    ).toThrow("is not a table of");
    sqlite.exec(
      "CREATE TABLE old_notes (id TEXT PRIMARY KEY NOT NULL); INSERT INTO old_notes VALUES ('x')",
    );
    expect(database(["old_notes"]).open(old).select().from(old).all()).toEqual([
      { id: "x" },
    ]);
  });

  it("writes only to its own tables, and only while it runs", () => {
    const db = database().open(notes);
    const refused = 'cannot write to "threads"';
    expect(() => db.delete(threads)).toThrow(refused);
    expect(() => db.update(threads)).toThrow(refused);
    expect(() => db.transaction((tx) => tx.delete(threads).run())).toThrow(
      refused,
    );
    expect(sqlite.prepare("SELECT count(*) AS n FROM threads").get()).toEqual({
      n: 2,
    });
    live = false;
    expect(() => db.select()).toThrow("the plugin stopped");
    expect(() => database().open(notes)).toThrow("the plugin stopped");
  });

  it("saves all of a transaction or nothing", () => {
    const db = database().open(notes);
    expect(() =>
      db.transaction((tx) => {
        tx.insert(notes)
          .values({ id: "a", threadId: "thr_1", body: "x" })
          .run();
        throw new Error("no");
      }),
    ).toThrow("no");
    expect(
      db.transaction((tx) => {
        tx.insert(notes)
          .values({ id: "b", threadId: "thr_1", body: "x" })
          .run();
        return tx.select({ id: notes.id }).from(notes).all();
      }),
    ).toEqual([{ id: "b" }]);
  });

  it("runs in a plugin's test with testDatabase", async () => {
    const test = testDatabase("my-notes");
    test.addThread("thr_9");
    const plugin = await startPlugin(
      definePlugin({
        inject: [Database],
        apply(ctx) {
          ctx.database
            .open(notes)
            .insert(notes)
            .values({ id: "a", threadId: "thr_9", body: "hi" })
            .run();
        },
      }),
      { services: [test.service] },
    );
    expect(test.db.select({ id: notes.id }).from(notes).all()).toEqual([
      { id: "a" },
    ]);
    await plugin.stop();
    test.close();
  });
});
