import type { ModelOption, ModelSource } from "@bb-box/agents-protocol";
import type { Api, Model } from "@earendil-works/pi-ai";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import {
  getSupportedThinkingLevels,
  type Provider,
} from "@earendil-works/pi-ai/models";
import { antLingProvider } from "@earendil-works/pi-ai/providers/ant-ling";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { azureProvider } from "@earendil-works/pi-ai/providers/azure";
import { basetenProvider } from "@earendil-works/pi-ai/providers/baseten";
import { cerebrasProvider } from "@earendil-works/pi-ai/providers/cerebras";
import { cloudflareAIGatewayProvider } from "@earendil-works/pi-ai/providers/cloudflare-ai-gateway";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { fireworksProvider } from "@earendil-works/pi-ai/providers/fireworks";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { groqProvider } from "@earendil-works/pi-ai/providers/groq";
import { huggingfaceProvider } from "@earendil-works/pi-ai/providers/huggingface";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { metaProvider } from "@earendil-works/pi-ai/providers/meta";
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { nvidiaProvider } from "@earendil-works/pi-ai/providers/nvidia";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { qwenTokenPlanProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan";
import { qwenTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-cn";
import { qwenTokenPlanIndividualProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-individual";
import { togetherProvider } from "@earendil-works/pi-ai/providers/together";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { vercelAIGatewayProvider } from "@earendil-works/pi-ai/providers/vercel-ai-gateway";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { xiaomiProvider } from "@earendil-works/pi-ai/providers/xiaomi";
import { xiaomiTokenPlanAmsProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-ams";
import { xiaomiTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-cn";
import { xiaomiTokenPlanSgpProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp";
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai";
import { zaiCodingCnProvider } from "@earendil-works/pi-ai/providers/zai-coding-cn";
import { parseExtraModels, withExtraModels } from "./extra-models.ts";

// pi loads a provider's sign-in by a path it works out when it is needed, which a bundle cannot
// follow. Told of them here, it finds them in a bundle too.
registerBunOAuthFlows();

/**
 * The model providers a person or a workspace can sign in to: every one pi has, less the three
 * that cannot be signed in to from a page. Amazon Bedrock and Google Vertex sign in with files
 * and roles of the server's own machine, and Radius by a page that has to reach the server on
 * its own address. The best known come first, the rest by name.
 *
 * `extraModels` are models the deployment's settings add to a provider's own list
 * (`extra-models.ts`).
 */
export function modelProviders(
  extraModels: readonly string[] = [],
): Provider[] {
  const first = [
    anthropicProvider(),
    openaiProvider(),
    openaiCodexProvider(),
    githubCopilotProvider(),
    openrouterProvider(),
    googleProvider(),
    xaiProvider(),
  ];
  const rest = [
    antLingProvider(),
    azureProvider(),
    basetenProvider(),
    cerebrasProvider(),
    cloudflareAIGatewayProvider(),
    cloudflareWorkersAIProvider(),
    deepseekProvider(),
    fireworksProvider(),
    groqProvider(),
    huggingfaceProvider(),
    kimiCodingProvider(),
    metaProvider(),
    minimaxProvider(),
    minimaxCnProvider(),
    mistralProvider(),
    moonshotaiProvider(),
    moonshotaiCnProvider(),
    nvidiaProvider(),
    opencodeProvider(),
    opencodeGoProvider(),
    qwenTokenPlanProvider(),
    qwenTokenPlanCnProvider(),
    qwenTokenPlanIndividualProvider(),
    togetherProvider(),
    typesafeProvider(),
    vercelAIGatewayProvider(),
    xiaomiProvider(),
    xiaomiTokenPlanAmsProvider(),
    xiaomiTokenPlanCnProvider(),
    xiaomiTokenPlanSgpProvider(),
    zaiProvider(),
    zaiCodingCnProvider(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const extra = parseExtraModels(extraModels);
  if (extra.length === 0) return [...first, ...rest];
  return [...first, ...rest].map((provider) =>
    withExtraModels(provider, extra, TREATED_AS[provider.id]),
  );
}

/**
 * The model an added one is treated as when its entry names none: the provider's usual one.
 * A provider not named here lends its first.
 */
const TREATED_AS: Record<string, readonly string[]> = {
  anthropic: ["claude-sonnet-5-5"],
  openai: ["gpt-6.2-sol"],
  "openai-codex": ["gpt-6.2-sol"],
  "github-copilot": ["claude-sonnet-5.5"],
};

/** The providers most asked for, which the app shows ahead of the rest. */
const FEATURED = new Set([
  "anthropic",
  "openai",
  "openai-codex",
  "github-copilot",
  "openrouter",
  "google",
  "xai",
]);
export const isFeatured = (provider: Pick<Provider, "id">) =>
  FEATURED.has(provider.id);

/** A provider as it is named to people. pi marks one as older, which is not part of its name. */
export const nameOf = (provider: Pick<Provider, "name">) =>
  provider.name.replace(/\s*\(legacy\)$/i, "");

export type SignInMethod = {
  /** `subscription`: the provider's own sign-in. `key`: a key typed or pasted in. */
  kind: "subscription" | "key";
  /** What the provider calls it: "Claude Pro/Max", "API key". */
  label: string;
  /** Whether it is a plan paid by the month, with no price by the token. */
  subscription: boolean;
};

/** The ways one provider can be signed in to from a page. */
export function signInMethods(provider: Provider): SignInMethod[] {
  const methods: SignInMethod[] = [];
  const { oauth, apiKey } = provider.auth;
  if (oauth !== undefined) {
    methods.push({
      kind: "subscription",
      label: oauth.name,
      subscription: oauth.isSubscription === true,
    });
  }
  if (apiKey?.login !== undefined) {
    methods.push({ kind: "key", label: apiKey.name, subscription: false });
  }
  return methods;
}

/** A provider's models in the order they are offered: by name. */
export const inOfferedOrder = (models: readonly Model<Api>[]): Model<Api>[] =>
  [...models].sort((a, b) => a.name.localeCompare(b.name));

export function modelOption(
  model: Model<Api>,
  provider: Pick<Provider, "name">,
  source: ModelSource,
  subscription: boolean,
): ModelOption {
  return {
    id: `${model.provider}/${model.id}`,
    name: model.name,
    provider: nameOf(provider),
    reasoning: model.reasoning,
    ...(model.reasoning ? { thinking: getSupportedThinkingLevels(model) } : {}),
    // A subscription is paid by the month: nothing is charged by the token.
    inputCost: subscription ? 0 : model.cost.input,
    outputCost: subscription ? 0 : model.cost.output,
    contextWindow: model.contextWindow,
    images: model.input.includes("image"),
    source,
    ...(subscription ? { subscription: true } : {}),
  };
}
