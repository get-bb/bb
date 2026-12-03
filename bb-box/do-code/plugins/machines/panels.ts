import { doc, fail, OpError } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import type { Json, Resource } from "@do-code/protocol";
import type { Sandbox, SandboxTerminals } from "@do-code/sandbox";
import { previewAddress } from "@do-code/server";
import { resources } from "../resources/contract.ts";
import { subthreads } from "../subthreads/contract.ts";
import { rules } from "./connector.ts";
import {
  type DirEntry,
  type Machine,
  MAX_DIR_ENTRIES,
  MAX_MEDIA_BYTES,
  MAX_READ_BYTES,
  mediaTypeOf,
  machines,
  type PreviewData,
  type Terminal,
  type TerminalOutput,
} from "./contract.ts";
import type { Masker } from "../credentials/mask.ts";
import { isAbsolute, pictureKey, picturesNamedIn } from "./pictures.ts";
import type { MachineTarget } from "./env.ts";
import { onlyItsCreator } from "./creator.ts";
import { isOnline } from "./pairing.ts";
import { readMasked } from "./terminal-mask.ts";

type Usable = Machine & { machineKey: string; home: string | null };
type Target = MachineTarget & { machine: Usable };

/** What the thread's part of the plugin hands over: how it finds and reaches machines. */
export type PanelDeps = {
  threadId: string;
  need(name: string | undefined): Promise<Target>;
  /** A machine as it stands: one that was stopped is left stopped, and the call fails. */
  asItIs(name: string | undefined): Promise<Target>;
  usable(fresh?: boolean): Promise<Usable[]>;
  sandboxOf(machine: Usable): Sandbox | undefined;
  within(target: Target, path: string): string;
  /** The thread's own files, where there are any: a reply's pictures are kept there. */
  blobs?: NonNullable<TrustedServerApi["actor"]>["blobs"];
  /** Forget what was known of a machine that was stopped or deleted. */
  forget(machineId: string, deleted: boolean): void;
  /** What replaces stored values in what a terminal printed, where there is a store. */
  mask?(): Promise<Masker | undefined>;
};

/** The terminals a thread opened, and the machine each is on. */
const TerminalsDoc = doc<{ terminals: Record<string, { machineId: string; machine: string }> }>(
  "machines.terminals",
  () => ({ terminals: {} }),
);
/**
 * When each sandbox of the thread's own was last used, and when a settle stopped it. A sandbox
 * with neither is stopped already, or was never used.
 */
const LifeDoc = doc<{ used: Record<string, number>; settled: Record<string, number> }>(
  "machines.life",
  () => ({ used: {}, settled: {} }),
);

/**
 * The homes of the machines a reply's pictures were kept from. A picture named from where the
 * thread works is asked for as `~/…` when that is the machine's home, and with the machine
 * stopped only this says which path that was. `named` is the machines a call of the thread
 * named, last named first: a thread that works on a person's computer by naming it on each call
 * has no machine of its own to read a reply's pictures from, so they are looked for there.
 */
const PicturesDoc = doc<{ homes: string[]; named?: string[] }>("machines.pictures", () => ({
  homes: [],
  named: [],
}));
/** How many named machines a reply's pictures are looked for on. */
const MAX_NAMED = 4;

const DEFAULT_IDLE_MS = 15 * 60_000;
const DEFAULT_KEEP_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
/** A use is written down at most this often: the alarm is only as exact as this. */
const NOTE_EVERY_MS = 30_000;
/**
 * A machine's provider is told that the machine is in use at most this often. Short beside any
 * time a provider stops an idle machine after, and long enough to cost a call or two an hour
 * of work, not one a command.
 */
const DEFAULT_TELL_EVERY_MS = 5 * 60_000;
/** How long a machine that could not be stopped or deleted waits before it is tried again. */
const RETRY_MS = 5 * 60_000;
const q = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;
const randomId = () =>
  `term_${[...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** What stopping or deleting a sandbox would lose in one working directory. */
export type Lost = { path: string; uncommitted: number; unpushed: number | null };

/** Read `git status --porcelain=v2 --branch`: files not committed, and commits not pushed. */
export function parseLost(path: string, output: string): Lost | null {
  const lines = output.split("\n").filter((line) => line !== "");
  if (!lines.some((line) => line.startsWith("# branch.oid"))) return null;
  const ahead = lines.map((line) => /^# branch\.ab \+(\d+) -\d+$/.exec(line)).find(Boolean);
  return {
    path,
    uncommitted: lines.filter((line) => !line.startsWith("#")).length,
    // No upstream: nothing says how much of the branch is anywhere else.
    unpushed: ahead ? Number(ahead[1]) : null,
  };
}

/** What is said, to an agent and to a person, where the deployment has no host for previews. */
export const NO_PREVIEWS =
  "Previews are not available on this deployment: it has no preview host (whoever runs it sets DOCODE_PREVIEW_HOST to one).";

/**
 * What the app's panels need of a thread's machines: terminals, ports, directory listings and
 * file search, and the stopping and deleting of the thread's own sandboxes. Everything here is
 * commands and frames over a machine's link.
 */
export function implementPanels(
  bb: TrustedServerApi,
  deps: PanelDeps,
): {
  touch(id: string): Promise<void>;
  /** Count the machine as used until what is returned is called: work is going on there. */
  hold(id: string): () => void;
  /** Ends once what the uses so far set going is done: each written down, the provider told. */
  written(): Promise<void>;
  releaseTerminals(id: string): Promise<void>;
  /** Keep the pictures a reply's Markdown shows among the thread's own files. */
  keepPictures(text: string): Promise<void>;
  /** A call named this machine: a reply's pictures may be on it. */
  named(machineId: string): void;
} {
  const { threadId, need } = deps;
  const thread = bb.thread!;
  const links = bb.computers;
  const terminals = thread.doc(TerminalsDoc);
  const life = thread.doc(LifeDoc);
  const idleMs = Number(bb.env.DOCODE_SANDBOX_IDLE_MS ?? DEFAULT_IDLE_MS) || DEFAULT_IDLE_MS;
  const tellEveryMs =
    Number(bb.env.DOCODE_SANDBOX_IN_USE_MS ?? DEFAULT_TELL_EVERY_MS) || DEFAULT_TELL_EVERY_MS;
  const keepMs =
    (Number(bb.env.DOCODE_SANDBOX_KEEP_DAYS ?? DEFAULT_KEEP_DAYS) || DEFAULT_KEEP_DAYS) * DAY_MS;

  /** Ask a machine's link for something, in the app's own words when it cannot. */
  const linkCall = async <T>(machineId: string, path: string, body: unknown): Promise<T> => {
    if (links === null)
      return fail("unavailable", "This deployment reaches no machine by a daemon");
    const response = await links.get(machineId).fetch(
      new Request(`http://computer${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const answer = (await response.json().catch(() => ({}))) as { value?: T; error?: string };
    if (!response.ok) {
      const code =
        response.status === 404
          ? "not_found"
          : response.status === 403
            ? "conflict"
            : "unavailable";
      return fail(code, answer.error ?? "The machine did not answer");
    }
    return answer.value as T;
  };
  /**
   * The thread's terminals on a machine whose sandbox has terminals of its own (a computer in
   * bb box's Machines app); undefined where they are its daemon's link's.
   */
  const ownTerminals = async (machineId: string): Promise<SandboxTerminals | undefined> => {
    const machine = (await deps.usable()).find((one) => one.id === machineId);
    return machine === undefined ? undefined : deps.sandboxOf(machine)?.terminals?.(threadId);
  };
  /** Ask the machine's terminals, as a daemon's link is asked (`TermFrame`). */
  const term = async <T>(machineId: string, body: Record<string, unknown>): Promise<T> => {
    const own = await ownTerminals(machineId);
    if (own === undefined) return linkCall<T>(machineId, "/term", { scope: threadId, ...body });
    const id = body.term as string;
    const answer: unknown =
      body.op === "open"
        ? await own.open(id, body as never)
        : body.op === "write"
          ? await own.write(id, body.data as string)
          : body.op === "resize"
            ? await own.resize(id, body.cols as number, body.rows as number)
            : body.op === "close"
              ? await own.close(id)
              : body.op === "read"
                ? await own.read(id, body.from as number, body.waitMs as number)
                : body.op === "list"
                  ? await own.list()
                  : await own.release();
    return answer as T;
  };
  /** Whether a machine's terminals can be asked now: one with its own is asked, and says. */
  const reachable = async (machineId: string) =>
    (await ownTerminals(machineId)) !== undefined || (await isOnline(links, machineId));

  // --- When each sandbox was last used.

  const noted = new Map<string, number>();
  /** Uses being written down, one after another: a sweep waits for them. */
  let writing: Promise<void> = Promise.resolve();
  let own: Set<string> | undefined;
  const ownIds = async (fresh = false) =>
    (own = new Set(
      (await deps.usable(fresh))
        .filter((one) => rules.endsWithThread(one, threadId) && rules.switchable(one.traits))
        .map((one) => one.id),
    ));
  const machineResource = async (machineId: string): Promise<Resource | undefined> =>
    (await bb.call(resources.list, { threadId })).resources.find(
      (one) =>
        one.kind === "machine" &&
        (one.data as { machineId?: unknown } | null)?.machineId === machineId,
    );
  const say = async (machineId: string, state: Json, detail?: string) => {
    const resource = await machineResource(machineId);
    if (resource === undefined) return;
    await bb.call(resources.update, {
      threadId,
      resourceId: resource.id,
      state,
      ...(detail === undefined ? {} : { detail }),
    });
  };
  /** When each machine's provider was last told it is in use. */
  const told = new Map<string, number>();
  /**
   * A sandbox the app starts and stops was used: its provider is told, where the provider stops
   * what it takes to be idle and cannot see work that goes over the daemon's link. Only use
   * comes here (a tool call, a terminal, a look at a running command), never a page's look.
   */
  const tell = (machineId: string, now: number): boolean => {
    if (now - (told.get(machineId) ?? 0) < tellEveryMs) return false;
    told.set(machineId, now);
    writing = writing
      .then(async () => {
        const machine = (await deps.usable()).find((one) => one.id === machineId);
        if (machine === undefined || !rules.switchable(machine.traits)) return;
        // Where there is nobody to tell it answers so, and is asked again no sooner.
        await bb.call(machines.inUse, { machineId });
      })
      .catch(() => {
        // Not heard: told again at a use half a minute on, not five minutes on.
        if (told.get(machineId) === now) told.set(machineId, now - tellEveryMs + NOTE_EVERY_MS);
      });
    return true;
  };
  /**
   * A sandbox of the thread's own was used: it is not idle, and no longer waiting to be deleted.
   * The answer ends at once, unless this use is one the provider is told of: then it ends when
   * the provider has been, for an operation to wait for before it answers.
   */
  const touch = (machineId: string): Promise<void> => {
    const now = bb.now();
    const telling = tell(machineId, now);
    const written = () => (telling ? writing : Promise.resolve());
    if (now - (noted.get(machineId) ?? 0) < NOTE_EVERY_MS) return written();
    noted.set(machineId, now);
    writing = writing
      .then(async () => {
        if (!(own ?? (await ownIds())).has(machineId) && !(await ownIds(true)).has(machineId))
          return;
        const before = await life.get();
        const wasSettled = before.settled[machineId] !== undefined;
        await life.update((kept) => {
          kept.used[machineId] = now;
          delete kept.settled[machineId];
        });
        if (wasSettled || before.used[machineId] === undefined) {
          await say(machineId, { power: "running" });
        }
      })
      .catch(() => {});
    return written();
  };

  /** How many pieces of work are going on on each machine right now. */
  const held = new Map<string, number>();
  /**
   * Work is going on on a machine until the answer is called: a command a tool call waits for,
   * say. All the while the machine is in use, however long ago the work began: it is not
   * stopped as idle, and its provider goes on being told. Its idle time starts at the end, as
   * exactly as a use is written down.
   */
  const hold = (machineId: string): (() => void) => {
    held.set(machineId, (held.get(machineId) ?? 0) + 1);
    void touch(machineId);
    const again = setInterval(() => void touch(machineId), Math.min(NOTE_EVERY_MS, tellEveryMs));
    let over = false;
    return () => {
      if (over) return;
      over = true;
      clearInterval(again);
      const left = (held.get(machineId) ?? 1) - 1;
      if (left > 0) held.set(machineId, left);
      else held.delete(machineId);
      // Used until now, which is written down as any use is: not twice in half a minute.
      void touch(machineId);
    };
  };

  /** What stopping a sandbox for good would lose, by one `git status` in each tracked directory. */
  const lostOn = async (machine: Usable): Promise<Lost[]> => {
    const sandbox = deps.sandboxOf(machine);
    if (sandbox === undefined || !(await isOnline(links, machine.id))) return [];
    const lost: Lost[] = [];
    const { resources: list } = await bb.call(resources.list, { threadId });
    for (const resource of list) {
      const data = resource.data as { machine?: unknown; path?: unknown } | null;
      if (resource.kind !== "worktree" && resource.kind !== "repository") continue;
      if (data?.machine !== machine.name || typeof data.path !== "string") continue;
      try {
        const { output } = await sandbox.exec("git status --porcelain=v2 --branch 2>/dev/null", {
          cwd: data.path,
          timeoutMs: 15_000,
        });
        const found = parseLost(data.path, output);
        if (found !== null && (found.uncommitted > 0 || found.unpushed !== 0)) lost.push(found);
      } catch {
        // It cannot be told cheaply, so it is not told.
      }
    }
    return lost;
  };

  const stop = async (machine: Usable, by: "idle" | "settle", now: number): Promise<boolean> => {
    const lost = by === "settle" ? await lostOn(machine) : undefined;
    try {
      await bb.call(machines.power, { machineId: machine.id, to: "stopped" });
    } catch {
      return false;
    }
    deps.forget(machine.id, false);
    noted.delete(machine.id);
    await life.update((kept) => {
      delete kept.used[machine.id];
      if (by === "settle") kept.settled[machine.id] = now;
    });
    await say(machine.id, {
      power: "stopped",
      stoppedAt: now,
      by,
      ...(by === "settle" ? { deleteAt: now + keepMs, lost: lost as unknown as Json } : {}),
    });
    return true;
  };

  const ownMachines = async () => {
    await writing;
    const ids = await ownIds(true);
    return (await deps.usable()).filter((one) => ids.has(one.id));
  };

  const settle = async (now: number): Promise<string[]> => {
    const stopped: string[] = [];
    for (const machine of await ownMachines()) {
      if ((await life.get()).settled[machine.id] !== undefined) continue;
      if (await stop(machine, "settle", now)) stopped.push(machine.name);
    }
    return stopped;
  };

  /**
   * When a machine whose stop or deletion failed is tried again. Its time stays where it was,
   * already passed, so without this the wake-up it asks for would be due again at once.
   */
  const retryAt = new Map<string, number>();

  const sweep = async (now: number) => {
    const stopped: string[] = [];
    const deleted: string[] = [];
    const kept = await life.get();
    const mine = await ownMachines();
    // A machine that is no longer the thread's own (removed, or kept for the workspace) is not
    // this thread's to stop or delete, and its times are forgotten. Kept, they asked for a
    // wake-up that was always due and that no sweep could clear: the thread was woken again the
    // moment it went to sleep, several times a second, for as long as it existed.
    const ids = new Set(mine.map((machine) => machine.id));
    const gone = [...Object.keys(kept.used), ...Object.keys(kept.settled)].filter(
      (id) => !ids.has(id),
    );
    if (gone.length > 0) {
      await life.update((doc) => {
        for (const id of gone) {
          delete doc.used[id];
          delete doc.settled[id];
        }
      });
      for (const id of gone) retryAt.delete(id);
    }
    for (const machine of mine) {
      if ((retryAt.get(machine.id) ?? 0) > now) continue;
      retryAt.delete(machine.id);
      const settledAt = kept.settled[machine.id];
      if (settledAt !== undefined) {
        if (now - settledAt < keepMs) continue;
        const before = (await machineResource(machine.id))?.state as { lost?: Json } | undefined;
        try {
          await bb.call(machines.delete, { machineId: machine.id });
        } catch (error) {
          // Already gone is what was wanted; anything else is tried again at the next sweep.
          if (!(error instanceof OpError) || error.code !== "not_found") {
            retryAt.set(machine.id, now + RETRY_MS);
            continue;
          }
        }
        deps.forget(machine.id, true);
        await life.update((doc) => {
          delete doc.settled[machine.id];
          delete doc.used[machine.id];
        });
        await say(
          machine.id,
          { power: "deleted", deletedAt: now, lost: before?.lost ?? [] },
          `Deleted ${Math.round(keepMs / DAY_MS)} days after its thread was settled`,
        );
        deleted.push(machine.name);
        continue;
      }
      // Work going on there is use, whenever it began.
      if (held.has(machine.id)) continue;
      const usedAt = Math.max(kept.used[machine.id] ?? 0, noted.get(machine.id) ?? 0);
      if (usedAt === 0 || now - usedAt < idleMs) continue;
      if (!(await isOnline(links, machine.id))) {
        await life.update((doc) => void delete doc.used[machine.id]);
        continue;
      }
      if (await stop(machine, "idle", now)) stopped.push(machine.name);
      else retryAt.set(machine.id, now + RETRY_MS);
    }
    return { stopped, deleted };
  };

  bb.implement(machines.noteUse, async ({ machineId }) => {
    void touch(machineId);
    await writing;
    return { usedAt: (await life.get()).used[machineId] ?? null };
  });
  bb.implement(machines.settleThread, async () => ({ stopped: await settle(bb.now()) }));
  bb.implement(machines.sweep, async ({ now }) => sweep(now ?? bb.now()));
  bb.wake({
    tick: async () => void (await sweep(bb.now())),
    next: async () => {
      const kept = await life.get();
      const later = (id: string, at: number) => Math.max(at, retryAt.get(id) ?? 0);
      const times = [
        ...Object.entries(kept.used).map(([id, at]) =>
          later(id, Math.max(at, noted.get(id) ?? 0) + idleMs),
        ),
        ...Object.entries(kept.settled).map(([id, at]) => later(id, at + keepMs)),
      ];
      return times.length === 0 ? null : Math.min(...times) + 1000;
    },
  });

  // --- Terminals.

  const where = async (terminalId: string) => {
    const kept = (await terminals.get()).terminals[terminalId];
    if (kept === undefined) return fail("not_found", "There is no such terminal");
    return kept;
  };
  type Info = Omit<Terminal, "terminalId" | "machine"> & { id: string };
  const shownTerminal = (machine: string, { id, ...info }: Info): Terminal => ({
    terminalId: id,
    machine,
    ...info,
  });

  bb.implement(machines.terminalOpen, async (input, context) => {
    await onlyItsCreator(bb, context);
    const target = await need(input.machine);
    if (target.machine.readOnly) fail("conflict", `${target.machine.name} is read-only`);
    if (
      target.machine.traits.transport !== "link" &&
      deps.sandboxOf(target.machine)?.terminals === undefined
    ) {
      fail(
        "unavailable",
        `${target.machine.name} has no terminal: it is not reached through a daemon`,
      );
    }
    const terminalId = input.terminalId ?? randomId();
    const info = await term<Info>(target.machine.id, {
      op: "open",
      term: terminalId,
      cols: input.cols,
      rows: input.rows,
      cwd: input.cwd === undefined ? target.cwd : deps.within(target, input.cwd),
      ...(input.env === undefined ? {} : { env: input.env }),
    });
    await terminals.update((kept) => {
      kept.terminals[terminalId] = { machineId: target.machine.id, machine: target.machine.name };
    });
    return shownTerminal(target.machine.name, info);
  });
  bb.implement(machines.terminalWrite, async ({ terminalId, data }, context) => {
    await onlyItsCreator(bb, context);
    const { machineId } = await where(terminalId);
    const bytes = new TextEncoder().encode(data);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    await term(machineId, { op: "write", term: terminalId, data: btoa(binary) });
    await touch(machineId);
    return { ok: true as const };
  });
  bb.implement(machines.terminalResize, async ({ terminalId, cols, rows }, context) => {
    await onlyItsCreator(bb, context);
    const { machineId } = await where(terminalId);
    await term(machineId, { op: "resize", term: terminalId, cols, rows });
    return { ok: true as const };
  });
  bb.implement(machines.terminalClose, async ({ terminalId }, context) => {
    await onlyItsCreator(bb, context);
    const { machineId } = await where(terminalId);
    // A machine that is off has no terminals left to end.
    if (await reachable(machineId)) {
      await term(machineId, { op: "close", term: terminalId }).catch((error: unknown) => {
        if (!(error instanceof OpError && error.code === "unavailable")) throw error;
      });
    }
    await terminals.update((kept) => void delete kept.terminals[terminalId]);
    return { ok: true as const };
  });
  bb.implement(machines.terminalRead, async ({ terminalId, after, waitMs }, context) => {
    await onlyItsCreator(bb, context);
    const { machineId } = await where(terminalId);
    const raw = (from: number, wait: number) =>
      term<TerminalOutput>(machineId, { op: "read", term: terminalId, from, waitMs: wait });
    // A stored value that is printed there is shown to whoever watches as its name, as it is
    // to the model (terminal-mask.ts).
    const mask = await deps.mask?.().catch((error: unknown) => {
      bb.log.warn("Stored values could not be masked in a terminal", { error });
      return undefined;
    });
    const read =
      mask === undefined || mask.count === 0
        ? await raw(after ?? 0, waitMs ?? 0)
        : await readMasked(raw, mask, after ?? 0, waitMs ?? 0);
    // Something being printed is something being done there.
    if (read.data !== "") await touch(machineId);
    return read;
  });
  bb.implement(machines.terminalList, async (_input, context) => {
    await onlyItsCreator(bb, context);
    const kept = (await terminals.get()).terminals;
    const byMachine = new Map<string, string>();
    for (const { machineId, machine } of Object.values(kept)) byMachine.set(machineId, machine);
    const found: Terminal[] = [];
    for (const [machineId, machine] of byMachine) {
      if (!(await reachable(machineId))) continue;
      const list = await term<Info[]>(machineId, { op: "list" }).catch(() => []);
      for (const info of list) {
        if (kept[info.id]?.machineId === machineId) found.push(shownTerminal(machine, info));
      }
    }
    // What the machines no longer have ended with a daemon, or was forgotten after ending.
    const gone = Object.keys(kept).filter((id) => !found.some((one) => one.terminalId === id));
    if (gone.length > 0) {
      await terminals.update((doc) => {
        for (const id of gone) delete doc.terminals[id];
      });
    }
    return { terminals: found.sort((a, b) => a.startedAt - b.startedAt) };
  });
  /** End every terminal this thread has on a machine it lets go of. */
  const releaseTerminals = async (machineId: string) => {
    if (await reachable(machineId)) await term(machineId, { op: "release" }).catch(() => {});
    await terminals.update((kept) => {
      for (const [id, one] of Object.entries(kept.terminals)) {
        if (one.machineId === machineId) delete kept.terminals[id];
      }
    });
  };

  // --- Ports.

  bb.implement(machines.portTarget, async ({ machine }) => {
    const target = await need(machine);
    if (target.machine.traits.transport !== "link") {
      fail(
        "unavailable",
        `${target.machine.name} has no ports to reach: it is not reached through a daemon`,
      );
    }
    return { machineId: target.machine.id, machine: target.machine.name };
  });
  bb.implement(machines.previewOpen, async ({ machine, port, ttlMs }) => {
    // Said before anything about the machine: no machine's port can be opened here.
    if (previewAddress(bb.env) === null) fail("unavailable", NO_PREVIEWS);
    const target = await need(machine);
    if (target.machine.traits.transport !== "link") {
      fail(
        "unavailable",
        `${target.machine.name} has no ports to reach: it is not reached through a daemon`,
      );
    }
    const { previews } = await bb.call(machines.previewBook, {
      threadId,
      open: {
        machineId: target.machine.id,
        machine: target.machine.name,
        port,
        ...(ttlMs === undefined ? {} : { ttlMs }),
      },
    });
    await touch(target.machine.id);
    return previews[0]!;
  });
  bb.implement(machines.previewClose, async ({ previewId }) => {
    await bb.call(machines.previewBook, { threadId, close: previewId });
    return { ok: true as const };
  });
  bb.implement(machines.previewList, () => bb.call(machines.previewBook, { threadId }));
  bb.add(resources.kind, {
    kind: "preview",
    label: "Preview",
    derive: async (resource): Promise<Json | undefined> => {
      const data = resource.data as Partial<PreviewData> | null;
      if (typeof data?.machine !== "string" || typeof data.port !== "number") return undefined;
      // `url` is the port under the thread's own path, for a client with the app's session.
      // `previewUrl` is its own origin, there once somebody has opened it.
      const path = `/api/v1/threads/${encodeURIComponent(threadId)}/ports/${data.port}/`;
      const open = (
        await bb.call(machines.previewBook, { threadId }).catch(() => undefined)
      )?.previews.find((one) => one.machine === data.machine && one.port === data.port);
      const url: Record<string, Json> = {
        url: path,
        ...(open === undefined
          ? {}
          : { previewUrl: open.url, previewId: open.previewId, expiresAt: open.expiresAt }),
      };
      const machine = (await deps.usable()).find((one) => one.name === data.machine);
      if (machine === undefined || links === null || !(await isOnline(links, machine.id))) {
        return {
          answers: false,
          ...url,
          why: machine === undefined ? "no such machine" : "stopped",
        };
      }
      // Any answer at all is a server on the port, whatever it thinks of the question.
      const response = await links.get(machine.id).fetch(
        new Request("http://computer/http", {
          method: "POST",
          headers: {
            "x-tunnel": encodeURIComponent(
              JSON.stringify({ port: data.port, method: "GET", path: "/", headers: [] }),
            ),
          },
        }),
      );
      await response.body?.cancel().catch(() => {});
      const said = response.headers.get("x-tunnel");
      if (!response.ok || said === null)
        return { answers: false, ...url, why: "nothing listening" };
      return {
        answers: true,
        ...url,
        status: (JSON.parse(decodeURIComponent(said)) as { status: number }).status,
      };
    },
  });

  // --- Files.

  bb.implement(machines.listDir, async (input, context) => {
    await onlyItsCreator(bb, context);
    const target = await need(input.machine);
    const path = input.path === undefined ? target.cwd : deps.within(target, input.path);
    let listed: readonly { name: string; kind: string; size?: number; mtimeMs?: number }[];
    try {
      listed = (await target.sandbox.fs.list(path)) as never;
    } catch (error) {
      return fail("not_found", `${path} could not be listed: ${(error as Error).message}`);
    }
    const entries = listed
      .map((one): DirEntry => ({
        name: one.name,
        kind: one.kind === "directory" || one.kind === "symlink" ? one.kind : "file",
        size: one.size ?? 0,
        mtimeMs: one.mtimeMs ?? 0,
      }))
      .sort(
        (a, b) =>
          Number(b.kind === "directory") - Number(a.kind === "directory") ||
          (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
    return {
      path,
      entries: entries.slice(0, MAX_DIR_ENTRIES),
      truncated: entries.length > MAX_DIR_ENTRIES,
    };
  });
  bb.implement(machines.stat, async (input) => {
    const target = await need(input.machine);
    const path = deps.within(target, input.path);
    const found = (await target.sandbox.fs.stat(path).catch(() => undefined)) as
      | { kind: string; size?: number; mtimeMs?: number }
      | undefined;
    return {
      path,
      entry:
        found === undefined
          ? null
          : {
              kind:
                found.kind === "directory" || found.kind === "symlink"
                  ? (found.kind as "directory" | "symlink")
                  : ("file" as const),
              size: found.size ?? 0,
              mtimeMs: found.mtimeMs ?? 0,
            },
    };
  });
  bb.implement(machines.search, async (input, context) => {
    await onlyItsCreator(bb, context);
    const target = await need(input.machine);
    const path = input.path === undefined ? target.cwd : deps.within(target, input.path);
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 50)), 500);
    // In a repository: what git tracks and what it has not seen but does not ignore. Elsewhere:
    // every file but the folders nobody means. Either way directories are the files' parents.
    const script = [
      `cd ${q(path)} || exit 3`,
      `if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then`,
      `  git -c core.quotepath=off ls-files --cached --others --exclude-standard`,
      `else`,
      `  find . \\( -name .git -o -name node_modules \\) -prune -o -type f -print | sed 's|^\\./||'`,
      `fi 2>/dev/null | awk -v q=${q(input.query.toLowerCase())} -v max=${limit + 1} '`,
      `  function offer(p, kind) { if (seen[p]++) return; if (index(tolower(p), q) == 0) return;`,
      `    print kind "\\t" p; if (++n >= max) exit }`,
      `  { d = $0; while (sub(/\\/[^\\/]*$/, "", d)) dirs[d] = 1; offer($0, "file") }`,
      `  END { if (n < max) for (d in dirs) offer(d, "directory") }'`,
    ].join("\n");
    const outcome = await target.sandbox.exec(script, { cwd: "/", timeoutMs: 20_000 });
    if (outcome.exitCode === 3) fail("not_found", `There is no directory ${path}`);
    const found = outcome.output
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((parts) => parts.length === 2 && (parts[0] === "file" || parts[0] === "directory"))
      .map(([kind, name]) => ({ path: name!, kind: kind as "file" | "directory" }));
    return { path, entries: found.slice(0, limit), truncated: found.length > limit };
  });
  bb.implement(machines.readFile, async (input, context) => {
    await onlyItsCreator(bb, context);
    const target = await need(input.machine);
    const path = deps.within(target, input.path);
    const found = (await target.sandbox.fs.stat(path).catch(() => undefined)) as
      | { kind: string; size?: number }
      | undefined;
    if (found === undefined || found.kind === "directory") return { text: null };
    const size = found.size ?? 0;
    if (size > MAX_READ_BYTES) return { text: null, size, tooLarge: true };
    let bytes: Uint8Array;
    try {
      bytes = await target.sandbox.fs.readFile(path);
    } catch {
      return { text: null };
    }
    // As git tells them apart: a text file has no NUL in its first part.
    if (bytes.subarray(0, 8000).includes(0))
      return { text: null, size: bytes.length, binary: true };
    return { text: new TextDecoder().decode(bytes), size: bytes.length };
  });
  const pictures = thread.doc(PicturesDoc);
  /** Bytes as base64, in pieces: one call with every byte as an argument is more than a stack holds. */
  const base64Of = (bytes: Uint8Array): string => {
    let raw = "";
    for (let at = 0; at < bytes.length; at += 0x8000) {
      raw += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }
    return btoa(raw);
  };
  /** A picture on a machine as it stands, or why there is none. A stopped machine is left stopped. */
  const pictureOn = async (
    target: Target,
    path: string,
  ): Promise<{ bytes: Uint8Array } | { tooLarge: boolean }> => {
    const found = (await target.sandbox.fs.stat(path).catch(() => undefined)) as
      | { kind: string; size?: number }
      | undefined;
    if (found === undefined || found.kind === "directory") return { tooLarge: false };
    if ((found.size ?? 0) > MAX_MEDIA_BYTES) return { tooLarge: true };
    const bytes = await target.sandbox.fs.readFile(path).catch(() => undefined);
    if (bytes === undefined) return { tooLarge: false };
    return bytes.length > MAX_MEDIA_BYTES ? { tooLarge: true } : { bytes };
  };
  /**
   * The machines a picture with no machine named may be on, each reached as it stands: the one
   * the thread works on, then the ones its calls named, last named first. One that is stopped,
   * gone or no longer the thread's to use is passed over. Fails as the first one did when none
   * can be reached.
   */
  async function* placesToLook(): AsyncGenerator<Target> {
    const seen = new Set<string>();
    let first: unknown;
    try {
      const target = await deps.asItIs(undefined);
      seen.add(target.machine.id);
      yield target;
    } catch (error) {
      first = error;
    }
    const named = (await pictures.get()).named ?? [];
    if (named.length > 0) {
      const list = await deps.usable().catch(() => [] as Usable[]);
      for (const id of named) {
        const machine = list.find((one) => one.id === id);
        if (machine === undefined || seen.has(id)) continue;
        try {
          const target = await deps.asItIs(machine.name);
          seen.add(target.machine.id);
          yield target;
        } catch (error) {
          first ??= error;
        }
      }
    }
    if (seen.size === 0 && first !== undefined) throw first;
  }
  /** A picture as a sub-thread of this one kept it, for a report that named it. */
  const fromSubThreads = async (path: string): Promise<Uint8Array | undefined> => {
    if (!isAbsolute(path)) return undefined;
    const listed = await bb.call(subthreads.list, { threadId }).catch(() => undefined);
    // Newest first: a later report is likelier to be the one this reply names.
    for (const child of [...(listed?.subthreads ?? [])].reverse()) {
      const read = await bb
        .call(machines.readMedia, { threadId: child.id, path, kept: true })
        .catch(() => undefined);
      if (read?.data) return bytesOf(read.data);
    }
    return undefined;
  };
  const bytesOf = (data: string): Uint8Array => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

  bb.implement(machines.readMedia, async (input) => {
    const mimeType = mediaTypeOf(input.path);
    if (mimeType === undefined) return { data: null };
    // What a reply showed is kept with the thread, and is there with the machine stopped or gone.
    const under = input.path.startsWith("~/") ? input.path.slice(2) : undefined;
    const places = isAbsolute(input.path)
      ? [input.path]
      : under === undefined || deps.blobs === undefined
        ? []
        : (await pictures.get()).homes.map((home) => `${home.replace(/\/$/, "")}/${under}`);
    for (const place of places) {
      const kept = await deps.blobs?.get(pictureKey(place)).catch(() => undefined);
      if (kept !== undefined) return { data: base64Of(await kept.bytes()), mimeType };
    }
    // Another thread asking for what this one kept, and nothing more: a sub-thread's report.
    if (input.kept === true) return { data: null };
    if (input.machine !== undefined) {
      const target = await deps.asItIs(input.machine);
      const read = await pictureOn(target, deps.within(target, input.path));
      if (!("bytes" in read))
        return read.tooLarge ? { data: null, tooLarge: true } : { data: null };
      return { data: base64Of(read.bytes), mimeType };
    }
    let tooLarge = false;
    for await (const target of placesToLook()) {
      const read = await pictureOn(target, deps.within(target, input.path));
      if ("bytes" in read) return { data: base64Of(read.bytes), mimeType };
      tooLarge ||= read.tooLarge;
    }
    if (tooLarge) return { data: null, tooLarge: true };
    // A reply that passes on a sub-thread's report names the pictures the sub-thread kept. What
    // is found there is kept here too, as it would have been when the reply was made.
    const relayed = await fromSubThreads(input.path);
    if (relayed === undefined) return { data: null };
    await deps.blobs
      ?.put(pictureKey(input.path), relayed, { contentType: mimeType })
      .catch(() => undefined);
    return { data: base64Of(relayed), mimeType };
  });

  /**
   * Keep the pictures a reply shows, as they are now. Each is read from the machine the thread
   * works on, which is up when its agent has just made them, or else from a machine its calls
   * named; nothing is started for it. A picture on none of them is looked for among what the
   * thread's sub-threads kept, for a reply that passes on a report. One found nowhere is left
   * to be read when somebody looks.
   */
  const keepPictures = async (text: string): Promise<void> => {
    const blobs = deps.blobs;
    const named = blobs === undefined ? [] : picturesNamedIn(text);
    if (blobs === undefined || named.length === 0) return;
    const targets: Target[] = [];
    try {
      for await (const target of placesToLook()) targets.push(target);
    } catch {
      // No machine to read them from: what sub-threads kept may still have them.
    }
    for (const name of named) {
      let kept = false;
      for (const target of targets) {
        const path = deps.within(target, name);
        const read = await pictureOn(target, path);
        if (!("bytes" in read)) continue;
        const home = target.sandbox.home;
        if (!(await pictures.get()).homes.includes(home)) {
          await pictures.update((state) => {
            if (!state.homes.includes(home)) state.homes.push(home);
          });
        }
        await blobs.put(pictureKey(path), read.bytes, { contentType: mediaTypeOf(path) });
        kept = true;
        break;
      }
      if (kept) continue;
      const relayed = await fromSubThreads(name);
      if (relayed !== undefined) {
        await blobs.put(pictureKey(name), relayed, { contentType: mediaTypeOf(name) });
      }
    }
  };

  /** Machines a call named, as `PicturesDoc` keeps them; written once each time the first changes. */
  let lastNamed: string | undefined;
  const named = (machineId: string): void => {
    if (lastNamed === machineId) return;
    lastNamed = machineId;
    writing = writing
      .then(() =>
        pictures.update((state) => {
          const list = (state.named ?? []).filter((id) => id !== machineId);
          state.named = [machineId, ...list].slice(0, MAX_NAMED);
        }),
      )
      .then(
        () => {},
        () => {
          if (lastNamed === machineId) lastNamed = undefined;
        },
      );
  };

  return { touch, hold, written: () => writing, releaseTerminals, keepPictures, named };
}
