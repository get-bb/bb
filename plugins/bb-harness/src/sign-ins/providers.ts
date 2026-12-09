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
import {
  type GoogleAiUltraClient,
  googleAiUltraProvider,
} from "@earendil-works/pi-ai/providers/google-ai-ultra";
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

import { ACCOUNT_POOL_PROVIDERS } from "./account-pool.js";

registerBunOAuthFlows();

const PI_GOOGLE_AI_ULTRA_CLIENT: GoogleAiUltraClient = {
  clientId:
    "1023131902207-qip7ip8p3hl0hi4cptjkv2dkigkt03om.apps.googleusercontent.com",
  clientSecret: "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",
};

const FEATURED = [
  ...ACCOUNT_POOL_PROVIDERS,
  "anthropic",
  "openai",
  "openai-codex",
  "github-copilot",
  "openrouter",
  "google",
  "google-ai-ultra",
  "xai",
] as const;

export function modelProviders(): Provider[] {
  const first = [
    anthropicProvider(),
    openaiProvider(),
    openaiCodexProvider(),
    githubCopilotProvider(),
    openrouterProvider(),
    googleProvider(),
    googleAiUltraProvider(PI_GOOGLE_AI_ULTRA_CLIENT),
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
  return [...first, ...rest];
}

export function isFeatured(provider: Pick<Provider, "id">): boolean {
  return (FEATURED as readonly string[]).includes(provider.id);
}

export function nameOf(provider: Pick<Provider, "name">): string {
  return provider.name.replace(/\s*\(legacy\)$/iu, "");
}

export interface SignInMethod {
  kind: "subscription" | "key";
  label: string;
  subscription: boolean;
}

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

export function inOfferedOrder(models: readonly Model<Api>[]): Model<Api>[] {
  return [...models].sort((a, b) => a.name.localeCompare(b.name));
}

export { getSupportedThinkingLevels };
