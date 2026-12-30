import type Database from "better-sqlite3";
import { z } from "zod";
import { memoryEnabled, workingMemory } from "./working-memory.js";
import {
  profile,
  initial,
  appearance,
  learning,
  learnedLimit,
  followUp,
  followUpLimit,
  type Changes,
  type Profile,
  type FollowUp,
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
];
const row = z.object({ owner: z.string(), settings: z.string() });
const occurrence = z.object({
  thread: z.string(),
  owner: z.string(),
  due: z.number(),
});
export type Occurrence = z.infer<typeof occurrence>;
const lookRow = z.object({ thread: z.string(), look: z.string() });

function settingsFor({ learned, legacyLearned, ...rest }: Profile) {
  return JSON.stringify(legacyLearned ? { ...rest, learned } : rest);
}

function nextDue(p: Profile) {
  return !p.paused && p.goal && p.followUp ? p.followUp.at : null;
}

function checkPlan(goal: string, at: number, now: number) {
  if (!goal)
    throw new Error("Set an ongoing goal before planning a follow-up.");
  const delay = at - now;
  if (delay < 5 * 60000 || delay > 30 * 86400000)
    throw new Error(
      "Choose a follow-up between 5 minutes and 30 days from now.",
    );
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

  const save =
    db.prepare(`INSERT INTO bots(thread,owner,settings,due) VALUES(?,?,?,?)
   ON CONFLICT(thread) DO UPDATE SET settings=excluded.settings,due=excluded.due,
   pending=CASE WHEN ? THEN NULL ELSE pending END WHERE owner=excluded.owner`);
  function persist(
    key: string,
    owner: string,
    p: Profile,
    resetPending: boolean,
  ) {
    if (
      save.run(key, owner, settingsFor(p), nextDue(p), Number(resetPending))
        .changes !== 1
    )
      throw new Error("Not your bot");
    return p.legacyLearned && !p.learned ? read(key, owner) : p;
  }

  const update = db.transaction(
    (key: string, owner: string, change: Changes, now = Date.now()) => {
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
        followUpBudget: old.followUpBudget,
        capabilities: { ...old.capabilities, ...change.capabilities },
      });
      if (changes.learned !== undefined && !old.legacyLearned)
        notes.writeUser(key, owner, p.learned);
      const newGoal = p.goal !== old.goal;
      if (newGoal) {
        p.followUpBudget = p.goal ? followUpLimit : 0;
        if (change.followUp === undefined) p.followUp = null;
      }
      if (
        change.followUp &&
        (newGoal || change.followUp.at !== old.followUp?.at)
      )
        checkPlan(p.goal, change.followUp.at, now);
      return persist(
        key,
        owner,
        p,
        p.paused !== old.paused || newGoal || change.followUp !== undefined,
      );
    },
  ).immediate;

  const planFollowUp = db.transaction(
    (key: string, owner: string, plan: FollowUp, now = Date.now()) => {
      const p = read(key, owner);
      if (p.paused) throw new Error("Follow-ups are paused.");
      if (p.followUp) throw new Error("A follow-up is already planned.");
      p.followUp = followUp.parse(plan);
      checkPlan(p.goal, p.followUp.at, now);
      if (!p.followUpBudget)
        throw new Error(
          "Follow-up limit reached. Ask the owner to revise the goal.",
        );
      p.followUpBudget--;
      return persist(key, owner, p, false);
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

  const pauseSql = `UPDATE bots SET due=NULL,pending=NULL,
   settings=CASE WHEN json_valid(settings) THEN json_set(settings,'$.paused',json('true'))
   ELSE settings END WHERE thread=?`;
  const pause = db.prepare(pauseSql);
  const pauseDue = db.prepare(pauseSql + " AND owner=? AND due=?");
  const first = db.prepare(
    "SELECT thread,owner,due FROM bots WHERE due<=? ORDER BY due,thread LIMIT 32",
  );
  const more = db.prepare(
    "SELECT thread,owner,due FROM bots WHERE due<=? AND (due,thread)>(?,?) ORDER BY due,thread LIMIT 32",
  );

  const consume = db.prepare(
    "UPDATE bots SET settings=?,due=NULL,pending=? WHERE thread=? AND owner=? AND due=?",
  );
  const claim = db.transaction(
    (key: string, owner: string, due: number, now: number) => {
      const p = read(key, owner);
      if (!p.followUp || nextDue(p) !== due || due > now) return null;
      const task = p.followUp;
      p.followUp = null;
      p.lastAt = now;
      p.lastResult = "Dispatch started · outcome unknown";
      const claimed = consume.run(settingsFor(p), now, key, owner, due);
      return claimed.changes === 1 ? task : null;
    },
  ).immediate;

  const finish =
    db.prepare(`UPDATE bots SET pending=NULL,settings=json_set(settings,'$.lastResult',?)
   WHERE thread=? AND owner=? AND pending=?`);
  const uncertain = db.prepare(`UPDATE bots SET pending=NULL,due=NULL,
   settings=json_set(settings,'$.lastResult',?,'$.paused',json('true'))
   WHERE thread=? AND owner=? AND pending=?`);
  const remove = db.prepare("DELETE FROM bots WHERE thread=?");
  const looks = db.prepare(
    "SELECT thread,json_extract(settings,'$.look') AS look FROM bots WHERE owner=?",
  );
  return {
    read,
    sections: notes.sections,
    update,
    learn,
    planFollowUp,
    claim,
    remove(key: string) {
      remove.run(key);
    },
    pause(key: string) {
      pause.run(key);
    },
    pauseDue({ thread, owner, due }: Occurrence) {
      return pauseDue.run(thread, owner, due).changes === 1;
    },
    looks(owner: string) {
      return Object.fromEntries(
        looks.all(owner).map((value) => {
          const { thread, look } = lookRow.parse(value);
          return [thread, appearance.parse(JSON.parse(look))];
        }),
      );
    },
    due(now: number, after?: Occurrence) {
      const rows = after
        ? more.all(now, after.due, after.thread)
        : first.all(now);
      return rows.map((item) => occurrence.parse(item));
    },
    finish(key: string, owner: string, started: number, result: string) {
      return finish.run(result, key, owner, started).changes === 1;
    },
    unconfirmed(key: string, owner: string, started: number) {
      return (
        uncertain.run("Follow-up could not be confirmed", key, owner, started)
          .changes === 1
      );
    },
  };
}
