import { QueryClient } from "@tanstack/react-query";
import type { PluginAppDefinition } from "@get-bb/plugin-sdk";
import {
  appActions,
  appRealtime,
  collectPluginAppRegistrations,
  createClientRegistry,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { createAppWorkspace, providerResources } from "@/lib/app-resources";
import { createAppThreads } from "@/lib/app-threads";
import { getPluginBoundSdk } from "@/lib/plugin-bound-sdk";
import { sdk } from "@/lib/sdk";
import { focusedPluginActions } from "@/lib/plugin-action-context-provider";
import {
  watchRpcStream,
  type RpcQueryHost,
} from "@get-bb/plugin-sdk/internal/rpc-query-host";

export function collectFixturePlugin(
  pluginId: string,
  definition: PluginAppDefinition,
  signal: AbortSignal = new AbortController().signal,
  call: RpcQueryHost["call"] = async (id, method) => {
    throw new Error(`Unexpected call to ${id}: ${method}`);
  },
) {
  const realtime = (id: string) => appRealtime(id, signal, () => () => {});
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const clients = createClientRegistry().stage(
    pluginId,
    signal,
    (read, scope, publish) =>
      watchRpcStream(
        { pluginId, queryClient, call, subscribe: () => () => {} },
        read,
        scope,
        publish,
      ),
    createAppThreads(queryClient, signal),
    {
      "@bb/sdk": getPluginBoundSdk(sdk, pluginId, queryClient),
      "@bb/providers": providerResources(queryClient, signal),
      "@bb/realtime": realtime(pluginId),
      ...appActions(
        signal,
        () => focusedPluginActions(pluginId),
        createAppWorkspace(queryClient, signal),
      ),
    },
  );
  let appContext: object | undefined;
  const collected = collectPluginAppRegistrations(
    definition,
    undefined,
    undefined,
    { signal, call },
    clients.binding,
    {
      pluginId,
      capture(ctx) {
        appContext = ctx;
      },
      realtime,
    },
  );
  clients.commit();
  return { ...collected, appContext };
}
