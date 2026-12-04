/**
 * Runs one app's backend command and makes sure it never outlives the platform:
 * `node supervise.ts --stop-ms <ms> -- <command>`.
 *
 * The platform starts this process as the leader of a process group of its own, so the group's
 * id is this process's id, known to the platform before any backend runs; the command runs in
 * that group. The command and whatever it started are ended (SIGTERM, then SIGKILL after
 * `--stop-ms`, three seconds unless the app asked for longer) when this process is told to stop
 * (SIGTERM, SIGINT or SIGHUP), and also when its stdin closes, which is what happens when the
 * platform dies in any way, `kill -9` included, since the platform holds the other end. A second
 * signal changes nothing; only the line `now` on stdin, from the platform, ends them at once.
 * This process exits with the command's exit code, once nothing else is left in the group.
 *
 * Should this process itself stop answering, or die, the platform kills the whole group.
 */
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const dashes = process.argv.indexOf("--");
const command = process.argv.slice(dashes + 1).join(" ");
const stopAt = process.argv.indexOf("--stop-ms");
const stopMs =
  stopAt >= 0 && stopAt < dashes
    ? Number(process.argv[stopAt + 1]) || 3000
    : 3000;
const child = spawn(command, {
  shell: true,
  stdio: ["ignore", "inherit", "inherit"],
});
const group = process.pid;

/** Every process in this group but this one, and none that has already ended. */
const others = (): number[] => {
  try {
    const found: number[] = [];
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name) || Number(name) === group) continue;
      try {
        // pid (comm) state ppid pgrp ...: comm may hold spaces and parentheses.
        const fields = readFileSync(`/proc/${name}/stat`, "utf8")
          .split(") ")
          .at(-1)!
          .split(" ");
        if (
          Number(fields[2]) === group &&
          fields[0] !== "Z" &&
          fields[0] !== "X"
        ) {
          found.push(Number(name));
        }
      } catch {
        // Ended while it was read.
      }
    }
    return found;
  } catch {
    // No /proc (macOS): ps, which lists zombies as Z too.
    return execFileSync("ps", ["-A", "-o", "pid=,pgid=,stat="], {
      encoding: "utf8",
    })
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(
        ([pid, pgid, stat]) =>
          Number(pgid) === group &&
          Number(pid) !== group &&
          !stat?.startsWith("Z"),
      )
      .map(([pid]) => Number(pid));
  }
};

const signalOthers = (signal: NodeJS.Signals) => {
  for (const pid of others()) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
};

let stopping = false;
/** Past the stop time: whatever is still in the group is killed, again until none is left. */
let killing = false;
const kill = () => {
  killing = true;
  signalOthers("SIGKILL");
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  // The whole group at once, this process too (it is stopping already): none started meanwhile
  // is missed.
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    // Nothing is left.
  }
  setTimeout(kill, stopMs).unref();
};

/** The platform says to stop at once (the person pressed Ctrl-C again). */
const now = () => {
  stopping = true;
  kill();
};
let said = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  said += chunk;
  if (said.split("\n").includes("now")) now();
  said = said.slice(-16);
});

process.stdin.on("end", stop);
process.stdin.on("close", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("SIGHUP", stop);

child.on("exit", (code, signal) => {
  const exit = () => process.exit(code ?? (signal === null ? 1 : 128));
  if (!stopping) {
    // It ended on its own: anything it left running in the group goes with it.
    signalOthers("SIGKILL");
    return exit();
  }
  // Stopping: the shell that ran the command may end at the SIGTERM before what it started
  // (dash does not hand its process over to the command). What is left in the group gets the
  // rest of its time, and this process waits for it.
  const left = setInterval(() => {
    if (others().length > 0) {
      if (killing) signalOthers("SIGKILL");
      return;
    }
    clearInterval(left);
    exit();
  }, 50);
});
