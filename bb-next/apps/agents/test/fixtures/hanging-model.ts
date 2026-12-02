/**
 * A model for tests: its first answer writes one piece and then sends nothing more until the
 * request is aborted, as a stream that stops arriving would. Every later answer is whole.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxText,
} from "@earendil-works/pi-ai/providers/faux";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ModelChoice } from "../../src/model.ts";

export const hangingModel = (): ModelChoice & { readonly requests: () => number } => {
  const core = createFauxCore({
    api: "hang",
    provider: "hang",
    models: [{ id: "hang", name: "Hang", contextWindow: 100_000, maxTokens: 1_000 }],
    tokensPerSecond: 200,
    tokenSize: { min: 1, max: 1 },
  });
  let requests = 0;
  const stream: typeof core.stream = (model, context, options) => {
    core.appendResponses([fauxAssistantMessage(fauxText("Answered in full."))]);
    const inner = core.stream(model, context, options);
    if (++requests > 1) return inner;
    const outer = createAssistantMessageEventStream();
    let partial: AssistantMessage | undefined;
    let ended = false;
    const abort = () => {
      if (ended || partial === undefined) return;
      ended = true;
      const error = { ...partial, stopReason: "aborted" as const, errorMessage: "aborted" };
      outer.push({ type: "error", reason: "aborted", error });
      outer.end(error);
    };
    void (async () => {
      for await (const event of inner) {
        if (partial !== undefined) continue;
        // A copy: the faux core goes on writing into its own partial message.
        const copy = structuredClone(event);
        outer.push(copy);
        if (copy.type === "text_delta") {
          partial = copy.partial;
          if (options?.signal?.aborted) abort();
          else options?.signal?.addEventListener("abort", abort, { once: true });
        }
      }
    })();
    return outer;
  };
  const models = createModels();
  models.setProvider(
    createProvider({
      id: core.provider,
      name: "Hang",
      auth: { apiKey: { name: "hang", resolve: async () => ({ auth: {} }) } },
      models: core.models,
      api: {
        stream,
        streamSimple: stream,
        fetchDeferred: core.fetchDeferred,
        cancelDeferred: core.cancelDeferred,
      },
    }),
  );
  return {
    models,
    model: { provider: "hang", modelId: "hang" },
    echo: true,
    requests: () => requests,
  };
};
