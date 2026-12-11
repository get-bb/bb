import type { Api, Model } from "@earendil-works/pi-ai";
import type { PluginAiServiceDeclaration } from "@get-bb/plugin-sdk";
import { WHERE_TO_SIGN_IN, type AgentModels } from "./models.js";

export const AI_SERVICE_ID = "bb-harness";
const MAX_REPLY_TOKENS = 200;

function costOf(model: Model<Api>): number {
  return model.cost.input + model.cost.output;
}

export function cheapestModel(
  agentModels: AgentModels,
): Model<Api> | undefined {
  let best: Model<Api> | undefined;
  for (const offered of agentModels.list()) {
    const ref = agentModels.settingsFor({ model: offered.id }).model;
    const model = agentModels.models.getModel(ref.provider, ref.modelId);
    if (
      model !== undefined &&
      (best === undefined || costOf(model) < costOf(best))
    ) {
      best = model;
    }
  }
  return best;
}

export function aiServiceDeclaration(
  agentModels: AgentModels,
): PluginAiServiceDeclaration {
  return {
    id: AI_SERVICE_ID,
    displayName: "bb harness",
    async complete(prompt, options) {
      const model = cheapestModel(agentModels);
      if (model === undefined) {
        throw new Error(`No model is signed in under ${WHERE_TO_SIGN_IN}`);
      }
      const reply = await agentModels.models
        .streamSimple(
          model,
          {
            messages: [
              { role: "user", content: prompt, timestamp: Date.now() },
            ],
          },
          { signal: options.signal, maxTokens: MAX_REPLY_TOKENS },
        )
        .result();
      if (reply.stopReason === "error" || reply.stopReason === "aborted") {
        throw new Error(reply.errorMessage ?? `${model.name} gave no answer`);
      }
      return reply.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
    },
    async status() {
      return cheapestModel(agentModels) === undefined
        ? {
            ready: false,
            message: `No model is signed in. Sign in under ${WHERE_TO_SIGN_IN}.`,
          }
        : { ready: true };
    },
  };
}
