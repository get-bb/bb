import { vi } from "vitest";

export function choiceOf<Value>(initial: Value) {
  let snapshot = { status: "ready", data: initial } as const as {
    readonly status: "ready";
    readonly data: Value;
  };
  const listeners = new Set<() => void>();
  const source = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
  };
  return {
    observe: () => source,
    set: vi.fn((data: Value) => {
      snapshot = { status: "ready", data };
      for (const listener of listeners) listener();
    }),
  };
}
