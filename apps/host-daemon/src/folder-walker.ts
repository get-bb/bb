import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  parseHostDaemonOnlineRpcResultForCommand,
  type HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
import {
  forkHostProcess,
  killProcessGroup,
  supportsProcessGroups,
} from "@bb/process-utils";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "./command-dispatch-support.js";
import {
  folderWalkReplySchema,
  type FolderWalkCommand,
  type FolderWalkReply,
  type FolderWalkRequest,
} from "./folder-walk-messages.js";

const WORKER_THREADS = 16;
const CANCEL_GRACE_MS = 1_000;
const IDLE_WORKER_MS = 60_000;
const MAX_WALK_CRASHES = 2;

interface WalkWorker {
  child: ChildProcess;
  stopping: boolean;
}

interface WalkCaller {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface Walk {
  id: number;
  key: string;
  command: FolderWalkCommand;
  callers: Set<WalkCaller>;
  crashes: number;
  cancelTimer: NodeJS.Timeout | undefined;
}

function workerEntryPath(): string {
  const candidates = [
    "./bb-folder-walk-worker.mjs",
    "./folder-walk-worker.js",
    "./folder-walk-worker.ts",
  ];
  for (const candidate of candidates) {
    const candidatePath = fileURLToPath(new URL(candidate, import.meta.url));
    if (existsSync(candidatePath)) return candidatePath;
  }
  throw new Error(
    `Folder walk worker not found beside ${fileURLToPath(import.meta.url)} (looked for ${candidates.join(", ")})`,
  );
}

function sourceLoaderArgs(entryPath: string): string[] {
  const loaded = process.execArgv.some((argument) => argument.includes("tsx"));
  return entryPath.endsWith(".ts") && !loaded
    ? ["--conditions=source", `--import=${import.meta.resolve("tsx")}`]
    : [];
}

function forkWorker(): ChildProcess {
  const entryPath = workerEntryPath();
  return forkHostProcess(entryPath, [], {
    detached: supportsProcessGroups(),
    execArgv: [...sourceLoaderArgs(entryPath), ...process.execArgv],
    env: { ...process.env, UV_THREADPOOL_SIZE: String(WORKER_THREADS) },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}

function cancelledError(): ExpectedCommandDispatchError {
  return new ExpectedCommandDispatchError(
    "cancelled",
    "Folder search was cancelled",
  );
}

const walksById = new Map<number, Walk>();
const walksByKey = new Map<string, Walk>();
let worker: WalkWorker | null = null;
let idleTimer: NodeJS.Timeout | undefined;
let nextWalkId = 1;

export function runFolderWalk<TCommand extends FolderWalkCommand>(
  command: TCommand,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<TCommand["type"]>> {
  if (signal.aborted) return Promise.reject(cancelledError());
  const walk = joinWalk(command);
  return new Promise((resolve, reject) => {
    const caller: WalkCaller = {
      resolve: (result) => {
        signal.removeEventListener("abort", leave);
        resolve(parseHostDaemonOnlineRpcResultForCommand(command, result));
      },
      reject: (error) => {
        signal.removeEventListener("abort", leave);
        reject(error);
      },
    };
    const leave = (): void => {
      walk.callers.delete(caller);
      if (walk.callers.size === 0) cancelWalk(walk);
      reject(cancelledError());
    };
    walk.callers.add(caller);
    signal.addEventListener("abort", leave, { once: true });
  });
}

export function disposeFolderWalker(): void {
  for (const walk of [...walksById.values()]) {
    failWalk(walk, new Error("The machine is shutting down"));
  }
  stopWorker();
}

function joinWalk(command: FolderWalkCommand): Walk {
  const key = JSON.stringify(command);
  const running = walksByKey.get(key);
  if (running !== undefined) return running;
  const walk: Walk = {
    id: nextWalkId++,
    key,
    command,
    callers: new Set(),
    crashes: 0,
    cancelTimer: undefined,
  };
  walksById.set(walk.id, walk);
  walksByKey.set(key, walk);
  startWalk(walk);
  return walk;
}

function startWalk(walk: Walk): void {
  clearTimeout(idleTimer);
  worker ??= startWorker();
  if (worker.stopping) return;
  send({ type: "walk", id: walk.id, command: walk.command });
}

function cancelWalk(walk: Walk): void {
  if (walksByKey.get(walk.key) === walk) walksByKey.delete(walk.key);
  send({ type: "cancel", id: walk.id });
  walk.cancelTimer = setTimeout(stopWorker, CANCEL_GRACE_MS);
}

function forgetWalk(walk: Walk): void {
  clearTimeout(walk.cancelTimer);
  walksById.delete(walk.id);
  if (walksByKey.get(walk.key) === walk) walksByKey.delete(walk.key);
  if (walksById.size === 0) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stopWorker, IDLE_WORKER_MS).unref();
  }
}

function failWalk(walk: Walk, error: Error): void {
  forgetWalk(walk);
  for (const caller of walk.callers) caller.reject(error);
}

function send(request: FolderWalkRequest): void {
  if (worker?.child.connected) worker.child.send(request, () => undefined);
}

function stopWorker(): void {
  if (worker === null || worker.stopping) return;
  worker.stopping = true;
  killProcessGroup({ child: worker.child, signal: "SIGKILL" });
}

function startWorker(): WalkWorker {
  const child = forkWorker();
  const started: WalkWorker = { child, stopping: false };
  child.unref();
  child.channel?.unref();
  child.on("message", (message) => {
    if (worker === started) receive(folderWalkReplySchema.parse(message));
  });
  const onGone = (): void => {
    if (worker !== started) return;
    worker = null;
    for (const walk of [...walksById.values()]) {
      if (!started.stopping) walk.crashes += 1;
      if (walk.callers.size === 0) {
        forgetWalk(walk);
      } else if (walk.crashes >= MAX_WALK_CRASHES) {
        failWalk(
          walk,
          new CommandDispatchError(
            "folder_walk_failed",
            "The folder search stopped unexpectedly",
          ),
        );
      } else {
        startWalk(walk);
      }
    }
  };
  child.once("exit", onGone);
  child.once("error", onGone);
  return started;
}

function receive(reply: FolderWalkReply): void {
  if (reply.type === "stuck") {
    if (walksById.size === 0) stopWorker();
    return;
  }
  const walk = walksById.get(reply.id);
  if (walk === undefined) return;
  if (reply.type === "failed") {
    const ErrorType = reply.expected
      ? ExpectedCommandDispatchError
      : CommandDispatchError;
    failWalk(walk, new ErrorType(reply.code, reply.message));
    return;
  }
  forgetWalk(walk);
  for (const caller of walk.callers) caller.resolve(reply.result);
}
