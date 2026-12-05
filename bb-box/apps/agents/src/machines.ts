/**
 * Agents' way to the Machines app (`app.bb.machines`): a computer there, as today's `Sandbox`,
 * so that the tools, credentials and commands that work on a sandbox work on it unchanged.
 * The connector threads get their computer from in bb box (`AGENTS_SANDBOX=machines`).
 *
 * Every call goes through the platform to Machines, for the member Agents names from its own
 * records: in a thread, the person who created it, the only one who makes it act. Machines decides
 * whether that member may use the computer, and says so in words when not.
 *
 * - `exec` is a run: `exec.start` with an id of the call's own, then `exec.follow`, at most 25 s
 *   a call; a stopped call cancels it.
 * - `fs` is `files.*`: a folder read page by page, a file over 1 MiB read as one snapshot in
 *   chunks and written staged in parts.
 * - `jobs(scope)` is `jobs.*`, the scope Agents' own key (a thread's id); a long wait is
 *   followed 25 s a call, with `early` when someone reads the output as it comes.
 * - `terminals(scope)` is `terminals.*`, the scope a thread's id as for jobs.
 * - `flush` has nothing to do: every change is on the computer when it is answered.
 */
import { BbError, call } from "@bb-box/app-kit";
import { definePlugin, OpError } from "@bb-box/agents-plugin";
import type {
  HeldComputer,
  HeldComputers,
} from "@bb-box/agents-builtin-plugins/machines/connector.ts";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { machines } from "@bb-box/agents-builtin-plugins/machines/contract.ts";
import { HELD_COMPUTER } from "@bb-box/agents-builtin-plugins/machines/providers.ts";
import {
  type DirectoryEntry,
  type ExecOptions,
  type ExecOutcome,
  type JobFollowed,
  type JobFollowOptions,
  JobConnectionLost,
  type Sandbox,
  SandboxError,
  type SandboxErrorCode,
  type SandboxJobs,
  type SandboxTerminals,
} from "@bb-box/agents-sandbox";
import { createHash, randomUUID } from "node:crypto";
import { machinesApi } from "../../machines/src/api.ts";

type Api = typeof machinesApi;
type Op = keyof Api["operations"] & string;

/** The most Machines waits in one call; a longer wait is several. */
const STEP_MS = 25_000;
const FILE_PART = 1024 * 1024;

const FILE_CODES: Record<string, SandboxErrorCode> = {
  NoFile: "not_found",
  NotADirectory: "not_directory",
  IsADirectory: "is_directory",
  PermissionDenied: "permission_denied",
  ReadOnly: "permission_denied",
  FileRefused: "invalid",
  FileFailed: "unknown",
  TooLarge: "invalid",
};

export type MachineSandboxOptions = {
  /** The machine's id in Machines. */
  readonly machine: string;
  /** Its home folder, as its daemon said. */
  readonly home: string;
  /** Who each call is for: the member Agents names now. */
  readonly member: () => Promise<string | undefined>;
};

/** A computer in Machines as a `Sandbox`. */
export function machineSandbox(options: MachineSandboxOptions): Sandbox {
  const { machine, home } = options;
  const ask = async <K extends Op>(
    op: K,
    input: Omit<Parameters<typeof call<Api, K>>[2], "machine">,
    path?: string,
  ) => {
    const member = await options.member();
    try {
      return await call(
        machinesApi,
        op,
        { machine, ...input } as never,
        member === undefined ? {} : { member },
      );
    } catch (error) {
      if (!(error instanceof BbError)) throw error;
      const code = FILE_CODES[error.name];
      if (path !== undefined && code !== undefined) {
        throw Object.assign(new SandboxError(code, error.message, path), {
          refusal: error.name,
        });
      }
      if (error.name === "Disconnected")
        throw new JobConnectionLost(error.message);
      throw new Error(error.message);
    }
  };
  const envOf = (env: Readonly<Record<string, string>> | undefined) =>
    env === undefined
      ? {}
      : { env: Object.entries(env).map(([name, value]) => ({ name, value })) };

  const exec = async (
    command: string,
    given: ExecOptions = {},
  ): Promise<ExecOutcome> => {
    const run = randomUUID();
    const { signal } = given;
    if (signal?.aborted) throw new Error("Command was aborted");
    const cancel = () => void ask("exec.cancel", { run }).catch(() => {});
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      let ran = await ask("exec.start", {
        run,
        command,
        ...(given.cwd === undefined ? {} : { cwd: given.cwd }),
        ...envOf(given.env),
        ...(given.timeoutMs === undefined
          ? {}
          : {
              timeoutMs: Math.min(
                Math.max(1, Math.round(given.timeoutMs)),
                600_000,
              ),
            }),
        waitMs: STEP_MS,
      });
      while (!ran.done) {
        if (signal?.aborted) throw new Error("Command was aborted");
        ran = await ask("exec.follow", { run, waitMs: STEP_MS });
      }
      if (signal?.aborted) throw new Error("Command was aborted");
      if (ran.output !== "") given.onOutput?.(ran.output);
      return {
        exitCode: ran.exitCode ?? 1,
        output: ran.output,
        timedOut: ran.timedOut === true,
      };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };

  const readFile = async (path: string): Promise<Uint8Array> => {
    try {
      return new Uint8Array(
        Buffer.from((await ask("files.read", { path }, path)).data, "base64"),
      );
    } catch (error) {
      if ((error as { refusal?: string }).refusal !== "TooLarge") throw error;
    }
    const { handle, size } = await ask("files.open", { path }, path);
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += FILE_PART) {
      const { data } = await ask(
        "files.chunk",
        { handle, offset, length: Math.min(FILE_PART, size - offset) },
        path,
      );
      bytes.set(Buffer.from(data, "base64"), offset);
    }
    return bytes;
  };
  const writeFile = async (path: string, data: Uint8Array) => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (bytes.length <= FILE_PART) {
      await ask("files.write", { path, data: bytes.toString("base64") }, path);
      return;
    }
    const { handle } = await ask(
      "files.stage",
      { path, size: bytes.length },
      path,
    );
    for (let seq = 0; seq * FILE_PART < bytes.length; seq++) {
      const part = bytes.subarray(seq * FILE_PART, (seq + 1) * FILE_PART);
      await ask(
        "files.part",
        { handle, seq, data: part.toString("base64") },
        path,
      );
    }
    await ask("files.commit", { handle }, path);
  };

  /**
   * Where the computer's program keeps the folders of jobs, as Machines lists it (in its own
   * folder on that computer, which Agents cannot name by itself): asked once, before the first
   * job is started or followed, so that a job's log can be named after.
   */
  let jobsDir: string | undefined;
  const knowJobsDir = async () => {
    if (jobsDir !== undefined) return;
    jobsDir =
      (await ask("get", {}).catch(() => undefined))?.jobsDir ?? undefined;
  };

  const jobs = (scope: string): SandboxJobs => {
    /** Follow for the whole wait, a step at a time, telling what it prints as it comes. */
    const following = async (
      first: (waitMs: number, early: boolean) => Promise<JobFollowed>,
      from: number,
      follow: JobFollowOptions,
      id: string,
    ): Promise<JobFollowed> => {
      await knowJobsDir();
      const until = Date.now() + Math.max(0, follow.waitMs);
      const early = follow.onOutput !== undefined;
      const left = () => Math.min(STEP_MS, Math.max(0, until - Date.now()));
      const removeUnder =
        follow.removeUnder === undefined
          ? {}
          : { removeUnder: follow.removeUnder };
      const abortable = <T>(work: Promise<T>) =>
        follow.signal === undefined
          ? work
          : new Promise<T>((resolve, reject) => {
              const abort = () => reject(new Error("Command was aborted"));
              if (follow.signal!.aborted) return abort();
              follow.signal!.addEventListener("abort", abort, { once: true });
              work
                .then(resolve, reject)
                .finally(() =>
                  follow.signal!.removeEventListener("abort", abort),
                );
            });
      let got = await abortable(first(left(), early));
      let output = got.output;
      if (got.output !== "") follow.onOutput?.(got.output);
      while (got.state === "running" && Date.now() < until) {
        got = await abortable(
          ask("jobs.follow", {
            scope,
            id,
            from: got.next,
            waitMs: left(),
            early,
            ...removeUnder,
          }) as Promise<JobFollowed>,
        );
        output += got.output;
        if (got.output !== "") follow.onOutput?.(got.output);
      }
      void from;
      return { ...got, output };
    };
    return {
      start: (job, follow) =>
        following(
          (waitMs, early) =>
            ask("jobs.start", {
              scope,
              id: job.id,
              command: job.command,
              ...(job.cwd === undefined ? {} : { cwd: job.cwd }),
              ...envOf(job.env),
              lifeMs: Math.max(1000, Math.round(job.lifeMs)),
              waitMs,
              early,
              ...(follow.removeUnder === undefined
                ? {}
                : { removeUnder: follow.removeUnder }),
            }) as Promise<JobFollowed>,
          0,
          follow,
          job.id,
        ).catch((error: unknown) => {
          // A start that was stopped is stopped on the computer too, even if it arrives later.
          if (follow.signal?.aborted)
            void ask("jobs.stop", { scope, id: job.id }).catch(() => {});
          throw error;
        }),
      follow: (id, follow) =>
        following(
          (waitMs, early) =>
            ask("jobs.follow", {
              scope,
              id,
              from: follow.from,
              waitMs,
              early,
              ...(follow.removeUnder === undefined
                ? {}
                : { removeUnder: follow.removeUnder }),
            }) as Promise<JobFollowed>,
          follow.from,
          follow,
          id,
        ),
      stop: async (id) => void (await ask("jobs.stop", { scope, id })),
      check: async (ids) => {
        const found: Awaited<ReturnType<SandboxJobs["check"]>> = {};
        for (let at = 0; at < ids.length; at += 100) {
          const { jobs } = await ask("jobs.check", {
            scope,
            ids: ids.slice(at, at + 100),
          });
          for (const { id, size, ...stands } of jobs) {
            found[id] =
              stands.state === "exited"
                ? {
                    state: "exited",
                    exitCode: stands.exitCode ?? 1,
                    timedOut: stands.timedOut === true,
                    ...(stands.ranMs === undefined
                      ? {}
                      : { ranMs: stands.ranMs }),
                    size,
                  }
                : { state: stands.state, size };
          }
        }
        return found;
      },
      remove: async (ids) => {
        for (let at = 0; at < ids.length; at += 100) {
          await ask("jobs.remove", { scope, ids: ids.slice(at, at + 100) });
        }
      },
      // Machines says on its topic `jobs` when each ends (main.ts follows it), and asks the
      // daemon again each time it connects.
      watch: async (ids) => {
        let watching = true;
        for (let at = 0; at < ids.length; at += 100) {
          const answer = await ask("jobs.watch", {
            scope,
            ids: ids.slice(at, at + 100),
          });
          watching &&= answer.watching;
        }
        return watching;
      },
      // Where the daemon keeps it: in its own folder, and Machines names the scope's folder for
      // (app, key). Asked before any job of this computer is started or followed.
      log: (id) =>
        `${jobsDir ?? `${home}/.bb-box/jobs`}/${createHash("sha256")
          .update(`${process.env["BB_APP"] ?? "agents"}\0${scope}`)
          .digest("hex")
          .slice(0, 32)}/${id}/output.log`,
    };
  };

  /** A terminal call, Machines' refusal said as Agents', in its words. */
  const terminal = async <K extends Op>(
    op: K,
    input: Omit<Parameters<typeof call<Api, K>>[2], "machine">,
  ) => {
    const member = await options.member();
    try {
      return await call(
        machinesApi,
        op,
        { machine, ...input } as never,
        member === undefined ? {} : { member },
      );
    } catch (error) {
      if (!(error instanceof BbError)) throw error;
      const code = (
        {
          NotFound: "not_found",
          Denied: "forbidden",
          Invalid: "invalid",
          ReadOnly: "conflict",
        } as Record<string, string>
      )[error.name];
      throw new OpError((code ?? "unavailable") as never, error.message);
    }
  };
  const terminals = (scope: string): SandboxTerminals => ({
    open: async (id, given) => {
      const env = envOf(given.env);
      return await terminal("terminals.open", {
        scope,
        id,
        cols: given.cols,
        rows: given.rows,
        ...(given.cwd === undefined ? {} : { cwd: given.cwd }),
        ...env,
      });
    },
    write: async (id, data) =>
      void (await terminal("terminals.write", { scope, id, data })),
    resize: async (id, cols, rows) =>
      void (await terminal("terminals.resize", { scope, id, cols, rows })),
    close: async (id) =>
      void (await terminal("terminals.close", { scope, id })),
    read: (id, from, waitMs) =>
      terminal("terminals.read", {
        scope,
        id,
        from,
        waitMs: Math.min(20_000, waitMs),
      }),
    list: async () => (await terminal("terminals.list", { scope })).terminals,
    release: async () => void (await terminal("terminals.release", { scope })),
  });

  return {
    id: `machines:${machine}`,
    home,
    capabilities: { realBinaries: true, network: true },
    exec,
    jobs,
    terminals,
    flush: async () => {},
    fs: {
      stat: async (path) =>
        (await ask("files.stat", { path }, path)).stat ?? undefined,
      list: async (path) => {
        const entries: DirectoryEntry[] = [];
        let after: string | undefined;
        for (;;) {
          const page = await ask(
            "files.list",
            { path, ...(after === undefined ? {} : { after }) },
            path,
          );
          entries.push(...page.entries);
          if (page.next === undefined) return entries;
          after = page.next;
        }
      },
      readFile,
      writeFile,
      mkdir: async (path, { recursive }) =>
        void (await ask("files.mkdir", { path, recursive }, path)),
      remove: async (path, { recursive, force }) =>
        void (await ask("files.remove", { path, recursive, force }, path)),
      rename: async (from, to) =>
        void (await ask("files.rename", { path: from, to }, from)),
      realpath: async (path) =>
        (await ask("files.realpath", { path }, path)).path,
    },
  };
}

/** Machines' refusal as Agents', in Machines' words. */
const refused = (error: unknown): never => {
  if (!(error instanceof BbError)) throw error;
  const code = (
    {
      NotFound: "not_found",
      Denied: "forbidden",
      Invalid: "invalid",
    } as Record<string, string>
  )[error.name];
  throw new OpError((code ?? "unavailable") as never, error.message);
};

type Listed = Awaited<ReturnType<typeof call<Api, "get">>>;
const heldOf = (one: Listed): HeldComputer => ({
  key: one.id,
  name: one.name,
  owner: one.owner!,
  shared: one.shared,
  sharedWith: one.sharedWith,
  sharing: one.sharing,
  readOnly: one.readOnly,
  online: one.online,
  ...(one.off === null ? {} : { off: one.off }),
  platform: one.platform,
  arch: one.arch,
  hostname: one.hostname,
  home: one.home,
  terminals: one.capabilities.terminals,
  daemon: one.daemon,
  createdAt: one.createdAt,
});

/**
 * The computers in Machines a member may see, as Machines lists them for her, beside the
 * machines Agents keeps. Pairing and looking after them is Machines' own page.
 */
const held: HeldComputers = {
  list: async (member) =>
    (await call(machinesApi, "list", {}, { member }).catch(refused)).machines
      // A computer an app enrolled for itself is not a person's to look after.
      .filter((one) => one.owner !== undefined)
      .map(heldOf),
};

/**
 * The connector `machines`: the computers in Machines a thread's starter may use, theirs first
 * (oldest first: for the workspace's owner that is the server's own computer, made when Machines
 * first started), then those shared with them, then the server's own where it is off
 * (`BB_MACHINES_SERVER_COMPUTER=0`), which is never given; none where there are none. The first is the one
 * the thread is given. Each is a person's own computer to Agents, as a computer paired with it
 * is, the server's no different. Each call is for the thread's creator, the only one who makes
 * it act; Machines says whether they may use the computer. A computer shared with a member is
 * for threads of that member's own.
 */
export const machinesAppPlugin = definePlugin({
  manifest: {
    id: "machines-app",
    name: "Computers in Machines",
    description: "The computers the Machines app holds.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const thread = bb.thread;
    // Only whoever created the thread makes it act (single player), so every call is theirs.
    const member = async () =>
      thread === null
        ? undefined
        : ((await thread.info()).createdBy ?? undefined);
    bb.add(machines.connector, {
      id: "machines",
      label: "A computer",
      description:
        "A person's own computer, with their files and logins on it, which the Machines app holds and reaches through its daemon.",
      traits: HELD_COMPUTER,
      realPrograms: true,
      open: (key, _actor, about) =>
        about?.home == null
          ? undefined
          : machineSandbox({ machine: key, home: about.home, member }),
      held,
      startersMachines: async (starter) => {
        // Asked to settle: the server's own computer, still starting, is waited for (at most
        // 20 s from its start) before a thread is found to have none.
        const { machines: listed } = await call(
          machinesApi,
          "list",
          { settle: true },
          { member: starter },
        );
        const known = listed.filter(
          (one) => one.home !== null && one.owner !== undefined,
        );
        // Theirs, then those shared with them: with everyone, or with them by name. One that is
        // off (the server's own, on a server set to run no commands there) comes last, and is
        // never the one a thread is given.
        const on = known.filter((one) => one.off === null);
        return [
          ...on.filter((one) => one.owner === starter),
          ...on.filter((one) => one.owner !== starter),
          ...known.filter((one) => one.off !== null),
        ].map((one) => ({
          key: one.id,
          name: one.name,
          home: one.home!,
          owner: one.owner!,
          shared: one.shared,
          readOnly: one.readOnly,
          online: one.online,
          ...(one.off === null ? {} : { off: one.off }),
        }));
      },
    });
  },
});
