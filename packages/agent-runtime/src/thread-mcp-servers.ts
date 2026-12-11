import type { DynamicTool } from "@bb/domain";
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
): {
  servers: BridgeMcpServer[];
  dropped: DroppedThreadMcpServer[];
  plugins: Set<string>;
} {
  const servers: BridgeMcpServer[] = [];
  const dropped: DroppedThreadMcpServer[] = [];
  const plugins = new Set<string>();
  const serverUrl = baseShellEnv?.BB_SERVER_URL;
  for (const server of mcpServers) {
    if (typeof server.url === "string") {
      servers.push({
        type: "http",
        name: server.name,
        url: server.url,
        headers: { ...server.headers },
      });
      plugins.add(server.source.plugin);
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
    plugins.add(server.source.plugin);
  }
  return { servers, dropped, plugins };
}

export function toolsForSession(
  dynamicTools: readonly DynamicTool[] | undefined,
  attachedPlugins: ReadonlySet<string>,
): DynamicTool[] | undefined {
  if (dynamicTools === undefined) return undefined;
  const tools: DynamicTool[] = [];
  for (const tool of dynamicTools) {
    const { mcpFallback, ...rest } = tool;
    if (mcpFallback === undefined) {
      tools.push(tool);
    } else if (!attachedPlugins.has(mcpFallback.plugin)) {
      tools.push(rest);
    }
  }
  return tools;
}
