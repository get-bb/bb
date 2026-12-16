import { isDeepStrictEqual } from "node:util";
import {
  jsonValueSchema,
  pendingInteractionSchema,
  pendingInteractionResolutionSchema,
  threadEventItemPresentationSchema,
} from "@bb/domain";
import { z } from "zod";
import type { BbPluginApi, PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import { describeService } from "@get-bb/plugin";
import {
  Interactions,
  InteractionForms,
  type Interaction,
  type FormResult,
  type InputForm,
} from "@get-bb/plugin/interactions";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id, id]);
const form = z.strictObject({
  rendererId: id,
  title: id,
  payload: z.unknown(),
  timeoutMs: z.number().optional(),
  presentation: threadEventItemPresentationSchema
    .pick({ label: true, icon: true, suppress: true, tint: true })
    .partial()
    .strict()
    .optional(),
  describeSubmission: z
    .custom<NonNullable<InputForm["describeSubmission"]>>(
      (v) => typeof v === "function",
    )
    .optional(),
});
const request = z.tuple([id, form, z.instanceof(AbortSignal).optional()]);
const result = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("submitted"), value: jsonValueSchema }),
  z.object({
    outcome: z.literal("cancelled"),
    reason: z.enum([
      "user",
      "request-aborted",
      "thread-stopped",
      "thread-deleted",
      "plugin-disposed",
      "server-restarted",
      "timeout",
    ]),
  }),
]);

function exact<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.parse(value);
  if (!isDeepStrictEqual(parsed, value))
    throw Error("Expected exact interaction data");
  return parsed;
}

async function read(pending: Promise<Interaction>, signal?: AbortSignal) {
  const item = await pending;
  signal?.throwIfAborted();
  return pendingInteractionSchema.parse(item) satisfies Interaction;
}

export function builtinInteractions(
  decisions: (caller: ServiceCaller) => PluginBbSdk["threads"]["interactions"],
  forms: (caller: ServiceCaller) => {
    ui: Pick<BbPluginApi["ui"], "requestInput">;
    current: () => boolean;
  },
) {
  return [
    builtinSource(describeService(Interactions), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadId] = z.tuple([id]).parse(args);
        const items = await decisions(caller).list({ threadId, signal });
        signal.throwIfAborted();
        return z
          .array(pendingInteractionSchema)
          .parse(items) satisfies Interaction[];
      },
      async get(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [threadId, interactionId] = target.parse(args);
        return read(
          decisions(caller).get({ threadId, interactionId, signal }),
          signal,
        );
      },
      async resolve(caller, ...args) {
        const [threadId, interactionId, input] = z
          .tuple([id, id, z.unknown()])
          .parse(args);
        const resolution = exact(pendingInteractionResolutionSchema, input);
        if ("kind" in resolution && resolution.kind === "plugin_submitted")
          throw Error("Submit forms with respond");
        return read(
          decisions(caller).resolve({ threadId, interactionId, resolution }),
        );
      },
      async respond(caller, ...args) {
        const [threadId, interactionId, input] = z
          .tuple([id, id, z.unknown()])
          .parse(args);
        const value = exact(jsonValueSchema, input);
        return read(
          decisions(caller).respond({ threadId, interactionId, value }),
        );
      },
      async cancel(caller, ...args) {
        const [threadId, interactionId] = target.parse(args);
        return read(decisions(caller).cancel({ threadId, interactionId }));
      },
    }),
    builtinSource(describeService(InteractionForms), {
      async request(caller, ...args) {
        const [threadId, input, signal] = request.parse(args);
        const payload = exact(jsonValueSchema, input.payload);
        const { ui, current } = forms(caller);
        const detached = new AbortController();
        const stop = () => {
          if (current()) detached.abort();
        };
        caller.signal.addEventListener("abort", stop, { once: true });
        try {
          const outcome = await ui.requestInput(
            { ...input, threadId, payload },
            {
              signal: signal
                ? AbortSignal.any([signal, detached.signal])
                : detached.signal,
            },
          );
          return result.parse(outcome) satisfies FormResult;
        } finally {
          caller.signal.removeEventListener("abort", stop);
        }
      },
    }),
  ];
}
