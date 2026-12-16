import { validatePluginMetadata } from "@bb/domain";
import type {
  PluginThreadEventName,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import { BbHttpError } from "@bb/sdk";
import { MessagePolicy } from "@get-bb/plugin/dispatch";
import { ThreadRetention } from "@get-bb/plugin/lifecycle";
import { builtinSource } from "./builtin-service-sources.js";
import { describeService, describeServices } from "@get-bb/plugin";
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
    case "experimental_thread.settled":
      return "settled";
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
  let policy: ServiceActivation | undefined;
  async function recheckQueue(caller: ServiceCaller, ...args: unknown[]) {
    caller.signal.throwIfAborted();
    if (args.length) throw Error("recheckQueue takes no arguments");
    if (!caller.committed || "userId" in caller)
      throw Error("Queue recheck requires an active caller");
    deps.requestQueueDrain?.();
    return null;
  }
  const dispatch = builtinSource(
    describeService(MessagePolicy),
    { recheckQueue },
    (scope) => {
      policy = scope;
      return () => {
        if (policy === scope) policy = undefined;
      };
    },
  );
  let retention: ServiceActivation | undefined;
  const purge = builtinSource(describeService(ThreadRetention), {}, (scope) => {
    retention = scope;
    return () => {
      if (retention === scope) retention = undefined;
    };
  });
  const { members, id } = Threads;
  function operations(caller: ServiceCaller) {
    caller.signal.throwIfAborted();
    if (!caller.committed || "userId" in caller)
      throw Error("Thread operations require an active plugin");
    const sdk = forPlugin(caller.pluginId);
    if (!sdk) throw Error("Missing installed thread caller");
    return sdk;
  }
  function threadIdOf(
    member: { id: typeof members.origin.id },
    args: unknown[],
  ) {
    return v.parse(v.strictTuple([member.id]), args)[0];
  }
  async function latest(caller: ServiceCaller, threadId: string) {
    const [entry] = await operations(caller).events.list({
      threadId,
      signal: caller.signal,
      order: "desc",
      limit: 1,
      types: ["client/turn/requested"],
    });
    return entry;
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
        async defaults(caller, ...args) {
          const threadId = threadIdOf(members.defaults, args);
          const defaults = await operations(caller).defaultExecutionOptions({
            threadId,
            signal: caller.signal,
          });
          return v.parse(members.defaults.output, defaults);
        },
        async listOwned(caller, ...args) {
          const [input] = v.parse(
            v.strictTuple([members.listOwned.input]),
            args,
          );
          const rows = await operations(caller).list({
            ...input,
            originPluginId: caller.pluginId,
            archived: false,
            includeHidden: true,
            signal: caller.signal,
          });
          return v.parse(members.listOwned.output, rows);
        },
        async metadata(caller, ...args) {
          const threadId = threadIdOf(members.metadata, args);
          const metadata = await operations(caller).getPluginMetadata({
            threadId,
            signal: caller.signal,
          });
          return validatePluginMetadata(metadata);
        },
        async spawnChild(caller, ...args) {
          const { id, input, output } = members.spawnChild;
          const [
            lifecycleOwnerThreadId,
            { metadata, environmentId, ...fields },
          ] = v.parse(
            v.strictTuple([
              id,
              v.strictObject({ ...input.entries, metadata: v.unknown() }),
            ]),
            args,
          );
          const child = await operations(caller).spawn({
            ...fields,
            environment: { type: "reuse", environmentId },
            visibility: "hidden",
            lifecycleOwnerThreadId,
            pluginMetadata: validatePluginMetadata(metadata),
          });
          return v.parse(output, child);
        },
        async output(caller, ...args) {
          const threadId = threadIdOf(members.output, args);
          const response = await operations(caller).output({
            threadId,
            signal: caller.signal,
          });
          return v.parse(members.output.output, response);
        },
        async send(caller, ...args) {
          const { id, input, output } = members.send;
          const [threadId, { mode, text, visibility, sendAt }] = v.parse(
            v.strictTuple([id, input]),
            args,
          );
          const response = await operations(caller).send({
            threadId,
            mode,
            sendAt,
            input: [{ type: "text", text, mentions: [], visibility }],
          });
          return v.parse(output, response);
        },
        async stop(caller, ...args) {
          const threadId = threadIdOf(members.stop, args);
          await operations(caller).stop({ threadId });
          return null;
        },
        async archive(caller, ...args) {
          const threadId = threadIdOf(members.archive, args);
          await operations(caller).archive({ threadId });
          return null;
        },
        async origin(caller, ...args) {
          const threadId = threadIdOf(members.origin, args);
          return v.parse(
            members.origin.output,
            await operations(caller).get({ threadId, signal: caller.signal }),
          );
        },
        async lifecycle(caller, ...args) {
          const threadId = threadIdOf(members.lifecycle, args);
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
        async latestRequestModel(caller, ...args) {
          const { id, input } = members.latestRequestModel;
          const [threadId, { requestId }] = v.parse(
            v.strictTuple([id, input]),
            args,
          );
          const entry = await latest(caller, threadId);
          const request = v.safeParse(
            v.object({
              requestId: v.literal(requestId),
              execution: v.object({ model: v.string() }),
            }),
            entry?.data,
          );
          return request.success ? request.output.execution.model : null;
        },
        async latestRequest(caller, ...args) {
          const threadId = threadIdOf(members.latestRequest, args);
          const entry = await latest(caller, threadId);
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
          const threadId = threadIdOf(members.queuedRetries, args);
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
        recheckQueue,
      });
      scope.effect(() => {
        active = scope;
        return () => {
          if (active === scope) active = undefined;
        };
      });
    },
  };
  function decisions(
    scope: ServiceActivation | undefined,
    service: string,
    key: string,
  ) {
    return scope && !scope.signal.aborted
      ? scope.listeners(service, key, "hook")
      : [];
  }
  function dispatchHooks(): PluginHookRegistration<"message.dispatch">[] {
    const { input, output } = members.beforeDispatch;
    const full = MessagePolicy.members.beforeDispatch;
    const narrow: PluginHookRegistration<"message.dispatch">[] = decisions(
      active,
      id,
      "beforeDispatch",
    ).map((listener) => ({
      pluginId: listener.pluginId,
      detached: listener.detached,
      handler: async (context) =>
        v.parse(output, await listener(v.parse(input, context))),
    }));
    const detailed: PluginHookRegistration<"message.dispatch">[] = decisions(
      policy,
      MessagePolicy.id,
      "beforeDispatch",
    ).map((listener) => ({
      pluginId: listener.pluginId,
      detached: listener.detached,
      handler: async (context) => {
        const { experimental_submission: submission, ...rest } = context;
        const value = v.parse(
          full.input,
          structuredClone({ ...rest, submission }),
        );
        return v.parse(full.output, await listener(value));
      },
    }));
    return [...narrow, ...detailed];
  }
  function hooks<K extends PluginHookName>(
    hook: K,
  ): PluginHookRegistration<K>[] {
    const decision = ThreadRetention.members.beforePurge;
    const registry: { [H in PluginHookName]: PluginHookRegistration<H>[] } = {
      "thread.delete_finalize":
        hook === "thread.delete_finalize"
          ? decisions(retention, ThreadRetention.id, "beforePurge").map(
              (listener) => ({
                pluginId: listener.pluginId,
                detached: listener.detached,
                handler: async (context) =>
                  v.parse(
                    decision.output,
                    await listener(v.parse(decision.input, context)),
                  ),
              }),
            )
          : [],
      "message.dispatch": hook === "message.dispatch" ? dispatchHooks() : [],
    };
    return registry[hook];
  }
  function listeners(event: string) {
    const key = lifecycle(event);
    if (!key || !active || active.signal.aborted) return [];
    return active.listeners(id, key, "event");
  }
  function notification(
    event: PluginThreadEventName,
    threadId: string,
    payload: PluginThreadEventPayloads[PluginThreadEventName],
  ) {
    if (event === "turn.failed")
      return v.parse(members.turnFailed.input, payload);
    if (event === "experimental_thread.settled" && "outcome" in payload) {
      return v.parse(members.settled.input, {
        ...payload,
        threadId,
        ...(payload.outcome === "cancelled"
          ? { originPluginId: payload.entry.originPluginId }
          : {}),
      });
    }
    return { threadId };
  }
  return { source, dispatch, purge, hooks, listeners, notification };
}
