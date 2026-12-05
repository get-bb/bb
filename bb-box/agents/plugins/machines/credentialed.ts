import type {
  JobFollowed,
  JobFollowOptions,
  Sandbox,
  SandboxFs,
  SandboxJobs,
} from "@bb-box/agents-sandbox";
import type { Given } from "../credentials/contract.ts";
import { digest } from "../credentials/crypto.ts";
import { layEnv } from "../credentials/env.ts";
import { type Masker, streamMasker } from "../credentials/mask.ts";
import { DeadlineError, within } from "@bb-box/agents-runtime";
import { stopIfAborted } from "./stopping.ts";

export type CredentialedOptions = {
  /** What the thread may have on this machine now. Nothing, where no store is offered. */
  give(): Promise<Given>;
  /** The masker for what comes back, or undefined where there is nothing to mask. */
  mask(): Promise<Masker | undefined>;
  /** What was written to this machine for this thread: each file's path and a digest of it. */
  written: {
    get(): Promise<Record<string, string>>;
    set(next: Record<string, string>): Promise<void>;
  };
  /** Whether the machine has real programs, `chmod` among them. */
  chmod: boolean;
  warn(message: string, error: unknown): void;
  /** How long the stored credentials, and what to mask, are each waited for. Default: 30 s. */
  waitMs?: number;
};

const WAIT_MS = 30_000;

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * A machine as a thread works on it once credentials are stored: the one place every command
 * and every file operation passes on its way to a machine, so what is said here holds for the
 * file tools, `bash`, a command left running, and what another plugin runs there.
 *
 * Env items are added to the environment of each command and are never written down. File
 * items are written into the machine's home before the first thing the thread does there, and
 * again when one has changed: a digest of each is kept, so that it is not rewritten at every
 * call. What a command prints is masked as it arrives and when it ends.
 */
export function withCredentials(
  sandbox: Sandbox,
  options: CredentialedOptions,
): Sandbox {
  let known: Record<string, string> | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const waitMs = options.waitMs ?? WAIT_MS;
  const seconds = Math.round(waitMs / 1000);

  const place = async (file: Given["files"][number]) => {
    const absolute = `${sandbox.home.replace(/\/+$/, "")}/${file.path.slice(2)}`;
    const folder = absolute.slice(0, absolute.lastIndexOf("/"));
    await sandbox.fs.mkdir(folder, { recursive: true });
    await sandbox.fs.writeFile(
      absolute,
      new TextEncoder().encode(file.content),
    );
    // A shell without chmod has no other users to keep out.
    if (options.chmod) {
      await sandbox.exec(`chmod ${file.mode.toString(8)} ${quote(absolute)}`);
    }
  };

  /** Have the files in place, and say what goes in a command's environment. */
  const ready = (): Promise<Record<string, string>> => {
    const link = async () => {
      let given: Given;
      try {
        given = await within(
          waitMs,
          `This thread's stored credentials were not handed over within ${seconds} s, so nothing was run on the machine. Try again.`,
          options.give(),
        );
      } catch (error) {
        // Not answered at all is not the same as answered with nothing: the call fails, and
        // says so, where running without them would fail later for a reason nobody could see.
        if (error instanceof DeadlineError) throw error;
        // The command still runs, without them: its own failure will say what was missing.
        options.warn("Stored credentials could not be read", error);
        return {};
      }
      known ??= await options.written.get();
      const next: Record<string, string> = {};
      let changed = Object.keys(known).length !== given.files.length;
      for (const file of given.files) {
        const now = await digest(`${file.mode}\n${file.content}`);
        if (known[file.path] !== now) {
          try {
            await place(file);
            changed = true;
          } catch (error) {
            options.warn(
              `A stored file could not be written (${file.path})`,
              error,
            );
            continue;
          }
        }
        next[file.path] = now;
      }
      // A file that is no longer given (its item was removed) is taken off the machine again.
      for (const path of Object.keys(known)) {
        if (path in next) continue;
        try {
          await sandbox.fs.remove(
            `${sandbox.home.replace(/\/+$/, "")}/${path.slice(2)}`,
            {
              recursive: false,
              force: true,
            },
          );
        } catch (error) {
          options.warn(
            `A stored file that is no longer given could not be removed (${path})`,
            error,
          );
        }
      }
      if (changed) {
        await options.written.set(next);
        known = next;
        await sandbox.flush();
      }
      return given.env;
    };
    // The whole of it has a limit too, files written to the machine included: every later
    // command and file operation of the thread on this machine waits its turn behind this
    // one, and one that never ended would hold them all for as long as the thread is loaded.
    const mine = turn.then(() =>
      within(
        waitMs * 2,
        `This thread's stored credentials were not in place on the machine within ${seconds * 2} s, so nothing was run there. Try again.`,
        link(),
      ),
    );
    // One at a time: two calls that start together write each file once.
    turn = mine.catch(() => undefined);
    return mine;
  };

  const masker = async () => {
    try {
      const mask = await within(
        waitMs,
        `What to hide in this thread's output was not answered within ${seconds} s, so nothing was run on the machine. Try again.`,
        options.mask(),
      );
      return mask === undefined || mask.count === 0 ? undefined : mask;
    } catch (error) {
      // Running it unmasked could put a stored secret into the conversation.
      if (error instanceof DeadlineError) throw error;
      options.warn("Stored values could not be masked", error);
      return undefined;
    }
  };

  /** Mask what arrives in pieces, and give back how to let go of what was held at the end. */
  const streamed = (
    mask: Masker | undefined,
    onOutput: ((text: string) => void) | undefined,
  ) => {
    if (mask === undefined || onOutput === undefined)
      return { onOutput, end: () => {} };
    const stream = streamMasker(mask);
    return {
      onOutput: (text: string) => {
        const safe = stream.push(text);
        if (safe !== "") onOutput(safe);
      },
      end: () => {
        const rest = stream.flush();
        if (rest !== "") onOutput(rest);
      },
    };
  };

  const fs = new Proxy(sandbox.fs, {
    get(inner, name) {
      const member = inner[name as keyof SandboxFs] as unknown;
      if (typeof member !== "function") return member;
      return async (...args: unknown[]) => {
        await ready();
        return (member as (...given: unknown[]) => unknown).apply(inner, args);
      };
    },
  });

  const jobs = (scope: string): SandboxJobs => {
    const inner = sandbox.jobs!(scope);
    const followed = async (
      follow: JobFollowOptions,
      run: (follow: JobFollowOptions) => Promise<JobFollowed>,
    ): Promise<JobFollowed> => {
      const mask = await masker();
      const { onOutput, end } = streamed(mask, follow.onOutput);
      const { onOutput: _plain, ...rest } = follow;
      const result = await run({
        ...rest,
        ...(onOutput === undefined ? {} : { onOutput }),
      });
      end();
      return mask === undefined
        ? result
        : { ...result, output: mask(result.output) };
    };
    return {
      start: async (job, follow) => {
        const env = layEnv(await ready(), job.env);
        const { env: _env, ...rest } = job;
        return followed(follow, (options) => {
          // Placing what is stored took a moment, and the call may have been stopped in it.
          // Whoever stops a call stops its command, which the machine has not heard of yet:
          // started now, it would run with nobody left to end it.
          stopIfAborted(follow.signal);
          return inner.start(
            { ...rest, ...(Object.keys(env).length > 0 ? { env } : {}) },
            options,
          );
        });
      },
      follow: (id, follow) =>
        followed(follow, (options) =>
          inner.follow(id, { ...options, from: follow.from }),
        ),
      stop: (id) => inner.stop(id),
      check: (ids) => inner.check(ids),
      remove: (ids) => inner.remove(ids),
      log: (id) => inner.log(id),
      ...(inner.watch === undefined
        ? {}
        : { watch: (ids) => inner.watch!(ids) }),
    };
  };

  return {
    id: sandbox.id,
    home: sandbox.home,
    capabilities: sandbox.capabilities,
    fs,
    exec: async (command, given = {}) => {
      const env = layEnv(await ready(), given.env);
      const mask = await masker();
      const { onOutput, end } = streamed(mask, given.onOutput);
      const { env: _env, onOutput: _plain, ...rest } = given;
      stopIfAborted(given.signal);
      const outcome = await sandbox.exec(command, {
        ...rest,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(onOutput === undefined ? {} : { onOutput }),
      });
      end();
      return mask === undefined
        ? outcome
        : { ...outcome, output: mask(outcome.output) };
    },
    ...(sandbox.jobs === undefined ? {} : { jobs }),
    flush: () => sandbox.flush(),
    ...(sandbox.destroy === undefined
      ? {}
      : { destroy: () => sandbox.destroy!() }),
  };
}
