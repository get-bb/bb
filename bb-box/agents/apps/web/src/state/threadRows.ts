// agents: the person's threads as Agents says them (`ThreadSummary` rows from
// `@bb-box/agents-client`'s `createThreadRows`, which the page keeps: page.ts), as atoms.
// The sidebar, its shelves and the archived list read these; commands on a thread are the
// gateway's `threads.*` operations, called from `threadRowCommands.ts`. What of the app still
// reads a thread's row (`EnvironmentThreadShell`) is given one made from these (threadShell.ts).
// See DESIGN.md, "The sidebar: the page's rows".
import type {
  ThreadRows,
  ThreadRowsState,
} from "@bb-box/agents-client/threadRows";
import type { ThreadSummary } from "@bb-box/agents-protocol";
import type { EnvironmentThreadShell } from "~/model/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { thisPage } from "../page";
import { threadShellOf } from "../threadShell";

const EMPTY_STATE: ThreadRowsState = { rows: new Map(), status: "empty" };
const EMPTY_SHELLS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);

let rowsStore: Promise<ThreadRows | undefined> | undefined;
let rowsNow: ThreadRows | undefined;

/** The page's rows, once it knows who is signed in. Undefined: nobody is, or there is no page. */
export function threadRowsStore(): Promise<ThreadRows | undefined> {
  if (rowsStore !== undefined) return rowsStore;
  if (typeof window === "undefined" || window.location === undefined)
    return Promise.resolve(undefined);
  rowsStore = thisPage()
    .threadRows()
    .then((rows) => (rowsNow = rows))
    .catch(() => undefined);
  return rowsStore;
}

/** The page's rows, where they are known already. */
export const readThreadRowsStore = (): ThreadRows | undefined => rowsNow;

/** For tests: rows of their own, in place of the page's. */
export function setThreadRowsStoreForTests(rows: ThreadRows | undefined): void {
  rowsNow = rows;
  rowsStore = Promise.resolve(rows);
}

/**
 * What watches the page's rows: the browser specs put theirs in `__agentsRowsTaps` (harness.ts,
 * `onRows`), and are told each new state's rows and status. Nothing else reads them.
 */
type RowsTap = (rows: string, status: string) => void;
function tapRows(state: ThreadRowsState): void {
  const taps = (globalThis as { __agentsRowsTaps?: RowsTap[] })
    .__agentsRowsTaps;
  if (taps === undefined || taps.length === 0) return;
  const rows = JSON.stringify([...state.rows.values()]);
  for (const tap of taps) tap(rows, state.status);
}

export const threadRowsStateAtom = Atom.make((get): ThreadRowsState => {
  let stop = () => {};
  let alive = true;
  get.addFinalizer(() => {
    alive = false;
    stop();
  });
  void threadRowsStore().then((rows) => {
    if (!alive || rows === undefined) return;
    const update = () => {
      const state = rows.state();
      tapRows(state);
      get.setSelf(state);
    };
    stop = rows.subscribe(update);
    update();
  });
  return rowsNow?.state() ?? EMPTY_STATE;
}).pipe(Atom.keepAlive, Atom.withLabel("agents-thread-rows"));

export function useThreadRows(): ThreadRowsState {
  return useAtomValue(threadRowsStateAtom);
}

/**
 * The sidebar's threads of these: those in the person's Inbox (in bb box every thread of the
 * workspace they may read), and sub-threads (which the sidebar hides by their lineage); not a
 * thread that is a row only because it is open here.
 */
export function useInboxThreads<T extends { readonly id: string }>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const { rows } = useThreadRows();
  const kept = rowsNow;
  if (kept === undefined) return threads;
  const listed = threads.filter((thread) => {
    const summary = rows.get(thread.id);
    return (
      summary === undefined ||
      summary.parentId !== null ||
      kept.ofInbox(summary)
    );
  });
  return listed.length === threads.length ? threads : listed;
}

/** The row of each summary, made once per summary the store hands out. */
const shellOfSummary = new WeakMap<ThreadSummary, EnvironmentThreadShell>();
function shellOf(summary: ThreadSummary): EnvironmentThreadShell {
  let shell = shellOfSummary.get(summary);
  if (shell === undefined) {
    shell = threadShellOf(summary, rowsNow?.firstMessageOf(summary.id));
    shellOfSummary.set(summary, shell);
  }
  return shell;
}

function shellsAtom(archived: boolean, label: string) {
  let previous: ReadonlyArray<EnvironmentThreadShell> = EMPTY_SHELLS;
  return Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    for (const summary of get(threadRowsStateAtom).rows.values()) {
      if ((summary.archivedAt !== null) === archived)
        next.push(shellOf(summary));
    }
    if (
      next.length === previous.length &&
      next.every((shell, index) => shell === previous[index])
    ) {
      return previous;
    }
    previous = next.length === 0 ? EMPTY_SHELLS : next;
    return previous;
  }).pipe(Atom.withLabel(label));
}

/** The rows of the threads that are not archived. */
export const threadRowShellsAtom = shellsAtom(
  false,
  "agents-thread-row-shells",
);
/** The same, of the archived threads (Settings, Archived; a thread's relationships). */
export const archivedThreadRowShellsAtom = shellsAtom(
  true,
  "agents-archived-thread-row-shells",
);

/** Whether the rows have been heard of at all: kept from an earlier visit, or read. */
export const threadRowsKnownAtom = Atom.make(
  (get) => get(threadRowsStateAtom).status !== "empty",
).pipe(Atom.withLabel("agents-thread-rows-known"));
