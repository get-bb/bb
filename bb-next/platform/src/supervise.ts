/**
 * Runs one app's backend command and makes sure it never outlives the platform:
 * `node supervise.ts --stop-ms <ms> -- <command>`.
 *
 * The command runs in a process group of its own. The group is ended (SIGTERM, then SIGKILL
 * after `--stop-ms`, three seconds unless the app asked for longer) when this process is told to
 * stop (SIGTERM, SIGINT, or SIGHUP when the terminal it runs in closes), and also when its stdin
 * closes, which is what happens when the platform dies in any way, `kill -9` included, since the
 * platform holds the other end. A second signal changes nothing (a terminal's Ctrl-C reaches this
 * process and the platform both); only the line `now` on stdin, from the platform, ends the group
 * at once. This process exits with the command's exit code.
 *
 * It tells the platform the command's process group as soon as it has one (on the IPC channel
 * the platform opens, if it does), so that the platform can end the group itself should this
 * process ever stop answering.
 */
import { spawn } from "node:child_process";

const dashes = process.argv.indexOf("--");
const command = process.argv.slice(dashes + 1).join(" ");
const stopAt = process.argv.indexOf("--stop-ms");
const stopMs = stopAt >= 0 && stopAt < dashes ? Number(process.argv[stopAt + 1]) || 3000 : 3000;
const child = spawn(command, {
  shell: true,
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});
if (process.send !== undefined && child.pid !== undefined) {
  process.send({ group: child.pid });
  // The channel keeps nothing running: this process exits when the command does.
  process.channel?.unref();
}

const signalGroup = (signal: NodeJS.Signals) => {
  try {
    process.kill(-child.pid!, signal);
  } catch {
    // The group is already gone.
  }
};

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  signalGroup("SIGTERM");
  setTimeout(() => signalGroup("SIGKILL"), stopMs).unref();
};

/** The platform says to stop at once (the person pressed Ctrl-C again). */
const now = () => {
  stopping = true;
  signalGroup("SIGKILL");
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
// A closed terminal: the backend's group has a session of its own and would never hear of it.
process.on("SIGHUP", stop);

/** Whether anything is left in the command's group. */
const groupAlive = () => {
  try {
    process.kill(-child.pid!, 0);
    return true;
  } catch {
    return false;
  }
};

child.on("exit", (code, signal) => {
  const exit = () => process.exit(code ?? (signal === null ? 1 : 128));
  if (!stopping) {
    // It ended on its own: anything it left running in its group goes with it.
    signalGroup("SIGKILL");
    return exit();
  }
  // Stopping: the shell that ran the command may end at the SIGTERM before what it started
  // (dash does not hand its process over to the command). What is left in the group gets the
  // rest of its time, and this process waits for it.
  const left = setInterval(() => {
    if (groupAlive()) return;
    clearInterval(left);
    exit();
  }, 50);
});
