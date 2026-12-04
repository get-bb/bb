import { mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import {
  type ExecOptions,
  type ExecOutcome,
  type Sandbox,
  SandboxError,
} from "../index.ts";
import { shellJobs } from "../jobs.ts";
import { spawnShell, workingDirectoryProblem } from "../node-shell.ts";
import { shellFs } from "../shell-fs.ts";

export type LocalSandboxOptions = {
  /** The directory that is the machine's home. Created if it is not there. */
  readonly home: string;
  /** Equal ids see the same files. Default: the home directory. */
  readonly id?: string;
};

/**
 * A machine that is this very computer: commands run as the server's own user, starting in one
 * directory, through `sh`. It isolates nothing, so it is for a deployment whose operator and
 * whose people are the same party: a self-hosted server, or a dedicated one.
 */
export function localSandbox(options: LocalSandboxOptions): Sandbox {
  const { home } = options;
  mkdirSync(home, { recursive: true });
  const exec = async (
    command: string,
    options: ExecOptions = {},
  ): Promise<ExecOutcome> => {
    const cwd = options.cwd ?? home;
    // Node says a missing directory is a missing shell ("spawn sh ENOENT"): it is said here.
    const problem = await workingDirectoryProblem(cwd);
    if (problem !== undefined) {
      options.onOutput?.(`${problem}\n`);
      return { exitCode: 1, output: `${problem}\n`, timedOut: false };
    }
    return new Promise((resolve, reject) => {
      // Its own process group, so a timeout or abort stops the command's children too. The
      // command is not among its arguments, where `pkill -f` in it would find its own shell.
      const child = spawnShell("sh", command, {
        cwd,
        env: { ...process.env, ...options.env },
        detached: true,
      });
      const kill = () => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      };
      options.signal?.addEventListener("abort", kill, { once: true });
      let output = "";
      let timedOut = false;
      const timer =
        options.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              kill();
            }, options.timeoutMs);
      const collect = (chunk: Buffer) => {
        output += chunk.toString();
        options.onOutput?.(chunk.toString());
      };
      child.stdout!.on("data", collect);
      child.stderr!.on("data", collect);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: timedOut ? 124 : (code ?? 1), output, timedOut });
      });
    });
  };
  const node = async <T>(path: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new SandboxError(
        code === "ENOENT"
          ? "not_found"
          : code === "EISDIR"
            ? "is_directory"
            : code === "ENOTDIR"
              ? "not_directory"
              : "unknown",
        (error as Error).message,
        path,
      );
    }
  };
  return {
    id: options.id ?? `local:${home}`,
    home,
    capabilities: { realBinaries: true, network: true },
    exec,
    jobs: (scope) => shellJobs({ exec, home }, scope),
    flush: async () => {},
    fs: shellFs(exec, {
      readFile: (path) =>
        node(path, async () => new Uint8Array(await readFile(path))),
      writeFile: (path, data) => node(path, () => writeFile(path, data)),
    }),
  };
}
