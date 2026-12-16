export interface Contribution {
  readonly pluginId: string;
  readonly id: string;
  readonly component: unknown;
  readonly options?: unknown;
  readonly generation: number;
}
export interface OutletStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => readonly Contribution[];
}

export function createOutlet(
  report: (pluginId: string, error: unknown) => void,
) {
  const observers = new Set<() => void>();
  let current: readonly Contribution[] = Object.freeze([]);
  let generation = 0;
  const store: OutletStore = Object.freeze({
    subscribe(listener: () => void) {
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
    getSnapshot: () => current,
  });
  function publish(pluginId: string, next: Contribution[]) {
    current = Object.freeze(next);
    for (const listener of [...observers]) {
      try {
        listener();
      } catch (error) {
        report(pluginId, error);
      }
    }
  }
  function add(
    pluginId: string,
    signal: AbortSignal,
    id: string,
    component: unknown,
    options?: unknown,
  ) {
    signal.throwIfAborted();
    if (current.some((item) => item.pluginId === pluginId && item.id === id))
      throw Error("Duplicate contribution: " + id);
    const item = Object.freeze({
      pluginId,
      id,
      component,
      ...(options === undefined ? {} : { options }),
      generation: ++generation,
    });
    signal.addEventListener(
      "abort",
      () => {
        publish(
          pluginId,
          current.filter((value) => value !== item),
        );
      },
      { once: true },
    );
    publish(pluginId, [...current, item]);
  }
  return { store, add };
}
