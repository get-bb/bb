import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { experimental_spawnHostProcess as spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { MAX_MESSAGE_BYTES, hostDigest } from "./contract.js";
import type { HostLaunch, ProcessExit } from "./contract.js";
import { isAbsolutePath } from "./spec.js";

export interface SpawnArgs {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  detached: boolean;
}

export type Spawner = (args: SpawnArgs) => ChildProcessWithoutNullStreams;

export interface WorkerLease {
  dispose(): unknown;
}

export interface HostRuntimeOptions {
  baseEnv(): NodeJS.ProcessEnv;
  resolve(command: string, cwd: string): string | null;
  home: string;
  platform?: NodeJS.Platform;
  spawn?: Spawner;
  pidFile?: string | null;
  readIdentity?(pid: number): Promise<{ command: string | null } | null>;
  kill?(pid: number, signal: NodeJS.Signals, group: boolean): void;
  maxProcesses?: number;
  leaseMs?: number;
  graceMs?: number;
  maxStderrLines?: number;
  maxBufferedBytes?: number;
  now?(): number;
}

export interface StartInput {
  session: string;
  hostId: string;
  launch: HostLaunch;
  digest: string;
  env: Record<string, string>;
}

export interface ReadResult {
  messages: string[];
  next: number;
  stderr: string[];
  exit: ProcessExit | null;
}

interface Session {
  id: string;
  child: ChildProcessWithoutNullStreams;
  pid: number;
  command: string;
  messages: string[];
  first: number;
  bufferedBytes: number;
  stderr: string[];
  dropped: number;
  exit: ProcessExit | null;
  exited: Promise<void>;
  waiters: Set<() => void>;
  lastRead: number;
  reading: number;
  paused: boolean;
}

const POSIX_INHERITED = [
  "HOME",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "USER",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
];
const WINDOWS_INHERITED = [
  "APPDATA",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "PATH",
  "PATHEXT",
  "PROCESSOR_ARCHITECTURE",
  "PROGRAMFILES",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERNAME",
  "USERPROFILE",
];
const LINE_MAX = 2_000;
const READ_BUDGET_BYTES = 4 * 1024 * 1024;

export const STDERR_NOTE = "[bb]";

export function childEnvironment(
  base: NodeJS.ProcessEnv,
  values: Record<string, string>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  const windows = platform === "win32";
  const names = windows ? WINDOWS_INHERITED : POSIX_INHERITED;
  const byUpper = new Map(
    Object.entries(base).map(([key, value]) => [key.toUpperCase(), value]),
  );
  for (const name of names) {
    const value = windows ? byUpper.get(name) : base[name];
    if (value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(values)) env[name] = value;
  return env;
}

function clip(line: string): string {
  return line.length <= LINE_MAX ? line : `${line.slice(0, LINE_MAX)}…`;
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return (
    left.length === right.length &&
    left.every((name, index) => name === right[index])
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

const defaultSpawn: Spawner = (args) =>
  spawnHostProcess(args.command, args.args, {
    cwd: args.cwd,
    env: args.env,
    detached: args.detached,
    shell: false,
    windowsHide: true,
  });

const defaultKill = (
  pid: number,
  signal: NodeJS.Signals,
  group: boolean,
): void => {
  try {
    process.kill(group ? -pid : pid, signal);
  } catch {
    if (group) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
  }
};

export interface HostRuntime {
  resolve(input: { command: string; cwd: string | null }): Promise<{
    path: string | null;
    home: string;
    cwdExists: boolean;
    platform: string;
  }>;
  start(
    input: StartInput,
    retain?: () => WorkerLease,
  ): Promise<{ pid: number }>;
  write(input: { session: string; messages: string[] }): Promise<{
    written: number;
  }>;
  read(input: {
    session: string;
    after: number;
    waitMs: number;
  }): Promise<ReadResult>;
  stop(input: { session: string }): Promise<{ stopped: boolean }>;
  sessions(): string[];
  dispose(): Promise<void>;
}

export function createHostRuntime(options: HostRuntimeOptions): HostRuntime {
  const platform = options.platform ?? process.platform;
  const group = platform !== "win32";
  const spawn = options.spawn ?? defaultSpawn;
  const kill = options.kill ?? defaultKill;
  const now = options.now ?? Date.now;
  const maxProcesses = options.maxProcesses ?? 16;
  const leaseMs = options.leaseMs ?? 90_000;
  const graceMs = options.graceMs ?? 2_000;
  const maxStderr = options.maxStderrLines ?? 200;
  const maxBuffered = options.maxBufferedBytes ?? 16 * 1024 * 1024;
  const sessions = new Map<string, Session>();
  let lease: WorkerLease | null = null;
  let leaseTimer: ReturnType<typeof setInterval> | null = null;
  let reaped: Promise<void> | null = null;

  const wake = (session: Session): void => {
    for (const waiter of session.waiters) waiter();
    session.waiters.clear();
  };

  const note = (session: Session, line: string): void => {
    session.stderr.push(clip(line));
    while (session.stderr.length > maxStderr) {
      session.stderr.shift();
      session.dropped += 1;
    }
  };

  const persist = async (): Promise<void> => {
    if (!options.pidFile) return;
    const entries = [...sessions.values()]
      .filter((session) => session.exit === null)
      .map((session) => ({ pid: session.pid, command: session.command }));
    try {
      await mkdir(dirname(options.pidFile), { recursive: true });
      await writeFile(options.pidFile, JSON.stringify(entries), {
        mode: 0o600,
      });
    } catch {}
  };

  const reap = (): Promise<void> => {
    reaped ??= (async () => {
      if (!options.pidFile || options.readIdentity === undefined) return;
      let entries: unknown;
      try {
        entries = JSON.parse(await readFile(options.pidFile, "utf8"));
      } catch {
        return;
      }
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (
          typeof entry !== "object" ||
          entry === null ||
          typeof entry.pid !== "number" ||
          typeof entry.command !== "string"
        )
          continue;
        const identity = await options.readIdentity(entry.pid);
        if (identity?.command?.includes(entry.command)) {
          kill(entry.pid, "SIGKILL", group);
        }
      }
      await persist();
    })();
    return reaped;
  };

  const release = (): void => {
    const live = [...sessions.values()].some((s) => s.exit === null);
    if (sessions.size === 0 && leaseTimer !== null) {
      clearInterval(leaseTimer);
      leaseTimer = null;
    }
    if (!live && lease !== null) {
      void lease.dispose();
      lease = null;
    }
  };

  const terminate = async (session: Session): Promise<void> => {
    if (session.exit === null) {
      session.child.stdin.end();
      await Promise.race([session.exited, sleep(graceMs)]);
    }
    if (session.exit === null) {
      kill(session.pid, "SIGTERM", group);
      await Promise.race([session.exited, sleep(graceMs)]);
    }
    if (session.exit === null) {
      kill(session.pid, "SIGKILL", group);
      await Promise.race([session.exited, sleep(graceMs)]);
    }
  };

  const drop = async (session: Session): Promise<void> => {
    await terminate(session);
    sessions.delete(session.id);
    wake(session);
    release();
    await persist();
  };

  const checkLeases = (): void => {
    const cutoff = now() - leaseMs;
    for (const session of sessions.values()) {
      if (session.reading === 0 && session.lastRead < cutoff) {
        void drop(session);
      }
    }
  };

  const attach = (
    id: string,
    child: ChildProcessWithoutNullStreams,
    command: string,
  ): Session => {
    let finished: () => void = () => undefined;
    const session: Session = {
      id,
      child,
      pid: child.pid ?? -1,
      command,
      messages: [],
      first: 0,
      bufferedBytes: 0,
      stderr: [],
      dropped: 0,
      exit: null,
      exited: new Promise<void>((resolve) => {
        finished = resolve;
      }),
      waiters: new Set(),
      lastRead: now(),
      reading: 0,
      paused: false,
    };
    const finish = (exit: ProcessExit): void => {
      if (session.exit !== null) return;
      session.exit = exit;
      finished();
      wake(session);
      release();
      void persist();
    };
    let pendingOut = "";
    let skipping = false;
    const accept = (line: string): void => {
      if (line.trim() === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
      if (typeof parsed !== "object" || parsed === null) {
        note(session, `${STDERR_NOTE} not MCP on stdout: ${line}`);
        return;
      }
      session.messages.push(line);
      session.bufferedBytes += Buffer.byteLength(line);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      let text = pendingOut + chunk;
      let index = text.indexOf("\n");
      while (index >= 0) {
        const line = text.slice(0, index).replace(/\r$/u, "");
        text = text.slice(index + 1);
        if (skipping) skipping = false;
        else accept(line);
        index = text.indexOf("\n");
      }
      if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) {
        note(
          session,
          `${STDERR_NOTE} dropped a message larger than ${MAX_MESSAGE_BYTES / 1024 / 1024} MiB`,
        );
        text = "";
        skipping = true;
      }
      pendingOut = text;
      if (session.bufferedBytes > maxBuffered && !session.paused) {
        child.stdout.pause();
        session.paused = true;
      }
      wake(session);
    });
    let pendingErr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const lines = (pendingErr + chunk).split("\n");
      pendingErr = lines.pop() ?? "";
      if (pendingErr.length > LINE_MAX) {
        lines.push(pendingErr);
        pendingErr = "";
      }
      for (const line of lines) note(session, line.replace(/\r$/u, ""));
      wake(session);
    });
    child.stdin.on("error", () => undefined);
    child.on("error", (error) =>
      finish({ code: null, signal: null, error: error.message }),
    );
    child.on("close", (code, signal) => {
      if (pendingErr !== "") note(session, pendingErr);
      finish({ code, signal, error: null });
    });
    return session;
  };

  const live = (id: string): Session => {
    const session = sessions.get(id);
    if (session === undefined) {
      throw new Error("bb is not running this process any more");
    }
    return session;
  };

  return {
    async resolve({ command, cwd }) {
      const directory = cwd ?? options.home;
      let cwdExists = false;
      try {
        cwdExists = (await stat(directory)).isDirectory();
      } catch {}
      let path: string | null = null;
      if (isAbsolutePath(command)) {
        try {
          if ((await stat(command)).isFile()) path = command;
        } catch {}
      } else {
        path = options.resolve(command, cwdExists ? directory : options.home);
      }
      return {
        path,
        home: options.home,
        cwdExists,
        platform,
      };
    },

    async start(input, retain) {
      if (hostDigest(input.hostId, input.launch) !== input.digest) {
        throw new Error(
          "The command does not match what was approved, so bb did not start it.",
        );
      }
      if (!sameNames(Object.keys(input.env), input.launch.env)) {
        throw new Error(
          "The environment does not match what was approved, so bb did not start it.",
        );
      }
      if (sessions.has(input.session)) {
        throw new Error("This process is already running.");
      }
      const running = [...sessions.values()].filter((s) => s.exit === null);
      if (running.length >= maxProcesses) {
        throw new Error(
          `This machine already runs ${maxProcesses} MCP server processes for bb; stop one first.`,
        );
      }
      await reap();
      const { command, args, cwd } = input.launch;
      if (platform === "win32" && /\.(?:cmd|bat)$/iu.test(command)) {
        throw new Error(
          `${command} is a batch file, which Windows runs only through a shell, and bb starts programs without one. Give the program it starts instead, for example node.exe and the script's path.`,
        );
      }
      try {
        const info = await stat(command);
        if (!info.isFile()) throw new Error("not a file");
        if (platform !== "win32") await access(command, constants.X_OK);
      } catch {
        throw new Error(
          `${command} is not an executable file on this machine.`,
        );
      }
      const directory = cwd ?? options.home;
      try {
        if (!(await stat(directory)).isDirectory()) throw new Error();
      } catch {
        throw new Error(`The working directory ${directory} does not exist.`);
      }
      const child = spawn({
        command,
        args: [...args],
        cwd: directory,
        env: childEnvironment(options.baseEnv(), input.env, platform),
        detached: group,
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      }).catch((error: unknown) => {
        throw new Error(
          `${command} could not be started: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      const session = attach(input.session, child, command);
      sessions.set(input.session, session);
      if (lease === null && retain !== undefined) lease = retain();
      if (leaseTimer === null) {
        leaseTimer = setInterval(checkLeases, Math.max(1_000, leaseMs / 3));
        leaseTimer.unref();
      }
      await persist();
      return { pid: session.pid };
    },

    async write({ session: id, messages }) {
      const session = live(id);
      if (session.exit !== null) throw new Error("The process has exited.");
      let written = 0;
      for (const message of messages) {
        if (message.includes("\n")) {
          throw new Error("A message must be one line of JSON.");
        }
        const flushed = session.child.stdin.write(`${message}\n`);
        written += 1;
        if (!flushed) {
          await Promise.race([
            new Promise((resolve) =>
              session.child.stdin.once("drain", resolve),
            ),
            session.exited,
          ]);
        }
      }
      return { written };
    },

    async read({ session: id, after, waitMs }) {
      const session = sessions.get(id);
      if (session === undefined) {
        return {
          messages: [],
          next: after,
          stderr: [],
          exit: {
            code: null,
            signal: null,
            error: "bb is not running this process any more",
          },
        };
      }
      session.lastRead = now();
      const acknowledged = Math.min(
        Math.max(0, after - session.first),
        session.messages.length,
      );
      for (const message of session.messages.splice(0, acknowledged)) {
        session.bufferedBytes -= Buffer.byteLength(message);
      }
      session.first += acknowledged;
      if (session.paused && session.bufferedBytes < maxBuffered / 2) {
        session.paused = false;
        session.child.stdout.resume();
      }
      if (
        session.messages.length === 0 &&
        session.stderr.length === 0 &&
        session.exit === null &&
        waitMs > 0
      ) {
        session.reading += 1;
        try {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              session.waiters.delete(done);
              resolve();
            }, waitMs);
            timer.unref();
            const done = (): void => {
              clearTimeout(timer);
              resolve();
            };
            session.waiters.add(done);
          });
        } finally {
          session.reading -= 1;
          session.lastRead = now();
        }
      }
      const messages: string[] = [];
      let bytes = 0;
      for (const message of session.messages) {
        const size = Buffer.byteLength(message);
        if (messages.length > 0 && bytes + size > READ_BUDGET_BYTES) break;
        messages.push(message);
        bytes += size;
      }
      const stderr = session.stderr.splice(0);
      if (session.dropped > 0) {
        stderr.unshift(
          `${STDERR_NOTE} ${session.dropped} earlier lines of output were dropped`,
        );
        session.dropped = 0;
      }
      const complete = messages.length === session.messages.length;
      return {
        messages,
        next: session.first + messages.length,
        stderr,
        exit: complete ? session.exit : null,
      };
    },

    async stop({ session: id }) {
      const session = sessions.get(id);
      if (session === undefined) return { stopped: false };
      await drop(session);
      return { stopped: true };
    },

    sessions: () => [...sessions.keys()],

    async dispose() {
      await Promise.all([...sessions.values()].map((session) => drop(session)));
      if (leaseTimer !== null) clearInterval(leaseTimer);
      leaseTimer = null;
    },
  };
}
