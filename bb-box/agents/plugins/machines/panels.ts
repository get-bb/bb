import { doc, fail, OpError } from "@bb-box/agents-plugin";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import type { Sandbox, SandboxTerminals } from "@bb-box/agents-sandbox";
import { subthreads } from "../subthreads/contract.ts";
import {
  type DirEntry,
  type Machine,
  MAX_DIR_ENTRIES,
  MAX_MEDIA_BYTES,
  MAX_READ_BYTES,
  mediaTypeOf,
  machines,
  type Terminal,
  type TerminalOutput,
} from "./contract.ts";
import type { Masker } from "../credentials/mask.ts";
import { isAbsolute, pictureKey, picturesNamedIn } from "./pictures.ts";
import type { MachineTarget } from "./env.ts";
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
const TerminalsDoc = doc<{
  terminals: Record<string, { machineId: string; machine: string }>;
}>("machines.terminals", () => ({ terminals: {} }));

/**
 * The homes of the machines a reply's pictures were kept from. A picture named from where the
 * thread works is asked for as `~/…` when that is the machine's home, and with the machine
 * stopped only this says which path that was. `named` is the machines a call of the thread
 * named, last named first: a thread that works on a person's computer by naming it on each call
 * has no machine of its own to read a reply's pictures from, so they are looked for there.
 */
const PicturesDoc = doc<{ homes: string[]; named?: string[] }>(
  "machines.pictures",
  () => ({
    homes: [],
    named: [],
  }),
);
/** How many named machines a reply's pictures are looked for on. */
const MAX_NAMED = 4;

const q = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;
const randomId = () =>
  `term_${[...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/**
 * What the app's panels need of a thread's machines: terminals, directory listings, file search
 * and reading files, and the pictures a reply shows.
 */
export function implementPanels(
  bb: TrustedServerApi,
  deps: PanelDeps,
): {
  /** Ends once what was set going so far is written down. */
  written(): Promise<void>;
  releaseTerminals(id: string): Promise<void>;
  /** Keep the pictures a reply's Markdown shows among the thread's own files. */
  keepPictures(text: string): Promise<void>;
  /** A call named this machine: a reply's pictures may be on it. */
  named(machineId: string): void;
} {
  const { threadId, need } = deps;
  const thread = bb.thread!;
  const terminals = thread.doc(TerminalsDoc);
  /** The thread's terminals on a machine whose sandbox has terminals (a computer in Machines). */
  const ownTerminals = async (
    machineId: string,
  ): Promise<SandboxTerminals | undefined> => {
    const machine = (await deps.usable()).find((one) => one.id === machineId);
    return machine === undefined
      ? undefined
      : deps.sandboxOf(machine)?.terminals?.(threadId);
  };
  /** Ask the machine's terminals (`TermFrame`). */
  const term = async <T>(
    machineId: string,
    body: Record<string, unknown>,
  ): Promise<T> => {
    const own = await ownTerminals(machineId);
    if (own === undefined)
      return fail("unavailable", "That machine has no terminals");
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
  /** Whether a machine's terminals can be asked now. */
  const reachable = async (machineId: string) =>
    (await ownTerminals(machineId)) !== undefined;

  // --- Terminals.

  const where = async (terminalId: string) => {
    const kept = (await terminals.get()).terminals[terminalId];
    if (kept === undefined)
      return fail("not_found", "There is no such terminal");
    return kept;
  };
  type Info = Omit<Terminal, "terminalId" | "machine"> & { id: string };
  const shownTerminal = (machine: string, { id, ...info }: Info): Terminal => ({
    terminalId: id,
    machine,
    ...info,
  });

  bb.implement(machines.terminalOpen, async (input) => {
    const target = await need(input.machine);
    if (target.machine.readOnly)
      fail("conflict", `${target.machine.name} is read-only`);
    if (deps.sandboxOf(target.machine)?.terminals === undefined) {
      fail("unavailable", `${target.machine.name} has no terminals`);
    }
    const terminalId = input.terminalId ?? randomId();
    const info = await term<Info>(target.machine.id, {
      op: "open",
      term: terminalId,
      cols: input.cols,
      rows: input.rows,
      cwd:
        input.cwd === undefined ? target.cwd : deps.within(target, input.cwd),
      ...(input.env === undefined ? {} : { env: input.env }),
    });
    await terminals.update((kept) => {
      kept.terminals[terminalId] = {
        machineId: target.machine.id,
        machine: target.machine.name,
      };
    });
    return shownTerminal(target.machine.name, info);
  });
  bb.implement(machines.terminalWrite, async ({ terminalId, data }) => {
    const { machineId } = await where(terminalId);
    const bytes = new TextEncoder().encode(data);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    await term(machineId, {
      op: "write",
      term: terminalId,
      data: btoa(binary),
    });
    return { ok: true as const };
  });
  bb.implement(machines.terminalResize, async ({ terminalId, cols, rows }) => {
    const { machineId } = await where(terminalId);
    await term(machineId, { op: "resize", term: terminalId, cols, rows });
    return { ok: true as const };
  });
  bb.implement(machines.terminalClose, async ({ terminalId }) => {
    const { machineId } = await where(terminalId);
    // A machine that is off has no terminals left to end.
    if (await reachable(machineId)) {
      await term(machineId, { op: "close", term: terminalId }).catch(
        (error: unknown) => {
          if (!(error instanceof OpError && error.code === "unavailable"))
            throw error;
        },
      );
    }
    await terminals.update((kept) => void delete kept.terminals[terminalId]);
    return { ok: true as const };
  });
  bb.implement(machines.terminalRead, async ({ terminalId, after, waitMs }) => {
    const { machineId } = await where(terminalId);
    const raw = (from: number, wait: number) =>
      term<TerminalOutput>(machineId, {
        op: "read",
        term: terminalId,
        from,
        waitMs: wait,
      });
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
    return read;
  });
  bb.implement(machines.terminalList, async () => {
    const kept = (await terminals.get()).terminals;
    const byMachine = new Map<string, string>();
    for (const { machineId, machine } of Object.values(kept))
      byMachine.set(machineId, machine);
    const found: Terminal[] = [];
    for (const [machineId, machine] of byMachine) {
      if (!(await reachable(machineId))) continue;
      const list = await term<Info[]>(machineId, { op: "list" }).catch(
        () => [],
      );
      for (const info of list) {
        if (kept[info.id]?.machineId === machineId)
          found.push(shownTerminal(machine, info));
      }
    }
    // What the machines no longer have ended with a daemon, or was forgotten after ending.
    const gone = Object.keys(kept).filter(
      (id) => !found.some((one) => one.terminalId === id),
    );
    if (gone.length > 0) {
      await terminals.update((doc) => {
        for (const id of gone) delete doc.terminals[id];
      });
    }
    return { terminals: found.sort((a, b) => a.startedAt - b.startedAt) };
  });
  /** End every terminal this thread has on a machine it lets go of. */
  const releaseTerminals = async (machineId: string) => {
    if (await reachable(machineId))
      await term(machineId, { op: "release" }).catch(() => {});
    await terminals.update((kept) => {
      for (const [id, one] of Object.entries(kept.terminals)) {
        if (one.machineId === machineId) delete kept.terminals[id];
      }
    });
  };

  // --- Files.

  bb.implement(machines.listDir, async (input) => {
    const target = await need(input.machine);
    const path =
      input.path === undefined ? target.cwd : deps.within(target, input.path);
    let listed: readonly {
      name: string;
      kind: string;
      size?: number;
      mtimeMs?: number;
    }[];
    try {
      listed = (await target.sandbox.fs.list(path)) as never;
    } catch (error) {
      return fail(
        "not_found",
        `${path} could not be listed: ${(error as Error).message}`,
      );
    }
    const entries = listed
      .map((one): DirEntry => ({
        name: one.name,
        kind:
          one.kind === "directory" || one.kind === "symlink"
            ? one.kind
            : "file",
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
    const found = (await target.sandbox.fs
      .stat(path)
      .catch(() => undefined)) as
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
  bb.implement(machines.search, async (input) => {
    const target = await need(input.machine);
    const path =
      input.path === undefined ? target.cwd : deps.within(target, input.path);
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
    const outcome = await target.sandbox.exec(script, {
      cwd: "/",
      timeoutMs: 20_000,
    });
    if (outcome.exitCode === 3)
      fail("not_found", `There is no directory ${path}`);
    const found = outcome.output
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(
        (parts) =>
          parts.length === 2 &&
          (parts[0] === "file" || parts[0] === "directory"),
      )
      .map(([kind, name]) => ({
        path: name!,
        kind: kind as "file" | "directory",
      }));
    return {
      path,
      entries: found.slice(0, limit),
      truncated: found.length > limit,
    };
  });
  bb.implement(machines.readFile, async (input) => {
    const target = await need(input.machine);
    const path = deps.within(target, input.path);
    const found = (await target.sandbox.fs
      .stat(path)
      .catch(() => undefined)) as { kind: string; size?: number } | undefined;
    if (found === undefined || found.kind === "directory")
      return { text: null };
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
    // A stored value in the file is shown as its name, as the read tool and the terminal show it.
    const mask = await deps.mask?.().catch((error: unknown) => {
      bb.log.warn("Stored values could not be masked in a file", { error });
      return undefined;
    });
    const text = new TextDecoder().decode(bytes);
    return {
      text: mask === undefined || mask.count === 0 ? text : mask(text),
      size: bytes.length,
    };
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
    const found = (await target.sandbox.fs
      .stat(path)
      .catch(() => undefined)) as { kind: string; size?: number } | undefined;
    if (found === undefined || found.kind === "directory")
      return { tooLarge: false };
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
  const fromSubThreads = async (
    path: string,
  ): Promise<Uint8Array | undefined> => {
    if (!isAbsolute(path)) return undefined;
    const listed = await bb
      .call(subthreads.list, { threadId })
      .catch(() => undefined);
    // Newest first: a later report is likelier to be the one this reply names.
    for (const child of [...(listed?.subthreads ?? [])].reverse()) {
      const read = await bb
        .call(machines.readMedia, { threadId: child.id, path, kept: true })
        .catch(() => undefined);
      if (read?.data) return bytesOf(read.data);
    }
    return undefined;
  };
  const bytesOf = (data: string): Uint8Array =>
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

  bb.implement(machines.readMedia, async (input) => {
    const mimeType = mediaTypeOf(input.path);
    if (mimeType === undefined) return { data: null };
    // What a reply showed is kept with the thread, and is there with the machine stopped or gone.
    const under = input.path.startsWith("~/") ? input.path.slice(2) : undefined;
    const places = isAbsolute(input.path)
      ? [input.path]
      : under === undefined || deps.blobs === undefined
        ? []
        : (await pictures.get()).homes.map(
            (home) => `${home.replace(/\/$/, "")}/${under}`,
          );
    for (const place of places) {
      const kept = await deps.blobs
        ?.get(pictureKey(place))
        .catch(() => undefined);
      if (kept !== undefined)
        return { data: base64Of(await kept.bytes()), mimeType };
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
        await blobs.put(pictureKey(path), read.bytes, {
          contentType: mediaTypeOf(path),
        });
        kept = true;
        break;
      }
      if (kept) continue;
      const relayed = await fromSubThreads(name);
      if (relayed !== undefined) {
        await blobs.put(pictureKey(name), relayed, {
          contentType: mediaTypeOf(name),
        });
      }
    }
  };

  /** What `named` set going, one after another. */
  let writing: Promise<void> = Promise.resolve();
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

  return { written: () => writing, releaseTerminals, keepPictures, named };
}
