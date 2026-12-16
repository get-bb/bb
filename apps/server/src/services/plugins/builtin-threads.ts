import { describeServices } from "@get-bb/plugin";
import { Threads } from "@get-bb/plugin/threads";
import {
  readServiceEntry,
  type ServiceSource,
  type ServiceActivation,
} from "@bb/plugin-runtime";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import * as v from "valibot";
import { listRunningThreadsWithIntendedHosts } from "../threads/dispatch-attempt.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import type { PluginHookRegistration } from "./plugin-hook-registry.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

function lifecycle(event: string) {
  switch (event) {
    case "thread.idle":
      return "idle";
    case "thread.failed":
      return "failed";
    case "thread.archived":
      return "archived";
    case "thread.deleted":
      return "deleted";
  }
}

export function builtinThreads(
  deps: Pick<PluginServiceDeps, "db" | "requestQueueDrain">,
) {
  let active: ServiceActivation | undefined;
  const { members, id } = Threads;
  const source: ServiceSource = {
    ...readServiceEntry(describeServices({ provides: [Threads] }), {
      runtime: "server",
      pluginId: "@bb/threads",
      coreNames: reservedServerRoots,
      allowedCore: new Set([id]),
    }),
    apply(scope) {
      scope.provide(id, {
        async listRunning(_caller, ...args) {
          if (args.length) throw Error("listRunning takes no arguments");
          return v.parse(
            members.listRunning.output,
            listRunningThreadsWithIntendedHosts(deps),
          );
        },
        async recheckQueue(caller, ...args) {
          if (args.length) throw Error("recheckQueue takes no arguments");
          if (!caller.committed)
            throw Error("Queue recheck requires an active caller");
          deps.requestQueueDrain?.();
          return null;
        },
      });
      scope.effect(() => {
        active = scope;
        return () => {
          if (active === scope) active = undefined;
        };
      });
    },
  };
  function hooks<K extends PluginHookName>(
    hook: K,
  ): PluginHookRegistration<K>[] {
    if (hook !== "message.dispatch" || !active || active.signal.aborted)
      return [];
    const { input, output } = members.beforeDispatch;
    const registry: { [H in PluginHookName]: PluginHookRegistration<H>[] } = {
      "thread.delete_finalize": [],
      "message.dispatch": active
        .listeners(id, "beforeDispatch", "hook")
        .map((listener) => ({
          pluginId: listener.pluginId,
          detached: listener.detached,
          handler: async (context) =>
            v.parse(output, await listener(v.parse(input, context))),
        })),
    };
    return registry[hook];
  }
  function listeners(event: string) {
    const key = lifecycle(event);
    if (!key || !active || active.signal.aborted) return [];
    return active.listeners(id, key, "event");
  }
  return { source, hooks, listeners };
}
