import { aiTaskSchema, aiTextTaskSchema, jsonObjectSchema } from "@bb/domain";
import type { Caller, ServiceClient } from "@get-bb/plugin";
import { AiServices, type AiResult } from "@get-bb/plugin/ai-services";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";
import {
  catalogTaskAvailable,
  runCatalogTextTask,
  runCatalogVoiceTask,
  type AiTaskOutcome,
} from "./ai-tasks.js";
import { readAiCatalog, selectCatalogModel } from "./ai-selection.js";
import type { AiHost } from "./host.js";
export type { AiHost } from "./host.js";
export { cleanGeneratedLine } from "./ai-reply.js";

type TextInput = Parameters<typeof runCatalogTextTask>[1];
type VoiceInput = Parameters<typeof runCatalogVoiceTask>[1];
export type Client = Omit<
  ServiceClient<typeof AiServices>,
  "complete" | "transcribe"
> & {
  complete(input: TextInput): Promise<AiResult>;
  transcribe(input: VoiceInput): Promise<AiResult>;
};

function result(outcome: AiTaskOutcome<string>): AiResult {
  if (!outcome.ok) return outcome;
  const { pluginId, id, displayName } = outcome.service;
  return {
    ok: true,
    service: { pluginId, id, displayName },
    value: outcome.value,
    durationMs: outcome.durationMs,
  };
}

export function catalogClient(deps: AiHost): Client {
  return {
    list: () => readAiCatalog(deps),
    select: (input) => selectCatalogModel(deps, input),
    available: (task) => catalogTaskAvailable(deps, task),
    complete: async (input) => result(await runCatalogTextTask(deps, input)),
    transcribe: async (input) => result(await runCatalogVoiceTask(deps, input)),
  };
}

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

function request(caller: Caller, signal?: AbortSignal) {
  return signal ? AbortSignal.any([caller.signal, signal]) : caller.signal;
}

export function createAiPlugin(host: AiHost, coreId: string) {
  return definePlugin({
    provides: [AiServices],
    apply(ctx) {
      const client = catalogClient(host);
      ctx.provide(AiServices, {
        list: client.list,
        select: client.select,
        available(...args) {
          const [task] = taskArgs.parse(args);
          return client.available(task);
        },
        async complete(...args) {
          const input =
            this.pluginId === coreId
              ? jobArgs.parse(args)[0]
              : { ...textArgs.parse(args)[0], label: "Plugin AI completion" };
          return client.complete({
            ...input,
            signal: request(this, input.signal),
          });
        },
        async transcribe(...args) {
          const [input] = audioArgs.parse(args);
          return client.transcribe({
            ...input,
            signal: request(this, input.signal),
          });
        },
      });
    },
  });
}
