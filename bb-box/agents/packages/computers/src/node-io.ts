import { promises as fs } from "node:fs";
import * as path from "node:path";
import { EXEC_STDIO_CAP, type RemoteFileStat } from "@bb-box/agents-protocol";
import {
  spawnShell,
  startFailure,
  workingDirectoryProblem,
} from "@bb-box/agents-sandbox/node-shell";
import type { DaemonIO } from "./daemon-core.ts";
import * as http from "node:http";
import { prepareImageWithTools } from "./node-image-tools.ts";
import { nodeJobs } from "./node-jobs.ts";
import { nodePty, ptyBacking } from "./node-pty.ts";

export { joinedPath, loginPath, pathBetweenMarks } from "./login-path.ts";
export { ptyBacking } from "./node-pty.ts";
export { prepareImage } from "./node-image.ts";
import { TerminalBook } from "./terminals.ts";

export type NodeDaemonIOOptions = {
  /** Where relative paths and commands start. */
  readonly home: string;
  /**
   * The daemon's own folder (its config's): its jobs' folders are kept in it (`jobs/`), and the
   * record of those it started, which are the ones it stops when told to stop everything.
   */
  readonly dir: string;
  readonly audit: (entry: Record<string, unknown>) => void;
  /** The shell commands run in. Default `bash`, falling back to `sh` where bash is missing. */
  readonly shell?: string;
};

/** How many entries of a directory being listed are looked at together. */
const LIST_AT_ONCE = 64;

function describe(stats: import("node:fs").Stats): RemoteFileStat {
  return {
    kind: stats.isSymbolicLink()
      ? "symlink"
      : stats.isDirectory()
        ? "directory"
        : "file",
    size: stats.size,
    mtimeMs: stats.mtimeMs,
  };
}

/** The daemon's effects on a real machine, through Node. */
export function nodeDaemonIO(options: NodeDaemonIOOptions): DaemonIO {
  const resolve = (target: string) => {
    const expanded =
      target === "~"
        ? options.home
        : target.startsWith("~/")
          ? path.join(options.home, target.slice(2))
          : target;
    return path.isAbsolute(expanded)
      ? expanded
      : path.join(options.home, expanded);
  };
  const jobs = nodeJobs({
    home: options.home,
    shell: options.shell,
    resolve,
    root: path.join(options.dir, "jobs"),
    record: path.join(options.dir, "jobs-started"),
  });
  return {
    jobs,
    stopJobs: (why) => jobs.stopAll(why),
    ...(ptyBacking() === "none"
      ? {}
      : {
          terminals: new TerminalBook({
            spawn: (pty) =>
              nodePty({
                ...pty,
                home: options.home,
                ...(pty.cwd === undefined ? {} : { cwd: resolve(pty.cwd) }),
              }),
          }),
        }),
    http(request) {
      return new Promise((done, failed) => {
        const outgoing = http.request(
          {
            host: "127.0.0.1",
            port: request.port,
            method: request.method,
            path: request.path,
            // The server on the port is addressed as it would be from the machine itself.
            headers: [
              ["host", `localhost:${request.port}`],
              ...request.headers,
            ].flat(),
            signal: request.signal,
          },
          (incoming) => {
            const headers: [string, string][] = [];
            for (let at = 0; at + 1 < incoming.rawHeaders.length; at += 2) {
              headers.push([
                incoming.rawHeaders[at]!,
                incoming.rawHeaders[at + 1]!,
              ]);
            }
            done({
              status: incoming.statusCode ?? 502,
              headers,
              body: incoming,
            });
          },
        );
        outgoing.on("error", failed);
        if (request.body === null) return outgoing.end();
        void (async () => {
          try {
            for await (const bytes of request.body!) {
              if (!outgoing.write(bytes))
                await new Promise((drained) => outgoing.once("drain", drained));
            }
            outgoing.end();
          } catch (error) {
            outgoing.destroy(error as Error);
          }
        })();
      });
    },
    async exec(command, execOptions) {
      if (execOptions.signal?.aborted)
        return { stdout: "", stderr: "Command aborted.", exitCode: 130 };
      const cwd =
        execOptions.cwd === undefined ? options.home : resolve(execOptions.cwd);
      // Node says a missing directory is a missing shell ("spawn sh ENOENT"): it is said here.
      const problem = await workingDirectoryProblem(cwd);
      if (problem !== undefined)
        return { stdout: "", stderr: problem, exitCode: 1 };
      return new Promise((done) => {
        // Its own process group, so a timeout stops the command's children too. The command
        // is not among its arguments, where `pkill -f` in it would find its own shell.
        const child = spawnShell(options.shell ?? "bash", command, {
          cwd,
          env: { ...process.env, ...execOptions.env },
          detached: true,
        });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (exitCode: number, message?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          execOptions.signal?.removeEventListener("abort", abort);
          stdout += decoders.stdout.decode();
          stderr += decoders.stderr.decode();
          // A child that left the process group may hold the pipes open after the shell is
          // gone, so a deadline or a cancel never waits for them to close.
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          done({
            stdout,
            stderr: message ? `${stderr}\n${message}`.trim() : stderr,
            exitCode,
          });
        };
        const stop = (exitCode: number, message: string) => {
          try {
            if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
          } catch {
            // Already gone.
          }
          finish(exitCode, message);
        };
        const abort = () => stop(130, "Command aborted.");
        const timer = setTimeout(
          () =>
            stop(
              124,
              `Stopped after the ${Math.round(execOptions.timeoutMs / 1000)}s time limit.`,
            ),
          execOptions.timeoutMs,
        );
        // Streaming decoders, so a character split across two chunks is not garbled.
        const decoders = {
          stdout: new TextDecoder(),
          stderr: new TextDecoder(),
        };
        child.stdout!.on("data", (chunk: Uint8Array) => {
          if (stdout.length < EXEC_STDIO_CAP)
            stdout += decoders.stdout.decode(chunk, { stream: true });
        });
        child.stderr!.on("data", (chunk: Uint8Array) => {
          if (stderr.length < EXEC_STDIO_CAP)
            stderr += decoders.stderr.decode(chunk, { stream: true });
        });
        child.on(
          "error",
          (error) =>
            void startFailure(error, cwd).then((why) => finish(1, why)),
        );
        // A shell that never started is answered for by its error, which "close" follows.
        child.on(
          "close",
          (code) => child.pid !== undefined && finish(code ?? 1),
        );
        execOptions.signal?.addEventListener("abort", abort, { once: true });
        if (execOptions.signal?.aborted) abort();
      });
    },
    async statSize(target) {
      try {
        const stats = await fs.stat(resolve(target));
        return stats.isFile() ? stats.size : null;
      } catch {
        return null;
      }
    },
    readFile: async (target) =>
      new Uint8Array(await fs.readFile(resolve(target))),
    async writeFile(target, bytes) {
      const full = resolve(target);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, bytes);
    },
    async stat(target) {
      try {
        return describe(await fs.lstat(resolve(target)));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return null;
        throw error;
      }
    },
    async list(target) {
      const full = resolve(target);
      const names = await fs.readdir(full);
      const entries: (RemoteFileStat & { name: string })[] = [];
      // Looked at a batch at a time, not one by one: a big directory is thousands of entries.
      for (let at = 0; at < names.length; at += LIST_AT_ONCE) {
        const batch = await Promise.all(
          names.slice(at, at + LIST_AT_ONCE).map((name) =>
            fs.lstat(path.join(full, name)).then(
              (stats) => ({ name, ...describe(stats) }),
              // Removed between listing and looking: left out.
              () => undefined,
            ),
          ),
        );
        for (const entry of batch) if (entry !== undefined) entries.push(entry);
      }
      return entries;
    },
    realpath: (target) => fs.realpath(resolve(target)),
    mkdir: async (target, recursive) =>
      void (await fs.mkdir(resolve(target), { recursive })),
    async remove(target, { recursive, force }) {
      const full = resolve(target);
      // `rm` refuses a directory unless recursive; an empty one is removed as `rmdir` would.
      if (!recursive) {
        const stats = await fs.lstat(full).catch((error) => {
          if (force && (error as NodeJS.ErrnoException).code === "ENOENT")
            return null;
          throw error;
        });
        if (stats === null) return;
        if (stats.isDirectory()) return fs.rmdir(full);
      }
      await fs.rm(full, { recursive, force });
    },
    rename: (from, to) => fs.rename(resolve(from), resolve(to)),
    // Pure JavaScript, and for what that cannot decode, a program the machine has.
    prepareImage: prepareImageWithTools,
    audit: options.audit,
  };
}
