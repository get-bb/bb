/**
 * Builds (docs/installing-apps.md, step 3, "Builds"; docs/protocol/1-manifest.md, `build`): the
 * command lines of a manifest's `build`, run in turn in a version's own folder before it is
 * checked and started.
 *
 * Each command runs under supervise.ts, as a backend does, as the leader of a process group of
 * its own: stopping a build (its time is up, whoever sent it went away, the platform stops) ends
 * the command and everything it started, and the platform dying in any way ends them too (the
 * supervisor's stdin closes). A build runs as the platform's user, which is not a sandbox: its
 * environment is made for it (environment.ts, `buildEnvironment`), with none of the platform's
 * secrets and no token, and a home and npm's cache of its own under the data folder.
 *
 * What it prints is passed on line by line as it comes (to a push, as `remote:` lines), and kept,
 * up to `keptBuildBytes`, with the version.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { supervisor } from "./backends.ts";
import { buildEnvironment } from "./environment.ts";
import { privateDir } from "./files.ts";

/** How much of what a build printed is kept with its version: the last 64 KB of it. */
export const keptBuildBytes = 64 * 1024;
/** How many of its last lines a refusal carries. */
export const refusalLines = 40;
/** The longest line kept; the rest of a longer one is cut. */
const longestLine = 2000;
/** A command's time between SIGTERM and SIGKILL when its build is stopped. */
const stopMs = 2000;

/** What a build came to. */
export interface Built {
  /** Why it did not build, in a sentence; undefined when it did. */
  readonly failed: string | undefined;
  /** What it printed, as kept with the version: its last `keptBuildBytes`. */
  readonly output: string;
  /** Its last `refusalLines` lines, for a refusal. */
  readonly tail: string;
}

/** A build under way. */
export interface BuildRun {
  readonly done: Promise<Built>;
  /** Stops it, saying why (a sentence), and answers once every process of it has ended. */
  readonly stop: (why: string) => Promise<void>;
}

/** Where builds keep their home and npm's cache: `<data>/builds/`. */
export const buildsDir = (dataDir: string) => join(dataDir, "builds");

/**
 * The sentence for a build that needs npm when the Node the platform runs on has none beside it;
 * undefined when it has, or when no command calls `npm` or `npx`.
 */
export const npmMissing = (
  commands: ReadonlyArray<string>,
  node = process.execPath,
) => {
  if (existsSync(join(dirname(node), "npm"))) return undefined;
  const needs = commands.find((command) =>
    /(^|[\s;&|()])(npm|npx)(\s|$)/.test(command),
  );
  return needs === undefined
    ? undefined
    : `the Node bb box runs on (${node}) has no npm beside it, so "${needs}" cannot run. Install Node with its npm on the server, or build the app before sending it.`;
};

/** "10 minutes", "90 seconds". */
export const duration = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds % 60 === 0 && seconds >= 60) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
};

/** A terminal's colour and cursor codes (ESC, `[`, then the code). */
const escapes = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

/** A line as a person reads it: no colours, and only what a progress bar's last redraw left. */
const plain = (line: string) =>
  (line.split("\r").at(-1) ?? "").replace(escapes, "").trimEnd();

/** The last lines of what was printed, up to `keptBuildBytes`. */
class Kept {
  private lines: string[] = [];
  private bytes = 0;
  private dropped = 0;
  add(line: string) {
    const kept =
      line.length > longestLine ? `${line.slice(0, longestLine)} ...` : line;
    this.lines.push(kept);
    this.bytes += Buffer.byteLength(kept) + 1;
    while (this.bytes > keptBuildBytes && this.lines.length > 1) {
      this.bytes -= Buffer.byteLength(this.lines.shift()!) + 1;
      this.dropped++;
    }
  }
  text() {
    return (
      (this.dropped === 0
        ? ""
        : `(${this.dropped} earlier line${this.dropped === 1 ? " is" : "s are"} not kept.)\n`) +
      this.lines.join("\n")
    );
  }
  tail() {
    return this.lines.slice(-refusalLines).join("\n");
  }
}

/** Every supervisor of a build running now: killed with their groups if the platform exits. */
const running = new Set<ChildProcess>();
let exitHooked = false;

/**
 * The supervisor's whole group, the supervisor too, at once: its id stays the group's while
 * anything is in it.
 */
const killGroup = (child: ChildProcess) => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Nothing is left in it.
  }
};

/**
 * Starts the build of the version in `dir`: `commands` in turn, each in `dir`, until one fails,
 * the build's time (`ms`, every command together) is up, or it is stopped. Each line printed is
 * given to `heard` as it comes, after a line `$ <command>` for each command.
 */
export const startBuild = (options: {
  readonly dir: string;
  readonly commands: ReadonlyArray<string>;
  readonly dataDir: string;
  readonly ms: number;
  readonly heard: (line: string) => void;
}): BuildRun => {
  if (!exitHooked) {
    exitHooked = true;
    process.on("exit", () => running.forEach(killGroup));
  }
  const kept = new Kept();
  const say = (line: string) => {
    kept.add(line);
    options.heard(line);
  };
  let current: ChildProcess | undefined;
  /** Why it was stopped: a sentence, or "time" when its time was up. */
  let stopped: string | undefined;

  const ended = (child: ChildProcess) =>
    child.exitCode !== null || child.signalCode !== null;

  /** Stops one command: SIGTERM to its group, SIGKILL after `stopMs`, and the group itself after. */
  const stopChild = (child: ChildProcess) =>
    new Promise<void>((resolve) => {
      if (ended(child)) return resolve();
      const force = setTimeout(() => killGroup(child), stopMs + 2000);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      child.kill("SIGTERM");
    });

  /** Runs one command, and answers its exit code (or -1 if it could not be started). */
  const runOne = (command: string, env: Record<string, string>) =>
    new Promise<number>((resolve) => {
      const child = spawn(
        process.execPath,
        [supervisor, "--stop-ms", String(stopMs), "--", command],
        {
          cwd: options.dir,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          // A process group of its own, led by the supervisor: its id is known now.
          detached: true,
        },
      );
      current = child;
      running.add(child);
      child.stdin.on("error", () => undefined);
      // Blank lines say nothing in a log: they are left out.
      const heard = (line: string) => {
        const text = plain(line);
        if (text.trim() !== "") say(text);
      };
      createInterface({ input: child.stdout }).on("line", heard);
      createInterface({ input: child.stderr }).on("line", heard);
      let code = -1;
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        running.delete(child);
        if (current === child) current = undefined;
        resolve(code);
      };
      child.on("error", (error) => {
        say(`It could not be started: ${error.message}`);
        if (child.pid === undefined) settle();
      });
      child.on("exit", (exitCode, signal) => {
        // Nothing it started outlives it, however it ended.
        killGroup(child);
        code = exitCode ?? (signal === null ? -1 : 128);
        // Its last lines are read before it is said how it ended: the streams end after the exit
        // (or not at all, should something outside its group hold them).
        setTimeout(settle, 1000);
      });
      child.on("close", settle);
    });

  const run = async (): Promise<Built> => {
    const result = (failed: string | undefined): Built => ({
      failed,
      output: kept.text(),
      tail: kept.tail(),
    });
    const missing = npmMissing(options.commands);
    if (missing !== undefined) return result(missing);
    const home = join(buildsDir(options.dataDir), "home");
    const cache = join(buildsDir(options.dataDir), "cache");
    privateDir(home);
    privateDir(cache);
    const env = buildEnvironment(process.env, home, cache);
    const timer = setTimeout(() => void stop("time"), options.ms);
    try {
      for (const command of options.commands) {
        if (stopped !== undefined) break;
        say(`$ ${command}`);
        const code = await runOne(command, env);
        if (stopped === "time") {
          return result(
            `"${command}" was still running when the build's ${duration(options.ms)} were up: it was stopped, with everything it started.`,
          );
        }
        if (stopped !== undefined) return result(stopped);
        if (code !== 0) {
          return result(
            code === -1
              ? `"${command}" could not be started.`
              : `"${command}" exited with code ${code}.`,
          );
        }
      }
      return result(stopped);
    } finally {
      clearTimeout(timer);
    }
  };

  const done = run();
  const stop = async (why: string) => {
    stopped ??= why;
    if (current !== undefined) await stopChild(current);
    await done;
  };
  return { done, stop };
};
