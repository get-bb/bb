import type { McpHttpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { BridgeMcpServer } from "@get-bb/plugin-sdk/provider-bridge";
import { BB_BRIDGE_MCP_SERVER_NAME } from "../tool-classification.js";

export function buildContributedMcpServers(
  mcpServers: readonly BridgeMcpServer[],
  warn: (message: string) => void,
): Record<string, McpHttpServerConfig> {
  const servers: Record<string, McpHttpServerConfig> = {};
  for (const server of mcpServers) {
    if (server.name === BB_BRIDGE_MCP_SERVER_NAME) {
      warn(`skipped MCP server "${server.name}": the name is reserved by bb`);
      continue;
    }
    servers[server.name] = {
      type: "http",
      url: server.url,
      headers: { ...server.headers },
    };
  }
  return servers;
}
