import { defineAppPlugin, type Navigation } from "@get-bb/plugin-sdk/next";
import { navigate } from "@get-bb/plugin-sdk/next/app";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
let navigation: Navigation;
await loadPluginApp(
  defineAppPlugin({
    inject: { navigate },
    apply(ctx) {
      navigation = ctx.navigate;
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
  navigation: Navigation;
  threads: AppThreads;
  environments: AppEnvironments;
} {
  return {
    navigation,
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
