import type { Call } from "@get-bb/plugin";
import { Refusal } from "@get-bb/plugin/server";
import { ROUTED_APIS, type PluginRoute, type RoutedApi } from "../contract.js";
import type { PoolProvider } from "./contracts.js";
import { pluginPrincipal } from "./plugin-principal.js";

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
