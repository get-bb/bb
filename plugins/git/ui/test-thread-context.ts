import { makeEnvironment } from "@bb/test-helpers/domain-fixtures";
import type {
  AppEnvironments,
  AppThreads,
  ThreadSnapshot,
} from "@get-bb/plugin-sdk/next";

export function threadContext(
  states: Record<string, ThreadSnapshot> = {},
  environment = { path: "/work/app", hostId: "host-1" },
): {
  threads: AppThreads;
  environments: AppEnvironments;
} {
  return {
    environments: {
      byId(id) {
        const snapshot = {
          status: "ready" as const,
          data: makeEnvironment({ id, ...environment }),
        };
        return {
          id,
          observe: () => ({
            getSnapshot: () => snapshot,
            subscribe: () => () => {},
          }),
        };
      },
    },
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
