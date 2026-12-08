// The backend. The platform starts it with `node server.js` in this folder and routes to it the
// operations api.json declares, each already checked: who is calling, that they hold the
// operation's permission, and that the input fits its schema. What is left to it is the app's
// own rules (who may edit which note) and its data. app-kit (vendor/app-kit.js) listens on PORT,
// answers the platform's health check, and verifies each call's token before a handler runs.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError, apiOf, publish, serve } from "./vendor/app-kit.js";

const api = apiOf(
  JSON.parse(readFileSync(new URL("./api.json", import.meta.url), "utf8")),
);

// ---- The data ----

// Node's own SQLite, in BB_DATA_DIR: the app's own folder, which outlives restarts and new
// versions (never this folder, which a new version replaces). A change writes only what changed,
// and a stop halfway through one leaves the last whole state.
const db = new DatabaseSync(join(process.env.BB_DATA_DIR, "notes.db"));

// Each change to the tables, in order. The file counts those it has had (`user_version`), so a
// new version makes only the new ones. Add a change at the end; never edit one that has shipped.
const changes = [
  `CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
  )`,
];
const { user_version: made } = db.prepare("PRAGMA user_version").get();
// An older version, made live again after a newer one changed the tables, would misread them: it
// stops here, and the box keeps the newer version live.
if (made > changes.length)
  throw new Error("These notes were written by a newer version of this app.");
changes.slice(made).forEach((change, i) => {
  db.exec(`BEGIN; ${change}; PRAGMA user_version = ${made + i + 1}; COMMIT;`);
});

const sql = {
  all: db.prepare("SELECT * FROM notes ORDER BY created_at DESC"),
  one: db.prepare("SELECT * FROM notes WHERE id = ?"),
  add: db.prepare(
    "INSERT INTO notes (id, text, author_id, author_name, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *",
  ),
  edit: db.prepare(
    "UPDATE notes SET text = ?, edited_at = ? WHERE id = ? RETURNING *",
  ),
  delete: db.prepare("DELETE FROM notes WHERE id = ?"),
};

/** A row of the table as api.json's `note`. */
const noteOf = (row) => ({
  id: row.id,
  text: row.text,
  author: { id: row.author_id, name: row.author_name },
  createdAt: row.created_at,
  ...(row.edited_at === null ? {} : { editedAt: row.edited_at }),
});

// ---- The rules ----

// Each refusal is an error api.json declares for the operation: the caller gets its name, and
// the sentence to show.
const words = (text) => {
  if (text.trim() === "")
    throw new AppError("Blank", "A note needs some words.");
  return text.trim();
};
const find = (id) => {
  const row = sql.one.get(id);
  if (row === undefined) throw new AppError("Gone", "This note was deleted.");
  return row;
};

// Every open page hears of each change on the topic `changes`. A page that missed some (it was
// away, or the platform restarted) reads the list again, so a publish that fails is only said.
const tell = (event) =>
  publish(api, "changes", undefined, event).catch((error) =>
    console.error(error.message),
  );

// ---- The operations: one handler each. `caller` is who called: id, name, email, role. ----

serve(api, {
  list: () => ({ notes: sql.all.all().map(noteOf) }),

  add: async ({ text }, caller) => {
    const row = sql.add.get(
      randomUUID(),
      words(text),
      caller.id,
      caller.name,
      Date.now(),
    );
    const note = noteOf(row);
    await tell({ type: "added", note });
    return { note };
  },

  edit: async ({ id, text }, caller) => {
    if (find(id).author_id !== caller.id)
      throw new AppError("NotYours", "Only whoever wrote a note can edit it.");
    const note = noteOf(sql.edit.get(words(text), Date.now(), id));
    await tell({ type: "edited", note });
    return { note };
  },

  delete: async ({ id }, caller) => {
    if (find(id).author_id !== caller.id && caller.role !== "owner")
      throw new AppError(
        "NotYours",
        "Only whoever wrote a note, or the workspace's owner, can delete it.",
      );
    sql.delete.run(id);
    await tell({ type: "deleted", id });
    return { id };
  },
});
