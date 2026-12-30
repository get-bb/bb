import type Database from "better-sqlite3";
import { z } from "zod";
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
];
const row = z.object({ owner: z.string(), settings: z.string() });
const occurrence = z.object({
  thread: z.string(),
  owner: z.string(),
  due: z.number(),
});
export type Occurrence = z.infer<typeof occurrence>;
const lookRow = z.object({ thread: z.string(), look: z.string() });

function nextDue(p: Profile) {
  if (p.paused) return null;
  if (!p.goal || !p.followUp) return p.nextAt;
  return Math.min(p.nextAt ?? Infinity, p.followUp.at);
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
  function persist(
    key: string,
    owner: string,
    p: Profile,
    resetPending: boolean,
  ) {
    if (
      save.run(key, owner, JSON.stringify(p), nextDue(p), Number(resetPending))
        .changes !== 1
    )
      throw new Error("Not your bot");
    return p;
  }

  const update = db.transaction(
    (key: string, owner: string, change: Changes, now = Date.now()) => {
      const old = read(key, owner);
      const p = profile.parse({
        ...old,
        ...change,
        followUpBudget: old.followUpBudget,
        capabilities: { ...old.capabilities, ...change.capabilities },
      });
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
      const rescheduled =
        change.schedule !== undefined || p.paused !== old.paused;
      if (rescheduled)
        p.nextAt =
          p.paused || !p.schedule ? null : now + p.schedule.minutes * 60000;
      return persist(
        key,
        owner,
        p,
        rescheduled || newGoal || change.followUp !== undefined,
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
    if (!p.autoMemory) throw new Error("Automatic memory is off.");
    const entry = learning.parse(note);
    if (p.learned.split("\n").includes(entry)) return p;
    const learned = [p.learned, entry].filter(Boolean).join("\n");
    if (learned.length > learnedLimit)
      throw new Error("Learned notes are full.");
    p.learned = learned;
    return persist(key, owner, p, false);
  }).immediate;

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
      if (nextDue(p) !== due || due > now) return null;
      const tasks: {
        kind: "check-in" | "follow-up";
        at: number;
        prompt: string;
      }[] = [];
      if (p.goal && p.followUp && p.followUp.at <= now) {
        tasks.push({ kind: "follow-up", ...p.followUp });
        p.followUp = null;
      }
      if (p.schedule && p.nextAt !== null && p.nextAt <= now) {
        tasks.push({
          kind: "check-in",
          at: p.nextAt,
          prompt: p.schedule.prompt,
        });
        const period = p.schedule.minutes * 60000;
        p.nextAt += (1 + Math.floor((now - p.nextAt) / period)) * period;
      }
      if (!tasks.length) return null;
      p.lastAt = now;
      p.lastResult = "Dispatch started · outcome unknown";
      const claimed = advance.run(
        JSON.stringify(p),
        nextDue(p),
        now,
        key,
        owner,
        due,
      );
      return claimed.changes === 1 ? tasks.sort((a, b) => a.at - b.at) : null;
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
        uncertain.run("Check-in could not be confirmed", key, owner, started)
          .changes === 1
      );
    },
  };
}
