import type { Atom, getDefaultStore } from "jotai";
import type {
  Observable,
  Snapshot,
} from "@get-bb/plugin-sdk/internal/graph-types";

export type JotaiStore = Pick<
  ReturnType<typeof getDefaultStore>,
  "get" | "set" | "sub"
>;
export interface Ready<T> {
  readonly status: "ready";
  readonly data: T;
}

export function ofAtom<T>(store: JotaiStore, atom: Atom<T>): Observable<T> {
  return {
    getSnapshot: () => store.get(atom),
    subscribe: (listener) => store.sub(atom, listener),
  };
}

export function derive<T>(
  sources: readonly Observable<unknown>[],
  compute: () => T,
): Observable<Ready<T>> {
  let values: readonly unknown[] | null = null;
  let snapshot: Ready<T> | null = null;
  return {
    getSnapshot() {
      const next = sources.map((source) => source.getSnapshot());
      const last = values;
      if (
        snapshot === null ||
        last === null ||
        next.some((value, index) => !Object.is(value, last[index]))
      ) {
        values = next;
        snapshot = { status: "ready", data: compute() };
      }
      return snapshot;
    },
    subscribe(listener) {
      const stops = sources.map((source) => source.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

export function ready<T>(source: Observable<T>): Observable<Ready<T>> {
  return derive([source], source.getSnapshot);
}

const waiting = { status: "loading" } as const;

export function loadedLater<Module>(load: () => Promise<Module>) {
  let loaded: Module | null = null;
  let pending: Promise<Module> | null = null;
  let failure: { status: "error"; error: Error } | null = null;
  const start = () => {
    pending ??= load().then(
      (module) => {
        loaded = module;
        failure = null;
        return module;
      },
      (reason: unknown) => {
        pending = null;
        const error =
          reason instanceof Error ? reason : new Error(String(reason));
        failure = { status: "error", error };
        throw error;
      },
    );
    return pending;
  };
  return {
    load: start,
    run(action: (module: Module) => void): void {
      if (loaded !== null) action(loaded);
      else void start().then(action, () => {});
    },
    follow<T>(
      pick: (module: Module) => Observable<Snapshot<T>>,
    ): () => Observable<Snapshot<T>> {
      const source: Observable<Snapshot<T>> = {
        getSnapshot: () =>
          loaded === null ? (failure ?? waiting) : pick(loaded).getSnapshot(),
        subscribe(listener) {
          if (loaded !== null) return pick(loaded).subscribe(listener);
          let stopped = false;
          let stop = () => {};
          const show = () => {
            if (stopped) return;
            if (loaded !== null) stop = pick(loaded).subscribe(listener);
            listener();
          };
          void start().then(show, show);
          return () => {
            stopped = true;
            stop();
          };
        },
      };
      return () => source;
    },
  };
}
