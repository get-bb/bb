import type {
  Api,
  Credential,
  Model,
  OAuthAuth,
  OAuthCredential,
  ProviderStreams,
  Transport,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  fetchCodexModels,
  isCodexModel,
  type CodexModelsRequestFor,
} from "./codex-catalog.js";
import type { CodexClientVersion } from "./codex-client-version.js";

export const ACCOUNT_POOL_ROUTE_METHOD = "account-pool.v1.route";
export const ACCOUNT_POOL_ROUTE_TTL_MS = 10 * 60 * 1_000;
const ROUTE_TIMEOUT_MS = 10_000;

export type PooledApi = "anthropic-messages" | "openai-codex-responses";

export const ACCOUNT_POOL_PROVIDER = {
  claude: "account-pool-claude",
  codex: "account-pool-codex",
} as const;

export interface AccountPoolRequestOptions {
  metadata?: { user_id: string };
  transport?: Transport;
}

interface PooledProvider {
  id: string;
  api: PooledApi;
  name: string;
  accounts: string;
  upstream: () => Provider;
  streams: () => ProviderStreams;
  requestOptions: (
    sessionId: string | undefined,
  ) => AccountPoolRequestOptions | undefined;
  liveModels?: CodexModelsRequestFor;
}

const POOLED: readonly PooledProvider[] = [
  {
    id: ACCOUNT_POOL_PROVIDER.claude,
    api: "anthropic-messages",
    name: "Claude through Account Pooler",
    accounts: "Claude",
    upstream: anthropicProvider,
    streams: anthropicMessagesApi,
    requestOptions: (sessionId) =>
      sessionId === undefined
        ? undefined
        : { metadata: { user_id: JSON.stringify({ session_id: sessionId }) } },
  },
  {
    id: ACCOUNT_POOL_PROVIDER.codex,
    api: "openai-codex-responses",
    name: "ChatGPT through Account Pooler",
    accounts: "Codex",
    upstream: openaiCodexProvider,
    streams: openAICodexResponsesApi,
    requestOptions: () => ({ transport: "sse" }),
    liveModels: (credential) => {
      const baseUrl = accountPoolBaseUrl(credential);
      return credential.type !== "oauth" || baseUrl === undefined
        ? undefined
        : {
            url: `${baseUrl.replace(/\/+$/u, "")}/models`,
            headers: { authorization: `Bearer ${credential.access}` },
          };
    },
  },
];

export const ACCOUNT_POOL_PROVIDERS = POOLED.map((pooled) => pooled.id);

const routeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("routed"),
    baseUrl: z.string().url(),
    token: z.string().min(1),
  }),
  z.object({ kind: z.literal("unavailable") }),
]);

export type AccountPoolRoute =
  | { kind: "routed"; baseUrl: string; token: string }
  | { kind: "unavailable" }
  | { kind: "absent" };

export type AskAccountPool = (
  api: PooledApi,
  signal?: AbortSignal,
) => Promise<AccountPoolRoute>;

export interface AccountPool {
  ask: AskAccountPool;
  present: () => Promise<boolean>;
}

export function accountPoolFrom(bb: BbPluginApi): AccountPool {
  const source = async () =>
    (
      await bb.sdk.plugins.experimental_discoverRpc({
        method: ACCOUNT_POOL_ROUTE_METHOD,
      })
    )[0];
  const ask: AskAccountPool = async (api, signal) => {
    const found = await source();
    if (found === undefined) {
      return { kind: "absent" };
    }
    return bb.sdk.plugins.callRpc({
      pluginId: found.pluginId,
      method: ACCOUNT_POOL_ROUTE_METHOD,
      input: { api },
      outputSchema: routeSchema,
      signal:
        signal === undefined
          ? AbortSignal.timeout(ROUTE_TIMEOUT_MS)
          : AbortSignal.any([signal, AbortSignal.timeout(ROUTE_TIMEOUT_MS)]),
    });
  };
  return { ask, present: async () => (await source()) !== undefined };
}

const credentialRouteSchema = z.object({ baseUrl: z.string().url() });

export function accountPoolBaseUrl(credential: Credential): string | undefined {
  const parsed = credentialRouteSchema.safeParse(credential);
  return parsed.success ? parsed.data.baseUrl : undefined;
}

function routedCredential(
  pooled: PooledProvider,
  ask: AskAccountPool,
  now: () => number,
): (signal?: AbortSignal) => Promise<OAuthCredential> {
  return async (signal) => {
    const route = await ask(pooled.api, signal);
    if (route.kind === "absent") {
      throw new Error(
        "The Account Pooler plugin is not on. Turn it on under Settings, Plugins, then sign in again.",
      );
    }
    if (route.kind === "unavailable") {
      throw new Error(
        `The Account Pooler has no ${pooled.accounts} account that can take requests, or its ${pooled.accounts} routing is off. Add or turn on an account under Settings, Plugins, Account Pooler.`,
      );
    }
    return {
      type: "oauth",
      access: route.token,
      refresh: "",
      expires: now() + ACCOUNT_POOL_ROUTE_TTL_MS,
      baseUrl: route.baseUrl,
    };
  };
}

function accountPoolAuth(
  pooled: PooledProvider,
  ask: AskAccountPool,
  now: () => number,
): OAuthAuth {
  const routed = routedCredential(pooled, ask, now);
  return {
    name: "Account Pooler",
    isSubscription: true,
    loginLabel: `Use the Account Pooler's ${pooled.accounts} accounts`,
    login: (interaction) => routed(interaction.signal),
    refresh: (_credential, signal) => routed(signal),
    toAuth: async (credential) => ({
      apiKey: credential.access,
      baseUrl: credentialRouteSchema.parse(credential).baseUrl,
    }),
  };
}

export function accountPoolRequestOptions(
  model: Pick<Model<Api>, "provider">,
  sessionId: string | undefined,
): AccountPoolRequestOptions | undefined {
  return POOLED.find((entry) => entry.id === model.provider)?.requestOptions(
    sessionId,
  );
}

export interface AccountPoolProvidersArgs {
  ask: AskAccountPool;
  codexClientVersion: CodexClientVersion;
  fetch: typeof fetch;
  now: () => number;
}

function pooledProvider(
  pooled: PooledProvider,
  args: AccountPoolProvidersArgs,
): Provider {
  const upstream = pooled.upstream();
  const models = upstream
    .getModels()
    .filter((model) => model.api === pooled.api)
    .map((model): Model<Api> => ({
      ...model,
      provider: pooled.id,
      compat: { ...model.compat, pooledSubscription: true },
    }));
  const live = pooled.liveModels;
  return createProvider({
    id: pooled.id,
    name: pooled.name,
    baseUrl: upstream.baseUrl,
    auth: { oauth: accountPoolAuth(pooled, args.ask, args.now) },
    models,
    ...(live === undefined
      ? {}
      : {
          fetchModels: fetchCodexModels({
            known: () => models.filter(isCodexModel),
            request: live,
            clientVersion: args.codexClientVersion,
            fetch: args.fetch,
          }),
        }),
    api: pooled.streams(),
  });
}

export function accountPoolProviders(
  args: AccountPoolProvidersArgs,
): Provider[] {
  return POOLED.map((pooled) => pooledProvider(pooled, args));
}
