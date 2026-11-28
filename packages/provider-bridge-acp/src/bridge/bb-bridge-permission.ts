import { ACP_BRIDGE_MCP_SERVER_NAME } from "./tool-proxy-mcp.js";

const TITLE_TOKEN_SEPARATOR = /[\s()[\]{}<>`'",:;]+/u;

function qualifiedToolIdentifiers(toolName: string): string[] {
  return [
    `mcp_${ACP_BRIDGE_MCP_SERVER_NAME}_${toolName}`,
    `mcp__${ACP_BRIDGE_MCP_SERVER_NAME}__${toolName}`,
  ];
}

export function isBbBridgeToolPermission(args: {
  toolCall:
    | { name?: unknown; title?: string | undefined; kind?: string | undefined }
    | undefined;
  toolNames: readonly string[];
}): boolean {
  const { toolCall, toolNames } = args;
  if (toolCall === undefined || toolNames.length === 0) {
    return false;
  }
  if (toolCall.kind !== undefined && toolCall.kind !== "other") {
    return false;
  }
  const identifiers = new Set(toolNames.flatMap(qualifiedToolIdentifiers));
  if (typeof toolCall.name === "string") {
    return identifiers.has(toolCall.name);
  }
  const tokens =
    toolCall.title?.trim().split(TITLE_TOKEN_SEPARATOR).filter(Boolean) ?? [];
  const last = tokens.at(-1);
  return tokens.length <= 2 && last !== undefined && identifiers.has(last);
}
