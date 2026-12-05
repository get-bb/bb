// agents: where a new thread would work. On a new thread a person may pick one of their
// computers (`machines.list`), and a project (a repository) from what their agents worked on
// lately, or leave it to the agent ("Agent decides"). It goes to the server with the thread's
// first message (`threads.send`'s `where`): a computer by its id puts the thread on it, in the
// folder where that project was last worked on there; a repository is a hint for the model.
// There are no sandboxes in bb box: a thread is put on a computer the person may use, or the
// agent picks one. The choice is kept by the browser for the next new thread.
import { frameStorage } from "@bb-box/agents-client/frameStorage";
import type { AgentsWhereHint } from "@bb-box/agents-shared/types";

import { parseAgentsPlace } from "./agentsPlace";

/**
 * The choice as it goes over the wire. `repository` is the name a thread's row shows it under
 * and `remote` its `owner/name`; `machineId` a computer from `machines.list`, by its id, and
 * `machine` its name as shown; `path` where a thread last worked on the repository on it.
 */
export type WhereHint = AgentsWhereHint;

/** One of the person's computers, as `machines.list` lists it. */
export type WhereComputer = { readonly id: string; readonly name: string };

/** What a thread says of where it worked: the fields of its row. */
export type WhereThread = {
  readonly worktreePath: string | null;
  readonly agentsRepository?: string | null | undefined;
  readonly agentsRepositoryRemote?: string | undefined;
  readonly updatedAt: string;
};

export type WherePair = {
  readonly repository: string;
  readonly remote?: string;
  readonly computer: WhereComputer;
  readonly path: string | null;
  readonly usedAt: number;
};
export type WhereProject = {
  readonly repository: string;
  readonly remote?: string;
  /** Where it was last worked on. */
  readonly last: WherePair;
};
export type WhereRecents = {
  readonly pairs: ReadonlyArray<WherePair>;
  readonly projects: ReadonlyArray<WhereProject>;
  /** The person's computers: those their threads used, the one used last first, then the rest. */
  readonly computers: ReadonlyArray<WhereComputer>;
};

const MAX_PAIRS = 4;
const MAX_PROJECTS = 8;

/**
 * The projects the person's threads worked on, on the computers they may use now, and those
 * computers: the ones used last first. A thread's place names its computer by name; a place on
 * one that is not listed (a sandbox of before, a computer removed or no longer shared) is left
 * out.
 */
export function whereRecents(
  threads: ReadonlyArray<WhereThread>,
  computers: ReadonlyArray<WhereComputer>,
): WhereRecents {
  const byName = new Map(
    computers.map((computer) => [computer.name, computer]),
  );
  const pairs = new Map<string, WherePair>();
  const usedAt = new Map<string, number>();
  for (const thread of threads) {
    const place = parseAgentsPlace(thread.worktreePath);
    if (place === null) continue;
    const computer = byName.get(place.machine);
    if (computer === undefined) continue;
    const at = Date.parse(thread.updatedAt) || 0;
    if (at > (usedAt.get(computer.id) ?? -1)) usedAt.set(computer.id, at);
    const repository = thread.agentsRepository?.trim();
    if (!repository) continue;
    const key = `${repository}\n${computer.id}`;
    const known = pairs.get(key);
    if (known !== undefined && known.usedAt >= at) continue;
    const remote = thread.agentsRepositoryRemote ?? known?.remote;
    pairs.set(key, {
      repository,
      ...(remote === undefined ? {} : { remote }),
      computer,
      path: place.path,
      usedAt: at,
    });
  }
  const newestFirst = [...pairs.values()].toSorted(
    (a, b) => b.usedAt - a.usedAt,
  );
  const projects = new Map<string, WhereProject>();
  for (const pair of newestFirst) {
    const known = projects.get(pair.repository);
    if (known === undefined) {
      projects.set(pair.repository, {
        repository: pair.repository,
        ...(pair.remote === undefined ? {} : { remote: pair.remote }),
        last: pair,
      });
    } else if (known.remote === undefined && pair.remote !== undefined) {
      projects.set(pair.repository, { ...known, remote: pair.remote });
    }
  }
  return {
    pairs: newestFirst.slice(0, MAX_PAIRS),
    projects: [...projects.values()].slice(0, MAX_PROJECTS),
    computers: computers
      .map((computer, order) => ({
        computer,
        order,
        at: usedAt.get(computer.id) ?? -1,
      }))
      .toSorted((a, b) => b.at - a.at || a.order - b.order)
      .map((one) => one.computer),
  };
}

const onComputer = (computer: WhereComputer) => ({
  machineId: computer.id,
  machine: computer.name,
});

/** The choice a recent pair is: the project, on that computer, in its folder there. */
export function whereOfPair(pair: WherePair): WhereHint {
  return {
    repository: pair.repository,
    ...(pair.remote === undefined ? {} : { remote: pair.remote }),
    ...onComputer(pair.computer),
    ...(pair.path === null ? {} : { path: pair.path }),
  };
}

/** A project picked by itself goes where it was last worked on. */
export const whereOfProject = (project: WhereProject): WhereHint =>
  whereOfPair(project.last);

/**
 * A computer picked by itself keeps the project that is chosen, and its folder there if a
 * thread worked on it there.
 */
export function whereOnComputer(
  current: WhereHint | null,
  computer: WhereComputer,
  recents: WhereRecents,
): WhereHint {
  const repository = current?.repository;
  const project =
    repository === undefined
      ? {}
      : {
          repository,
          ...(current?.remote === undefined ? {} : { remote: current.remote }),
        };
  const there = recents.pairs.find(
    (pair) =>
      pair.repository === repository && pair.computer.id === computer.id,
  );
  return {
    ...project,
    ...onComputer(computer),
    ...(there === undefined || there.path === null ? {} : { path: there.path }),
  };
}

/**
 * A kept choice against the computers the person may use now: its computer by the name it has
 * now; one no longer listed (removed, no longer shared) is dropped, with its folder, and the
 * agent decides where. A choice kept before ids were (a name alone) is taken by its name, or
 * dropped. Unchanged while the list is not known.
 */
export function whereAmong(
  where: WhereHint | null,
  computers: ReadonlyArray<WhereComputer> | undefined,
): WhereHint | null {
  if (where === null || computers === undefined) return where;
  if (where.machineId === undefined && where.machine === undefined)
    return where;
  const computer =
    where.machineId === undefined
      ? computers.find((one) => one.name === where.machine)
      : computers.find((one) => one.id === where.machineId);
  const { machineId: _id, machine: _name, path, ...project } = where;
  if (computer === undefined)
    return project.repository === undefined ? null : project;
  return {
    ...project,
    ...onComputer(computer),
    ...(path === undefined ? {} : { path }),
  };
}

/** The choice in a few words: "storefront-web on studio". */
export function whereLabel(where: WhereHint): string {
  const on = where.machine;
  if (where.repository === undefined) return on ?? "";
  return on === undefined ? where.repository : `${where.repository} on ${on}`;
}

const sameWhere = (a: WhereHint | null, b: WhereHint | null) =>
  a?.repository === b?.repository &&
  (a?.machineId ?? a?.machine) === (b?.machineId ?? b?.machine);
export { sameWhere };

// ---- The choice, kept by the browser -----------------------------------------------------

const STORAGE_KEY = "agents:where-hint";
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: WhereHint | null } | undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** A stored choice, read leniently: whatever is there may be from an older build. */
export function whereFromStored(raw: string | null): WhereHint | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const given = parsed as Record<string, unknown>;
  const repository = text(given.repository);
  const remote = text(given.remote);
  // A sandbox kept by an older build is not one now: the agent decides where.
  const machineId = text(given.machineId);
  const machine = text(given.machine);
  const path = text(given.path);
  if (
    repository === undefined &&
    machine === undefined &&
    machineId === undefined
  )
    return null;
  return {
    ...(repository === undefined ? {} : { repository }),
    ...(repository === undefined || remote === undefined ? {} : { remote }),
    ...(machineId === undefined ? {} : { machineId }),
    ...(machine === undefined ? {} : { machine }),
    ...(machine === undefined || path === undefined ? {} : { path }),
  };
}

const storage = (): Storage | null => frameStorage;

/** The choice as it stands: what the next new thread is sent with. Null: the agent decides. */
export function readWhereHint(): WhereHint | null {
  const raw = storage()?.getItem(STORAGE_KEY) ?? null;
  if (cached === undefined || cached.raw !== raw)
    cached = { raw, value: whereFromStored(raw) };
  return cached.value;
}

export function writeWhereHint(next: WhereHint | null): void {
  const store = storage();
  try {
    if (next === null) store?.removeItem(STORAGE_KEY);
    else store?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A browser that keeps nothing forgets the choice with the page.
  }
  for (const listener of listeners) listener();
}

export function subscribeWhereHint(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
