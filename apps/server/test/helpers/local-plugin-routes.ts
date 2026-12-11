import type { AgentRuntimePluginRouteProxy } from "@bb/agent-runtime";
import { startMachineProxies } from "@bb/host-daemon/machine-proxies";

export interface LocalPluginRoutes extends AgentRuntimePluginRouteProxy {
  close(): Promise<void>;
}

export async function startLocalPluginRoutes(
  server: {
    baseUrl: string;
    deps: {
      machineAuth: {
        issueDaemonHostKey(args: { hostId: string }): Promise<string>;
      };
    };
  },
  hostId: string,
): Promise<LocalPluginRoutes> {
  const target = { url: server.baseUrl, headers: {} };
  const proxies = await startMachineProxies({
    hostKey: await server.deps.machineAuth.issueDaemonHostKey({ hostId }),
    routes: { active: () => target, candidates: () => [target] },
    serverHeaders: undefined,
    sharesServerDataDir: true,
  });
  const routes = proxies.pluginRouteProxy;
  if (proxies.serverUrl !== null || routes === null) {
    await proxies.close();
    throw new Error(
      "a daemon sharing the server's data dir should have only a plugin route proxy",
    );
  }
  return { url: routes.url, admit: routes.admit, close: proxies.close };
}
