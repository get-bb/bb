import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import type {
  AgentRuntimeMcpServer,
  AgentRuntimeShellEnvironment,
} from "./types.js";

export interface DroppedThreadMcpServer {
  name: string;
  plugin: string;
}

export function resolveThreadMcpServers(
  mcpServers: readonly AgentRuntimeMcpServer[],
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
): { servers: BridgeMcpServer[]; dropped: DroppedThreadMcpServer[] } {
  const servers: BridgeMcpServer[] = [];
  const dropped: DroppedThreadMcpServer[] = [];
  const serverUrl = baseShellEnv?.BB_SERVER_URL;
  for (const server of mcpServers) {
    if (typeof server.url !== "string" && serverUrl === undefined) {
      dropped.push({ name: server.name, plugin: server.source.plugin });
      continue;
    }
    servers.push({
      type: "http",
      name: server.name,
      url:
        typeof server.url === "string"
          ? server.url
          : `${serverUrl}${server.url.serverPath}`,
      headers: { ...server.headers },
    });
  }
  return { servers, dropped };
}
