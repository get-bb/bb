import type { ChildProcess } from "node:child_process";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  COMMAND_FILE,
  COMMAND_RUNNER_SOURCE,
  DROPPED_FILE,
  KILL_FILE,
  META_FILE,
  OUTPUT_FILE,
  PID_FILE,
  RESULT_FILE,
  RUNNER_FILE,
  type CommandMeta,
  type CommandResult,
  type CommandShell,
} from "./command-runner.js";

export interface CommandBounds {
  maxOutputBytes: number;
  keepFinishedMs: number;
  keepFinished: number;
  keepDroppedMs: number;
  readChunkBytes: number;
  startGraceMs: number;
  lostGraceMs: number;
  killGraceMs: number;
  killPollMs: number;
  readPollMs: number;
  sweepEveryMs: number;
}

export const DEFAULT_COMMAND_BOUNDS: CommandBounds = {
  maxOutputBytes: 200_000,
  keepFinishedMs: 24 * 60 * 60_000,
  keepFinished: 200,
  keepDroppedMs: 7 * 24 * 60 * 60_000,
  readChunkBytes: 64_000,
  startGraceMs: 10_000,
  lostGraceMs: 10_000,
  killGraceMs: 2_000,
  killPollMs: 200,
  readPollMs: 50,
  sweepEveryMs: 60_000,
};

export type CommandState =
  | "running"
  | "exited"
  | "lost"
  | "dropped"
  | "unknown";

export interface CommandSnapshot {
  state: CommandState;
  chunk: string;
  nextOffset: number;
  cwd: string | null;
  exitCode: number | null;
  startError: string | null;
  shell: CommandShell | null;
  timedOut: boolean;
  truncated: boolean;
  killed: boolean;
  durationMs: number | null;
}

export interface CommandStartInput {
  id: string;
  command: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
}

export interface CommandStore {
  start(input: CommandStartInput): Promise<{ started: boolean }>;
  read(
    input: { id: string; offset: number; waitMs: number },
    signal: AbortSignal,
  ): Promise<CommandSnapshot>;
  kill(input: { id: string }): Promise<{ state: CommandState }>;
  sweep(): Promise<void>;
  directoryOf(id: string): string;
}

export interface CommandStoreArgs {
  directory: string;
  bounds?: Partial<CommandBounds>;
  nodePath(): string;
  spawn(
    command: string,
    args: readonly string[],
    options: { detached: boolean; stdio: "ignore"; cwd: string },
  ): ChildProcess;
  now?(): number;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (missing(error)) {
      return false;
    }
    throw error;
  }
}

export async function writeJsonAtomically(
  path: string,
  value: unknown,
): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value), "utf8");
  await rename(temporary, path);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function completeUtf8Length(bytes: Buffer): number {
  let start = bytes.length - 1;
  let seen = 0;
  while (start >= 0 && seen < 4 && (bytes[start]! & 0xc0) === 0x80) {
    start -= 1;
    seen += 1;
  }
  if (start < 0) {
    return bytes.length;
  }
  const lead = bytes[start]!;
  const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return bytes.length - start < needed ? start : bytes.length;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function createCommandStore(args: CommandStoreArgs): CommandStore {
  const bounds = { ...DEFAULT_COMMAND_BOUNDS, ...args.bounds };
  const now = args.now ?? (() => Date.now());
  let sweptAt = 0;
  let sweeping: Promise<void> | null = null;

  const directoryOf = (id: string): string => join(args.directory, id);

  async function finishWithoutRunning(
    directory: string,
    startError: string,
  ): Promise<void> {
    const result: CommandResult = {
      exitCode: null,
      signal: null,
      startError,
      truncated: false,
      timedOut: false,
      killed: false,
      endedAt: now(),
      durationMs: 0,
    };
    await writeJsonAtomically(join(directory, RESULT_FILE), result);
  }

  async function isDirectory(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch (error) {
      if (missing(error)) {
        return false;
      }
      throw error;
    }
  }

  async function slice(
    directory: string,
    offset: number,
    final: boolean,
  ): Promise<{ chunk: string; nextOffset: number; more: boolean }> {
    let handle;
    try {
      handle = await open(join(directory, OUTPUT_FILE), "r");
    } catch (error) {
      if (missing(error)) {
        return { chunk: "", nextOffset: offset, more: false };
      }
      throw error;
    }
    try {
      const size = (await handle.stat()).size;
      const length = Math.max(
        0,
        Math.min(size - offset, bounds.readChunkBytes),
      );
      if (length === 0) {
        return { chunk: "", nextOffset: Math.min(offset, size), more: false };
      }
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const bytes = buffer.subarray(0, bytesRead);
      const atEnd = offset + bytesRead >= size;
      const kept = final && atEnd ? bytes.length : completeUtf8Length(bytes);
      return {
        chunk: bytes.subarray(0, kept).toString("utf8"),
        nextOffset: offset + kept,
        more: offset + kept < size,
      };
    } finally {
      await handle.close();
    }
  }

  async function gone(
    directory: string,
    meta: CommandMeta | null,
  ): Promise<boolean> {
    if (meta === null) {
      const claimedAt = (await stat(directory)).mtimeMs;
      return now() - claimedAt > bounds.startGraceMs;
    }
    if (
      now() >
      meta.startedAt + meta.timeoutMs + meta.killGraceMs + bounds.lostGraceMs
    ) {
      return true;
    }
    let pid: number;
    try {
      pid = Number(await readFile(join(directory, PID_FILE), "utf8"));
    } catch (error) {
      if (missing(error)) {
        return now() - meta.startedAt > bounds.startGraceMs;
      }
      throw error;
    }
    return !Number.isInteger(pid) || !alive(pid);
  }

  async function look(id: string, offset: number): Promise<CommandSnapshot> {
    const directory = directoryOf(id);
    const empty: CommandSnapshot = {
      state: "unknown",
      chunk: "",
      nextOffset: offset,
      cwd: null,
      exitCode: null,
      startError: null,
      shell: null,
      timedOut: false,
      truncated: false,
      killed: false,
      durationMs: null,
    };
    if (!(await isDirectory(directory))) {
      return empty;
    }
    const meta = await readJson<CommandMeta>(join(directory, META_FILE));
    let result = await readJson<CommandResult>(join(directory, RESULT_FILE));
    const ended = (state: CommandState): CommandSnapshot => ({
      ...empty,
      state,
      cwd: meta?.cwd ?? null,
      exitCode: result?.exitCode ?? null,
      startError: result?.startError ?? null,
      shell: result?.shell ?? null,
      timedOut: result?.timedOut ?? false,
      truncated: result?.truncated ?? false,
      killed: result?.killed ?? false,
      durationMs: result?.durationMs ?? null,
    });
    if (await exists(join(directory, DROPPED_FILE))) {
      return ended("dropped");
    }
    const read = await slice(directory, offset, result !== null);
    if (read.chunk.length > 0 || read.more) {
      return {
        ...ended("running"),
        chunk: read.chunk,
        nextOffset: read.nextOffset,
      };
    }
    if (result !== null) {
      return { ...ended("exited"), nextOffset: read.nextOffset };
    }
    if (!(await gone(directory, meta))) {
      return { ...ended("running"), nextOffset: read.nextOffset };
    }
    result = await readJson<CommandResult>(join(directory, RESULT_FILE));
    if (result !== null) {
      return look(id, offset);
    }
    const last = await slice(directory, offset, true);
    if (last.chunk.length > 0 || last.more) {
      return {
        ...ended("running"),
        chunk: last.chunk,
        nextOffset: last.nextOffset,
      };
    }
    return { ...ended("lost"), nextOffset: last.nextOffset };
  }

  async function sweepNow(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(args.directory);
    } catch (error) {
      if (missing(error)) {
        return;
      }
      throw error;
    }
    const finished: { directory: string; endedAt: number }[] = [];
    for (const name of names) {
      const directory = join(args.directory, name);
      if (!(await isDirectory(directory))) {
        continue;
      }
      const meta = await readJson<CommandMeta>(join(directory, META_FILE));
      const result = await readJson<CommandResult>(
        join(directory, RESULT_FILE),
      );
      const endedAt =
        result?.endedAt ??
        (meta === null
          ? (await stat(directory)).mtimeMs + bounds.startGraceMs
          : meta.startedAt +
            meta.timeoutMs +
            meta.killGraceMs +
            bounds.lostGraceMs);
      if (result === null && now() <= endedAt) {
        continue;
      }
      if (await exists(join(directory, DROPPED_FILE))) {
        if (now() - endedAt > bounds.keepDroppedMs) {
          await rm(directory, { recursive: true, force: true });
        }
        continue;
      }
      finished.push({ directory, endedAt });
    }
    finished.sort((left, right) => right.endedAt - left.endedAt);
    for (const [index, entry] of finished.entries()) {
      if (
        index < bounds.keepFinished &&
        now() - entry.endedAt <= bounds.keepFinishedMs
      ) {
        continue;
      }
      await writeFile(join(entry.directory, DROPPED_FILE), "", "utf8");
      await rm(join(entry.directory, OUTPUT_FILE), { force: true });
      await rm(join(entry.directory, RUNNER_FILE), { force: true });
    }
  }

  function sweep(): Promise<void> {
    sweeping ??= sweepNow().finally(() => {
      sweeping = null;
      sweptAt = now();
    });
    return sweeping;
  }

  function sweepWhenDue(): void {
    if (now() - sweptAt >= bounds.sweepEveryMs) {
      void sweep().catch(() => undefined);
    }
  }

  return {
    directoryOf,

    async start(input) {
      await mkdir(args.directory, { recursive: true });
      const directory = directoryOf(input.id);
      try {
        await mkdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return { started: false };
        }
        throw error;
      }
      const meta: CommandMeta = {
        id: input.id,
        cwd: input.cwd,
        env: input.env,
        timeoutMs: input.timeoutMs,
        startedAt: now(),
        maxOutputBytes: bounds.maxOutputBytes,
        killGraceMs: bounds.killGraceMs,
        killPollMs: bounds.killPollMs,
      };
      await writeFile(join(directory, OUTPUT_FILE), "");
      await writeFile(join(directory, COMMAND_FILE), input.command, {
        encoding: "utf8",
        mode: 0o600,
      });
      await writeFile(
        join(directory, RUNNER_FILE),
        COMMAND_RUNNER_SOURCE,
        "utf8",
      );
      await writeJsonAtomically(join(directory, META_FILE), meta);
      if (!(await isDirectory(input.cwd))) {
        await finishWithoutRunning(
          directory,
          `The directory ${input.cwd} does not exist`,
        );
        return { started: true };
      }
      try {
        const runner = args.spawn(
          args.nodePath(),
          [join(directory, RUNNER_FILE)],
          { detached: true, stdio: "ignore", cwd: directory },
        );
        runner.once("error", (error) => {
          void finishWithoutRunning(directory, error.message).catch(
            () => undefined,
          );
        });
        runner.unref();
      } catch (error) {
        await finishWithoutRunning(
          directory,
          error instanceof Error ? error.message : String(error),
        );
      }
      sweepWhenDue();
      return { started: true };
    },

    async read(input, signal) {
      const deadline = now() + input.waitMs;
      for (;;) {
        const snapshot = await look(input.id, input.offset);
        if (
          snapshot.state !== "running" ||
          snapshot.chunk.length > 0 ||
          now() >= deadline ||
          signal.aborted
        ) {
          return snapshot;
        }
        await pause(bounds.readPollMs, signal);
      }
    },

    async kill(input) {
      const directory = directoryOf(input.id);
      const before = await look(input.id, Number.MAX_SAFE_INTEGER);
      if (before.state === "running") {
        await writeFile(join(directory, KILL_FILE), "", "utf8");
      }
      return { state: before.state };
    },

    sweep,
  };
}
