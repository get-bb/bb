import type Database from "better-sqlite3";
import { z } from "zod";
import { memoryEnabled, workingMemory } from "./working-memory.js";
import {
  profile,
  initial,
  appearance,
  learning,
  learnedLimit,
  type Changes,
  type Profile,
} from "./contract.js";

export const migrations = [
  `
CREATE TABLE bots(
 thread TEXT PRIMARY KEY, owner TEXT NOT NULL, settings TEXT NOT NULL, due INTEGER, pending INTEGER
);
CREATE INDEX bots_due ON bots(due) WHERE due IS NOT NULL;
`,
  `UPDATE bots SET settings=json_remove(settings,'$.look[5]','$.look[4]')
   WHERE json_array_length(settings,'$.look')=6;`,
  `UPDATE bots SET settings=json_remove(settings,'$.schedule','$.nextAt'),
   due=CASE WHEN json_extract(settings,'$.paused')=0 AND json_extract(settings,'$.goal')<>''
     THEN json_extract(settings,'$.followUp.at') END
   WHERE json_valid(settings);`,
  `CREATE TABLE bot_tasks(id TEXT PRIMARY KEY, thread TEXT NOT NULL, owner TEXT NOT NULL,
    data TEXT NOT NULL, due INTEGER, running INTEGER NOT NULL);
   CREATE INDEX bot_tasks_thread ON bot_tasks(thread,owner);
   CREATE INDEX bot_tasks_due ON bot_tasks(due) WHERE due IS NOT NULL;
   CREATE UNIQUE INDEX bot_tasks_running ON bot_tasks(thread) WHERE running=1;`,
  `CREATE TABLE bot_memory_home(
    thread TEXT PRIMARY KEY, owner TEXT NOT NULL, image TEXT NOT NULL
  );`,
  `CREATE TABLE bot_memory_files(
    thread TEXT NOT NULL, owner TEXT NOT NULL, path TEXT NOT NULL,
    modified INTEGER NOT NULL, data BLOB, PRIMARY KEY(thread,path)
  );
  INSERT INTO bot_memory_files(thread,owner,path,modified,data)
    SELECT thread,owner,value->>'path',value->>'modified',value->>'data'
    FROM bot_memory_home,json_each(image);
  DROP TABLE bot_memory_home;`,
  `CREATE TEMP TABLE migrate_notes AS
    SELECT thread,owner,CAST(settings->>'learned' AS BLOB) AS notes FROM bots b
    WHERE length(settings->>'learned')>0
      AND NOT EXISTS (SELECT 1 FROM bot_memory_files WHERE thread=b.thread AND path='/home/bot/USER.md')
      AND (SELECT count(*)<16384 AND coalesce(sum(length(CAST(path AS BLOB))+coalesce(length(data),0)),0)
        +length(CAST(b.settings->>'learned' AS BLOB))+length('/home/bot/USER.md')<=67108864
        FROM bot_memory_files WHERE thread=b.thread);
    INSERT INTO bot_memory_files(thread,owner,path,modified,data)
      SELECT thread,owner,'/home/bot/USER.md',0,notes FROM migrate_notes;
    UPDATE bots SET settings=json_remove(settings,'$.learned') WHERE thread IN (SELECT thread FROM migrate_notes);
    DROP TABLE migrate_notes;`,
  `DELETE FROM bot_tasks;
   UPDATE bots SET settings=json_remove(settings,'$.goal','$.followUp','$.followUpBudget','$.paused','$.quiet','$.lastAt','$.lastResult');
   DROP INDEX bots_due;
   ALTER TABLE bots DROP COLUMN due;
   ALTER TABLE bots DROP COLUMN pending;`,
];
const row = z.object({ owner: z.string(), settings: z.string() });
const lookRow = z.object({ thread: z.string(), look: z.string() });

function settingsFor({ learned, legacyLearned, ...rest }: Profile) {
  return JSON.stringify(legacyLearned ? { ...rest, learned } : rest);
}

export function createStore(db: Database.Database) {
  const notes = workingMemory(db);
  const byId = db.prepare("SELECT owner,settings FROM bots WHERE thread=?");
  function read(key: string, owner: string) {
    const found = byId.get(key);
    const data = found ? row.parse(found) : null;
    if (data && data.owner !== owner) throw new Error("Not your bot");
    const p = data ? profile.parse(JSON.parse(data.settings)) : initial(key);
    p.legacyLearned = !!p.learned;
    if (!p.legacyLearned) p.learned = notes.readUser(key, owner) ?? "";
    return p;
  }

  const save = db.prepare(`INSERT INTO bots(thread,owner,settings) VALUES(?,?,?)
    ON CONFLICT(thread) DO UPDATE SET settings=excluded.settings WHERE owner=excluded.owner`);
  const update = db.transaction(
    (key: string, owner: string, change: Changes) => {
      const old = read(key, owner);
      const { expectedLearned, ...changes } = change;
      if (
        expectedLearned !== undefined &&
        (changes.learned === undefined || expectedLearned !== old.learned)
      )
        throw new Error(
          "Learned notes changed. Reopen the editor before saving.",
        );
      const p = profile.parse({
        ...old,
        ...changes,
        capabilities: { ...old.capabilities, ...change.capabilities },
      });
      if (changes.learned !== undefined && !old.legacyLearned)
        notes.writeUser(key, owner, p.learned);
      if (save.run(key, owner, settingsFor(p)).changes !== 1)
        throw new Error("Not your bot");
      return p.legacyLearned && !p.learned ? read(key, owner) : p;
    },
  ).immediate;

  const learn = db.transaction((key: string, owner: string, note: string) => {
    const p = read(key, owner);
    if (!memoryEnabled(p)) throw new Error("Automatic memory is off.");
    if (p.legacyLearned)
      throw new Error("Reconcile pre-upgrade notes in Bot settings first.");
    const entry = learning.parse(note);
    if (p.learned.split(/\r?\n/u).includes(entry)) return p;
    const learned =
      p.learned + (p.learned && !p.learned.endsWith("\n") ? "\n" : "") + entry;
    if (learned.length > learnedLimit)
      throw new Error("Learned notes are full.");
    return update(key, owner, { learned });
  }).immediate;

  const remove = db.prepare("DELETE FROM bots WHERE thread=?");
  const looks = db.prepare(
    "SELECT thread,json_extract(settings,'$.look') AS look FROM bots WHERE owner=?",
  );
  return {
    read,
    sections: notes.sections,
    update,
    learn,
    remove(key: string) {
      remove.run(key);
    },
    looks(owner: string) {
      return Object.fromEntries(
        looks.all(owner).map((value) => {
          const { thread, look } = lookRow.parse(value);
          return [thread, appearance.parse(JSON.parse(look))];
        }),
      );
    },
  };
}
