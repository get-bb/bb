import { BbHttpError } from "@bb/sdk";
import { describeServices } from "@get-bb/plugin";
import { Threads } from "@get-bb/plugin/threads";
import {
  readServiceEntry,
  type ServiceSource,
  type ServiceActivation,
  type ServiceCaller,
} from "@bb/plugin-runtime";
import type { PluginHookName, PluginBbSdk } from "@get-bb/plugin-sdk";
import * as v from "valibot";
import { listRunningThreadsWithIntendedHosts } from "../threads/dispatch-attempt.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import type { PluginHookRegistration } from "./plugin-hook-registry.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

function lifecycle(event: string) {
  switch (event) {
    case "turn.failed":
      return "turnFailed";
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
  forPlugin: (id: string) => PluginBbSdk["threads"] | undefined,
) {
  let active: ServiceActivation | undefined;
  const { members, id } = Threads;
  function operations(caller: ServiceCaller) {
    caller.signal.throwIfAborted();
    if (!caller.committed || "userId" in caller)
      throw Error("Thread operations require an active plugin");
    const sdk = forPlugin(caller.pluginId);
    if (!sdk) throw Error("Missing installed thread caller");
    return sdk;
  }
  async function queuedRetries(caller: ServiceCaller, threadId?: string) {
    const rows = await operations(caller).queue.list({
      threadId,
      signal: caller.signal,
    });
    return v.parse(
      members.queuedRetries.output,
      rows.flatMap(({ id, threadId, sendAt, payload }) =>
        payload.kind === "retry"
          ? [{ id, threadId, sendAt, reason: payload.reason }]
          : [],
      ),
    );
  }
  function queuedTarget(args: unknown[]) {
    const [threadId, queuedMessageId] = v.parse(
      v.strictTuple([members.sendQueued.id, members.sendQueued.input]),
      args,
    );
    return { threadId, queuedMessageId };
  }

  const source: ServiceSource = {
    ...readServiceEntry(describeServices({ provides: [Threads] }), {
      runtime: "server",
      pluginId: "@bb/threads",
      coreNames: reservedServerRoots,
      allowedCore: new Set([id]),
    }),
    apply(scope) {
      scope.provide(id, {
        async origin(caller, ...args) {
          const [threadId] = v.parse(v.strictTuple([members.origin.id]), args);
          return v.parse(
            members.origin.output,
            await operations(caller).get({ threadId, signal: caller.signal }),
          );
        },
        async lifecycle(caller, ...args) {
          const [threadId] = v.parse(
            v.strictTuple([members.lifecycle.id]),
            args,
          );
          try {
            const thread = await operations(caller).get({
              threadId,
              signal: caller.signal,
            });
            return v.parse(members.lifecycle.output, thread);
          } catch (error) {
            if (error instanceof BbHttpError && error.status === 404)
              return null;
            throw error;
          }
        },
        async latestRequest(caller, ...args) {
          const [threadId] = v.parse(
            v.strictTuple([members.latestRequest.id]),
            args,
          );
          const [entry] = await operations(caller).events.list({
            threadId,
            signal: caller.signal,
            order: "desc",
            limit: 1,
            types: ["client/turn/requested"],
          });
          return v.parse(
            members.latestRequest.output,
            entry === undefined ? null : entry.data,
          );
        },
        async retry(caller, ...args) {
          const [threadId, input] = v.parse(
            v.strictTuple([members.retry.id, members.retry.input]),
            args,
          );
          const result = await operations(caller).retry({ threadId, ...input });
          return v.parse(members.retry.output, result);
        },
        async listQueuedRetries(caller, ...args) {
          if (args.length) throw Error("listQueuedRetries takes no arguments");
          return queuedRetries(caller);
        },
        async queuedRetries(caller, ...args) {
          const [threadId] = v.parse(
            v.strictTuple([members.queuedRetries.id]),
            args,
          );
          return queuedRetries(caller, threadId);
        },
        async sendQueued(caller, ...args) {
          const target = queuedTarget(args);
          const result = await operations(caller).queuedMessages.send({
            ...target,
            mode: "auto",
          });
          return v.parse(members.sendQueued.output, result);
        },
        async cancelQueued(caller, ...args) {
          const target = queuedTarget(args);
          await operations(caller).queuedMessages.delete(target);
          return null;
        },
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
  function notification(event: string, threadId: string, payload: unknown) {
    return event === "turn.failed"
      ? v.parse(members.turnFailed.input, payload)
      : { threadId };
  }
  return { source, hooks, listeners, notification };
}
