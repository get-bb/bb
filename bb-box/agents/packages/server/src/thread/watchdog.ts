import type { ActorHost } from "@bb-box/agents-runtime";
import type { HarnessInspection } from "@earendil-works/pi-durable";

/**
 * A run that has stopped making progress, told from one that is only slow.
 *
 * Everything a healthy run waits for is waited for by code that is running in this actor: a
 * model's answer (and the pause before another try at it), a tool's call (a command on a machine,
 * a question to a person, an approval) each hold a task that pi-durable has running here, however
 * long they take. So a thread with live work and no task running, and the same live work as the
 * last time it was looked at, has nothing that could ever move it on: its tasks wait for one that
 * nothing here can run, or were never taken up. Only that is called stalled. A call that is
 * running and never ends looks the same as a slow one and is left alone: that is what Stop is for.
 * What runs between one tool round and the next request has limits of its own instead, since it
 * is never a tool's own long work: a request to the model that nothing comes of (`models.ts`), and
 * a plugin's prompt section or hook of the run (`deadlines.ts`).
 */
export type Flight = {
  /** Whether there is unfinished work at all. */
  live: boolean;
  /** Whether any of it is running in this actor now. */
  running: boolean;
  /** The unfinished work, such that any progress changes it. */
  mark: string;
  /** The same, for a line of the log. */
  tasks: string[];
  /** The inputs that are queued or in a run, by id. */
  submissions: number[];
};

export function flightOf(inspection: HarnessInspection): Flight {
  const tasks = inspection.tasks.map((task) => {
    const { record, state } = task;
    const on = state.kind === "waiting" ? `>${state.on.join(",")}` : "";
    const why = state.kind === "blocked" ? `(${state.reason})` : "";
    return {
      running: state.kind === "running",
      mark: `${record.id}:${record.state.status}:${record.abortRequested ? 1 : 0}`,
      text: `${record.id} ${record.kind} ${state.kind}${why}${on}`,
    };
  });
  const submissions = inspection.submissions.map((submission) =>
    String(submission.id),
  );
  return {
    live: tasks.length > 0 || submissions.length > 0,
    running: tasks.some((task) => task.running),
    // What a person sends joins a run that is going and starts no task: a message written to a
    // stalled thread must not make it look as if it had moved.
    mark:
      tasks.length > 0
        ? tasks.map((task) => task.mark).join(" ")
        : `s:${submissions.join(",")}`,
    tasks: tasks.map((task) => task.text),
    submissions: inspection.submissions.map((submission) =>
      Number(submission.id),
    ),
  };
}

export type Stall = {
  mark: string;
  /** When the thread was first seen with this work and nothing running. */
  since: number;
  /** When the actor was replaced to take the work up again, if it has been. */
  resumedAt: number | null;
};

export type Verdict =
  /** Nothing is wrong, or nothing is known to be: what was noted is forgotten. */
  | { kind: "clear" }
  /** Nothing is running: noted, with the time, and looked at again. */
  | { kind: "note"; stall: Stall }
  | { kind: "wait" }
  /** Stalled for the whole time: the actor is replaced once, as a restart would. */
  | { kind: "resume"; stall: Stall }
  /** Still stalled a whole time after that: the run is ended, in words. */
  | { kind: "end"; stall: Stall };

export function verdict(
  flight: Flight,
  stored: Stall | undefined,
  now: number,
  stalledMs: number,
): Verdict {
  if (!flight.live || flight.running) return { kind: "clear" };
  if (stored === undefined || stored.mark !== flight.mark) {
    return {
      kind: "note",
      stall: { mark: flight.mark, since: now, resumedAt: null },
    };
  }
  if (stored.resumedAt === null) {
    return now - stored.since >= stalledMs
      ? { kind: "resume", stall: { ...stored, resumedAt: now } }
      : { kind: "wait" };
  }
  return now - stored.resumedAt >= stalledMs
    ? { kind: "end", stall: stored }
    : { kind: "wait" };
}

/** What was noted of a thread with nothing running, kept in its own store so a new actor has it. */
export class StallRecord {
  readonly #sql: ActorHost["sql"];
  #ready: Promise<void> | undefined;

  constructor(sql: ActorHost["sql"]) {
    this.#sql = sql;
  }

  #open(): Promise<void> {
    this.#ready ??= this.#sql
      .run(
        `CREATE TABLE IF NOT EXISTS agents_stall (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          mark TEXT NOT NULL,
          since INTEGER NOT NULL,
          resumed_at INTEGER
        ) STRICT`,
      )
      .then(() => undefined);
    this.#ready.catch(() => {
      this.#ready = undefined;
    });
    return this.#ready;
  }

  async get(): Promise<Stall | undefined> {
    await this.#open();
    const row = await this.#sql.get<{
      mark: string;
      since: number;
      resumed_at: number | null;
    }>("SELECT mark, since, resumed_at FROM agents_stall WHERE id = 1");
    return row === undefined
      ? undefined
      : { mark: row.mark, since: row.since, resumedAt: row.resumed_at };
  }

  async set(stall: Stall): Promise<void> {
    await this.#open();
    await this.#sql.run(
      `INSERT INTO agents_stall (id, mark, since, resumed_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET mark = excluded.mark, since = excluded.since,
         resumed_at = excluded.resumed_at`,
      stall.mark,
      stall.since,
      stall.resumedAt,
    );
  }

  async clear(): Promise<void> {
    await this.#open();
    await this.#sql.run("DELETE FROM agents_stall WHERE id = 1");
  }

  /** Write down a stall that was ended, with what was stuck: the newest few are kept. */
  async ended(
    at: number,
    flight: Pick<Flight, "tasks" | "submissions">,
  ): Promise<void> {
    await this.#openEnded();
    await this.#sql.run(
      "INSERT INTO agents_stalls_ended (at, tasks, submissions) VALUES (?, ?, ?)",
      at,
      JSON.stringify(flight.tasks),
      JSON.stringify(flight.submissions),
    );
    await this.#sql.run(
      "DELETE FROM agents_stalls_ended WHERE at NOT IN (SELECT at FROM agents_stalls_ended ORDER BY at DESC LIMIT 10)",
    );
  }

  /** The stalls that were ended, newest first. */
  async history(): Promise<
    { at: number; tasks: string[]; submissions: number[] }[]
  > {
    await this.#openEnded();
    const rows = await this.#sql.all<{
      at: number;
      tasks: string;
      submissions: string;
    }>(
      "SELECT at, tasks, submissions FROM agents_stalls_ended ORDER BY at DESC LIMIT 10",
    );
    return rows.map((row) => ({
      at: row.at,
      tasks: JSON.parse(row.tasks) as string[],
      submissions: JSON.parse(row.submissions) as number[],
    }));
  }

  #endedReady: Promise<void> | undefined;
  #openEnded(): Promise<void> {
    this.#endedReady ??= this.#sql
      .run(
        `CREATE TABLE IF NOT EXISTS agents_stalls_ended (
          at INTEGER NOT NULL,
          tasks TEXT NOT NULL,
          submissions TEXT NOT NULL
        ) STRICT`,
      )
      .then(() => undefined);
    this.#endedReady.catch(() => {
      this.#endedReady = undefined;
    });
    return this.#endedReady;
  }
}
