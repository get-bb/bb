import type {
  Api,
  Model,
  OAuthAuth,
  OAuthCredential,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const ACCOUNT_POOL_PROVIDER = "account-pool-claude";
export const ACCOUNT_POOL_ROUTE_METHOD = "account-pool.v1.route";
export const ACCOUNT_POOL_ROUTE_TTL_MS = 10 * 60 * 1_000;
const ROUTE_TIMEOUT_MS = 10_000;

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
  signal?: AbortSignal,
) => Promise<AccountPoolRoute>;

export function accountPoolRouteFrom(bb: BbPluginApi): AskAccountPool {
  return async (signal) => {
    const sources = await bb.sdk.plugins.experimental_discoverRpc({
      method: ACCOUNT_POOL_ROUTE_METHOD,
    });
    const source = sources[0];
    if (source === undefined) {
      return { kind: "absent" };
    }
    return bb.sdk.plugins.callRpc({
      pluginId: source.pluginId,
      method: ACCOUNT_POOL_ROUTE_METHOD,
      input: { provider: "claude" },
      outputSchema: routeSchema,
      signal:
        signal === undefined
          ? AbortSignal.timeout(ROUTE_TIMEOUT_MS)
          : AbortSignal.any([signal, AbortSignal.timeout(ROUTE_TIMEOUT_MS)]),
    });
  };
}

const credentialRouteSchema = z.object({ baseUrl: z.string().url() });

function routedCredential(
  ask: AskAccountPool,
  now: () => number,
): (signal?: AbortSignal) => Promise<OAuthCredential> {
  return async (signal) => {
    const route = await ask(signal);
    if (route.kind === "absent") {
      throw new Error(
        "The Account Pooler plugin is not on. Turn it on under Settings, Plugins, then sign in again.",
      );
    }
    if (route.kind === "unavailable") {
      throw new Error(
        "The Account Pooler has no Claude account that can take requests, or its Claude routing is off. Add or turn on an account under Settings, Plugins, Account Pooler.",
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

function accountPoolAuth(ask: AskAccountPool, now: () => number): OAuthAuth {
  const routed = routedCredential(ask, now);
  return {
    name: "Account Pooler",
    isSubscription: true,
    loginLabel: "Use the Account Pooler's Claude accounts",
    login: (interaction) => routed(interaction.signal),
    refresh: (_credential, signal) => routed(signal),
    toAuth: async (credential) => ({
      apiKey: credential.access,
      baseUrl: credentialRouteSchema.parse(credential).baseUrl,
    }),
  };
}

export function accountPoolSession(
  model: Pick<Model<Api>, "provider">,
  sessionId: string | undefined,
): { metadata: { user_id: string } } | undefined {
  return model.provider === ACCOUNT_POOL_PROVIDER && sessionId !== undefined
    ? { metadata: { user_id: JSON.stringify({ session_id: sessionId }) } }
    : undefined;
}

function pooled(
  model: Model<"anthropic-messages">,
): Model<"anthropic-messages"> {
  return {
    ...model,
    provider: ACCOUNT_POOL_PROVIDER,
    compat: { ...model.compat, claudeSubscriptionAuth: true },
  };
}

export function accountPoolProviders(
  ask: AskAccountPool,
  now: () => number = Date.now,
): Provider[] {
  const anthropic = anthropicProvider();
  return [
    createProvider({
      id: ACCOUNT_POOL_PROVIDER,
      name: "Claude through Account Pooler",
      baseUrl: anthropic.baseUrl,
      auth: { oauth: accountPoolAuth(ask, now) },
      models: anthropic
        .getModels()
        .filter(
          (model): model is Model<"anthropic-messages"> =>
            model.api === "anthropic-messages",
        )
        .map(pooled),
      api: anthropicMessagesApi(),
    }),
  ];
}
