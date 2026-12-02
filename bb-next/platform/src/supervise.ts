/**
 * Runs one app's backend command and makes sure it never outlives the platform:
 * `node supervise.ts -- <command>`.
 *
 * The command runs in a process group of its own. The group is ended (SIGTERM, then SIGKILL
 * after three seconds) when this process is told to stop (SIGTERM, SIGINT, or SIGHUP when the
 * terminal it runs in closes), and also when its stdin closes, which
 * is what happens when the platform dies in any way, `kill -9` included, since the platform holds
 * the other end. This process exits with the command's exit code.
 */
import { spawn } from "node:child_process";

const command = process.argv.slice(process.argv.indexOf("--") + 1).join(" ");
const child = spawn(command, {
  shell: true,
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});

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
  setTimeout(() => signalGroup("SIGKILL"), 3000).unref();
};

process.stdin.on("end", stop);
process.stdin.on("close", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
// A closed terminal: the backend's group has a session of its own and would never hear of it.
process.on("SIGHUP", stop);

child.on("exit", (code, signal) => {
  // Anything the command left running in its group goes with it.
  signalGroup("SIGKILL");
  process.exit(code ?? (signal === null ? 1 : 128));
});
