// do-code: the "where" hint. On a new thread a person may say where they would have it work:
// a project (a repository) and a computer, picked from what their agents used lately. It
// binds nothing. It goes to the server with the thread's first message, the model is told it
// in a sentence, and the thread's row still fills in only once the agent really works
// somewhere. What is offered is read from the threads this browser already has; nothing is
// asked of the server for it. The choice is kept by the browser for the next new thread.
import type { DoCodeWhereHint } from "@do-code/shared/types";

import { parseDoCodePlace } from "./doCodePlace";
import { isSandboxName } from "./doCodeSidebarLines";

/**
 * The hint as it goes over the wire. `repository` is the name a thread's row shows it under
 * and `remote` its `owner/name`; `machine` is a computer by name, or `newSandbox` a new
 * sandbox of the thread's own in its place; `path` is where a thread last worked on the
 * repository on that computer.
 */
export type WhereHint = DoCodeWhereHint;

/** What a thread says of where it worked: the fields of its row. */
export type WhereThread = {
  readonly worktreePath: string | null;
  readonly doCodeRepository?: string | null | undefined;
  readonly doCodeRepositoryRemote?: string | undefined;
  readonly updatedAt: string;
};

export type WherePair = {
  readonly repository: string;
  readonly remote?: string;
  /** The computer's name; null for a sandbox, which is a thread's own and is not picked again. */
  readonly machine: string | null;
  readonly path: string | null;
  readonly usedAt: number;
};
export type WhereProject = {
  readonly repository: string;
  readonly remote?: string;
  /** Where it was last worked on. */
  readonly last: WherePair;
};
export type WhereComputer = { readonly machine: string; readonly usedAt: number };
export type WhereRecents = {
  readonly pairs: ReadonlyArray<WherePair>;
  readonly projects: ReadonlyArray<WhereProject>;
  readonly computers: ReadonlyArray<WhereComputer>;
};

const MAX_PAIRS = 4;
const MAX_PROJECTS = 8;
const MAX_COMPUTERS = 6;

/** The projects and computers a person's threads worked on, the ones used last first. */
export function whereRecents(threads: ReadonlyArray<WhereThread>): WhereRecents {
  const pairs = new Map<string, WherePair>();
  const computers = new Map<string, WhereComputer>();
  for (const thread of threads) {
    const place = parseDoCodePlace(thread.worktreePath);
    if (place === null) continue;
    const usedAt = Date.parse(thread.updatedAt) || 0;
    const sandbox = isSandboxName(place.machine);
    if (!sandbox) {
      const known = computers.get(place.machine);
      if (known === undefined || usedAt > known.usedAt) {
        computers.set(place.machine, { machine: place.machine, usedAt });
      }
    }
    const repository = thread.doCodeRepository?.trim();
    if (!repository) continue;
    const machine = sandbox ? null : place.machine;
    const key = `${repository}\n${machine ?? ""}`;
    const known = pairs.get(key);
    if (known !== undefined && known.usedAt >= usedAt) continue;
    const remote = thread.doCodeRepositoryRemote ?? known?.remote;
    pairs.set(key, {
      repository,
      ...(remote === undefined ? {} : { remote }),
      machine,
      path: place.path,
      usedAt,
    });
  }
  const newestFirst = [...pairs.values()].toSorted((a, b) => b.usedAt - a.usedAt);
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
    computers: [...computers.values()]
      .toSorted((a, b) => b.usedAt - a.usedAt)
      .slice(0, MAX_COMPUTERS),
  };
}

/** The hint a recent pair is: the project, and where it was. */
export function whereOfPair(pair: WherePair): WhereHint {
  return {
    repository: pair.repository,
    ...(pair.remote === undefined ? {} : { remote: pair.remote }),
    ...(pair.machine === null
      ? { newSandbox: true }
      : { machine: pair.machine, ...(pair.path === null ? {} : { path: pair.path }) }),
  };
}

/** A project picked by itself goes where it was last worked on. */
export const whereOfProject = (project: WhereProject): WhereHint => whereOfPair(project.last);

/**
 * A computer picked by itself keeps the project that is chosen, and says where that project
 * is on it, if a thread worked on it there.
 */
export function whereOnComputer(
  current: WhereHint | null,
  machine: string | null,
  recents: WhereRecents,
): WhereHint {
  const repository = current?.repository;
  const project =
    repository === undefined
      ? {}
      : { repository, ...(current?.remote === undefined ? {} : { remote: current.remote }) };
  if (machine === null) return { ...project, newSandbox: true };
  const there = recents.pairs.find(
    (pair) => pair.repository === repository && pair.machine === machine,
  );
  return {
    ...project,
    machine,
    ...(there === undefined || there.path === null ? {} : { path: there.path }),
  };
}

/** The hint in a few words: "storefront-web on studio". */
export function whereLabel(where: WhereHint): string {
  const on = where.newSandbox === true ? "a new sandbox" : where.machine;
  if (where.repository === undefined) return on ?? "";
  return on === undefined ? where.repository : `${where.repository} on ${on}`;
}

const sameWhere = (a: WhereHint | null, b: WhereHint | null) =>
  a?.repository === b?.repository &&
  a?.machine === b?.machine &&
  (a?.newSandbox === true) === (b?.newSandbox === true);
export { sameWhere };

// ---- The choice, kept by the browser -----------------------------------------------------

const STORAGE_KEY = "do-code:where-hint";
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
  const newSandbox = given.newSandbox === true;
  const machine = newSandbox ? undefined : text(given.machine);
  const path = text(given.path);
  if (repository === undefined && machine === undefined && !newSandbox) return null;
  return {
    ...(repository === undefined ? {} : { repository }),
    ...(repository === undefined || remote === undefined ? {} : { remote }),
    ...(machine === undefined ? {} : { machine }),
    ...(newSandbox ? { newSandbox } : {}),
    ...(repository === undefined || machine === undefined || path === undefined ? {} : { path }),
  };
}

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** The choice as it stands: what the next new thread is sent with. Null: the agent decides. */
export function readWhereHint(): WhereHint | null {
  const raw = storage()?.getItem(STORAGE_KEY) ?? null;
  if (cached === undefined || cached.raw !== raw) cached = { raw, value: whereFromStored(raw) };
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
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}
