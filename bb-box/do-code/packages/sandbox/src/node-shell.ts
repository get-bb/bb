import {
  type ChildProcess,
  type SpawnOptions,
  spawn,
} from "node:child_process";
import { stat } from "node:fs/promises";
import type { Writable } from "node:stream";

/**
 * The script a shell is given to run the command it is handed on fd 3: read whole, then run by
 * `eval` in the same shell, with fd 3 closed for it. The same as `shell -c command` in everything
 * a command can see (no positional parameters, `$0`, exit code, the lines its messages name), but
 * the command's text is in no process's arguments: those are what `pkill -f` and `pgrep -f`
 * match, and `pkill -f "vite"` run as `bash -c` killed the shell running it, with 143.
 */
export const RUN_FROM_FD3 = 'eval "$(cat <&3)" 3<&-';

export type ShellSpawnOptions = Omit<SpawnOptions, "stdio"> & {
  /** stdin, stdout and stderr, as `spawn` takes them. Default: three pipes. */
  readonly stdio?: readonly ("pipe" | "ignore" | "inherit" | number)[];
};

/**
 * `shell -c command` with the command out of the arguments (`RUN_FROM_FD3`). On Windows, where
 * a Unix shell may not see a descriptor past the first three, the command is passed as before.
 */
export function spawnShell(
  shell: string,
  command: string,
  options: ShellSpawnOptions = {},
): ChildProcess {
  const stdio = [...(options.stdio ?? ["pipe", "pipe", "pipe"])].slice(0, 3);
  if (process.platform === "win32")
    return spawn(shell, ["-c", command], { ...options, stdio });
  const child = spawn(shell, ["-c", RUN_FROM_FD3], {
    ...options,
    stdio: [...stdio, "pipe"],
  });
  const script = child.stdio[3] as Writable | null | undefined;
  if (script) {
    // A shell that is gone before it read the command closes the pipe: that is its exit to report.
    script.on("error", () => {});
    script.end(command);
  }
  return child;
}

/**
 * What is wrong with `cwd` as the directory a command starts in, in words, or undefined where
 * nothing is. Node reports a missing one as the shell missing ("spawn sh ENOENT").
 */
export async function workingDirectoryProblem(
  cwd: string,
): Promise<string | undefined> {
  try {
    const stats = await stat(cwd);
    return stats.isDirectory()
      ? undefined
      : `The working directory ${cwd} is not a directory.`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return `The working directory ${cwd} does not exist.`;
    }
    if (code === "EACCES")
      return `The working directory ${cwd} cannot be entered: permission denied.`;
    return undefined;
  }
}

/** Why a command could not be started, in words: its working directory where that is why. */
export async function startFailure(error: Error, cwd: string): Promise<string> {
  return (
    (await workingDirectoryProblem(cwd).catch(() => undefined)) ??
    `Could not start the command: ${error.message}`
  );
}
