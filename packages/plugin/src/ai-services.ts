import * as v from "valibot";
import { defineService, local, method, state } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
const task = v.picklist(["thread-title", "commit-message", "voice"]);
const selection = v.variant("mode", [
  v.strictObject({ mode: v.literal("off") }),
  v.strictObject({ mode: v.literal("automatic") }),
  v.strictObject({ mode: v.literal("service"), pluginId: id, serviceId: id }),
]);
const summary = { id, pluginId: id, displayName: id };
const view = v.strictObject({
  selections: v.strictObject({
    "thread-title": selection,
    "commit-message": selection,
    voice: selection,
  }),
  services: v.array(
    v.strictObject({
      ...summary,
      tasks: v.array(task),
      automaticRank: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
      status: v.variant("ready", [
        v.strictObject({ ready: v.literal(true) }),
        v.strictObject({ ready: v.literal(false), message: id }),
      ]),
    }),
  ),
});

export type AiTask = v.InferOutput<typeof task>;
export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export type AiResult = (
  | {
      ok: true;
      value: string;
      service: { id: string; pluginId: string; displayName: string };
    }
  | {
      ok: false;
      reason: "off" | "unavailable" | "cancelled" | "timeout" | "failed";
      message: string;
    }
) & { durationMs: number };

export const AiServices = defineService("ai-services", {
  list: state({ output: view }),
  select: method({ input: v.strictObject({ task, selection }), output: view }),
  available: local<(task: AiTask) => boolean>(),
  complete: local<
    (
      input: RequestOptions & {
        task: Exclude<AiTask, "voice">;
        prompt: string;
      },
    ) => Promise<AiResult>
  >(),
  transcribe:
    local<
      (
        input: RequestOptions & { file: File; prompt?: string },
      ) => Promise<AiResult>
    >(),
});

export interface Model {
  readonly id: string;
  readonly displayName: string;
  readonly complete?: (
    prompt: string,
    options: { readonly signal: AbortSignal },
  ) => Promise<string>;
  readonly transcribe?: (
    audio: File,
    options: { readonly signal: AbortSignal; readonly hint: string | null },
  ) => Promise<string>;
  readonly status?: () => Promise<
    | { readonly ready: true }
    | { readonly ready: false; readonly message: string }
  >;
}
export const ModelContributions = defineService("ai-services/models", {
  register: local<(model: Model) => { dispose(): void }>(),
});
