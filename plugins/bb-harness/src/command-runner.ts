export interface CommandMeta {
  id: string;
  command: string;
  cwd: string;
  timeoutMs: number;
  startedAt: number;
  maxOutputBytes: number;
  killGraceMs: number;
  killPollMs: number;
}

export interface CommandResult {
  exitCode: number | null;
  signal: string | null;
  startError: string | null;
  truncated: boolean;
  timedOut: boolean;
  killed: boolean;
  endedAt: number;
  durationMs: number;
}

export const META_FILE = "meta.json";
export const OUTPUT_FILE = "output";
export const RESULT_FILE = "result.json";
export const PID_FILE = "pid";
export const KILL_FILE = "kill";
export const DROPPED_FILE = "dropped";

export const COMMAND_RUNNER_SOURCE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const dir = process.argv[1];
const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
const startedAt = Date.now();
const windows = process.platform === "win32";
const out = fs.openSync(path.join(dir, "output"), "a");
let written = 0;
let truncated = false;
let timedOut = false;
let killed = false;
let ended = false;
let child = null;

fs.writeFileSync(path.join(dir, "pid"), String(process.pid));

function finish(result) {
  if (ended) return;
  ended = true;
  try {
    fs.closeSync(out);
  } catch {}
  const endedAt = Date.now();
  const temporary = path.join(dir, "result.json.tmp");
  fs.writeFileSync(
    temporary,
    JSON.stringify({
      exitCode: result.exitCode,
      signal: result.signal,
      startError: result.startError,
      truncated,
      timedOut,
      killed,
      endedAt,
      durationMs: endedAt - startedAt,
    }),
  );
  fs.renameSync(temporary, path.join(dir, "result.json"));
  process.exit(0);
}

function signalAll(signal) {
  if (child === null || child.pid === undefined) return;
  try {
    if (windows) child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {}
}

function stop() {
  signalAll("SIGTERM");
  setTimeout(() => signalAll("SIGKILL"), meta.killGraceMs).unref();
}

function onData(chunk) {
  const room = meta.maxOutputBytes - written;
  if (room <= 0) {
    truncated = true;
    return;
  }
  const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
  if (kept.length < chunk.length) truncated = true;
  fs.writeSync(out, kept);
  written += kept.length;
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    killed = true;
    stop();
  });
}

try {
  child = spawn(
    windows ? "cmd.exe" : "/bin/sh",
    windows ? ["/d", "/s", "/c", meta.command] : ["-c", meta.command],
    {
      cwd: meta.cwd,
      detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
} catch (error) {
  finish({
    exitCode: null,
    signal: null,
    startError: error instanceof Error ? error.message : String(error),
  });
}

child.stdout.on("data", onData);
child.stderr.on("data", onData);
const timer = setTimeout(() => {
  timedOut = true;
  stop();
}, meta.timeoutMs);
const poll = setInterval(() => {
  if (!killed && fs.existsSync(path.join(dir, "kill"))) {
    killed = true;
    stop();
  }
}, meta.killPollMs);
child.once("error", (error) => {
  clearTimeout(timer);
  clearInterval(poll);
  finish({ exitCode: null, signal: null, startError: error.message });
});
child.once("close", (code, signal) => {
  clearTimeout(timer);
  clearInterval(poll);
  finish({ exitCode: code, signal, startError: null });
});
`;
