// agents: the person's thread rows (`EnvironmentThreadShell`, made from their `ThreadSummary`s
// by threadShell.ts) as the atoms the app reads them by: the list, one thread's row, and a
// thread's row that keeps still while its run only streams.
import type { EnvironmentThreadShell } from "~/model/state/shell";
import { threadRuntimeIsActive } from "~/model/state/shell";
import type { PageServerState } from "./connection";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
  threadRefsEqual,
} from "~/model/state/entities";
import type { ScopedThreadRef, ThreadId } from "@bb-box/agents-shared/types";
import { Atom } from "effect/reactivity";

const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, EnvironmentThreadShell> =
  new Map();

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      sameValue(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      ),
  );
}

/**
 * While a run streams, its row's times and its latest message (item counts) change several times
 * a second. Only the counts' zero crossing says anything (whether the thread has started). Once
 * the run stops every field counts again, so snooze wakes and failure times read the current value.
 * Exported for tests.
 */
export function sameApartFromStreaming(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  if (!threadRuntimeIsActive(next.runtime)) return false;
  return (
    previous.itemCount > 0 === next.itemCount > 0 &&
    previous.visibleItemCount > 0 === next.visibleItemCount > 0 &&
    sameValue(
      {
        ...previous,
        updatedAt: next.updatedAt,
        itemCount: next.itemCount,
        visibleItemCount: next.visibleItemCount,
        runtime:
          previous.runtime === null || next.runtime === null
            ? previous.runtime
            : { ...previous.runtime, updatedAt: next.runtime.updatedAt },
      },
      next,
    )
  );
}

export function createThreadShellAtoms(input: {
  readonly serverAtom: Atom.Atom<PageServerState>;
  /** The rows of the threads that are not archived. */
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
}) {
  const environmentThreadsAtom = input.threadsAtom;

  const threadIndexAtom = Atom.make(
    (get): ReadonlyMap<ThreadId, EnvironmentThreadShell> => {
      const threads = get(environmentThreadsAtom);
      if (threads.length === 0) return EMPTY_THREAD_INDEX;
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    },
  ).pipe(Atom.withLabel("environment-thread-index"));

  const environmentThreadRefsAtom = (() => {
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const next = get(environmentThreadsAtom).map((thread) => ({
        threadId: thread.id,
      }));
      if (threadRefsEqual(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel("environment-thread-refs"));
  })();

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make(
      (get) => get(threadIndexAtom).get(ref.threadId) ?? null,
    ).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  // Keeps the previous row while only streaming ticks changed. During a run, its times and item
  // counts are as of the last kept change; anything that needs them current reads threadShellAtom.
  const quietThreadShellAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const next = get(threadShellAtomFamily(key));
      if (
        previous !== null &&
        next !== null &&
        sameApartFromStreaming(previous, next)
      ) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-quiet-thread-shell:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs =
      get(input.serverAtom).server !== null
        ? get(environmentThreadRefsAtom)
        : [];
    if (threadRefsEqual(previousThreadRefs, refs)) return previousThreadRefs;
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  let previousThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const threadShellsAtom = Atom.make((get) => {
    const next =
      get(input.serverAtom).server !== null ? get(environmentThreadsAtom) : [];
    if (arrayElementsEqual(previousThreadShells, next))
      return previousThreadShells;
    previousThreadShells = next;
    return previousThreadShells;
  }).pipe(Atom.withLabel("environment-thread-shell-list"));

  return {
    environmentThreadsAtom,
    environmentThreadRefsAtom,
    threadRefsAtom,
    threadShellsAtom,
    threadShellAtom: (ref: ScopedThreadRef) =>
      threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) =>
      quietThreadShellAtomFamily(threadKey(ref)),
  };
}
