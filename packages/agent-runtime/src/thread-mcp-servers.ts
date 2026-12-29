import { isDeepStrictEqual } from "node:util";
import type { DynamicTool } from "@bb/domain";
import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import type {
  AgentRuntimeMcpServer,
  AgentRuntimeShellEnvironment,
} from "./types.js";

export interface DroppedThreadMcpServer {
  name: string;
  plugin: string;
}

export const LOCAL_ACCESS_TOKEN_ENV = "BB_LOCAL_ACCESS_TOKEN";

const LOCAL_ACCESS_AUTHORIZATION = `Bearer \${${LOCAL_ACCESS_TOKEN_ENV}}`;

function takesLocalAccess(
  server: AgentRuntimeMcpServer,
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
): boolean {
  return (
    typeof server.url !== "string" &&
    baseShellEnv?.BB_SERVER_URL !== undefined &&
    !Object.keys(server.headers).some(
      (name) => name.toLowerCase() === "authorization",
    )
  );
}

export function localAccessEnvironment(args: {
  mcpServers: readonly AgentRuntimeMcpServer[];
  baseShellEnv: AgentRuntimeShellEnvironment | undefined;
  localAccessToken: string | null;
}): Record<string, string> {
  return args.localAccessToken !== null &&
    args.mcpServers.some((server) =>
      takesLocalAccess(server, args.baseShellEnv),
    )
    ? { [LOCAL_ACCESS_TOKEN_ENV]: args.localAccessToken }
    : {};
}

export function resolveThreadMcpServers(
  mcpServers: readonly AgentRuntimeMcpServer[],
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
  localAccess = false,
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
      headers:
        localAccess && takesLocalAccess(server, baseShellEnv)
          ? { ...server.headers, Authorization: LOCAL_ACCESS_AUTHORIZATION }
          : { ...server.headers },
    });
    plugins.add(server.source.plugin);
  }
  return { servers, dropped, plugins };
}

export function sameTools(
  left: readonly DynamicTool[] = [],
  right: readonly DynamicTool[] = [],
): boolean {
  const byName = (tools: readonly DynamicTool[]) =>
    new Map(tools.map((tool) => [tool.name, tool]));
  return isDeepStrictEqual(byName(left), byName(right));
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
