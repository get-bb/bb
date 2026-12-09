import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type ExperimentalPluginRpcCaller,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

const PLUGIN_PRINCIPAL_PREFIX = "plugin-";
const PLUGIN_ID = /^[A-Za-z0-9_-]+$/u;

export const pluginRouteMethod = "account-pool.v1.route";

export const pluginRouteProviderSchema = z.enum(["claude"]);
export type PluginRouteProvider = z.infer<typeof pluginRouteProviderSchema>;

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
    input: z.object({ provider: pluginRouteProviderSchema }).strict(),
    output: pluginRouteSchema,
    experimental_description:
      "A route through the Account Pooler hub for a plugin that calls a provider's model API from inside the bb server. Routed gives the base URL to send requests to and a bearer token that belongs to the calling plugin; the hub picks the pooled account for each request. Unavailable means routing is off for the provider or no account can serve. Only plugins may call it.",
  },
});

export function pluginPrincipal(pluginId: string): string | null {
  return PLUGIN_ID.test(pluginId)
    ? `${PLUGIN_PRINCIPAL_PREFIX}${pluginId}`
    : null;
}

export function isPluginPrincipal(principal: string): boolean {
  return principal.startsWith(PLUGIN_PRINCIPAL_PREFIX);
}

export function pluginIdOf(principal: string): string | null {
  return isPluginPrincipal(principal)
    ? principal.slice(PLUGIN_PRINCIPAL_PREFIX.length)
    : null;
}

export interface PluginRouteSource {
  canServe(provider: PluginRouteProvider): Promise<boolean>;
  baseUrl(provider: PluginRouteProvider): string;
  tokenFor(principal: string): Promise<string>;
}

export function createPluginRouteHandler(source: PluginRouteSource) {
  return async (
    input: { provider: PluginRouteProvider },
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
    if (!(await source.canServe(input.provider))) {
      return { kind: "unavailable" };
    }
    return {
      kind: "routed",
      baseUrl: source.baseUrl(input.provider),
      token: await source.tokenFor(principal),
    };
  };
}
