import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync, promises as fs } from "node:fs";
import { constants } from "node:os";
import * as path from "node:path";
import { EXEC_STDIO_CAP, JOB_LOG_CAP_BYTES } from "@bb-box/agents-protocol";
import type {
  JobFollowed,
  JobState,
  SandboxJobs,
} from "@bb-box/agents-sandbox";
import {
  RUN_FROM_FD3,
  startFailure,
  workingDirectoryProblem,
} from "@bb-box/agents-sandbox/node-shell";

export type NodeJobsOptions = {
  /** Where a job runs when it is not told where. */
  readonly home: string;
  /**
   * Where the folders of jobs are kept: in the daemon's own folder (`<its folder>/jobs`), never
   * a folder another program keeps its own in.
   */
  readonly root: string;
  /** The shell commands run in. Default `bash`. */
  readonly shell?: string;
  /** Where a path that does not start at the root starts. */
  readonly resolve: (target: string) => string;
  /** A job prints at most this much before it is stopped. */
  readonly logCapBytes?: number;
  /**
   * The file this daemon writes the folder of each job it starts to, one a line: `stopAll` stops
   * those and no others, even if another daemon was given the same `root`.
   */
  readonly record: string;
};

/** A folder left behind is removed this long after its job ended. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
/**
 * A folder whose whole story was told to whoever followed it is removed this long after, not at
 * once: the answer may have been lost with the connection, and the server then asks again by
 * the job's id. An hour is well past the time it waits for a connection to come back.
 */
const ANSWERED_KEEP_MS = 60 * 60_000;
/** The file that marks a folder as answered in full. */
const ANSWERED = "answered";
/** How long a job has to stop when asked before it is killed. */
const KILL_AFTER_MS = 5_000;
/** How often a running job's log is measured against the cap. */
const MEASURE_EVERY_MS = 2_000;
/** How many of a scope's folders a sweep looks at together. */
const SWEEP_AT_ONCE = 32;
/** After this many jobs started, the record keeps only the folders of those still running. */
const RECORD_COMPACT_EVERY = 500;

/**
 * Runs the command and writes how it ended, as `<exit code> <stopped at its limit>`. It writes
 * that itself so that it is on record even if the daemon is not there to see the command end.
 * The command is read from its folder ("$1/command") on fd 3 (`RUN_FROM_FD3`), never put among
 * any process's arguments: `pkill -f` in it would match, and kill, the shell running it.
 */
const WRAP = `s=$(date +%s); "$2" -c '${RUN_FROM_FD3}' 3<"$1/command"; c=$?; echo "$c 0 $(( ($(date +%s) - s) * 1000 ))" > "$1/exit.tmp" && mv "$1/exit.tmp" "$1/exit"`;

type Live = {
  child: ChildProcess;
  /** Why the daemon stopped it, if it did: its time limit, or printing too much. */
  ended?: "limit" | "output";
  /** What is waiting to stop it at its time limit. */
  timers: ReturnType<typeof setTimeout>[];
  /** Settles once how it ended is written down. */
  over: Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // It is there and is somebody else's, which a job of ours never is.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** How long a job has to stop when everything here is stopped at once, before it is killed. */
const STOP_ALL_KILL_AFTER_MS = 2_000;

/** Ask a job's whole process group to stop, and kill it a few seconds later if it has not. */
function stopGroup(
  pid: number,
  killAfterMs = KILL_AFTER_MS,
): ReturnType<typeof setTimeout> | undefined {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return undefined;
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }, killAfterMs);
  timer.unref();
  return timer;
}

/**
 * Jobs on a real machine, kept by the daemon through Node: the same folders and the same
 * meaning as `shellJobs`, without the Linux programs that one needs. A job is a process group
 * of its own, so it runs on when the daemon restarts; the daemon that comes back finds it by
 * its folder.
 */
export type NodeJobs = ((scope: string) => SandboxJobs) & {
  /**
   * Stop every job this daemon started that is running, of every scope, the ones it started
   * before it restarted included (its record): `why` ends each one's log, and its end is written
   * down. Answers once they are gone, within a few seconds.
   */
  stopAll(why: string): Promise<void>;
};

export function nodeJobs(options: NodeJobsOptions): NodeJobs {
  const cap = options.logCapBytes ?? JOB_LOG_CAP_BYTES;
  const live = new Map<string, Live>();
  /** Jobs that are being started: their folder is being made, and no process id is written yet. */
  const starting = new Map<string, Promise<unknown>>();

  const readExit = async (dir: string): Promise<JobState | undefined> => {
    const text = await fs
      .readFile(path.join(dir, "exit"), "utf8")
      .catch(() => undefined);
    if (text === undefined) return undefined;
    const [code, late, ran] = text.trim().split(" ");
    const exitCode = Number(code);
    const ranMs = Number(ran);
    return {
      state: "exited",
      exitCode: Number.isInteger(exitCode) ? exitCode : 1,
      timedOut: late === "1",
      ...(ran !== undefined && Number.isFinite(ranMs) && ranMs >= 0
        ? { ranMs }
        : {}),
    };
  };
  const writeExit = async (
    dir: string,
    exitCode: number,
    late: boolean,
    ranMs?: number,
  ) => {
    if ((await readExit(dir)) !== undefined) return;
    await fs.writeFile(
      path.join(dir, "exit.tmp"),
      `${exitCode} ${late ? 1 : 0}${ranMs === undefined ? "" : ` ${Math.round(ranMs)}`}\n`,
    );
    await fs.rename(path.join(dir, "exit.tmp"), path.join(dir, "exit"));
  };
  const number = async (file: string) =>
    Number(await fs.readFile(file, "utf8").catch(() => "")) || 0;
  const sizeOf = async (dir: string) =>
    (await fs.stat(path.join(dir, "output.log")).catch(() => undefined))?.size;

  /**
   * The record of the folders this daemon started jobs in (`options.record`). Every change to it
   * waits for the one before, so that a folder appended is never lost to a rewrite.
   */
  let recordQueue: Promise<unknown> = Promise.resolve();
  const onRecord = <T>(change: () => Promise<T>): Promise<T> => {
    const done = recordQueue.then(change);
    recordQueue = done.catch(() => {});
    return done;
  };
  const recorded = async () => [
    ...new Set(
      (await fs.readFile(options.record, "utf8").catch(() => ""))
        .split("\n")
        .filter((line) => line !== ""),
    ),
  ];
  /** The recorded folders whose job runs now, with its process id. */
  const runningOf = async (dirs: readonly string[]) =>
    (
      await Promise.all(
        dirs.map(async (dir) => {
          if ((await readExit(dir)) !== undefined) return undefined;
          const pid = await number(path.join(dir, "pid"));
          return pid > 0 && alive(pid) ? { dir, pid } : undefined;
        }),
      )
    ).filter((one) => one !== undefined);
  const keepOnRecord = (dirs: readonly string[]) =>
    fs.writeFile(options.record, dirs.map((dir) => `${dir}\n`).join(""), {
      mode: 0o600,
    });
  let startedSinceCompact = 0;
  const noteStarted = (dir: string) =>
    onRecord(async () => {
      await fs.mkdir(path.dirname(options.record), { recursive: true });
      await fs.appendFile(options.record, `${dir}\n`, { mode: 0o600 });
      if (++startedSinceCompact < RECORD_COMPACT_EVERY) return;
      startedSinceCompact = 0;
      const dirs = await recorded();
      const still = new Set((await runningOf(dirs)).map(({ dir: one }) => one));
      // One being started now has no process id yet: it stays.
      await keepOnRecord(
        dirs.filter((one) => still.has(one) || starting.has(one)),
      );
    });

  const state = async (dir: string): Promise<JobState> => {
    const exited = await readExit(dir);
    if (exited !== undefined) return exited;
    // One this daemon started is running until the daemon has written how it ended.
    if (live.has(dir)) return { state: "running" };
    const pid = await number(path.join(dir, "pid"));
    if (pid > 0 && alive(pid)) {
      // A daemon that restarted has no timer for it. Its limit is on record all the same.
      const deadline = await number(path.join(dir, "deadline"));
      if (deadline > 0 && Date.now() > deadline) {
        stopGroup(pid);
        await writeExit(dir, 124, true);
        return { state: "exited", exitCode: 124, timedOut: true };
      }
      return { state: "running" };
    }
    return (await readExit(dir)) ?? { state: "lost" };
  };

  const start = async (
    dir: string,
    job: {
      command: string;
      cwd?: string;
      env?: Readonly<Record<string, string>>;
      lifeMs: number;
    },
  ) => {
    await fs.mkdir(dir, { recursive: true });
    await noteStarted(dir);
    await fs.writeFile(path.join(dir, "command"), `${job.command}\n`);
    const cwd = job.cwd === undefined ? options.home : options.resolve(job.cwd);
    // Node says a missing directory is a missing shell ("spawn sh ENOENT"): it is said here.
    const problem = await workingDirectoryProblem(cwd);
    if (problem !== undefined) {
      await fs.writeFile(path.join(dir, "output.log"), `${problem}\n`);
      await writeExit(dir, 127, false, 0);
      return;
    }
    const log = openSync(path.join(dir, "output.log"), "a");
    let child: ChildProcess;
    try {
      // Its own process group, so that stopping it stops what it started, and so that it is
      // not stopped with the daemon.
      child = spawn("sh", ["-c", WRAP, "job", dir, options.shell ?? "bash"], {
        cwd,
        env: { ...process.env, ...job.env },
        detached: true,
        stdio: ["ignore", log, log],
      });
    } finally {
      closeSync(log);
    }
    const startedAt = Date.now();
    let recordedEnd = () => {};
    const entry: Live = {
      child,
      timers: [],
      over: new Promise((resolve) => (recordedEnd = resolve)),
    };
    live.set(dir, entry);
    // The kill that follows is left to happen after the command's shell has gone: something
    // it started may not have stopped when asked.
    const stop = (why: Live["ended"]) => {
      entry.ended ??= why;
      if (child.pid !== undefined) stopGroup(child.pid);
    };
    const over = async (exitCode: number) => {
      for (const timer of entry.timers) clearTimeout(timer);
      clearInterval(measure);
      // The command writes how it ended. A stopped one did not live to.
      await writeExit(
        dir,
        entry.ended === "limit" ? 124 : exitCode,
        entry.ended === "limit",
        Date.now() - startedAt,
      ).catch(() => {});
      live.delete(dir);
      recordedEnd();
    };
    const limit = setTimeout(() => stop("limit"), job.lifeMs);
    limit.unref();
    entry.timers.push(limit);
    const measure = setInterval(() => {
      void sizeOf(dir).then((size) => {
        if (size !== undefined && size > cap) stop("output");
      });
    }, MEASURE_EVERY_MS);
    measure.unref();
    child.on("error", (error) => {
      void startFailure(error, cwd)
        .then((why) => fs.appendFile(path.join(dir, "output.log"), `${why}\n`))
        .catch(() => {})
        .then(() => over(127));
    });
    child.on("exit", (code, signal) => {
      // A shell that never started is answered for by its error.
      if (child.pid === undefined) return;
      void over(
        code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0)),
      );
    });
    // The daemon does not wait for it to end before it can exit itself.
    child.unref();
    if (child.pid !== undefined) {
      await fs.writeFile(path.join(dir, "pid"), String(child.pid));
      await fs.writeFile(
        path.join(dir, "deadline"),
        String(Date.now() + job.lifeMs),
      );
    }
  };

  const follow = async (
    dir: string,
    from: number,
    waitMs: number,
    removeUnder: { bytes: number; lines: number } | undefined,
  ): Promise<JobFollowed> => {
    const until = Date.now() + Math.max(0, waitMs);
    let stands = await state(dir);
    for (
      let nap = 10;
      stands.state === "running" && Date.now() < until;
      nap = Math.min(nap * 2, 200)
    ) {
      await sleep(Math.min(nap, Math.max(0, until - Date.now())));
      stands = await state(dir);
    }
    const size = await sizeOf(dir);
    if (size === undefined)
      return { state: "lost", output: "", next: from, kept: true };
    // What is sent has to fit in one frame, so past that only the end of it is.
    let begin = Math.min(from, size);
    let note = "";
    if (size - begin > EXEC_STDIO_CAP) {
      note = `\n[${size - begin - EXEC_STDIO_CAP} bytes of output are not shown here]\n`;
      begin = size - EXEC_STDIO_CAP;
    }
    const bytes = Buffer.alloc(size - begin);
    if (bytes.length > 0) {
      const file = await fs.open(path.join(dir, "output.log"), "r");
      try {
        await file.read(bytes, 0, bytes.length, begin);
      } finally {
        await file.close();
      }
    }
    let kept = true;
    if (
      stands.state === "exited" &&
      removeUnder !== undefined &&
      size <= removeUnder.bytes
    ) {
      const whole =
        begin === 0 ? bytes : await fs.readFile(path.join(dir, "output.log"));
      let lines = 0;
      for (const byte of whole) if (byte === 10) lines++;
      if (lines <= removeUnder.lines) {
        // Not removed yet: see ANSWERED_KEEP_MS. The next look at this scope's jobs after that does.
        await fs.writeFile(path.join(dir, ANSWERED), "");
        kept = false;
      }
    }
    return {
      ...stands,
      output: note + bytes.toString("utf8"),
      next: size,
      kept,
    };
  };

  const root = options.root;
  // Only what this daemon started, by its record: never every folder under its jobs folder,
  // which can hold tens of thousands.
  const stopAll = async (why: string) => {
    // Outside the record's queue: a job being started waits there to be recorded.
    await Promise.all(starting.values());
    return onRecord(async () => {
      const running = await runningOf(await recorded());
      await Promise.all(
        running.map(async ({ dir, pid }) => {
          await fs
            .appendFile(path.join(dir, "output.log"), `\n[${why}]\n`)
            .catch(() => {});
          stopGroup(pid, STOP_ALL_KILL_AFTER_MS);
        }),
      );
      const until = Date.now() + STOP_ALL_KILL_AFTER_MS + 1_000;
      while (running.some(({ pid }) => alive(pid)) && Date.now() < until)
        await sleep(50);
      await Promise.all(
        running.map(({ dir }) => writeExit(dir, 143, false).catch(() => {})),
      );
      await keepOnRecord(
        running.filter(({ pid }) => alive(pid)).map(({ dir }) => dir),
      );
    });
  };

  const forScope = (scope: string): SandboxJobs => {
    const base = path.join(root, scope.replace(/[^A-Za-z0-9_-]/g, "_"));
    const dirOf = (id: string) => {
      if (!/^[A-Za-z0-9_-]+$/.test(id))
        throw new Error(`"${id}" cannot name a job`);
      return path.join(base, id);
    };
    // Every look at a scope's jobs sweeps it, and a busy scope keeps hundreds of folders: they
    // are looked at together, not one after another, and its two marks at once.
    const sweepOne = async (dir: string) => {
      if (live.has(dir)) return;
      const [stats, answered] = await Promise.all([
        fs.stat(dir).catch(() => undefined),
        fs.stat(path.join(dir, ANSWERED)).catch(() => undefined),
      ]);
      if (!stats?.isDirectory()) return;
      const age = Date.now() - (answered ?? stats).mtimeMs;
      if (age > (answered === undefined ? KEEP_MS : ANSWERED_KEEP_MS)) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    };
    const sweep = async () => {
      const dirs = (await fs.readdir(base).catch(() => [])).map((name) =>
        path.join(base, name),
      );
      for (let at = 0; at < dirs.length; at += SWEEP_AT_ONCE) {
        await Promise.all(dirs.slice(at, at + SWEEP_AT_ONCE).map(sweepOne));
      }
    };
    return {
      start: async (job, options) => {
        const dir = dirOf(job.id);
        const begun = start(dir, job);
        starting.set(
          dir,
          begun.catch(() => {}),
        );
        try {
          await begun;
        } finally {
          starting.delete(dir);
        }
        return follow(dir, 0, options.waitMs, options.removeUnder);
      },
      follow: async (id, options) => {
        const dir = dirOf(id);
        // A job still being started has no log yet, and would be taken for one that is lost:
        // the server asks again about a start this way when the connection dropped during it.
        await starting.get(dir);
        return follow(dir, options.from, options.waitMs, options.removeUnder);
      },
      stop: async (id) => {
        const dir = dirOf(id);
        // A job that is still being started has no process id on record yet. Its stop waits
        // for one: taken for a job there is nothing of, it would leave the command to start
        // a moment later and run on, with whoever stopped it thinking it ended.
        await starting.get(dir);
        if ((await readExit(dir)) !== undefined) return;
        const pid = await number(path.join(dir, "pid"));
        if (pid <= 0) return;
        stopGroup(pid);
        // It answers once the end is written down, as it is killed at the latest: until then
        // the job is running, and a remove straight after the stop would be refused.
        const entry = live.get(dir);
        if (entry !== undefined) {
          let late: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            entry.over,
            new Promise(
              (resolve) => (late = setTimeout(resolve, KILL_AFTER_MS + 1_000)),
            ),
          ]);
          clearTimeout(late);
          return;
        }
        // A job from before the daemon restarted: nobody is listening for its end.
        for (
          let waited = 0;
          alive(pid) && waited < KILL_AFTER_MS + 1_000;
          waited += 100
        ) {
          await sleep(100);
        }
        await writeExit(dir, 143, false);
      },
      check: async (ids) => {
        const found: Record<string, JobState & { size: number }> = {};
        const dirs = ids.map((id) => [id, dirOf(id)] as const);
        await Promise.all(
          dirs.map(async ([id, dir]) => {
            // The size after the state: a job seen to have ended has all its output counted.
            const stands = await state(dir);
            found[id] = { ...stands, size: (await sizeOf(dir)) ?? 0 };
          }),
        );
        await sweep();
        // In the order asked, as when they were looked at one by one.
        return Object.fromEntries(ids.map((id) => [id, found[id]!]));
      },
      remove: async (ids) => {
        // A job that runs is stopped first: its folder is how it is known, and stopped.
        for (const id of ids) {
          const dir = dirOf(id);
          await starting.get(dir);
          if ((await state(dir)).state === "running") {
            throw Object.assign(
              new Error(`The job ${id} is still running: stop it first.`),
              {
                code: "EBUSY",
              },
            );
          }
        }
        for (const id of ids)
          await fs.rm(dirOf(id), { recursive: true, force: true });
      },
      log: (id) => path.join(dirOf(id), "output.log"),
    };
  };
  return Object.assign(forScope, { stopAll });
}
