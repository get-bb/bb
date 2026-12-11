import type { Api, Model } from "@earendil-works/pi-ai";
import { isModelType, type Provider } from "@earendil-works/pi-ai/models";

interface ClonedModel {
  fromId: string;
  id: string;
  name: string;
}

const EXTRA_MODELS: Readonly<Record<string, readonly ClonedModel[]>> = {
  openai: [
    {
      fromId: "gpt-6.2-astra",
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
    },
  ],
  "openai-codex": [
    {
      fromId: "gpt-6.2-astra",
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
    },
  ],
  openrouter: [
    {
      fromId: "openai/gpt-6.2-astra",
      id: "openai/gpt-6.3-astra",
      name: "OpenAI: GPT-6.3 Astra",
    },
  ],
  "vercel-ai-gateway": [
    {
      fromId: "openai/gpt-6.2-astra",
      id: "openai/gpt-6.3-astra",
      name: "GPT-6.3 Astra",
    },
  ],
};

function appendMissingChatModels<TApi extends Api>(
  models: readonly Model<TApi>[],
  entries: readonly ClonedModel[],
): readonly Model<TApi>[] {
  const byId = new Map<string, Model<TApi>>();
  for (const model of models) {
    byId.set(model.id, model);
  }
  const added: Model<TApi>[] = [];
  for (const entry of entries) {
    if (byId.has(entry.id)) {
      continue;
    }
    const base = byId.get(entry.fromId);
    if (base === undefined) {
      continue;
    }
    added.push({ ...base, id: entry.id, name: entry.name });
  }
  return added.length === 0 ? models : [...added, ...models];
}

export function withExtraModels<TApi extends Api>(
  provider: Provider<TApi>,
): Provider<TApi> {
  const entries = EXTRA_MODELS[provider.id];
  if (entries === undefined || entries.length === 0) {
    return provider;
  }

  let lastChatSource: readonly Model<TApi>[] | undefined;
  let lastChatResult: readonly Model<TApi>[] | undefined;
  const getModels = (): readonly Model<TApi>[] => {
    const current = provider.getModels();
    if (current === lastChatSource && lastChatResult !== undefined) {
      return lastChatResult;
    }
    lastChatSource = current;
    lastChatResult = appendMissingChatModels(current, entries);
    return lastChatResult;
  };

  const baseGetAllModels = provider.getAllModels;
  type AllModels = ReturnType<NonNullable<Provider<TApi>["getAllModels"]>>;
  let lastAllSource: AllModels | undefined;
  let lastAllResult: AllModels | undefined;
  const getAllModels =
    baseGetAllModels === undefined
      ? undefined
      : (): AllModels => {
          const current = baseGetAllModels();
          if (current === lastAllSource && lastAllResult !== undefined) {
            return lastAllResult;
          }
          const chatById = new Map<string, Model<TApi>>();
          for (const model of current) {
            if (isModelType(model, "chat")) {
              chatById.set(model.id, model);
            }
          }
          const added: Model<TApi>[] = [];
          for (const entry of entries) {
            if (chatById.has(entry.id)) {
              continue;
            }
            const base = chatById.get(entry.fromId);
            if (base === undefined) {
              continue;
            }
            added.push({ ...base, id: entry.id, name: entry.name });
          }
          lastAllSource = current;
          lastAllResult = added.length === 0 ? current : [...added, ...current];
          return lastAllResult;
        };

  return {
    ...provider,
    getModels,
    ...(getAllModels === undefined ? {} : { getAllModels }),
  };
}
