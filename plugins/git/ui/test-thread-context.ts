import { defineComponent, type Navigation } from "@get-bb/plugin-sdk/next";

import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
let navigate: Navigation;
await loadPluginApp(
  defineComponent({
    runtime: "app",
    inject: ["navigate"],
    apply(ctx) {
      navigate = ctx.navigate;
    },
  }),
);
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
  navigate: Navigation;
  threads: AppThreads;
  environments: AppEnvironments;
} {
  return {
    navigate,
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
