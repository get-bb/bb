import { QueryClient } from "@tanstack/react-query";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk";

const clients = new WeakMap<PluginBrowserBbSdk, QueryClient>();

export function marketplaceQueryClient(sdk: PluginBrowserBbSdk): QueryClient {
  let client = clients.get(sdk);
  if (!client) {
    client = new QueryClient();
    clients.set(sdk, client);
  }
  return client;
}
