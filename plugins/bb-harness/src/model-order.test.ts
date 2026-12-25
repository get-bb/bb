import type { Api, Model } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { googleAiUltraProvider } from "@earendil-works/pi-ai/providers/google-ai-ultra";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { qwenTokenPlanProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { describe, expect, it } from "vitest";
import {
  inOfferedOrder,
  isShadowedDatedSnapshot,
  partitionOfferedModels,
} from "./model-order.js";

function fakeModel(
  overrides: Partial<Model<Api>> & Pick<Model<Api>, "id" | "name">,
): Model<Api> {
  return {
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://example.invalid",
    reasoning: true,
    input: ["text"],
    cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_000,
    ...overrides,
  };
}

describe("bb harness model ordering", () => {
  it("orders Anthropic current lineup by intelligence (Fable -> Opus -> Sonnet -> Haiku) and moves dated snapshots to selectedOnly", () => {
    const { primary, selectedOnly } = partitionOfferedModels(
      anthropicProvider().getModels(),
    );
    const primaryIds = primary.map((model) => model.id);
    const selectedOnlyIds = selectedOnly.map((model) => model.id);

    expect(selectedOnlyIds).toEqual(
      expect.arrayContaining([
        "claude-opus-4-5-20251101",
        "claude-haiku-4-5-20251001",
      ]),
    );
    expect(primaryIds).not.toContain("claude-opus-4-5-20251101");
    expect(primaryIds).not.toContain("claude-haiku-4-5-20251001");

    expect(primaryIds.slice(0, 4)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
    ]);
    expect(primaryIds.indexOf("claude-fable-5-1")).toBeLessThan(
      primaryIds.indexOf("claude-fable-5"),
    );
    expect(primaryIds.indexOf("claude-sonnet-5")).toBeLessThan(
      primaryIds.indexOf("claude-opus-4-8"),
    );
    expect(primaryIds.indexOf("claude-opus-4-8")).toBeLessThan(
      primaryIds.indexOf("claude-opus-4-6"),
    );
    expect(primaryIds.indexOf("claude-opus-4-6")).toBeLessThan(
      primaryIds.indexOf("claude-opus-4-5"),
    );
  });

  it("orders OpenAI Codex and OpenAI current lineup by intelligence (Astra -> Sol -> Terra -> Luna) and demotes specialized and dated variants", () => {
    const codexIds = partitionOfferedModels(
      openaiCodexProvider().getModels(),
    ).primary.map((model) => model.id);
    expect(codexIds.slice(0, 4)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
    ]);
    expect(codexIds.indexOf("gpt-6-sol")).toBeLessThan(
      codexIds.indexOf("gpt-5.6-sol"),
    );

    const openai = partitionOfferedModels(openaiProvider().getModels());
    const openaiIds = openai.primary.map((model) => model.id);
    expect(openai.selectedOnly.map((model) => model.id)).toEqual(
      expect.arrayContaining(["gpt-4o-2024-08-06", "gpt-4o-2024-11-20"]),
    );
    expect(openaiIds.slice(0, 4)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
    ]);
    expect(openaiIds.indexOf("gpt-6.2-sol")).toBeLessThan(
      openaiIds.indexOf("gpt-6.2-sol-healthcare"),
    );
    expect(openaiIds.indexOf("gpt-5.4")).toBeLessThan(
      openaiIds.indexOf("gpt-4.1"),
    );
    expect(openaiIds.indexOf("gpt-4.1")).toBeLessThan(
      openaiIds.indexOf("gpt-4o"),
    );
  });

  it("orders Google Gemini 4 by intelligence (Neon -> Carbon -> Hydrogen -> Argon) and xAI Grok newest-first", () => {
    const googleIds = partitionOfferedModels(
      googleProvider().getModels(),
    ).primary.map((model) => model.id);
    expect(googleIds.slice(0, 4)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-argon",
    ]);
    expect(googleIds.indexOf("gemini-4-argon")).toBeLessThan(
      googleIds.indexOf("gemini-3.1-pro-preview"),
    );
    expect(googleIds.indexOf("gemini-3.1-pro-preview")).toBeLessThan(
      googleIds.indexOf("gemini-3.8-flash"),
    );
    expect(googleIds.indexOf("gemini-3.8-flash")).toBeLessThan(
      googleIds.indexOf("gemini-2.5-pro"),
    );
    expect(googleIds.indexOf("gemini-4-argon")).toBeLessThan(
      googleIds.indexOf("deep-research-preview-04-2026"),
    );

    const ultraIds = inOfferedOrder(
      googleAiUltraProvider({
        clientId: "id",
        clientSecret: "sec",
      }).getModels(),
    ).map((model) => model.id);
    expect(ultraIds).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
      "gemini-helium",
    ]);

    const xaiIds = inOfferedOrder(xaiProvider().getModels()).map(
      (model) => model.id,
    );
    expect(xaiIds).toEqual(["grok-4.7", "grok-4.6", "grok-4.5", "grok-4.3"]);
  });

  it("uses tier keywords when costs are equal (e.g. zero-cost subscription plans) and hides Mistral dated duplicates", () => {
    const qwenIds = partitionOfferedModels(
      qwenTokenPlanProvider().getModels(),
    ).primary.map((model) => model.id);
    expect(qwenIds.indexOf("qwen4-max")).toBeLessThan(
      qwenIds.indexOf("qwen3.8-max"),
    );
    expect(qwenIds.indexOf("qwen3.8-max")).toBeLessThan(
      qwenIds.indexOf("qwen3.8-flash"),
    );

    const mistral = partitionOfferedModels(mistralProvider().getModels());
    expect(mistral.selectedOnly.map((model) => model.id)).toContain(
      "mistral-medium-2604",
    );
    expect(mistral.primary.map((model) => model.id)).toContain(
      "mistral-medium-latest",
    );
  });

  it("keeps dated models in the primary list when no alias shadows them", () => {
    const ids = new Set(["qwen/qwen3.5-plus-20260420"]);
    expect(
      isShadowedDatedSnapshot({ id: "qwen/qwen3.5-plus-20260420" }, ids),
    ).toBe(false);
  });

  it("honors explicit pi rank first and places standard variants ahead of fast/batch/highspeed", () => {
    const ordered = inOfferedOrder([
      fakeModel({
        id: "acme-2-fast",
        name: "Acme 2 (Fast)",
        cost: { input: 20, output: 80, cacheRead: 0, cacheWrite: 0 },
      }),
      fakeModel({
        id: "acme-2",
        name: "Acme 2",
        cost: { input: 10, output: 40, cacheRead: 0, cacheWrite: 0 },
      }),
      fakeModel({
        id: "acme-2-batch",
        name: "Acme 2 (batch)",
        cost: { input: 5, output: 20, cacheRead: 0, cacheWrite: 0 },
      }),
      fakeModel({ id: "acme-1", name: "Acme 1", rank: -1 }),
      fakeModel({ id: "acme-3", name: "Acme 3", rank: 1 }),
    ]);
    expect(ordered.map((model) => model.id)).toEqual([
      "acme-1",
      "acme-2",
      "acme-2-fast",
      "acme-2-batch",
      "acme-3",
    ]);
  });
});
