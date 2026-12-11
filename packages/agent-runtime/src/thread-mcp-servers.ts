import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import type {
  AgentRuntimeMcpServer,
  AgentRuntimePluginRouteProxy,
  AgentRuntimeShellEnvironment,
} from "./types.js";

export interface DroppedThreadMcpServer {
  name: string;
  plugin: string;
}

export function resolveThreadMcpServers(
  mcpServers: readonly AgentRuntimeMcpServer[],
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
  pluginRouteProxy?: AgentRuntimePluginRouteProxy,
): { servers: BridgeMcpServer[]; dropped: DroppedThreadMcpServer[] } {
  const servers: BridgeMcpServer[] = [];
  const dropped: DroppedThreadMcpServer[] = [];
  const serverUrl = baseShellEnv?.BB_SERVER_URL;
  for (const server of mcpServers) {
    if (typeof server.url === "string") {
      servers.push({
        type: "http",
        name: server.name,
        url: server.url,
        headers: { ...server.headers },
      });
      continue;
    }
    const { serverPath } = server.url;
    const baseUrl =
      pluginRouteProxy?.admit(serverPath) === true
        ? pluginRouteProxy.url
        : serverUrl;
    if (baseUrl === undefined) {
      dropped.push({ name: server.name, plugin: server.source.plugin });
      continue;
    }
    servers.push({
      type: "http",
      name: server.name,
      url: `${baseUrl}${serverPath}`,
      headers: { ...server.headers },
    });
  }
  return { servers, dropped };
}
