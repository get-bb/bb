import { validatePluginAiServiceDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Model } from "@get-bb/plugin/ai-services";
import { createAiPlugin } from "@bb/ai-services-plugin";
import {
  readServiceEntry,
  type ServiceSource,
  type ServiceMethods,
} from "@bb/plugin-runtime";
import { definePlugin } from "@get-bb/plugin/server";
import { AiServices } from "@get-bb/plugin/ai-services";
import { AI_CORE_CONSUMER } from "../ai/ai-routing.js";
import { aiHost } from "../ai/ai-host.js";
import type { AiServiceRegistry } from "../ai/ai-service-registry.js";
import {
  serverServiceSource,
  reservedServerRoots,
} from "./server-service-artifact.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

export function registerModel(
  registry: BbPluginApi["experimental_aiServices"],
  lifetime: AbortSignal,
  args: unknown[],
) {
  if (args.length !== 1) throw Error("Expected one model declaration");
  const { id, displayName, complete, transcribe, status } =
    validatePluginAiServiceDeclaration(args[0] as Model);
  lifetime.throwIfAborted();
  const stopped = new AbortController();
  const owner = AbortSignal.any([lifetime, stopped.signal]);
  async function scoped<T>(
    call: (signal: AbortSignal) => Promise<T>,
    request?: AbortSignal,
  ) {
    const signal = request ? AbortSignal.any([request, owner]) : owner;
    signal.throwIfAborted();
    const result = await call(signal);
    signal.throwIfAborted();
    return result;
  }
  const entry = registry.register({
    id,
    displayName,
    ...(complete
      ? {
          complete: (prompt, { signal }) =>
            scoped((request) => complete(prompt, { signal: request }), signal),
        }
      : {}),
    ...(transcribe
      ? {
          transcribe: (file, { hint, signal }) =>
            scoped(
              (request) => transcribe(file, { hint, signal: request }),
              signal,
            ),
        }
      : {}),
    ...(status ? { status: () => scoped(status) } : {}),
  });
  function dispose() {
    lifetime.removeEventListener("abort", dispose);
    entry.dispose();
    stopped.abort();
  }
  lifetime.addEventListener("abort", dispose, { once: true });
  return { dispose };
}

function active(method: ServiceMethods[string]): ServiceMethods[string] {
  return (caller, ...args) =>
    caller.committed
      ? method(caller, ...args)
      : Promise.reject(Error("AI operations require an active caller"));
}

export function aiCoreConsumer(registry: AiServiceRegistry): ServiceSource {
  const reader = definePlugin({
    inject: [AiServices],
    apply(ctx) {
      ctx.effect(() =>
        registry.bind({ client: ctx.aiServices, signal: ctx.signal }),
      );
    },
  });
  return serverServiceSource(
    readServiceEntry(reader.services, {
      pluginId: AI_CORE_CONSUMER,
      runtime: "server",
      coreNames: reservedServerRoots,
    }),
    async () => reader,
  );
}

export function builtinAiServices(
  runtime: Pick<
    PluginServiceDeps,
    "aiServices" | "db" | "hub" | "logger" | "isDevelopment"
  >,
  report: (pluginId: string, error: unknown) => void,
): ServiceSource {
  const deps = {
    db: runtime.db,
    aiServices: runtime.aiServices,
    hub: runtime.hub,
    logger: runtime.logger,
    config: { isDevelopment: runtime.isDevelopment ?? false },
  };
  const plugin = createAiPlugin(aiHost(deps), AI_CORE_CONSUMER);
  const { id } = AiServices;
  const source = serverServiceSource(
    readServiceEntry(plugin.services, {
      pluginId: "@bb/ai-services",
      runtime: "server",
      coreNames: reservedServerRoots,
      allowedCore: new Set([id]),
    }),
    async () => plugin,
  );
  return {
    ...source,
    async apply(scope) {
      await source.apply({
        ...scope,
        provide(contract, methods) {
          scope.provide(contract, {
            ...methods,
            select: active(methods.select),
            complete: active(methods.complete),
            transcribe: active(methods.transcribe),
          });
        },
      });
      scope.effect(() =>
        deps.hub.onChangedMessage?.((message) => {
          if (
            scope.signal.aborted ||
            message.entity !== "system" ||
            !message.changes.includes("config-changed")
          )
            return;
          for (const fn of scope.listeners(id, "list", "state"))
            void fn(undefined).catch((error) => {
              if (!fn.detached()) report(fn.pluginId, error);
            });
        }),
      );
    },
  };
}
