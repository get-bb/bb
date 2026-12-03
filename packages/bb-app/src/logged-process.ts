import { hostToolchain, spawnHostProcess as spawn } from "@bb/process-utils";
import type { ChildProcess } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const MAX_STDIO_LOG_BYTES = 10 * 1024 * 1024;
const MACOS_TASKPOLICY_PATH = "/usr/sbin/taskpolicy";

interface SpawnLoggedProcessArgs {
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
  ipc?: boolean;
  logDir: string;
  logName: "server" | "host-daemon";
}

interface ProcessLaunch {
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveLoggedProcessLaunch(
  args: SpawnLoggedProcessArgs,
): ProcessLaunch {
  const direct = { command: args.command, args: args.args, env: args.env };
  if (process.platform !== "darwin" || !isExecutable(MACOS_TASKPOLICY_PATH)) {
    return direct;
  }
  const launch = hostToolchain.command(args.command, args.args, {
    cwd: process.cwd(),
    env: args.env,
  });
  if (!isExecutable(launch.command)) return direct;
  return {
    command: MACOS_TASKPOLICY_PATH,
    args: ["-a", launch.command, ...launch.args],
    env: launch.env,
  };
}

function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function keepLastBytes(path: string, maxBytes: number): void {
  const size = fileSize(path);
  if (size <= maxBytes) return;
  const tail = Buffer.alloc(maxBytes);
  const fd = openSync(path, "r");
  let bytesRead: number;
  try {
    bytesRead = readSync(fd, tail, 0, maxBytes, size - maxBytes);
  } finally {
    closeSync(fd);
  }
  writeFileSync(path, tail.subarray(0, bytesRead), { mode: 0o600 });
}

export function spawnLoggedProcess(args: SpawnLoggedProcessArgs): ChildProcess {
  mkdirSync(args.logDir, { recursive: true });
  const logPath = join(args.logDir, `${args.logName}-stdio.log`);
  const previousLogPath = join(args.logDir, `${args.logName}-stdio.1.log`);
  if (fileSize(logPath) > MAX_STDIO_LOG_BYTES) {
    renameSync(logPath, previousLogPath);
  }
  keepLastBytes(previousLogPath, MAX_STDIO_LOG_BYTES);
  const launch = resolveLoggedProcessLaunch(args);
  const fd = openSync(logPath, "a", 0o600);
  try {
    return spawn(launch.command, launch.args, {
      cwd: process.cwd(),
      env: launch.env,
      stdio: args.ipc === true ? ["ignore", fd, fd, "ipc"] : ["ignore", fd, fd],
    });
  } finally {
    closeSync(fd);
  }
}
