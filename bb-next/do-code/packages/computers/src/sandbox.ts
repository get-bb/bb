import { within } from "@do-code/runtime";
import type { ActorStub } from "@do-code/runtime";
import {
  type DirectoryEntry,
  type ExecOptions,
  type ExecOutcome,
  type FileStat,
  type JobFollowed,
  type JobFollowOptions,
  JobConnectionLost,
  type JobState,
  JobsUnsupported,
  type Sandbox,
  SandboxError,
  type SandboxErrorCode,
  type SandboxFs,
} from "@do-code/sandbox";
import type { PreparedImage } from "@do-code/protocol";
import type { LinkStatus } from "./link-actor.ts";

/** Error codes of a paired computer, as the codes file tools understand. */
const CODES: Record<string, SandboxErrorCode> = {
  not_found: "not_found",
  not_directory: "not_directory",
  is_directory: "is_directory",
  permission_denied: "permission_denied",
  read_only: "permission_denied",
  invalid: "invalid",
};

/** A failure reaching or using a paired computer that is not about one file. */
export class ComputerUnavailable extends Error {}

export type ComputerSandboxOptions = {
  readonly id: string;
  /** The daemon's home directory, which relative paths resolve against. */
  readonly home: string;
  /** The computer's link actor. */
  readonly link: ActorStub;
};

/**
 * A paired computer as a sandbox: the same shape as the agent's own computer, so the same file and
 * shell tools work on it. Every call goes to the computer's link actor and on to its daemon.
 */
export function computerSandbox(options: ComputerSandboxOptions): Sandbox {
  const call = async (path: string, init: RequestInit, file?: string): Promise<Response> => {
    const response = await options.link.fetch(new Request(`http://computer${path}`, init));
    if (response.ok) return response;
    const failure = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    const message = failure.error ?? `The computer answered with an error (${response.status}).`;
    if (failure.code === "unsupported") throw new JobsUnsupported(message);
    if (failure.code === "disconnected") throw new JobConnectionLost(message);
    const code = failure.code === undefined ? undefined : CODES[failure.code];
    if (code !== undefined && file !== undefined) throw new SandboxError(code, message, file);
    throw new ComputerUnavailable(message);
  };
  const post = (path: string, body: unknown, file?: string) =>
    call(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      file,
    );
  const operate = async <T>(request: Record<string, unknown>): Promise<T> =>
    ((await (await post("/fs", request, String(request.path))).json()) as { value: T }).value;

  const fs: SandboxFs = {
    stat: async (path) => (await operate<FileStat | null>({ op: "stat", path })) ?? undefined,
    list: (path) => operate<DirectoryEntry[]>({ op: "list", path }),
    readFile: async (path) =>
      new Uint8Array(await (await post("/read", { path }, path)).arrayBuffer()),
    writeFile: async (path, data) => {
      await call(
        `/write?path=${encodeURIComponent(path)}`,
        // The bytes as they are, not a copy of them.
        { method: "POST", body: data as Uint8Array<ArrayBuffer> },
        path,
      );
    },
    mkdir: async (path, { recursive }) => void (await operate({ op: "mkdir", path, recursive })),
    remove: async (path, { recursive, force }) =>
      void (await operate({ op: "remove", path, recursive, force })),
    rename: async (from, to) => void (await operate({ op: "rename", path: from, to })),
    realpath: (path) => operate<string>({ op: "realpath", path }),
    readImage: async (path, limits) => {
      try {
        const { value } = (await (await post("/image", { path, ...limits }, path)).json()) as {
          value: PreparedImage | null;
        };
        return value ?? undefined;
      } catch (error) {
        // A daemon from before it could: the picture is read as it is.
        if (error instanceof JobsUnsupported) return undefined;
        throw error;
      }
    },
  };

  return {
    id: `computer:${options.id}`,
    home: options.home,
    capabilities: { realBinaries: true, network: true },
    fs,
    flush: async () => {},
    // The daemon keeps jobs itself, and nothing of what one prints arrives before the answer.
    jobs(scope) {
      // The link gives the daemon as long as the request waits and two minutes more, and a
      // connection that dropped two minutes to come back, then fails it in words itself. A
      // link that says nothing at all, which that cannot cover, is waited for a minute beyond
      // that: never less than a command was given.
      // A wait that is stopped ends at once, the job itself running on: stopping it is `stop`.
      const ask = <T>(request: Record<string, unknown>, signal?: AbortSignal): Promise<T> =>
        abortable(
          () =>
            within(
              (typeof request.waitMs === "number" ? request.waitMs : 0) + JOB_ANSWER_MS,
              "The computer's link did not answer about the command in time. The command may still be running there: look at it before running it again.",
              async () =>
                ((await (await post("/job", { scope, ...request })).json()) as { value: T }).value,
            ),
          signal,
        );
      const following = (follow: JobFollowOptions) => ({
        waitMs: follow.waitMs,
        ...(follow.removeUnder === undefined ? {} : { removeUnder: follow.removeUnder }),
      });
      const told = (follow: JobFollowOptions) => (followed: JobFollowed) => {
        if (followed.output !== "") follow.onOutput?.(followed.output);
        return followed;
      };
      return {
        start: (job, follow) =>
          ask<JobFollowed>(
            {
              op: "start",
              job: job.id,
              command: job.command,
              cwd: job.cwd,
              env: job.env,
              lifeMs: job.lifeMs,
              ...following(follow),
            },
            follow.signal,
          ).then(told(follow)),
        follow: (id, follow) =>
          ask<JobFollowed>(
            { op: "follow", job: id, from: follow.from, ...following(follow) },
            follow.signal,
          ).then(told(follow)),
        stop: async (id) => void (await ask({ op: "stop", job: id })),
        check: (ids) =>
          ids.length === 0
            ? Promise.resolve({})
            : ask<Record<string, JobState & { size: number }>>({ op: "check", jobs: [...ids] }),
        remove: async (ids) =>
          void (ids.length > 0 && (await ask({ op: "remove", jobs: [...ids] }))),
        watch: async (ids) =>
          ids.length === 0
            ? true
            : (await ask<{ watching?: boolean }>({ op: "watch", jobs: [...ids] })).watching ===
              true,
        log: (id) =>
          `${options.home}/.do-code/jobs/${scope.replace(/[^A-Za-z0-9_-]/g, "_")}/${id}/output.log`,
      };
    },
    async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecOutcome> {
      // A call that is stopped does not wait for the computer, and tells its daemon to end the
      // command; one that was stopped already starts none.
      const signal = execOptions.signal;
      const requestId = crypto.randomUUID();
      return abortable(
        async () => {
          const response = await post("/exec", {
            command,
            cwd: execOptions.cwd,
            env: execOptions.env,
            timeoutMs: execOptions.timeoutMs,
            requestId,
          });
          const result = (await response.json()) as {
            stdout: string;
            stderr: string;
            exitCode: number;
          };
          const output = result.stdout + result.stderr;
          if (!signal?.aborted && output !== "") execOptions.onOutput?.(output);
          // The daemon kills a command at its deadline and reports the conventional exit code.
          return { exitCode: result.exitCode, output, timedOut: result.exitCode === 124 };
        },
        signal,
        // Not waited for: a computer that cannot be reached must not hold the caller.
        () => void post("/cancel", { id: requestId }).catch(() => {}),
      );
    },
  };
}

/** Stop waiting when `signal` aborts, even where the transport cannot be interrupted. */
function abortable<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
  onAbort?: () => void,
): Promise<T> {
  if (signal === undefined) return work();
  if (signal.aborted) return Promise.reject(new Error("Command was aborted"));
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      reject(new Error("Command was aborted"));
      onAbort?.();
    };
    signal.addEventListener("abort", abort, { once: true });
    const done = () => signal.removeEventListener("abort", abort);
    let working: Promise<T>;
    try {
      working = work();
    } catch (error) {
      done();
      return reject(error);
    }
    working.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error);
      },
    );
  });
}

/**
 * How long past its own wait a request about a job is given before the link is given up on:
 * the link's two minutes for an answer, its two minutes for a dropped connection to come back
 * (see `LinkCore`), and one more.
 */
export const JOB_ANSWER_MS = 300_000;

/** How long a machine's link is waited for to say whether its daemon is connected. */
const LINK_STATUS_WAIT_MS = 15_000;

export async function linkStatus(
  link: ActorStub,
  waitMs = LINK_STATUS_WAIT_MS,
): Promise<LinkStatus> {
  return within(
    waitMs,
    `The machine's link did not say whether it is connected within ${Math.round(waitMs / 1000)} s.`,
    async (signal) => {
      const response = await link.fetch(new Request("http://computer/status", { signal }));
      return (await response.json()) as LinkStatus;
    },
  );
}
