import type { AppThreads, ThreadSnapshot } from "@get-bb/plugin-sdk/next";

export function threadContext(states: Record<string, ThreadSnapshot> = {}): {
  threads: AppThreads;
} {
  return {
    threads: {
      byId(id) {
        const snapshot = states[id] ?? { status: "notFound", thread: null };
        const store = {
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
        };
        return { id, observe: () => store };
      },
    },
  };
}
