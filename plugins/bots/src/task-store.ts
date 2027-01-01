import type Database from "better-sqlite3";
import { z } from "zod";
import {
  command,
  finished,
  retrying,
  storedTask,
  type Command,
  programState,
  type Decision,
  type StoredTask,
} from "./tasks.js";

const minute = 60000;
const giveUpAfter = 24 * 60 * minute;
const retryDelay = (count: number) =>
  Math.min(60, 5 * 2 ** Math.min(count - 1, 4)) * minute;

const row = z.object({ data: z.string() });
const account = z.object({ thread: z.string(), owner: z.string() });
function parse(value: unknown) {
  return storedTask.parse(JSON.parse(row.parse(value).data));
}

export function taskStore(db: Database.Database) {
  const select = db.prepare(
    "SELECT data FROM bot_tasks WHERE thread=? AND owner=? AND id=?",
  );
  const all = db.prepare(
    "SELECT data FROM bot_tasks WHERE thread=? AND owner=?",
  );
  const outstanding = db.prepare(
    "SELECT data FROM bot_tasks WHERE thread=? AND owner=? AND running=1",
  );
  const pending = db.prepare(`SELECT thread,owner FROM bot_tasks WHERE running=1
    UNION SELECT thread,owner FROM bot_tasks WHERE due<=?`);
  const running = db.prepare(
    "SELECT thread,owner FROM bot_tasks WHERE thread=? AND running=1",
  );
  const next = db.prepare(
    "SELECT data FROM bot_tasks WHERE thread=? AND owner=? AND due<=? ORDER BY due,id LIMIT 1",
  );
  const save =
    db.prepare(`INSERT INTO bot_tasks(id,thread,owner,data,due,running) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,due=excluded.due,running=excluded.running
    WHERE thread=excluded.thread AND owner=excluded.owner`);
  const remove = db.prepare("DELETE FROM bot_tasks WHERE thread=?");
  const forArchive = db.prepare(
    "SELECT owner,data FROM bot_tasks WHERE thread=?",
  );
  function saveTask(
    thread: string,
    owner: string,
    t: StoredTask,
    now: number,
    text?: string,
    result = false,
  ) {
    if (text)
      t.history = [
        { at: now, text, ...(result ? { result: true as const } : {}) },
        ...t.history,
      ].slice(0, 20);
    t.revision++;
    if (t.everyMinutes === undefined) delete t.everyMinutes;
    const data = storedTask.parse(t);
    const due =
      !data.run && data.status === "active"
        ? (data.retryAt ?? data.nextAt)
        : null;
    if (
      save.run(
        t.id,
        thread,
        owner,
        JSON.stringify(data),
        due,
        Number(!!data.run),
      ).changes !== 1
    )
      throw new Error("Cannot update this task.");
    return data;
  }
  function list(thread: string, owner: string) {
    const rank = (t: StoredTask) =>
      finished(t)
        ? 4
        : t.status === "blocked"
          ? 0
          : t.run
            ? 1
            : t.status === "paused"
              ? 3
              : 2;
    return all
      .all(thread, owner)
      .map(parse)
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          (finished(a)
            ? b.history[0].at - a.history[0].at
            : a.nextAt - b.nextAt),
      );
  }
  function current(thread: string, owner: string) {
    const value = outstanding.get(thread, owner);
    return value ? parse(value) : null;
  }
  function get(thread: string, owner: string, id: string) {
    const found = select.get(thread, owner, id);
    if (!found) throw new Error("No such task in this thread.");
    return parse(found);
  }
  const change = db.transaction(
    (
      thread: string,
      owner: string,
      input: Command,
      now = Date.now(),
      by?: string,
    ) => {
      const op = command.parse(input);
      if ("at" in op && op.at !== undefined && op.at < now - 60000)
        throw new Error("Choose a future time or run now.");
      if (op.action === "create") {
        return saveTask(
          thread,
          owner,
          {
            id: crypto.randomUUID(),
            by,
            revision: 0,
            title: op.title,
            description: op.description,
            code: op.code,
            state: {},
            everyMinutes: op.everyMinutes,
            nextAt: op.at ?? now,
            status: "active",
            run: null,
            history: [],
          },
          now,
          "Created",
        );
      }
      const t = get(thread, owner, op.id);
      if (t.revision !== op.revision)
        throw new Error("Task changed. Review its latest state first.");
      if (finished(t)) throw new Error("This task has ended.");
      if (t.run && op.action !== "pause" && op.action !== "cancel")
        throw new Error("Wait for the current check to finish.");
      t.by = by;
      if (op.action !== "pause") {
        delete t.failing;
        delete t.retryAt;
      }
      let text: string;
      switch (op.action) {
        case "pause":
          if (t.status !== "active") throw new Error("Task is not active.");
          t.status = "paused";
          text = "Paused";
          break;
        case "resume":
          if (t.status !== "paused" && t.status !== "blocked")
            throw new Error("Task is not paused or blocked.");
          if (t.status === "blocked" && t.nextAt > now) t.retryAt = now;
          t.status = "active";
          text = "Resumed";
          break;
        case "edit":
          t.title = op.title;
          t.description = op.description;
          if (t.code !== op.code) t.state = {};
          delete t.undelivered;
          t.code = op.code;
          t.everyMinutes = op.everyMinutes;
          t.nextAt = op.at ?? now;
          text = "Edited";
          break;
        case "run":
          if (t.status !== "active") throw new Error("Resume the task first.");
          t.nextAt = now;
          text = "Requested a check";
          break;
        case "complete":
          t.status = "completed";
          text = "Marked complete";
          break;
        case "cancel":
          t.status = "cancelled";
          text = "Cancelled";
          break;
      }
      if (
        t.run &&
        t.run.phase !== "sending" &&
        (op.action === "pause" || op.action === "cancel")
      ) {
        t.run = null;
        text += " during a run; verify any tool effects";
      }
      return saveTask(thread, owner, t, now, text);
    },
  ).immediate;

  const claim = db.transaction(
    (thread: string, owner: string, afterSeq: number, now = Date.now()) => {
      if (current(thread, owner)) return null;
      const found = next.get(thread, owner, now);
      if (!found) return null;
      const t = parse(found);
      const wake = t.undelivered;
      t.run = {
        phase: wake ? "prepared" : "executing",
        id: crypto.randomUUID(),
        startedAt: now,
        afterSeq,
        ...(wake ? { wake } : {}),
      };
      delete t.undelivered;
      return saveTask(thread, owner, t, now, "Check started");
    },
  ).immediate;
  function finish(
    thread: string,
    owner: string,
    t: StoredTask,
    now: number,
    text: string,
    complete: boolean,
    failure?: { retry: boolean },
  ) {
    const wake = t.run?.wake;
    t.run = null;
    if (t.status === "active") {
      const skipToNext = (period: number) => {
        if (t.nextAt <= now)
          t.nextAt += (Math.floor((now - t.nextAt) / period) + 1) * period;
      };
      if (failure) {
        const since = t.failing?.since ?? now;
        const count = (t.failing?.count ?? 0) + 1;
        if (wake && failure.retry) t.undelivered = wake;
        if (failure.retry && t.everyMinutes && now - since < giveUpAfter) {
          t.failing = { since, count };
          t.retryAt = now + retryDelay(count);
          skipToNext(t.everyMinutes * minute);
          text = retrying + text;
        } else t.status = "blocked";
      } else if (complete || !t.everyMinutes) t.status = "completed";
      else skipToNext(t.everyMinutes * minute);
      if (!failure) {
        delete t.failing;
        delete t.retryAt;
      }
    }
    return saveTask(thread, owner, t, now, text.slice(0, 2000), true);
  }
  const commitProgram = db.transaction(
    (
      thread: string,
      owner: string,
      runId: string,
      state: Record<string, unknown>,
      decision: Decision,
      now = Date.now(),
    ) => {
      const t = current(thread, owner);
      if (
        !t?.run ||
        t.run.id !== runId ||
        t.run.phase !== "executing" ||
        t.status !== "active"
      )
        return false;
      t.state = programState.parse(state);
      if (!decision.message) {
        finish(
          thread,
          owner,
          t,
          now,
          decision.complete ? "Program completed" : "No wake requested",
          decision.complete,
        );
        return false;
      }
      t.run.phase = "prepared";
      t.run.wake = decision;
      saveTask(thread, owner, t, now);
      return true;
    },
  ).immediate;
  const sending = db.transaction(
    (thread: string, owner: string, runId: string, now = Date.now()) => {
      const t = current(thread, owner);
      if (
        !t?.run ||
        t.run.id !== runId ||
        t.run.phase !== "prepared" ||
        t.status !== "active"
      )
        return null;
      t.run.phase = "sending";
      t.run.startedAt = now;
      return saveTask(thread, owner, t, now);
    },
  ).immediate;
  const settle = db.transaction(
    (
      thread: string,
      owner: string,
      runId: string,
      result: { failed: boolean; text: string; retry?: boolean },
      now = Date.now(),
    ) => {
      const t = current(thread, owner);
      if (!t?.run || t.run.id !== runId) return false;
      finish(
        thread,
        owner,
        t,
        now,
        result.text,
        !!t.run.wake?.complete,
        result.failed ? { retry: !!result.retry } : undefined,
      );
      return true;
    },
  ).immediate;
  const archive = db.transaction((thread: string, now = Date.now()) => {
    for (const value of forArchive.all(thread)) {
      const t = parse(value);
      if (t.status !== "active" && !t.run) continue;
      if (t.status === "active") t.status = "paused";
      const text = t.run
        ? "Archived during a check · verify the result before resuming"
        : "Paused on archive";
      t.run = null;
      saveTask(
        thread,
        z.object({ owner: z.string() }).parse(value).owner,
        t,
        now,
        text,
      );
    }
  }).immediate;
  return {
    list,
    get,
    change,
    current,
    claim,
    commitProgram,
    sending,
    settle,
    archive,
    running(thread: string) {
      return running.all(thread).map((x) => account.parse(x));
    },
    pending(now = Date.now()) {
      return pending.all(now).map((x) => account.parse(x));
    },
    remove(thread: string) {
      remove.run(thread);
    },
  };
}
