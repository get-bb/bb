import {
  Environments,
  type Client,
  type Observable,
  Threads,
} from "@get-bb/plugin";
import { fakeService } from "@get-bb/plugin/testing";
import {
  loadPluginApp,
  type CapturedPluginApp,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin/testing/app";
import { makeEnvironment } from "@bb/test-helpers/domain-fixtures";
import { Git, type gitRpcContract } from "../rpc-contract.js";

type AppThreads = Pick<Client<typeof Threads, "app">, "observe">;
type AppEnvironments = Pick<Client<typeof Environments, "app">, "observe">;
type ObservedBy<T> = T extends (id: string) => Observable<infer S> ? S : never;

let shownThreads: Record<string, ObservedBy<AppThreads["observe"]>> = {};
let shownEnvironment = { path: "/work/app", hostId: "host-1" };

function fixed<T>(snapshot: T): Observable<T> {
  return { getSnapshot: () => snapshot, subscribe: () => () => {} };
}

export const threads: AppThreads = {
  observe: (id) =>
    fixed(shownThreads[id] ?? { status: "notFound", thread: null }),
};
export const environments: AppEnvironments = {
  observe: (id) =>
    fixed({
      status: "ready" as const,
      data: makeEnvironment({ id, ...shownEnvironment }),
    }),
};

export const gitApp = await loadPluginApp(() => import("../app.js"), {
  pluginId: "bb--git",
  threads,
  environments,
});

export function threadContext(
  states: typeof shownThreads = {},
  environment = { path: "/work/app", hostId: "host-1" },
): CapturedPluginApp {
  shownThreads = states;
  shownEnvironment = environment;
  return gitApp;
}

export type GitHandlers = Partial<PluginRpcTestHandlers<typeof gitRpcContract>>;

export function gitService(handlers: GitHandlers) {
  return fakeService(Git, handlers);
}

export function wire(method: keyof typeof Git.members): string {
  return `svc.bb--git.${method}`;
}
