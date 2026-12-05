/**
 * Every operation of `app.bb.machines`, and who may do what (machines-plan.md, section 3, for a
 * computer someone enrolled; the server's own computer is one of them and has no rule of its own).
 *
 * - Seen by a member: theirs, those shared with everyone, and those of the app asking. Seen by an
 *   app as itself: its own.
 * - Commands, files and jobs: for an app's backend acting for a member who may see the machine
 *   (`via: app` with a member). A page's call is refused: it goes through its app. An app as
 *   itself may only stop and remove jobs on its own machines. A run, a job, a terminal and a
 *   file handle are the member's they were started for (`work.ts`).
 * - Changed (renamed, shared, made read-only) by the member it belongs to, or its app; deleted by
 *   them, or by the owner if it is shared.
 * - Read-only (its record, or its daemon's own `--read-only`) refuses commands and every change.
 *
 * Runs (`exec.*`) are kept in memory: after Machines starts again one is `Lost`. Jobs are the
 * daemon's, kept on the machine. Nothing here logs an input, an environment or an output.
 */
import {
  AppError,
  type AppCaller,
  type Caller,
  type Handlers,
  members,
} from "@bb-box/app-kit";
import { RemoteError } from "@bb-box/agents-computers/link";
import { Context, Effect, Layer } from "effect";
import { pairingCode } from "./code.ts";
import { LIMITS, type MachinesApi } from "./api.ts";
import { Links, slug } from "./links.ts";
import { offWords, ServerComputer } from "./server-computer.ts";
import { Settings } from "./settings.ts";
import { type MachineRow, newId, sha256, Store } from "./store.ts";
import { seers, tell } from "./told.ts";
import { type Run, Work } from "./work.ts";

type Who = Caller | AppCaller;

/** A member has at most this many computers, paired or enrolled. */
const MAX_COMPUTERS_PER_MEMBER = 20;
/** Wrong pairing codes a member may give in a minute before more are refused. */
const MAX_WRONG_CODES = 5;
/** How long a run's end, and a handle, are kept after the last look. */
const KEEP_MS = 60_000;
/** A stop that came before its start is remembered this long. */
const STOP_MARK_MS = 10 * 60_000;
/** Followed with `early`, a job is looked at this often. */
const EARLY_STEP_MS = 1000;
/** A job's record is kept this long, past any job's life. */
const JOB_RECORD_MS = 8 * 24 * 60 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The error a daemon's refusal is answered with. */
const fromRemote = (error: unknown): never => {
  if (error instanceof AppError) throw error;
  if (!(error instanceof RemoteError)) throw error;
  const name = (
    {
      offline: "Unavailable",
      timeout: "Unavailable",
      disconnected: "Disconnected",
      aborted: "Cancelled",
      not_found: "NoFile",
      not_directory: "NotADirectory",
      is_directory: "IsADirectory",
      permission_denied: "PermissionDenied",
      invalid: "FileRefused",
      too_large: "TooLarge",
      io: "FileFailed",
      bad_request: "Invalid",
      read_only: "ReadOnly",
    } as const
  )[error.code];
  throw new AppError(name ?? "Unavailable", error.message);
};

/** The end of `text`, at most `LIMITS.outputBytes` of it, and how many bytes were left out. */
const tail = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= LIMITS.outputBytes) return { output: text, omitted: 0 };
  return {
    output: bytes.subarray(bytes.length - LIMITS.outputBytes).toString("utf8"),
    omitted: bytes.length - LIMITS.outputBytes,
  };
};

const envOf = (
  given: ReadonlyArray<{ name: string; value: string }> | undefined,
) => {
  if (given === undefined) return undefined;
  if (given.length > LIMITS.envEntries) {
    throw new AppError(
      "Invalid",
      `At most ${LIMITS.envEntries} variables may be given.`,
    );
  }
  let size = 0;
  for (const { name, value } of given) size += name.length + value.length;
  if (size > LIMITS.envBytes)
    throw new AppError("Invalid", "The variables given are too large.");
  return Object.fromEntries(given.map(({ name, value }) => [name, value]));
};

/** A scope as it is on the machine: no two apps' keys meet in a folder name. */
export const scopeOnMachine = (app: string, key: string) => {
  if (!/^[A-Za-z0-9._~-]{1,100}$/.test(key))
    throw new AppError("Invalid", "That is not a scope.");
  return sha256(`${app}\0${key}`).slice(0, 32);
};

/** A terminal scope on the machine: the member's own, so no two members' terminals meet. */
const terminalScope = (app: string, member: string, key: string) => {
  if (!/^[A-Za-z0-9._~-]{1,100}$/.test(key))
    throw new AppError("Invalid", "That is not a scope.");
  return sha256(`${app}\0${member}\0${key}`).slice(0, 32);
};

export class Operations extends Context.Service<
  Operations,
  Handlers<MachinesApi>
>()("machines/Operations") {
  static readonly layer = Layer.effect(
    Operations,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const store = yield* Store;
      const links = yield* Links;
      const serverComputer = yield* ServerComputer;
      const work = yield* Work;

      const hello = (row: MachineRow) =>
        row.hello === null
          ? {}
          : (JSON.parse(row.hello) as {
              readOnly?: boolean;
              jobs?: boolean;
              terminals?: boolean;
              platform?: string;
              arch?: string;
              hostname?: string;
              version?: string;
              updates?: boolean;
              jobsDir?: string;
            });
      const readOnly = (row: MachineRow) =>
        row.read_only === 1 || hello(row).readOnly === true;
      const sharedWith = (id: string) =>
        store
          .all<{ member: string }>(
            "select member from share where machine = ? order by member",
            id,
          )
          .map((one) => one.member);
      /** What sharing it means, said plainly: commands run as the user its program (daemon) was started by. */
      const sharing = (row: MachineRow) =>
        `Sharing ${row.name} lets whoever it is shared with run commands there, through the apps they use, as the user its program was started by${row.home === null ? "" : ` (home ${row.home})`}: they can read and change whatever that user can.${row.server === 1 ? " On the server's own computer that is the user who started bb box, which can read everything bb box keeps." : ""}`;
      const daemonOf = (row: MachineRow) => {
        const said = hello(row);
        const served = links.servedVersion();
        if (said.version === undefined || served === undefined) return null;
        if (said.version === served) return "current" as const;
        return said.updates === true
          ? ("updating" as const)
          : ("outdated" as const);
      };
      /** Whether it is the server's own computer, turned off here: nothing runs there. */
      const isOff = (row: MachineRow) =>
        row.server === 1 && !settings.serverComputer;
      const view = (row: MachineRow, who?: Who) => {
        const said = hello(row);
        return {
          id: row.id,
          name: row.name,
          ...(row.owner === null ? {} : { owner: row.owner }),
          ...(row.app === null ? {} : { app: row.app }),
          server: row.server === 1,
          shared: row.shared === 1,
          sharedWith:
            who !== undefined && mayChange(row, who) ? sharedWith(row.id) : [],
          sharing: sharing(row),
          readOnly: readOnly(row),
          platform: said.platform ?? null,
          arch: said.arch ?? null,
          hostname: said.hostname ?? null,
          daemon: daemonOf(row),
          home: row.home,
          jobsDir: typeof said.jobsDir === "string" ? said.jobsDir : null,
          online: links.online(row.id),
          off: isOff(row) ? offWords(row.name) : null,
          capabilities: {
            jobs: said.jobs === true,
            terminals: said.terminals === true,
          },
          createdAt: row.created_at,
        };
      };

      const sharedWithThem = (row: MachineRow, member: string) =>
        store.get(
          "select 1 from share where machine = ? and member = ?",
          row.id,
          member,
        ) !== undefined;
      const sees = (row: MachineRow, who: Who) =>
        who.id === undefined
          ? row.app === who.app
          : row.owner === who.id ||
            row.shared === 1 ||
            row.app === who.app ||
            sharedWithThem(row, who.id);
      const seen = (id: string, who: Who) => {
        const row = store.machine(id);
        if (row === undefined || !sees(row, who)) {
          throw new AppError(
            "NotFound",
            work.whyGone(id, who.id) ??
              "There is no such computer that you may use.",
          );
        }
        return row;
      };
      /** The machine an app's backend works on for a member, ready, or why not. */
      const usable = (
        id: string,
        who: Who,
        change: boolean,
        asItself = false,
      ) => {
        if (who.via === "browser") {
          throw new AppError(
            "Denied",
            "Commands, files and jobs are for an app's backend: a page asks its own app.",
          );
        }
        const row = seen(id, who);
        if (who.id === undefined && !asItself) {
          throw new AppError(
            "Denied",
            "An app works on a computer for a member it names.",
          );
        }
        if (isOff(row)) throw new AppError("Unavailable", offWords(row.name));
        if (change && readOnly(row)) {
          throw new AppError("ReadOnly", `${row.name} is read-only.`);
        }
        return { row, core: links.core(row.id) };
      };
      /**
       * As `usable`, once what was written down to stop on the computer is done: nothing is
       * asked of a daemon that just connected before that.
       */
      const reach = async (
        id: string,
        who: Who,
        change: boolean,
        asItself = false,
      ) => {
        const found = usable(id, who, change, asItself);
        await links.stopped(found.row.id);
        return found;
      };
      /**
       * May change or delete it: the member it is theirs; one that is an app's, only that app's
       * backend as itself (never a page, which always has a member, nor a member it acts for).
       */
      const mayChange = (row: MachineRow, who: Who) =>
        row.app !== null
          ? who.id === undefined && row.app === who.app
          : who.id !== undefined && row.owner === who.id;
      /**
       * It was unshared (from everyone, or from `only`): whoever has work there and no longer
       * sees it has that work stopped, and is told why.
       */
      const taken = async (row: MachineRow, only?: string) => {
        const still = (member: string) =>
          row.owner === member ||
          row.shared === 1 ||
          row.app !== null ||
          sharedWithThem(row, member);
        const losing = [...work.working(row.id)].filter(
          (member) => (only === undefined || member === only) && !still(member),
        );
        if (only !== undefined && !still(only))
          work.lost(row.id, only, row.name);
        await Promise.all(
          losing.map((member) => {
            work.lost(row.id, member, row.name);
            return work.stop(
              row.id,
              member,
              `${row.name} is no longer shared with you.`,
            );
          }),
        );
      };
      const freeName = (wanted: string, except = "") => {
        const taken = (name: string) =>
          store.get(
            "select id from machine where name = ? collate nocase and id != ?",
            name,
            except,
          ) !== undefined;
        let name = wanted;
        for (let n = 2; taken(name); n++) name = `${wanted}-${n}`;
        return name;
      };

      /** A member has at most `MAX_COMPUTERS_PER_MEMBER`, however they came by them. */
      const atMost = (member: string) => {
        const owned =
          store.get<{ n: number }>(
            "select count(*) as n from machine where owner = ?",
            member,
          )?.n ?? 0;
        if (owned >= MAX_COMPUTERS_PER_MEMBER) {
          throw new AppError(
            "Invalid",
            `You already have ${MAX_COMPUTERS_PER_MEMBER} computers. Remove one first.`,
          );
        }
      };

      /** Each member's wrong pairing codes in the last minute: a handful, then refused. */
      const wrongCodes = new Map<string, number[]>();
      const guessing = (member: string) => {
        const now = Date.now();
        const recent = (wrongCodes.get(member) ?? []).filter(
          (at) => at > now - 60_000,
        );
        if (recent.length === 0) wrongCodes.delete(member);
        else wrongCodes.set(member, recent);
        return recent;
      };

      type PairingRow = {
        code: string;
        name: string;
        platform: string;
        hostname: string;
        home: string;
        read_only: number;
      };
      /** The computer waiting under a code, for a member: an app as itself pairs nothing. */
      const pending = (code: string, who: Who): PairingRow => {
        if (who.id === undefined) {
          throw new AppError(
            "Denied",
            "A computer is paired by a member, not by an app.",
          );
        }
        const missed = guessing(who.id);
        if (missed.length >= MAX_WRONG_CODES) {
          throw new AppError(
            "TooMany",
            `That is ${MAX_WRONG_CODES} codes that were not right in a minute. Wait a minute, and check the code the computer shows.`,
          );
        }
        const row = store.get<PairingRow>(
          "select * from pairing where code = ? and expires_at >= ? and machine is null and refused = 0",
          pairingCode(code),
          Date.now(),
        );
        if (row === undefined) {
          wrongCodes.set(who.id, [...missed, Date.now()]);
          throw new AppError(
            "NotFound",
            "That code is not valid or has expired.",
          );
        }
        return row;
      };

      /** A machine's terminals of one scope, for an app's backend acting for a member. */
      const terminalOf = async (
        machine: string,
        key: string,
        who: Who,
        change: boolean,
      ) => {
        const { row, core } = await reach(machine, who, change);
        if (
          (hello(row) as { terminals?: boolean }).terminals !== true &&
          links.online(row.id)
        ) {
          throw new AppError(
            "Unsupported",
            `${row.name} has no terminals: the program on it cannot open one.`,
          );
        }
        // A member's: an app as itself has none (`usable`).
        const scope = terminalScope(who.app, who.id!, key);
        work.usedTerminals(row.id, scope, who.id!);
        const term = (request: Record<string, unknown>) =>
          core.term(request as never).catch((error: unknown) => {
            if (error instanceof RemoteError && error.code === "not_found") {
              throw new AppError("NotFound", "There is no such terminal.");
            }
            return fromRemote(error);
          });
        return { term, scope };
      };

      const runs = work.runs;
      const runKey = (who: Who, machine: string, run: string) =>
        `${who.app}\0${who.id ?? ""}\0${machine}\0${run}`;
      const answerRun = async (key: string, run: Run, waitMs: number) => {
        if (run.settled === undefined) {
          await Promise.race([run.done.catch(() => undefined), sleep(waitMs)]);
        }
        if (run.settled === undefined)
          return { done: false, output: "", omitted: 0 };
        // Kept a while for an answer that was lost on its way, then forgotten.
        setTimeout(
          () => runs.get(key) === run && runs.delete(key),
          KEEP_MS,
        ).unref();
        if ("error" in run.settled) throw run.settled.error;
        const { ran } = run.settled;
        return {
          done: true,
          exitCode: ran.exitCode,
          timedOut: ran.timedOut,
          output: ran.output,
          omitted: ran.omitted,
        };
      };

      const stops = new Map<string, number>();
      /**
       * Whether a job is the caller's to know of: one started for another member is not (an app
       * as itself keeps what it has: every job on its own computers).
       */
      const mine = (machine: string, scope: string, id: string, who: Who) => {
        if (who.id === undefined) return true;
        const row = store.get<{ member: string | null }>(
          "select member from job where machine = ? and scope = ? and id = ?",
          machine,
          scope,
          id,
        );
        return row === undefined || row.member === who.id;
      };
      const jobKey = (machine: string, scope: string, id: string) =>
        `${machine}\0${scope}\0${id}`;

      type Followed = {
        state: "running" | "exited" | "lost";
        exitCode?: number;
        timedOut?: boolean;
        ranMs?: number;
        output: string;
        next: number;
        kept: boolean;
      };
      /** Follow a job: once for the whole wait, or with `early`, in steps until it prints. */
      const follow = async (
        core: ReturnType<typeof links.core>,
        ask: Record<string, unknown> & { scope: string; job: string },
        from: number,
        waitMs: number,
        early: boolean,
        first?: (waitMs: number) => Promise<Followed>,
      ): Promise<Followed> => {
        const until = Date.now() + waitMs;
        const step = (from: number) => {
          const left = Math.max(0, until - Date.now());
          const wait = early ? Math.min(EARLY_STEP_MS, left) : left;
          return first !== undefined && from === -1
            ? first(wait)
            : (core.job({
                ...ask,
                op: "follow",
                from,
                waitMs: wait,
              }) as Promise<Followed>);
        };
        let got = await step(first === undefined ? from : -1).catch(fromRemote);
        let output = got.output;
        while (
          early &&
          got.state === "running" &&
          output === "" &&
          Date.now() < until
        ) {
          got = await step(got.next).catch(fromRemote);
          output += got.output;
        }
        const shown = tail(output);
        return {
          state: got.state,
          ...(got.exitCode === undefined ? {} : { exitCode: got.exitCode }),
          ...(got.timedOut === undefined ? {} : { timedOut: got.timedOut }),
          ...(got.ranMs === undefined ? {} : { ranMs: Math.round(got.ranMs) }),
          output:
            shown.omitted > 0
              ? `[${shown.omitted} bytes of output are not shown here]\n${shown.output}`
              : shown.output,
          next: got.next,
          kept: got.kept,
        };
      };

      /** Snapshots being read and files being staged, by handle. */
      const handles = new Map<
        string,
        {
          who: string;
          machine: string;
          path: string;
          bytes: Buffer;
          parts?: Set<number>;
          committing?: boolean;
          timer: NodeJS.Timeout;
        }
      >();
      const keepHandle = (handle: string) => {
        const held = handles.get(handle)!;
        clearTimeout(held.timer);
        held.timer = setTimeout(() => handles.delete(handle), KEEP_MS);
        held.timer.unref();
        return held;
      };
      /** Whose a handle is: the app's, for the member it was opened for. */
      const holder = (who: Who) => `${who.app}\0${who.id ?? ""}`;
      const handleOf = (handle: string, who: Who, machine: string) => {
        const held = handles.get(handle);
        if (
          held === undefined ||
          held.who !== holder(who) ||
          held.machine !== machine
        ) {
          throw new AppError(
            "NotFound",
            "That file handle is not open (they are kept 60 s).",
          );
        }
        return keepHandle(handle);
      };
      const bytesOf = (data: string) => {
        const bytes = Buffer.from(data, "base64");
        if (bytes.length > LIMITS.fileBytes)
          throw new AppError("TooLarge", "At most 1 MiB at once.");
        return bytes;
      };

      const visible = (who: Who) =>
        store
          .all<MachineRow>("select * from machine order by created_at")
          .filter((row) => sees(row, who));
      return Operations.of({
        "items.list": (_, who) => {
          const items = visible(who).map((row) => ({
            label: row.name,
            path: "/",
            detail: links.online(row.id) ? "Online" : "Offline",
            updatedAt: row.changed_at ?? row.created_at,
          }));
          return {
            items,
            summary: `${items.filter((item) => item.detail === "Online").length} of ${items.length} online`,
          };
        },
        list: async ({ settle }, who) => {
          if (settle === true) {
            await serverComputer.settle((id) => {
              const row = store.machine(id);
              return row !== undefined && sees(row, who);
            });
          }
          return {
            machines: visible(who).map((row) => view(row, who)),
          };
        },
        get: ({ machine }, who) => view(seen(machine, who), who),

        enroll: ({ name, requestId }, who) => {
          const caller =
            who.id === undefined ? `app:${who.app}` : `member:${who.id}`;
          const id = store.transaction(() => {
            const asked = store.get<{ machine: string }>(
              "select machine from request where caller = ? and request_id = ?",
              caller,
              requestId,
            );
            if (
              asked !== undefined &&
              store.machine(asked.machine) !== undefined
            )
              return asked.machine;
            if (who.id !== undefined) atMost(who.id);
            const id = newId("mch");
            store.run(
              "insert into machine (id, name, owner, app, created_at) values (?, ?, ?, ?, ?)",
              id,
              freeName(name ?? "computer"),
              who.id ?? null,
              who.id === undefined ? who.app : null,
              Date.now(),
            );
            store.run(
              "insert or replace into request (caller, request_id, machine) values (?, ?, ?)",
              caller,
              requestId,
              id,
            );
            return id;
          });
          const token = links.enrollToken(id);
          tell(store, id);
          return {
            machine: view(store.machine(id)!, who),
            token,
            server: settings.openUrl,
          };
        },
        update: async ({ machine, name, shared, readOnly: only }, who) => {
          const row = seen(machine, who);
          if (!mayChange(row, who)) {
            throw new AppError(
              "Denied",
              `Only whoever ${row.name} belongs to may change it.`,
            );
          }
          const before = seers(store, row);
          store.run(
            "update machine set name = ?, shared = ?, read_only = ? where id = ?",
            name === undefined ? row.name : freeName(name, row.id),
            shared === undefined ? row.shared : shared ? 1 : 0,
            only === undefined ? row.read_only : only ? 1 : 0,
            row.id,
          );
          const now = store.machine(row.id)!;
          tell(store, row.id, before);
          // Made read-only: what runs there was started to change things, and is stopped.
          if (row.read_only === 0 && now.read_only === 1) {
            await work.stop(
              row.id,
              undefined,
              `${now.name} was made read-only.`,
            );
          }
          if (row.shared === 1 && now.shared === 0) await taken(now);
          return view(now, who);
        },
        share: async ({ machine, member, shared }, who) => {
          const row = seen(machine, who);
          if (!mayChange(row, who)) {
            throw new AppError(
              "Denied",
              `Only whoever ${row.name} belongs to may share it.`,
            );
          }
          if (member === row.owner) {
            throw new AppError("Invalid", `${row.name} is theirs already.`);
          }
          const before = seers(store, row);
          if (shared) {
            const all = await members();
            if (!all.some((one) => one.id === member)) {
              throw new AppError(
                "Invalid",
                "There is no such member here to share it with.",
              );
            }
            store.run(
              "insert or ignore into share (machine, member) values (?, ?)",
              row.id,
              member,
            );
          } else {
            store.run(
              "delete from share where machine = ? and member = ?",
              row.id,
              member,
            );
            await taken(row, member);
          }
          tell(store, row.id, before);
          return view(store.machine(row.id)!, who);
        },
        "daemon.update": ({ machine }, who) => {
          const row = seen(machine, who);
          if (!mayChange(row, who)) {
            throw new AppError(
              "Denied",
              `Only whoever ${row.name} belongs to may update the program on it.`,
            );
          }
          return { told: links.tellToUpdate(row.id) };
        },
        install: () => ({
          command: `curl -fsSL ${settings.openUrl}/install.sh | sh`,
          server: settings.openUrl,
        }),
        "pairing.get": ({ code }, who) => {
          const row = pending(code, who);
          return {
            code: row.code,
            name: row.name,
            platform: row.platform,
            hostname: row.hostname,
            home: row.home,
            readOnly: row.read_only === 1,
          };
        },
        "pairing.confirm": ({ code, name, shared }, who) => {
          // Only the member's own press on a page: an app's backend acting for her could pair
          // a computer she never saw.
          if (who.via !== "browser") {
            throw new AppError(
              "Denied",
              "A computer is paired by its member, on a page: not by an app's backend.",
            );
          }
          const row = pending(code, who);
          atMost(who.id!);
          const id = newId("mch");
          // Both or neither, and only one confirmation of a code: a second loses.
          const made = store.transaction(() => {
            const taken = store.run(
              "update pairing set machine = ? where code = ? and machine is null and refused = 0",
              id,
              row.code,
            );
            if (taken === 0) return false;
            store.run(
              `insert into machine (id, name, owner, shared, read_only, home, created_at)
                 values (?, ?, ?, ?, ?, ?, ?)`,
              id,
              freeName(slug(name ?? row.name)),
              who.id!,
              shared === true ? 1 : 0,
              row.read_only,
              row.home,
              Date.now(),
            );
            return true;
          });
          if (!made)
            throw new AppError(
              "NotFound",
              "That code is not valid or has expired.",
            );
          tell(store, id);
          return view(store.machine(id)!, who);
        },
        "pairing.refuse": ({ code }, who) => {
          // As a confirm: the member's own press on a page.
          if (who.via !== "browser") {
            throw new AppError(
              "Denied",
              "A pairing is cancelled by a member, on a page: not by an app's backend.",
            );
          }
          const row = pending(code, who);
          store.run(
            "update pairing set refused = 1 where code = ? and machine is null",
            row.code,
          );
          return {};
        },
        delete: ({ machine }, who) => {
          const row = seen(machine, who);
          // The workspace's owner removes a member's computer that is shared with her.
          const ownerOfShared =
            who.id !== undefined &&
            "role" in who &&
            who.role === "owner" &&
            row.app === null &&
            row.owner !== who.id &&
            (row.shared === 1 || sharedWithThem(row, who.id));
          if (!mayChange(row, who) && !ownerOfShared) {
            throw new AppError(
              "Denied",
              `Only whoever ${row.name} belongs to may remove it.`,
            );
          }
          work.forget(row.id);
          return {};
        },

        "exec.start": async (input, who) => {
          const { row, core } = await reach(input.machine, who, true);
          const key = runKey(who, input.machine, input.run);
          let run = runs.get(key);
          if (run === undefined) {
            const env = envOf(input.env);
            const requestId = sha256(key).slice(0, 32);
            const made: Run = {
              machine: row.id,
              member: who.id!,
              requestId,
              done: core
                .exec(input.command, {
                  ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
                  ...(env === undefined ? {} : { env }),
                  ...(input.timeoutMs === undefined
                    ? {}
                    : { timeoutMs: input.timeoutMs }),
                  requestId,
                })
                .then(
                  (result) => {
                    made.answered = true;
                    const ran = {
                      exitCode: result.exitCode,
                      timedOut: result.exitCode === 124,
                      ...tail(result.stdout + result.stderr),
                    };
                    // One stopped for whoever lost the computer keeps the words it was ended with.
                    made.settled ??= { ran };
                    return ran;
                  },
                  (error: unknown) => {
                    made.answered = true;
                    try {
                      fromRemote(error);
                    } catch (failed) {
                      made.settled ??= {
                        error:
                          failed instanceof AppError
                            ? failed
                            : new AppError("Unavailable", String(failed)),
                      };
                    }
                    throw made.settled!;
                  },
                ),
            };
            made.done.catch(() => undefined);
            run = made;
            runs.set(key, run);
          }
          return answerRun(key, run, input.waitMs);
        },
        "exec.follow": ({ machine, run, waitMs }, who) => {
          usable(machine, who, false);
          const key = runKey(who, machine, run);
          const found = runs.get(key);
          if (found === undefined) {
            throw new AppError(
              "Lost",
              "There is no record of that command: Machines may have started again since.",
            );
          }
          return answerRun(key, found, waitMs);
        },
        "exec.cancel": ({ machine, run }, who) => {
          const { core } = usable(machine, who, false);
          // Also when its start has not arrived yet: it is then never run.
          core.cancel(sha256(runKey(who, machine, run)).slice(0, 32));
          return {};
        },

        "jobs.start": async (input, who) => {
          const { row, core } = await reach(input.machine, who, true);
          const scope = scopeOnMachine(who.app, input.scope);
          const key = jobKey(row.id, scope, input.id);
          if ((stops.get(key) ?? 0) > Date.now()) {
            throw new AppError(
              "Cancelled",
              "The command was stopped before it started.",
            );
          }
          if (!mine(row.id, scope, input.id, who)) {
            throw new AppError("Invalid", `The job id ${input.id} is in use.`);
          }
          const env = envOf(input.env);
          const ask = {
            scope,
            job: input.id,
            ...(input.removeUnder === undefined
              ? {}
              : { removeUnder: input.removeUnder }),
          };
          // A start that cannot reach the daemon is not one: nothing is written down.
          if (!links.online(row.id)) {
            throw new AppError("Unavailable", `${row.name} is offline.`);
          }
          // Started once: asked again (a retry, a restart), it is followed from the start.
          const fresh =
            store.run(
              "insert or ignore into job (machine, scope, id, at, member) values (?, ?, ?, ?, ?)",
              row.id,
              scope,
              input.id,
              Date.now(),
              who.id ?? null,
            ) === 1;
          const first = fresh
            ? async (waitMs: number) => {
                try {
                  return (await core.job({
                    ...ask,
                    op: "start",
                    command: input.command,
                    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
                    ...(env === undefined ? {} : { env }),
                    lifeMs: input.lifeMs,
                    waitMs,
                  })) as Followed;
                } catch (error) {
                  // Never sent: the next start with this id starts it.
                  if (
                    error instanceof RemoteError &&
                    error.code === "offline"
                  ) {
                    store.run(
                      "delete from job where machine = ? and scope = ? and id = ?",
                      row.id,
                      scope,
                      input.id,
                    );
                  }
                  throw error;
                }
              }
            : undefined;
          return follow(
            core,
            ask,
            0,
            input.waitMs,
            input.early === true,
            first,
          );
        },
        "jobs.follow": async (input, who) => {
          const { row, core } = await reach(input.machine, who, false);
          const scope = scopeOnMachine(who.app, input.scope);
          // Another member's job is, to this one, a job there is nothing of.
          if (!mine(row.id, scope, input.id, who)) {
            return { state: "lost", output: "", next: input.from, kept: true };
          }
          return follow(
            core,
            {
              scope,
              job: input.id,
              ...(input.removeUnder === undefined
                ? {}
                : { removeUnder: input.removeUnder }),
            },
            input.from,
            input.waitMs,
            input.early === true,
          );
        },
        "jobs.stop": async ({ machine, scope, id }, who) => {
          const { row, core } = await reach(machine, who, false, true);
          const onMachine = scopeOnMachine(who.app, scope);
          if (!mine(row.id, onMachine, id, who)) return {};
          const key = jobKey(row.id, onMachine, id);
          // A start that arrives after this is not run.
          stops.set(key, Date.now() + STOP_MARK_MS);
          setTimeout(() => stops.delete(key), STOP_MARK_MS).unref();
          await core
            .job({ op: "stop", scope: onMachine, job: id })
            .catch(fromRemote);
          return {};
        },
        "jobs.check": async ({ machine, scope, ids }, who) => {
          const { row, core } = await reach(machine, who, false);
          if (ids.length > LIMITS.idsAtOnce)
            throw new AppError(
              "Invalid",
              `At most ${LIMITS.idsAtOnce} at once.`,
            );
          if (ids.length === 0) return { jobs: [] };
          const onMachine = scopeOnMachine(who.app, scope);
          const theirs = ids.filter((id) => mine(row.id, onMachine, id, who));
          const found = (
            theirs.length === 0
              ? {}
              : await core
                  .job({ op: "check", scope: onMachine, jobs: theirs })
                  .catch(fromRemote)
          ) as Record<
            string,
            Omit<Followed, "output" | "next" | "kept"> & { size: number }
          >;
          return {
            jobs: ids.flatMap((id) => {
              const one = theirs.includes(id)
                ? found[id]
                : { state: "lost" as const, size: 0 };
              if (one === undefined) return [];
              return [
                {
                  id,
                  state: one.state,
                  ...(one.exitCode === undefined
                    ? {}
                    : { exitCode: one.exitCode }),
                  ...(one.timedOut === undefined
                    ? {}
                    : { timedOut: one.timedOut }),
                  ...(one.ranMs === undefined
                    ? {}
                    : { ranMs: Math.round(one.ranMs) }),
                  size: one.size,
                },
              ];
            }),
          };
        },
        "jobs.remove": async ({ machine, scope, ids }, who) => {
          // Removing a job removes its folder: a change, refused on a read-only computer.
          const { row, core } = await reach(machine, who, true, true);
          if (ids.length > LIMITS.idsAtOnce)
            throw new AppError(
              "Invalid",
              `At most ${LIMITS.idsAtOnce} at once.`,
            );
          const onMachine = scopeOnMachine(who.app, scope);
          const theirs = ids.filter((id) => mine(row.id, onMachine, id, who));
          if (theirs.length === 0) return {};
          // One that runs keeps its id until it is stopped: removed, its id could start another.
          const found = (await core
            .job({ op: "check", scope: onMachine, jobs: theirs })
            .catch(fromRemote)) as Record<string, { state: string }>;
          const running = theirs.filter((id) => found[id]?.state === "running");
          if (running.length > 0) {
            throw new AppError(
              "Invalid",
              `${running.length === 1 ? `The job ${running[0]} is` : `The jobs ${running.join(", ")} are`} still running: stop ${running.length === 1 ? "it" : "them"} first.`,
            );
          }
          await core
            .job({ op: "remove", scope: onMachine, jobs: theirs })
            .catch(fromRemote);
          for (const id of theirs) {
            store.run(
              "delete from job where machine = ? and scope = ? and id = ?",
              row.id,
              onMachine,
              id,
            );
          }
          store.run("delete from job where at < ?", Date.now() - JOB_RECORD_MS);
          return {};
        },
        "jobs.watch": async ({ machine, scope, ids }, who) => {
          const { row, core } = await reach(machine, who, false);
          if (ids.length > LIMITS.idsAtOnce)
            throw new AppError(
              "Invalid",
              `At most ${LIMITS.idsAtOnce} at once.`,
            );
          if ((hello(row) as { jobEnds?: boolean }).jobEnds !== true)
            return { watching: false };
          const onMachine = scopeOnMachine(who.app, scope);
          const theirs = ids.filter((id) => mine(row.id, onMachine, id, who));
          for (const id of theirs) {
            store.run(
              `insert into watch (machine, on_machine, app, scope, job, at) values (?, ?, ?, ?, ?, ?)
                 on conflict do nothing`,
              row.id,
              onMachine,
              who.app,
              scope,
              id,
              Date.now(),
            );
          }
          if (theirs.length > 0) {
            await core
              .job({ op: "watch", scope: onMachine, jobs: theirs })
              .catch(fromRemote);
          }
          return { watching: true };
        },

        "terminals.open": async (input, who) => {
          const { term, scope } = await terminalOf(
            input.machine,
            input.scope,
            who,
            true,
          );
          const env = envOf(input.env);
          return (await term({
            op: "open",
            scope,
            term: input.id,
            cols: input.cols,
            rows: input.rows,
            ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
            ...(env === undefined ? {} : { env }),
          })) as never;
        },
        "terminals.write": async ({ machine, scope: key, id, data }, who) => {
          const { term, scope } = await terminalOf(machine, key, who, true);
          await term({ op: "write", scope, term: id, data });
          return {};
        },
        "terminals.resize": async (
          { machine, scope: key, id, cols, rows },
          who,
        ) => {
          const { term, scope } = await terminalOf(machine, key, who, false);
          await term({ op: "resize", scope, term: id, cols, rows });
          return {};
        },
        "terminals.close": async ({ machine, scope: key, id }, who) => {
          const { term, scope } = await terminalOf(machine, key, who, false);
          await term({ op: "close", scope, term: id });
          return {};
        },
        "terminals.read": async (
          { machine, scope: key, id, from, waitMs },
          who,
        ) => {
          const { term, scope } = await terminalOf(machine, key, who, false);
          return (await term({
            op: "read",
            scope,
            term: id,
            from,
            waitMs,
          })) as never;
        },
        "terminals.list": async ({ machine, scope: key }, who) => {
          const { term, scope } = await terminalOf(machine, key, who, false);
          return { terminals: (await term({ op: "list", scope })) as never };
        },
        "terminals.release": async ({ machine, scope: key }, who) => {
          const { term, scope } = await terminalOf(machine, key, who, false);
          await term({ op: "release", scope });
          return {};
        },

        "files.stat": async ({ machine, path }, who) => {
          const { core } = await reach(machine, who, false);
          const stat = (await core
            .fs({ op: "stat", path })
            .catch(fromRemote)) as {
            kind: "file" | "directory" | "symlink";
            size: number;
            mtimeMs: number;
          } | null;
          return {
            stat:
              stat === null
                ? null
                : { kind: stat.kind, size: stat.size, mtimeMs: stat.mtimeMs },
          };
        },
        "files.realpath": async ({ machine, path }, who) => {
          const { core } = await reach(machine, who, false);
          return {
            path: (await core
              .fs({ op: "realpath", path })
              .catch(fromRemote)) as string,
          };
        },
        "files.list": async ({ machine, path, after }, who) => {
          const { core } = await reach(machine, who, false);
          const all = (
            (await core.fs({ op: "list", path }).catch(fromRemote)) as Array<{
              name: string;
              kind: "file" | "directory" | "symlink";
              size: number;
              mtimeMs: number;
            }>
          )
            .map(({ name, kind, size, mtimeMs }) => ({
              name,
              kind,
              size,
              mtimeMs,
            }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          const rest =
            after === undefined
              ? all
              : all.filter((entry) => entry.name > after);
          const entries = rest.slice(0, LIMITS.listPage);
          return rest.length > entries.length
            ? { entries, next: entries.at(-1)!.name }
            : { entries };
        },
        "files.mkdir": async ({ machine, path, recursive }, who) => {
          const { core } = await reach(machine, who, true);
          await core.fs({ op: "mkdir", path, recursive }).catch(fromRemote);
          return {};
        },
        "files.remove": async ({ machine, path, recursive, force }, who) => {
          const { core } = await reach(machine, who, true);
          await core
            .fs({ op: "remove", path, recursive, force })
            .catch(fromRemote);
          return {};
        },
        "files.rename": async ({ machine, path, to }, who) => {
          const { core } = await reach(machine, who, true);
          await core.fs({ op: "rename", path, to }).catch(fromRemote);
          return {};
        },
        "files.read": async ({ machine, path }, who) => {
          const { core } = await reach(machine, who, false);
          const bytes = await core
            .readFile(path, LIMITS.fileBytes)
            .catch(fromRemote);
          return {
            data: Buffer.from(bytes).toString("base64"),
            size: bytes.length,
          };
        },
        "files.open": async ({ machine, path }, who) => {
          const { core } = await reach(machine, who, false);
          const bytes = Buffer.from(
            await core.readFile(path, LIMITS.snapshotBytes).catch(fromRemote),
          );
          const handle = newId("fh");
          handles.set(handle, {
            who: holder(who),
            machine,
            path,
            bytes,
            timer: setTimeout(() => {}, 0),
          });
          keepHandle(handle);
          return { handle, size: bytes.length };
        },
        "files.chunk": ({ machine, handle, offset, length }, who) => {
          usable(machine, who, false);
          const held = handleOf(handle, who, machine);
          return {
            data: held.bytes
              .subarray(offset, offset + length)
              .toString("base64"),
          };
        },
        "files.write": async ({ machine, path, data }, who) => {
          const { core } = await reach(machine, who, true);
          await core.writeFile(path, bytesOf(data)).catch(fromRemote);
          return {};
        },
        "files.stage": ({ machine, path, size }, who) => {
          usable(machine, who, true);
          const handle = newId("fh");
          handles.set(handle, {
            who: holder(who),
            machine,
            path,
            bytes: Buffer.alloc(size),
            parts: new Set(),
            timer: setTimeout(() => {}, 0),
          });
          keepHandle(handle);
          return { handle };
        },
        "files.part": ({ machine, handle, seq, data }, who) => {
          usable(machine, who, true);
          const held = handleOf(handle, who, machine);
          if (held.parts === undefined || held.committing === true)
            throw new AppError("Invalid", "That handle is not being written.");
          const bytes = bytesOf(data);
          const at = seq * LIMITS.fileBytes;
          // Every part is whole: 1 MiB, the last what is left.
          const expected = Math.min(LIMITS.fileBytes, held.bytes.length - at);
          if (expected <= 0)
            throw new AppError("Invalid", "That part is past the end.");
          if (bytes.length !== expected) {
            throw new AppError(
              "Invalid",
              `Part ${seq} must be ${expected} bytes; it is ${bytes.length}.`,
            );
          }
          bytes.copy(held.bytes, at);
          held.parts.add(seq);
          return {};
        },
        "files.commit": async ({ machine, handle }, who) => {
          const { core } = await reach(machine, who, true);
          const held = handleOf(handle, who, machine);
          const parts = Math.ceil(held.bytes.length / LIMITS.fileBytes);
          if (held.parts === undefined || held.parts.size < parts) {
            throw new AppError("Invalid", "Not every part has arrived.");
          }
          // Claimed before it is written: a second commit of the same handle is refused.
          if (held.committing === true) {
            throw new AppError(
              "Invalid",
              "That file is being written already.",
            );
          }
          held.committing = true;
          try {
            await core.writeFile(held.path, held.bytes).catch(fromRemote);
          } catch (error) {
            held.committing = false;
            throw error;
          }
          clearTimeout(held.timer);
          handles.delete(handle);
          return {};
        },
      });
    }),
  );
}
