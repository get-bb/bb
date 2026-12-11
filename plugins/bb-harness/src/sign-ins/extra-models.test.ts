import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider, isModelType } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { afterEach, describe, expect, it } from "vitest";
import { cacheLifetimeOf } from "../cache-lifetimes.js";
import { createEchoModels } from "../echo-model.js";
import { partitionOfferedModels } from "../model-order.js";
import { createAgentModels } from "../models.js";
import { accountPoolProviders } from "./account-pool.js";
import { withExtraModels } from "./extra-models.js";
import { modelProviders } from "./providers.js";
import { createSignInStore } from "./store.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe("bb harness extra models", () => {
  it("adds GPT-6.3 Astra to OpenAI, Codex, Account Pooler Codex, OpenRouter, and Vercel AI Gateway", () => {
    const byId = new Map(
      modelProviders().map((provider) => [provider.id, provider]),
    );

    const expected: Array<{
      providerId: string;
      modelId: string;
      displayName: string;
      contextWindow: number;
      cacheRoute: string;
    }> = [
      {
        providerId: "openai",
        modelId: "gpt-6.3-astra",
        displayName: "GPT-6.3 Astra",
        contextWindow: 272_000,
        cacheRoute: "openai-explicit",
      },
      {
        providerId: "openai-codex",
        modelId: "gpt-6.3-astra",
        displayName: "GPT-6.3 Astra",
        contextWindow: 272_000,
        cacheRoute: "chatgpt-subscription",
      },
      {
        providerId: "openrouter",
        modelId: "openai/gpt-6.3-astra",
        displayName: "OpenAI: GPT-6.3 Astra",
        contextWindow: 1_050_000,
        cacheRoute: "openrouter-openai",
      },
      {
        providerId: "vercel-ai-gateway",
        modelId: "openai/gpt-6.3-astra",
        displayName: "GPT-6.3 Astra",
        contextWindow: 1_050_000,
        cacheRoute: "openai-in-memory",
      },
    ];

    for (const check of expected) {
      const provider = byId.get(check.providerId);
      expect(provider).toBeDefined();
      const model = provider
        ?.getModels()
        .find((entry) => entry.id === check.modelId);
      expect(model).toMatchObject({
        id: check.modelId,
        name: check.displayName,
        provider: check.providerId,
        contextWindow: check.contextWindow,
        maxTokens: 128_000,
        reasoning: true,
      });
      const allModels = provider?.getAllModels?.() ?? [];
      expect(
        allModels.some(
          (entry) => isModelType(entry, "chat") && entry.id === check.modelId,
        ),
      ).toBe(true);
      if (check.providerId !== "vercel-ai-gateway") {
        expect(cacheLifetimeOf(model as Model<Api>)?.route).toBe(
          check.cacheRoute,
        );
      }
    }

    const codexPool = accountPoolProviders(async () => ({
      kind: "absent",
    })).find((provider) => provider.id === "account-pool-codex");
    const pooledAstra = codexPool
      ?.getModels()
      .find((entry) => entry.id === "gpt-6.3-astra");
    expect(pooledAstra).toMatchObject({
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      provider: "account-pool-codex",
      api: "openai-codex-responses",
      contextWindow: 272_000,
      compat: expect.objectContaining({ pooledSubscription: true }),
    });
  });

  it("ranks GPT-6.3 Astra first for OpenAI and Codex providers and exposes it through AgentModels", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-harness-extra-models-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const store = createSignInStore({ directory });
    await store.put("openai", { type: "api_key", key: "sk-test" });

    const providers = [
      withExtraModels(openaiProvider()),
      withExtraModels(openaiCodexProvider()),
    ];
    const agentModels = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: () => providers,
      store,
    });

    const listed = agentModels.list();
    expect(listed[0]).toMatchObject({
      id: "openai/gpt-6.3-astra",
      displayName: "GPT-6.3 Astra",
      description: "OpenAI, 272K context",
      defaultReasoningEffort: "medium",
      isDefault: true,
    });
    expect(
      listed[0]?.supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      ),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(
      agentModels.settingsFor({
        model: "openai/gpt-6.3-astra",
        reasoningLevel: "xhigh",
      }),
    ).toEqual({
      model: { provider: "openai", modelId: "gpt-6.3-astra" },
      thinkingLevel: "xhigh",
    });

    const codexIds = partitionOfferedModels(
      withExtraModels(openaiCodexProvider()).getModels(),
    ).primary.map((model) => model.id);
    expect(codexIds.slice(0, 4)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
    ]);
  });

  it("does not duplicate a model once the upstream provider ships it, and leaves other providers untouched", () => {
    const anthropic = anthropicProvider();
    expect(withExtraModels(anthropic)).toBe(anthropic);

    const upstream62 = openaiProvider()
      .getModels()
      .find((entry) => entry.id === "gpt-6.2-astra")!;
    const native63: Model<"openai-responses"> = {
      ...upstream62,
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra (Upstream)",
    };
    const alreadyShipped = createProvider({
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      auth: openaiProvider().auth,
      models: [native63, upstream62],
      api: openAIResponsesApi(),
    });
    const wrapped = withExtraModels(alreadyShipped);
    const matches = wrapped
      .getModels()
      .filter((entry) => entry.id === "gpt-6.3-astra");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.name).toBe("GPT-6.3 Astra (Upstream)");
  });
});
