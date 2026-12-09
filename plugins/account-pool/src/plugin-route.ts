import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type ExperimentalPluginRpcCaller,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { PoolProvider } from "./contracts.js";
import { pluginPrincipal } from "./plugin-principal.js";

export const pluginRouteMethod = "account-pool.v1.route";

export const ROUTED_APIS = {
  "anthropic-messages": "claude",
  "openai-codex-responses": "codex",
} as const satisfies Record<string, PoolProvider>;

export type RoutedApi = keyof typeof ROUTED_APIS;

const routedApiSchema = z.enum(
  Object.keys(ROUTED_APIS) as [RoutedApi, ...RoutedApi[]],
);

export const pluginRouteSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("routed"),
      baseUrl: z.string().url(),
      token: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("unavailable") }).strict(),
]);
export type PluginRoute = z.infer<typeof pluginRouteSchema>;

export const pluginRouteContract = defineRpcContract({
  [pluginRouteMethod]: {
    input: z.object({ api: routedApiSchema }).strict(),
    output: pluginRouteSchema,
    experimental_description:
      "A route through the Account Pooler hub for a plugin that calls a model API from inside the bb server. Name the API: anthropic-messages is served at <baseUrl>/v1/messages by the pool's Claude accounts, openai-codex-responses at <baseUrl>/responses (HTTP, no WebSocket) by its Codex accounts. Routed gives the base URL and a bearer token that belongs to the calling plugin; the hub picks the pooled account for each request and signs it. Unavailable means routing is off for those accounts or none can serve. Only plugins may call it.",
  },
});

export interface PluginRouteSource {
  canServe(provider: PoolProvider): Promise<boolean>;
  baseUrl(provider: PoolProvider): string;
  tokenFor(principal: string): Promise<string>;
}

export function createPluginRouteHandler(source: PluginRouteSource) {
  return async (
    input: { api: RoutedApi },
    context: { experimental_caller: ExperimentalPluginRpcCaller },
  ): Promise<PluginRoute> => {
    const caller = context.experimental_caller;
    if (caller.kind !== "plugin") {
      throw new experimental_PluginRpcRefusal({
        code: "forbidden",
        message: "Only a plugin can ask the Account Pooler for a route.",
      });
    }
    const principal = pluginPrincipal(caller.pluginId);
    if (principal === null) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `The Account Pooler cannot route plugin "${caller.pluginId}".`,
      });
    }
    const provider = ROUTED_APIS[input.api];
    if (!(await source.canServe(provider))) {
      return { kind: "unavailable" };
    }
    return {
      kind: "routed",
      baseUrl: source.baseUrl(provider),
      token: await source.tokenFor(principal),
    };
  };
}
