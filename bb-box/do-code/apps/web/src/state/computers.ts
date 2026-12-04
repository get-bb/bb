// do-code: the person's computers, as Machines tells their pages of them (its `computers` topic,
// which Do Code's page may follow: Do Code uses Machines). What is kept here is a count that
// moves each time one of them changed (renamed, shared or not, made read-only, online or not),
// was removed or is no longer theirs to see, or events were missed. What shows a computer (the
// thread's card, `machines.current`) reads it again when the count moves. No clock.
//
// Followed from the first reader for the life of the page, as the member's topic is. A follow
// that cannot be made is tried again: after half a second, then twice as long each time, four
// seconds at most between tries.
import { useSyncExternalStore } from "react";

import { thisPage } from "../page";

type Follow = (handlers: {
  changed(machine: string): void;
  gone(): void;
}) => Promise<(() => void) | undefined>;

export const FIRST_RETRY_MS = 500;
export const LAST_RETRY_MS = 4_000;

export type ComputersSeen = {
  /** The count: moves each time something the page shows of a computer may have changed. */
  now(): number;
  subscribe(listener: () => void): () => void;
};

export function computersSeen(
  follow: Follow,
  wait: (then: () => void, ms: number) => void = (then, ms) =>
    void setTimeout(then, ms),
): ComputersSeen {
  let seen = 0;
  const listeners = new Set<() => void>();
  let started = false;
  let delay = FIRST_RETRY_MS;
  const moved = () => {
    seen += 1;
    for (const listener of [...listeners]) listener();
  };
  const attempt = () => {
    follow({ changed: moved, gone: moved }).then(
      (stop) => {
        // Not there to follow (Machines is not installed): nothing will move the count.
        if (stop === undefined) return;
        delay = FIRST_RETRY_MS;
        // A change between what was first read and the follow is not lost.
        moved();
      },
      () => {
        // Refused or not reached for now: tried again, a little later each time.
        wait(attempt, delay);
        delay = Math.min(delay * 2, LAST_RETRY_MS);
      },
    );
  };
  return {
    now: () => seen,
    subscribe(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        attempt();
      }
      return () => void listeners.delete(listener);
    },
  };
}

let made: ComputersSeen | undefined;
const seenHere = () =>
  (made ??= computersSeen((handlers) => thisPage().followComputers(handlers)));

/** The count of `computersSeen`, for this page: a key to read a computer again by. */
export function useComputersSeen(): number {
  const seen = seenHere();
  return useSyncExternalStore(seen.subscribe, seen.now, () => 0);
}
