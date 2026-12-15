import { QueryClient } from "@tanstack/react-query";
import type { PluginAppDefinition } from "@get-bb/plugin-sdk";
import {
  appRealtime,
  collectPluginAppRegistrations,
  createClientRegistry,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import {
  watchRpcStream,
  type RpcQueryHost,
} from "@get-bb/plugin-sdk/internal/rpc-query-host";
export { defaultPreferences } from "../../../../../plugins/thread-list/shared/preferences";

export function collectSidebarPlugin(
  pluginId: string,
  definition: PluginAppDefinition,
  signal: AbortSignal,
  call: RpcQueryHost["call"],
) {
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
    undefined,
    { "@bb/realtime": appRealtime(pluginId, signal, () => () => {}) },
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
    },
  );
  clients.commit();
  return { ...collected, appContext };
}
