import type { WatchHandle } from "@earendil-works/chord/watch";

/** One follower's part in a shared watch: the value it starts from, then each newer one. */
export type SharedFollower<V> = {
  /** The newest value the shared watch has delivered when the follower joined. */
  readonly value: V;
  /** Call `listener` with each newer value, one call at a time; values that pass meanwhile fold. */
  listen(listener: (value: V) => Promise<void>): void;
  /** Settles when the watch ends, as the session closes. */
  readonly closed: Promise<unknown>;
  /** Leave. The watch stops once nobody follows it. */
  release(): void;
};

type Share<V> = {
  watch: WatchHandle<V>;
  value: V;
  listeners: Set<(value: V) => void>;
  /** No new follower joins it: it was stopped, or it holds what a newer one would not. */
  done: boolean;
};

/**
 * One watch of a value, shared by every follower that wants it, where each would otherwise
 * hold its own copy: a thread's socket followers each held a window over the whole active
 * transcript, pictures and all, and three tabs held three. A watch that `stale` says holds more
 * than a fresh one would (a window that a compaction left behind) is not joined again: the next
 * follower starts a new one, and the old one stops when its last follower leaves.
 */
export class SharedWatch<V> {
  readonly #open: () => Promise<WatchHandle<V>>;
  readonly #stale: (first: V, now: V) => boolean;
  readonly #report: (error: unknown) => void;
  #current: Promise<Share<V>> | undefined;

  constructor(
    open: () => Promise<WatchHandle<V>>,
    stale: (first: V, now: V) => boolean,
    report: (error: unknown) => void,
  ) {
    this.#open = open;
    this.#stale = stale;
    this.#report = report;
  }

  /** How many watches are open, for tests. */
  opened = 0;

  async join(): Promise<SharedFollower<V>> {
    for (;;) {
      const pending = (this.#current ??= this.#start());
      let share: Share<V>;
      try {
        share = await pending;
      } catch (error) {
        if (this.#current === pending) this.#current = undefined;
        throw error;
      }
      if (share.done) {
        if (this.#current === pending) this.#current = undefined;
        continue;
      }
      return this.#follow(share, pending);
    }
  }

  async #start(): Promise<Share<V>> {
    const watch = await this.#open();
    this.opened++;
    const first = watch.value;
    const share: Share<V> = {
      watch,
      value: first,
      listeners: new Set(),
      done: false,
    };
    watch.start(async (call) => {
      if (call.kind !== "value") return;
      share.value = call.value;
      if (!share.done && this.#stale(first, call.value)) share.done = true;
      for (const listener of share.listeners) listener(call.value);
    });
    void watch.closed.then(() => {
      share.done = true;
    });
    return share;
  }

  #follow(share: Share<V>, pending: Promise<Share<V>>): SharedFollower<V> {
    let listener: ((value: V) => Promise<void>) | undefined;
    let latest: { value: V } | undefined;
    let running = false;
    let left = false;
    const deliver = (value: V) => {
      latest = { value };
      if (running || listener === undefined) return;
      running = true;
      void (async () => {
        try {
          // Each follower in its own turn: a slow one folds what passed, and holds up no other.
          while (latest !== undefined && !left) {
            const next = latest.value;
            latest = undefined;
            await listener!(next);
          }
        } catch (error) {
          this.#report(error);
        } finally {
          running = false;
        }
      })();
    };
    share.listeners.add(deliver);
    return {
      value: share.value,
      closed: share.watch.closed,
      listen: (given) => {
        listener = given;
        if (latest !== undefined) deliver(latest.value);
      },
      release: () => {
        if (left) return;
        left = true;
        share.listeners.delete(deliver);
        if (share.listeners.size > 0) return;
        share.done = true;
        if (this.#current === pending) this.#current = undefined;
        void share.watch.stop();
      },
    };
  }
}
