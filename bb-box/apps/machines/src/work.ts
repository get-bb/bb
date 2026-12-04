/**
 * The work started on computers through Machines, by whom, and how it is stopped when that
 * person, or everyone, may no longer use the computer.
 *
 * - **Runs** (`exec.*`), kept in memory: whose they are, so another member's run of the same id
 *   is not theirs, and so a stop settles them with words.
 * - **Terminals**, kept by the daemon under a scope of the member's: which scopes were used, by
 *   whom, since Machines started (one from before that was ended by its daemon, which ends the
 *   commands and terminals of a start of Machines it was not told of).
 * - **Jobs**, written down in the store with the member they were started for.
 *
 * A stop is written down (the `stop` table) before it is done: at once where the daemon is
 * connected, otherwise when it next connects, before anything else is asked of the computer
 * (`Links`). Everyone's work on a computer is stopped with one frame (`stop_all`); one member's
 * job by job, terminal scope by terminal scope, run by run.
 */
import { AppError } from "@bb-box/app-kit";
import { Context, Effect, Layer } from "effect";
import { Links } from "./links.ts";
import { Store } from "./store.ts";
import { seers, tell } from "./told.ts";

/** A run's outcome, or the error it ended with. */
export type Ran = {
  exitCode: number;
  timedOut: boolean;
  output: string;
  omitted: number;
};
export type Run = {
  readonly machine: string;
  /** The member it was started for. */
  readonly member: string;
  /** Its id on the daemon, to cancel it by. */
  readonly requestId: string;
  readonly done: Promise<Ran>;
  settled?: { ran: Ran } | { error: AppError };
  /** The daemon answered it: there is nothing left to cancel. */
  answered?: boolean;
};

/** A job's life is at most a week: a job older than that runs no more. */
const JOB_LIFE_MS = 7 * 24 * 60 * 60_000;
/** Why a computer could no longer be used is said for this long. */
const GONE_MS = 24 * 60 * 60_000;

export interface WorkShape {
  /** Runs, by `app NUL member NUL machine NUL run`. */
  readonly runs: Map<string, Run>;
  /** A terminal scope was used on a machine for a member. */
  readonly usedTerminals: (
    machine: string,
    scope: string,
    member: string,
  ) => void;
  /**
   * Stop one member's work on a computer (`member`), or everyone's, `why` said in a sentence
   * (to a run, and at the end of a job's log where everyone's is stopped). Resolves once it is
   * written down, and done where the daemon is connected.
   */
  readonly stop: (
    machine: string,
    member: string | undefined,
    why: string,
  ) => Promise<void>;
  /**
   * The computer is removed: its runs end with words, it is forgotten, and its daemon is told
   * (it stops everything, forgets its token and exits).
   */
  readonly forget: (machine: string) => void;
  /** It is no longer shared with `member`: said so to them for a day. */
  readonly lost: (machine: string, member: string, name: string) => void;
  /** Why the caller cannot use this computer, if it was taken from them lately. */
  readonly whyGone: (
    machine: string,
    member: string | undefined,
  ) => string | undefined;
  /** The members with work on a computer (runs, terminals, jobs) this start of Machines knows of. */
  readonly working: (machine: string) => Set<string>;
}

export class Work extends Context.Service<Work, WorkShape>()("machines/Work") {
  static readonly layer = Layer.effect(
    Work,
    Effect.gen(function* () {
      const store = yield* Store;
      const links = yield* Links;
      const runs = new Map<string, Run>();
      /** Terminal scopes used, by `machine NUL scope`, with the member they are for. */
      const terminals = new Map<
        string,
        { machine: string; scope: string; member: string }
      >();

      /** End runs with `error`, and cancel them on their daemon where it may still run them. */
      const endRuns = (
        machine: string,
        member: string | undefined,
        error: AppError | undefined,
        cancel: (requestId: string) => void,
      ) => {
        for (const run of runs.values()) {
          if (
            run.machine !== machine ||
            (member !== undefined && run.member !== member)
          )
            continue;
          if (error !== undefined) run.settled ??= { error };
          if (run.answered !== true) cancel(run.requestId);
        }
      };

      links.setStopper(async (machine, member, why, ask) => {
        if (member === undefined) {
          await ask({ t: "stop_all", why: `Stopped: ${why}` });
          for (const key of terminals.keys()) {
            if (key.startsWith(`${machine}\0`)) terminals.delete(key);
          }
          return;
        }
        const failures: unknown[] = [];
        const tried = <T>(work: Promise<T>) =>
          work.catch((error: unknown) => failures.push(error));
        // Runs: cancelled where the daemon has not answered them.
        endRuns(machine, member, undefined, (requestId) =>
          links.core(machine).cancel(requestId),
        );
        // Terminals: every scope of theirs released.
        await Promise.all(
          [...terminals.entries()]
            .filter(
              ([, one]) => one.machine === machine && one.member === member,
            )
            .map(([key, one]) =>
              tried(
                ask({ t: "term", op: "release", scope: one.scope }).then(() =>
                  terminals.delete(key),
                ),
              ),
            ),
        );
        // Jobs: looked at a scope and a hundred at a time, and the running ones stopped.
        const jobs = store.all<{ scope: string; id: string }>(
          "select scope, id from job where machine = ? and member = ? and at > ?",
          machine,
          member,
          Date.now() - JOB_LIFE_MS,
        );
        const byScope = new Map<string, string[]>();
        for (const job of jobs)
          byScope.set(job.scope, [...(byScope.get(job.scope) ?? []), job.id]);
        for (const [scope, ids] of byScope) {
          for (let at = 0; at < ids.length; at += 100) {
            const some = ids.slice(at, at + 100);
            const found = (await tried(
              ask({ t: "job", op: "check", scope, jobs: some }),
            )) as Record<string, { state?: string }> | number;
            if (typeof found !== "object") continue;
            await Promise.all(
              some
                .filter((id) => found[id]?.state === "running")
                .map((id) =>
                  tried(ask({ t: "job", op: "stop", scope, job: id })),
                ),
            );
          }
        }
        if (failures.length > 0) {
          throw new Error(
            `${failures.length} of the stops failed: ${String(failures[0])}`,
          );
        }
      });

      const stop: WorkShape["stop"] = async (machine, member, why) => {
        store.run(
          "insert into stop (machine, member, why, at) values (?, ?, ?, ?)",
          machine,
          member ?? "",
          why,
          Date.now(),
        );
        // A run is answered at once, whether or not its daemon is there to cancel it.
        endRuns(
          machine,
          member,
          new AppError(member === undefined ? "ReadOnly" : "NotFound", why),
          () => {},
        );
        await links.doStops(machine);
      };

      const remember = (machine: string, member: string, name: string) => {
        store.run("delete from gone where at < ?", Date.now() - GONE_MS);
        store.run(
          "insert or replace into gone (machine, member, name, at) values (?, ?, ?, ?)",
          machine,
          member,
          name,
          Date.now(),
        );
      };

      return Work.of({
        runs,
        usedTerminals: (machine, scope, member) =>
          void terminals.set(`${machine}\0${scope}`, {
            machine,
            scope,
            member,
          }),
        stop,
        forget: (machine) => {
          const row = store.machine(machine);
          const before = seers(store, row);
          endRuns(
            machine,
            undefined,
            new AppError("NotFound", "This computer was removed."),
            () => {},
          );
          store.transaction(() => {
            store.run("delete from machine where id = ?", machine);
            store.run("delete from request where machine = ?", machine);
            store.run("delete from job where machine = ?", machine);
            store.run("delete from share where machine = ?", machine);
            store.run("delete from watch where machine = ?", machine);
            store.run("delete from pairing where machine = ?", machine);
            store.run("delete from stop where machine = ?", machine);
            if (row !== undefined) remember(machine, "", row.name);
          });
          for (const key of terminals.keys()) {
            if (key.startsWith(`${machine}\0`)) terminals.delete(key);
          }
          // Its daemon stops everything it runs, forgets its token and exits.
          links.revoke(machine);
          tell(store, machine, before);
        },
        lost: (machine, member, name) => remember(machine, member, name),
        whyGone: (machine, member) => {
          const removed = store.get<{ at: number }>(
            "select at from gone where machine = ? and member = ''",
            machine,
          );
          if (removed !== undefined && removed.at > Date.now() - GONE_MS) {
            return "This computer was removed.";
          }
          if (member === undefined) return undefined;
          const taken = store.get<{ name: string; at: number }>(
            "select name, at from gone where machine = ? and member = ?",
            machine,
            member,
          );
          return taken !== undefined && taken.at > Date.now() - GONE_MS
            ? `${taken.name} is no longer shared with you.`
            : undefined;
        },
        working: (machine) => {
          const found = new Set<string>();
          for (const run of runs.values())
            if (run.machine === machine) found.add(run.member);
          for (const one of terminals.values())
            if (one.machine === machine) found.add(one.member);
          for (const { member } of store.all<{ member: string }>(
            "select distinct member from job where machine = ? and member is not null and at > ?",
            machine,
            Date.now() - JOB_LIFE_MS,
          )) {
            found.add(member);
          }
          return found;
        },
      });
    }),
  );
}
