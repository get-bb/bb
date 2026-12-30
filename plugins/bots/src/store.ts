import type Database from "better-sqlite3";
import { z } from "zod";
import { profile, initial, appearance, type Changes } from "./contract.js";

export const migrations = [
  `
CREATE TABLE bots(
 thread TEXT PRIMARY KEY, owner TEXT NOT NULL, settings TEXT NOT NULL, due INTEGER, pending INTEGER
);
CREATE INDEX bots_due ON bots(due) WHERE due IS NOT NULL;
`,
  `UPDATE bots SET settings=json_remove(settings,'$.look[5]','$.look[4]')
   WHERE json_array_length(settings,'$.look')=6;`,
];
const row = z.object({ owner: z.string(), settings: z.string() });
const occurrence = z.object({
  thread: z.string(),
  owner: z.string(),
  due: z.number(),
});
export type Occurrence = z.infer<typeof occurrence>;
const lookRow = z.object({ thread: z.string(), look: z.string() });

export function createStore(db: Database.Database) {
  const byId = db.prepare("SELECT owner,settings FROM bots WHERE thread=?");
  function read(key: string, owner: string) {
    const found = byId.get(key);
    if (!found) return initial(key);
    const data = row.parse(found);
    if (data.owner !== owner) throw new Error("Not your bot");
    return profile.parse(JSON.parse(data.settings));
  }

  const save =
    db.prepare(`INSERT INTO bots(thread,owner,settings,due) VALUES(?,?,?,?)
   ON CONFLICT(thread) DO UPDATE SET settings=excluded.settings,due=excluded.due,
   pending=CASE WHEN ? THEN NULL ELSE pending END WHERE owner=excluded.owner`);
  const update = db.transaction(
    (key: string, owner: string, change: Changes, now = Date.now()) => {
      const old = read(key, owner);
      const p = profile.parse({
        ...old,
        ...change,
        capabilities: { ...old.capabilities, ...change.capabilities },
      });
      const rescheduled =
        change.schedule !== undefined || change.paused !== undefined;
      if (rescheduled)
        p.nextAt =
          p.paused || !p.schedule ? null : now + p.schedule.minutes * 60000;
      if (
        save.run(key, owner, JSON.stringify(p), p.nextAt, Number(rescheduled))
          .changes !== 1
      )
        throw new Error("Not your bot");
      return p;
    },
  ).immediate;

  const pauseSql = `UPDATE bots SET due=NULL,pending=NULL,
   settings=CASE WHEN json_valid(settings) THEN json_set(settings,'$.paused',json('true'),'$.nextAt',NULL)
   ELSE settings END WHERE thread=?`;
  const pause = db.prepare(pauseSql);
  const pauseDue = db.prepare(pauseSql + " AND owner=? AND due=?");
  const first = db.prepare(
    "SELECT thread,owner,due FROM bots WHERE due<=? ORDER BY due,thread LIMIT 32",
  );
  const more = db.prepare(
    "SELECT thread,owner,due FROM bots WHERE due<=? AND (due,thread)>(?,?) ORDER BY due,thread LIMIT 32",
  );

  const advance = db.prepare(
    "UPDATE bots SET settings=?,due=?,pending=? WHERE thread=? AND owner=? AND due=?",
  );
  const claim = db.transaction(
    (key: string, owner: string, due: number, now: number) => {
      const p = read(key, owner);
      if (p.paused || !p.schedule || p.nextAt !== due || due > now) return null;
      const period = p.schedule.minutes * 60000;
      const nextAt = due + (1 + Math.floor((now - due) / period)) * period;
      const data = {
        ...p,
        nextAt,
        lastAt: now,
        lastResult: "Dispatch started · outcome unknown",
      };
      const claimed = advance.run(
        JSON.stringify(data),
        nextAt,
        now,
        key,
        owner,
        due,
      );
      return claimed.changes === 1 ? p.schedule.prompt : null;
    },
  ).immediate;

  const finish =
    db.prepare(`UPDATE bots SET pending=NULL,settings=json_set(settings,'$.lastResult',?)
   WHERE thread=? AND owner=? AND pending=?`);
  const uncertain = db.prepare(`UPDATE bots SET pending=NULL,due=NULL,
   settings=json_set(settings,'$.lastResult',?,'$.paused',json('true'),'$.nextAt',NULL)
   WHERE thread=? AND owner=? AND pending=?`);
  const remove = db.prepare("DELETE FROM bots WHERE thread=?");
  const looks = db.prepare(
    "SELECT thread,json_extract(settings,'$.look') AS look FROM bots WHERE owner=?",
  );
  return {
    read,
    update,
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
        uncertain.run("Check-in could not be confirmed", key, owner, started)
          .changes === 1
      );
    },
  };
}
