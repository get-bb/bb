// What the panels may know of a thread without asking it, and what tells them to look.
//
// The page follows a repository's state from the open thread's header and from the Diff panel.
// Each used to be a loop of its own that asked the thread, and through it the machine's daemon,
// every four seconds, for as long as the page stayed open. A look is now something that happens
// for a reason: the open thread's tool call ended, its run came to rest, what it works on
// changed, or its terminal was typed into and went quiet. Only an open Diff panel still looks
// by the clock.
//
// The page makes one of these and hands it to what follows its threads (which says what
// happened, and what it holds: the person's hub, `page/hub.ts`) and to
// the panels (which listen).
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";

/**
 * Why a follower is told: `work` is something that may have changed the repository, `summary`
 * is the thread's stored summary having changed, `seen` is a look having seen something new.
 */
export type Why = "work" | "summary" | "seen";

/** What the page holds of a thread. Nothing is asked of anyone to say it. */
export type Known = {
  /** Its summary, when it is one of the person's rows. */
  summary?: ThreadSummary | undefined;
  /** Its state, while the page has it open. */
  state?: ThreadState | undefined;
};

export type Looks = {
  tell(threadId: string, why: Why): void;
  heed(threadId: string, listener: (why: Why) => void): () => void;
  known(threadId: string): Known;
  /** The threads say how what they hold is read. */
  provide(known: (threadId: string) => Known): void;
};

export function createLooks(): Looks {
  const listeners = new Map<string, Set<(why: Why) => void>>();
  let provided: ((threadId: string) => Known) | undefined;
  return {
    tell(threadId, why) {
      for (const listener of [...(listeners.get(threadId) ?? [])])
        listener(why);
    },
    heed(threadId, listener) {
      const set = listeners.get(threadId) ?? new Set();
      listeners.set(threadId, set.add(listener));
      return () => {
        set.delete(listener);
        if (set.size === 0 && listeners.get(threadId) === set)
          listeners.delete(threadId);
      };
    },
    known: (threadId) => provided?.(threadId) ?? {},
    provide(known) {
      provided = known;
    },
  };
}
