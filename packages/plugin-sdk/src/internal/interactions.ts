import type {
  PluginUi,
  StandardSchemaV1,
  StandardSchemaV1InferOutput,
  StandardSchemaV1InferInput,
} from "@get-bb/plugin-sdk";
import type {
  Interaction,
  Interactions,
  InteractionOptions,
  InteractionResult,
} from "../interactions.js";
import { wireInput } from "../service.js";
async function validate<S extends StandardSchemaV1>(
  schema: S,
  wire: unknown,
  side: "input" | "output",
): Promise<StandardSchemaV1InferOutput<S>> {
  const result = await schema["~standard"].validate(wire);
  if (result.issues) {
    const error = new TypeError(
      "Invalid interaction " +
        side +
        ": " +
        (result.issues[0]?.message ?? "validation failed"),
    );
    if (side === "output") error.name = "InteractionResponseError";
    throw error;
  }
  return result.value as StandardSchemaV1InferOutput<S>;
}
export function interactionService(
  ui: PluginUi,
  lifetime: AbortSignal,
): Interactions {
  return {
    async request<D extends Interaction>(
      contract: D,
      input: StandardSchemaV1InferInput<D["input"]>,
      options: InteractionOptions<D>,
    ): Promise<InteractionResult<D>> {
      const { signal: caller, describeSubmission, ...request } = options;
      const signal = caller ? AbortSignal.any([caller, lifetime]) : lifetime;
      const cancelled = () =>
        ({
          outcome: "cancelled",
          reason: lifetime.aborted ? "plugin-disposed" : "request-aborted",
        }) as const;
      if (signal.aborted) return cancelled();
      const payload = wireInput(input, contract.id);
      await validate(contract.input, structuredClone(payload), "input");
      if (signal.aborted) return cancelled();
      const result = await ui.requestInput(
        {
          ...request,
          rendererId: contract.id,
          payload,
          ...(describeSubmission
            ? {
                async describeSubmission(value) {
                  let answer;
                  try {
                    answer = await validate(
                      contract.output,
                      structuredClone(value),
                      "output",
                    );
                  } catch {
                    return {};
                  }
                  if (signal.aborted) return {};
                  return describeSubmission(answer);
                },
              }
            : {}),
        },
        { signal },
      );
      if (result.outcome === "cancelled")
        return result.reason === "request-aborted" && lifetime.aborted
          ? cancelled()
          : result;
      if (signal.aborted) return cancelled();
      const value = await validate(contract.output, result.value, "output");
      const personId = result.experimental_personId;
      return signal.aborted
        ? cancelled()
        : {
            outcome: "submitted",
            value,
            ...(personId === undefined ? {} : { personId }),
          };
    },
  };
}

import type { Mentions } from "../mentions.js";
import { scoped } from "../service.js";
export function mentionService(ui: PluginUi, lifetime: AbortSignal): Mentions {
  return {
    register(provider) {
      lifetime.throwIfAborted();
      if (
        typeof provider?.search !== "function" ||
        typeof provider.resolve !== "function"
      )
        throw new TypeError("Expected mention search and resolve callbacks");
      ui.registerMentionProvider({
        ...provider,
        async search({ experimental_signal, ...call }) {
          const signal = scoped(lifetime, { signal: experimental_signal });
          const items = await provider.search({ ...call, signal });
          signal.throwIfAborted();
          return items;
        },
        async resolve(id) {
          lifetime.throwIfAborted();
          const { context, images } = await provider.resolve(id);
          lifetime.throwIfAborted();
          return images === undefined
            ? { context }
            : { context, experimental_images: images };
        },
      });
    },
  };
}
