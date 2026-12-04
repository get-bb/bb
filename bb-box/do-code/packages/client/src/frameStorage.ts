// What the page keeps of its own, for the life of its frame: in memory.
//
// Do Code runs in bb box's sandboxed frame, whose origin is opaque (bb-box/docs/protocol/
// 4-frames.md): `localStorage`, `sessionStorage` and IndexedDB throw there, cookies are not
// sent, and there are no other tabs of the same origin to share anything with. Every part of the
// web app and of this client that kept something in the browser keeps it here instead, through
// `frameStorage`, which has `Storage`'s shape so that what used `localStorage` reads the same.
//
// What must outlive a reload (drafts, preferences, layout) is kept by Do Code's backend for each
// person (`users.kept`, `users.keep`): `keepFrameStorage` fills the map from it before anything
// reads, writes each change through, and reads again what another page of the person's kept.
// A few keys are this page's alone (`LOCAL_ONLY`): a cache, a tuning knob, what was closed.

/** A `Storage` that keeps its items in a map, for as long as the page lives. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(String(key)) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(String(key)),
    setItem: (key, value) => void items.set(String(key), String(value)),
  };
}

const kept = memoryStorage();
/** Where a test keeps the items instead (`keepFrameStorageInForTests`). */
const TEST_BACKING = Symbol.for("do-code:frame-storage-for-tests");
/**
 * Where the items are, each time one is asked for: the memory above, or a test's stand-in. The
 * stand-in is looked for on the global object, so that a test that loads the app's modules
 * afresh (`vi.resetModules`) still reaches it.
 */
const backing = (): Storage =>
  (globalThis as { [TEST_BACKING]?: () => Storage })[TEST_BACKING]?.() ?? kept;

/**
 * What the page keeps, where it kept it in `localStorage` (and `sessionStorage`) before: a
 * `Storage`, in memory for the life of the frame.
 */
export const frameStorage: Storage = {
  get length() {
    return backing().length;
  },
  clear: () => {
    const keys = Array.from({ length: backing().length }, (_, index) =>
      backing().key(index),
    );
    for (const key of keys) if (key !== null) frameStorage.removeItem(key);
  },
  getItem: (key) => backing().getItem(key),
  key: (index) => backing().key(index),
  removeItem: (key) => {
    backing().removeItem(key);
    keeping?.wrote(String(key));
  },
  setItem: (key, value) => {
    backing().setItem(key, value);
    keeping?.wrote(String(key));
  },
};

/**
 * For tests: keep items in the storage `resolve` answers, asked each time (a test that stands a
 * `localStorage` in for the window's drives the code that reads `frameStorage` with it).
 */
export function keepFrameStorageInForTests(resolve: () => Storage): void {
  (globalThis as { [TEST_BACKING]?: () => Storage })[TEST_BACKING] = resolve;
}

/** One key the backend keeps for the person, at the number of the write that kept it. */
export type KeptItem = { key: string; value: string; revision: number };

/** Do Code's backend, as what keeps the page's items: `users.kept`, `users.keep`, the topic. */
export type Keeper = {
  /** Every key of the person's, or those named. */
  kept(keys?: readonly string[]): Promise<readonly KeptItem[]>;
  /**
   * Keep a value (`null`: forget it); resolves with the write's number. `keepalive`: the page
   * is going, and the write must still leave (`flushFrameStorage`).
   */
  keep(
    key: string,
    value: string | null,
    options?: { keepalive?: boolean },
  ): Promise<number>;
  /**
   * Hear each key another page of the person's (or this one) kept, by its write's number, and
   * when hearing ends. Resolves with what stops it, or undefined where it could not be heard.
   */
  follow(handlers: {
    changed(key: string, revision: number): void;
    closed(): void;
  }): Promise<(() => void) | undefined>;
};

export type KeepOptions = {
  /** How long a change of `key` waits for the next before it is written (a draft's longer). */
  delayOf?: (key: string) => number;
  /** A write the backend refused (too large): its words, once until one of the key's is kept. */
  refused?: (key: string, error: unknown) => void;
  /** Another page's value came in for `key` (`null`: it was forgotten). */
  changed?: (
    key: string,
    oldValue: string | null,
    newValue: string | null,
  ) => void;
  /** Whether a failure is the backend not being reached (tried again later), not a refusal. */
  unreached?: (error: unknown) => boolean;
};

/**
 * The page's own, never kept by the backend: a cache, a tuning knob, what was closed lately,
 * the last script run (the port's report, "Can go").
 */
export const LOCAL_ONLY: readonly string[] = [
  "do-code:closed-views:",
  "do-code:panel-tabs:",
  "do-code:image-sizes:",
  "do-code:last-invoked-script-by-project",
  "do-code:hidden-pause-ms",
  // A draft's pictures: the page's until the message is sent (composerDraftKeeping.ts).
  "do-code:composer-draft-pictures:",
];
const keptByBackend = (key: string) =>
  !LOCAL_ONLY.some((prefix) => key.startsWith(prefix));

type KeyState = {
  /** The number of the write the item here stands at. */
  held: number;
  /** The newest number heard for the key. */
  heard: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Changed here since it was last sent. */
  pending: boolean;
  sending: boolean;
  /** Its last write was refused: said once, and not dropped by a read of everything. */
  refused: boolean;
  /** What the backend holds for it, as far as this page knows (null: nothing). */
  kept: string | null;
};

let keeping: { wrote(key: string): void } | undefined;

/**
 * Keep what the page keeps with the backend: read every item first (the promise resolves once
 * that was tried), write each change through, and read again a key another page kept. A write
 * made before the first read came back waits for it, so it is not lost to what the read brings
 * and does not overwrite what it would have brought. Returns what stops keeping (for tests).
 */
export async function keepFrameStorage(
  keeper: Keeper,
  options: KeepOptions = {},
): Promise<() => void> {
  const delayOf = options.delayOf ?? (() => 0);
  const unreached = options.unreached ?? (() => false);
  const keys = new Map<string, KeyState>();
  const stateOf = (key: string) => {
    let state = keys.get(key);
    if (state === undefined) {
      state = {
        held: 0,
        heard: 0,
        timer: undefined,
        pending: false,
        sending: false,
        refused: false,
        kept: null,
      };
      keys.set(key, state);
    }
    return state;
  };
  /** A change of this page's is on its way: what is read meanwhile is not taken for it. */
  const busy = (state: KeyState) =>
    state.pending || state.sending || state.timer !== undefined;
  let filled = false;
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (work: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      work();
    }, ms);
    timers.add(timer);
    return timer;
  };

  /** Take what the backend has for `key` into the page, and say so. */
  const take = (key: string, value: string | null, quietly = false) => {
    stateOf(key).kept = value;
    const old = backing().getItem(key);
    if (old === value) return;
    if (value === null) backing().removeItem(key);
    else backing().setItem(key, value);
    if (!quietly) options.changed?.(key, old, value);
  };

  const send = (key: string, keepalive = false) => {
    const state = stateOf(key);
    state.timer = undefined;
    if (stopped || !filled || state.sending) return;
    state.pending = false;
    const value = backing().getItem(key);
    // The same as the backend holds (written again, or changed and changed back): nothing to
    // send, and nothing refused stands.
    if (value === state.kept) {
      state.refused = false;
      if (state.heard > state.held) void readAgain([key]);
      return;
    }
    state.sending = true;
    let retry = false;
    void keeper
      .keep(key, value, keepalive ? { keepalive } : undefined)
      .then(
        (revision) => {
          state.held = Math.max(state.held, revision);
          state.heard = Math.max(state.heard, revision);
          state.refused = false;
          state.kept = value;
        },
        (error: unknown) => {
          if (unreached(error)) {
            retry = true;
            return;
          }
          if (!state.refused) options.refused?.(key, error);
          state.refused = true;
        },
      )
      .finally(() => {
        state.sending = false;
        if (retry) {
          state.pending = true;
          state.timer = later(() => send(key), 2_000);
        } else if (state.pending) send(key);
        else if (state.heard > state.held) void readAgain([key]);
      });
  };

  /** Read keys again (all, with none named) and take each that this page is not changing. */
  const readAgain = async (named?: readonly string[]) => {
    let items: readonly KeptItem[];
    try {
      items = await keeper.kept(named);
    } catch (error) {
      // The backend is away: read again in a while. A refusal of a read of one's own is not
      // expected; it is said in the console, and what the page has stands.
      if (unreached(error)) later(() => void readAgain(named), 2_000);
      else console.error("[frameStorage] could not read what is kept", error);
      return;
    }
    if (stopped) return;
    const found = new Map(items.map((item) => [item.key, item]));
    const asked = named ?? [
      ...new Set([
        ...found.keys(),
        ...Array.from(
          { length: backing().length },
          (_, index) => backing().key(index) ?? "",
        ),
      ]),
    ];
    for (const key of asked) {
      if (key === "" || !keptByBackend(key)) continue;
      const state = stateOf(key);
      // Changed here meanwhile, or refused here: this page's stands.
      if (busy(state) || state.refused) continue;
      const item = found.get(key);
      state.held = Math.max(state.held, item?.revision ?? state.heard);
      state.heard = Math.max(state.heard, state.held);
      take(key, item?.value ?? null);
    }
  };

  keeping = {
    wrote(key) {
      if (stopped || !keptByBackend(key)) return;
      const state = stateOf(key);
      state.pending = true;
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.timer = later(() => send(key), delayOf(key));
    },
  };

  let stopFollowing: (() => void) | undefined;
  let delay = 500;
  const follow = async (again: boolean) => {
    if (stopped) return;
    const stop = await keeper.follow({
      changed(key, revision) {
        if (!keptByBackend(key)) return;
        const state = stateOf(key);
        state.heard = Math.max(state.heard, revision);
        if (filled && !busy(state) && revision > state.held)
          void readAgain([key]);
      },
      closed() {
        stopFollowing = undefined;
        later(() => void follow(true), delay);
        delay = Math.min(delay * 2, 15_000);
      },
    });
    if (stop === undefined) {
      later(() => void follow(again), delay);
      delay = Math.min(delay * 2, 15_000);
      return;
    }
    delay = 500;
    if (stopped) return stop();
    stopFollowing = stop;
    // Heard again after a break: what was kept meanwhile is read.
    if (again && filled) await readAgain();
  };

  /**
   * The first read: until it comes back, a change here waits, and is sent after it. Taken
   * quietly when it is the start's own read, which comes before anything reads the items.
   */
  let first = true;
  const fill = async () => {
    const quietly = first;
    first = false;
    let items: readonly KeptItem[];
    try {
      items = await keeper.kept();
    } catch (error) {
      if (unreached(error)) {
        later(() => void fill(), 2_000);
        return;
      }
      // Refused: the page keeps its items for its own life only, as before there was a keeper.
      console.error(
        "[frameStorage] what is kept could not be read; nothing is kept",
        error,
      );
      stop();
      return;
    }
    if (stopped) return;
    for (const item of items) {
      const state = stateOf(item.key);
      state.held = item.revision;
      state.heard = Math.max(state.heard, item.revision);
      state.kept = item.value;
      // Changed here before the read came back: the change stands, and is sent below.
      if (!state.pending) take(item.key, item.value, quietly);
    }
    filled = true;
    for (const [key, state] of keys) {
      if (state.pending && state.timer === undefined) send(key);
      else if (!busy(state) && state.heard > state.held) void readAgain([key]);
    }
  };

  function stop() {
    stopped = true;
    keeping = undefined;
    flushing = undefined;
    for (const timer of timers) clearTimeout(timer);
    stopFollowing?.();
  }
  flushing = (keepalive) => {
    for (const [key, state] of keys) {
      if (state.timer === undefined) continue;
      clearTimeout(state.timer);
      send(key, keepalive);
    }
  };

  // Heard first, so that nothing kept between the read and the hearing is missed.
  void follow(false);
  await fill();
  return stop;
}

/**
 * Send what waits to be written now. `keepalive` where the page is going (`pagehide`): each
 * write is sent so that it still leaves after the page has gone. A browser takes about 64 KB of
 * such bodies at once; a write past that is sent once more without it (app-kit), which a page
 * that is going may not get out, and then what it held since the last write is lost.
 */
export function flushFrameStorage(options: { keepalive?: boolean } = {}): void {
  flushing?.(options.keepalive === true);
}
let flushing: ((keepalive: boolean) => void) | undefined;
