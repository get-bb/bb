import { aiTaskSchema, aiTextTaskSchema, jsonObjectSchema } from "@bb/domain";
import {
  readServiceEntry,
  type ServiceSource,
  type ServiceCaller,
} from "@bb/plugin-runtime";
import { describeServices } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { AiServices } from "@get-bb/plugin/ai-services";
import * as v from "valibot";
import { z } from "zod";
import { AI_CORE_CONSUMER, catalogClient } from "../ai/ai-routing.js";
import type { AiServiceRegistry } from "../ai/ai-service-registry.js";
import {
  serverServiceSource,
  reservedServerRoots,
} from "./server-service-artifact.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

const options = {
  signal: z.instanceof(AbortSignal).optional(),
  timeoutMs: z.number().int().positive().max(2147483647).optional(),
};
const text = z.strictObject({
  ...options,
  task: aiTextTaskSchema,
  prompt: z.string(),
});
const audio = z.strictObject({
  ...options,
  file: z.instanceof(File),
  prompt: z.string().optional(),
});

const taskArgs = z.tuple([aiTaskSchema]);
const textArgs = z.tuple([text]);
const jobArgs = z.tuple([
  text.extend({ label: z.string(), logContext: jsonObjectSchema.optional() }),
]);
const audioArgs = z.tuple([audio]);
const selectionArgs = v.strictTuple([AiServices.members.select.input]);

function request(caller: ServiceCaller, signal?: AbortSignal) {
  if (!caller.committed) throw Error("AI operations require an active caller");
  return signal ? AbortSignal.any([caller.signal, signal]) : caller.signal;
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
  const client = catalogClient(deps);
  const { id, members } = AiServices;
  return {
    ...readServiceEntry(describeServices({ provides: [AiServices] }), {
      pluginId: "@bb/ai-services",
      runtime: "server",
      coreNames: reservedServerRoots,
      allowedCore: new Set([id]),
    }),
    apply(scope) {
      scope.provide(id, {
        async list(_caller, ...args) {
          if (args.length) throw Error("aiServices.list takes no arguments");
          return v.parse(members.list.output, await client.list());
        },
        async select(caller, ...args) {
          request(caller);
          const [input] = v.parse(selectionArgs, args);
          return v.parse(members.select.output, await client.select(input));
        },
        available(_caller, ...args) {
          const [task] = taskArgs.parse(args);
          return client.available(task);
        },
        async complete(caller, ...args) {
          const input =
            caller.pluginId === AI_CORE_CONSUMER
              ? jobArgs.parse(args)[0]
              : { ...textArgs.parse(args)[0], label: "Plugin AI completion" };
          return client.complete({
            ...input,
            signal: request(caller, input.signal),
          });
        },
        async transcribe(caller, ...args) {
          const [input] = audioArgs.parse(args);
          return client.transcribe({
            ...input,
            signal: request(caller, input.signal),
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
