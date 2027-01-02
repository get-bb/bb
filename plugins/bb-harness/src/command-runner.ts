export type CommandShell = "bash" | "sh" | "cmd";

export interface CommandMeta {
  id: string;
  cwd: string;
  env: Record<string, string>;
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
  shell?: CommandShell | null;
  truncated: boolean;
  timedOut: boolean;
  killed: boolean;
  endedAt: number;
  durationMs: number;
}

export const META_FILE = "meta.json";
export const COMMAND_FILE = "command";
export const RUNNER_FILE = "runner.cjs";
export const OUTPUT_FILE = "output";
export const RESULT_FILE = "result.json";
export const PID_FILE = "pid";
export const KILL_FILE = "kill";
export const DROPPED_FILE = "dropped";

export const COMMAND_RUNNER_SOURCE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const DRAIN_QUIET_MS = 50;
const DRAIN_MAX_MS = 2000;

const dir = __dirname;
const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
const commandFile = path.join(dir, "command");
const startedAt = Date.now();
const windows = process.platform === "win32";
const out = fs.openSync(path.join(dir, "output"), "a");
let written = 0;
let truncated = false;
let timedOut = false;
let killed = false;
let ended = false;
let child = null;
let shell = null;
let exited = null;
let stopping = false;
let killSent = false;
let heard = false;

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
      shell,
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

function findBash() {
  for (const place of (process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(place)) continue;
    const candidate = path.join(place, "bash");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

function start() {
  const options = {
    cwd: meta.cwd,
    env: { ...process.env, ...meta.env },
    detached: !windows,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  };
  if (windows) {
    shell = "cmd";
    const command = fs.readFileSync(commandFile, "utf8");
    return spawn("cmd.exe", ["/d", "/s", "/c", command], options);
  }
  const bash = findBash();
  shell = bash === null ? "sh" : "bash";
  return spawn(bash === null ? "/bin/sh" : bash, [commandFile], options);
}

function signalAll(signal) {
  if (child === null || child.pid === undefined) return;
  try {
    if (windows) child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {}
}

function settle() {
  const deadline = Date.now() + DRAIN_MAX_MS;
  const turn = () => {
    heard = false;
    setTimeout(() => {
      setImmediate(() => {
        if (heard && Date.now() < deadline) turn();
        else finish(exited);
      });
    }, DRAIN_QUIET_MS);
  };
  turn();
}

function stop() {
  if (stopping) return;
  stopping = true;
  signalAll("SIGTERM");
  setTimeout(() => {
    signalAll("SIGKILL");
    killSent = true;
    if (exited !== null) settle();
  }, meta.killGraceMs);
}

function onData(chunk) {
  heard = true;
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
    if (exited !== null) {
      finish(exited);
      return;
    }
    killed = true;
    stop();
  });
}

// Lower only this runner's priority before the shell and its children inherit it.
try {
  const os = require("node:os");
  const target = os.constants.priority.PRIORITY_BELOW_NORMAL;
  if (os.getPriority(0) < target) os.setPriority(0, target);
} catch {}

try {
  child = start();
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
child.once("exit", (code, signal) => {
  clearTimeout(timer);
  clearInterval(poll);
  exited = { exitCode: code, signal, startError: null };
  if (!stopping || killSent) settle();
});
child.once("close", () => {
  if (exited !== null) finish(exited);
});
`;
