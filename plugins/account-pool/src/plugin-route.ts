import { defineService, method, type Call } from "@get-bb/plugin";
import { Refusal } from "@get-bb/plugin/server";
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

export const PoolRoute = defineService(
  "account-pool/route",
  {
    route: method({
      input: z.object({ api: routedApiSchema }).strict(),
      output: pluginRouteSchema,
      description:
        "A route through the Account Pooler hub for a plugin that calls a model API from inside the bb server. Name the API: anthropic-messages is served at <baseUrl>/v1/messages by the pool's Claude accounts, openai-codex-responses at <baseUrl>/responses (HTTP, no WebSocket) by its Codex accounts. Routed gives the base URL and a bearer token that belongs to the calling plugin; the hub picks the pooled account for each request and signs it. Unavailable means routing is off for those accounts or none can serve. Only plugins may call it.",
      alias: { method: pluginRouteMethod, discoverable: true },
    }),
  },
  {
    description:
      "Account Pooler routes for plugins that call a provider's model API from inside the bb server.",
  },
);

export interface PluginRouteSource {
  canServe(provider: PoolProvider): Promise<boolean>;
  baseUrl(provider: PoolProvider): string;
  tokenFor(principal: string): Promise<string>;
}

export function createPluginRouteHandler(source: PluginRouteSource) {
  return async (
    input: { api: RoutedApi },
    call: Call,
  ): Promise<PluginRoute> => {
    if (call.plugin === "bb") {
      throw new Refusal({
        code: "forbidden",
        message: "Only a plugin can ask the Account Pooler for a route.",
      });
    }
    const principal = pluginPrincipal(call.plugin);
    if (principal === null) {
      throw new Refusal({
        code: "invalid",
        message: `The Account Pooler cannot route plugin "${call.plugin}".`,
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
