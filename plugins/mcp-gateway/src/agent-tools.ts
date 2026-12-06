import type {
  BbPluginApi,
  PluginAgentToolContentPart,
  PluginAgentToolResult,
} from "@get-bb/plugin-sdk";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { Scope } from "./access.js";
import { ConnectionError } from "./connections.js";
import type { Gateway } from "./engine/gateway.js";
import { MANAGE_TOOL_NAMES, registerManageTools } from "./manage-tools.js";
import type { Manage } from "./manage.js";
import type { ConnectionService, ToolSummary } from "./service.js";

export const AGENT_TOOL_NAMES = [
  "bb_mcp_list_connections",
  "bb_mcp_search_tools",
  "bb_mcp_call_tool",
  "bb_mcp_test_connection",
  ...MANAGE_TOOL_NAMES,
] as const;

const SEARCH_LIMIT_DEFAULT = 8;
const SEARCH_LIMIT_MAX = 25;
const RESULT_TEXT_MAX = 60_000;

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function scopeOf(context: { threadId: string; projectId: string }): Scope {
  return { threadId: context.threadId, projectId: context.projectId };
}

function failure(error: unknown): PluginAgentToolResult {
  return {
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error),
      },
    ],
    isError: true,
  };
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1);
}

export function rankTools(tools: ToolSummary[], query: string): ToolSummary[] {
  const wanted = words(query);
  if (wanted.length === 0) return tools;
  return tools
    .map((tool, index) => {
      const name = words(tool.name);
      const rest = words(`${tool.title ?? ""} ${tool.description ?? ""}`);
      let score = 0;
      for (const word of wanted) {
        if (name.includes(word)) score += 5;
        else if (name.some((part) => part.startsWith(word))) score += 3;
        if (rest.includes(word)) score += 2;
        else if (rest.some((part) => part.startsWith(word))) score += 1;
      }
      return { tool, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.tool);
}

function clip(text: string): string {
  return text.length <= RESULT_TEXT_MAX
    ? text
    : `${text.slice(0, RESULT_TEXT_MAX)}\n[cut: ${text.length - RESULT_TEXT_MAX} more characters]`;
}

export function toAgentResult(result: CallToolResult): PluginAgentToolResult {
  const content: PluginAgentToolContentPart[] = [];
  for (const part of result.content) {
    if (part.type === "text") {
      content.push({ type: "text", text: clip(part.text) });
    } else if (part.type === "image") {
      content.push({
        type: "image",
        data: part.data,
        mimeType: part.mimeType,
      });
    } else if (part.type === "resource_link") {
      content.push({
        type: "text",
        text: `[resource ${part.uri}${part.name === undefined ? "" : ` (${part.name})`}]`,
      });
    } else if (part.type === "resource" && "text" in part.resource) {
      content.push({ type: "text", text: clip(part.resource.text) });
    } else {
      content.push({
        type: "text",
        text: `[${part.type} content, which bb cannot show to an agent yet]`,
      });
    }
  }
  if (result.structuredContent !== undefined && content.length === 0) {
    content.push({ type: "text", text: clip(json(result.structuredContent)) });
  }
  if (content.length === 0)
    content.push({ type: "text", text: "(no content)" });
  return result.isError === true ? { content, isError: true } : { content };
}

export function registerAgentTools(
  bb: Pick<BbPluginApi, "agents">,
  deps: { service: ConnectionService; gateway: Gateway; manage: Manage },
): void {
  const { service, gateway } = deps;

  bb.agents.registerTool({
    name: "bb_mcp_list_connections",
    description:
      "List the MCP servers connected to bb (its MCP connections) that this thread can see: short name, name, address and whether each is on for this thread.",
    parameters: z.strictObject({}),
    presentation: {
      label: {
        pending: "Listing MCP connections",
        completed: "Listed MCP connections",
      },
    },
    execute: (_input, context) =>
      json(
        service.access(scopeOf(context)).map((entry) => ({
          connection: entry.connection,
          name: entry.name,
          url: entry.url,
          on: entry.on,
          home: entry.homeProjectId === null ? "all projects" : "this project",
        })),
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_search_tools",
    description:
      "Find tools offered by bb's MCP connections. Returns each tool's full name, description and input schema. " +
      "Leave query out to list every tool. Call a tool you found with bb_mcp_call_tool.",
    parameters: z.strictObject({
      query: z
        .string()
        .optional()
        .describe("Words to look for in tool names and descriptions."),
      connection: z
        .string()
        .optional()
        .describe("Only this connection's tools (its short name)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(SEARCH_LIMIT_MAX)
        .optional()
        .describe(`How many tools to return. Default ${SEARCH_LIMIT_DEFAULT}.`),
    }),
    presentation: {
      label: {
        pending: "Searching MCP tools",
        completed: "Searched MCP tools",
      },
    },
    async execute({ query, connection, limit }, context) {
      try {
        const listing = await service.tools(connection, scopeOf(context));
        const ranked = rankTools(listing.tools, query ?? "");
        const shown = ranked.slice(0, limit ?? SEARCH_LIMIT_DEFAULT);
        return json({
          tools: shown.map((tool) => ({
            name: tool.name,
            connection: tool.connection,
            description: tool.description ?? tool.title ?? "",
            inputSchema: tool.inputSchema,
          })),
          matched: ranked.length,
          ...(listing.failed.length === 0
            ? {}
            : { unreachable: listing.failed }),
        });
      } catch (error) {
        if (error instanceof ConnectionError) return failure(error);
        throw error;
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_call_tool",
    description:
      "Call a tool of one of bb's MCP connections by its full name (<connection>__<tool>, as bb_mcp_search_tools returns it). " +
      "If the server asks the user a question, bb shows it to the user and the result arrives later as a message.",
    parameters: z.strictObject({
      name: z
        .string()
        .describe("Full tool name, for example linear__create_issue."),
      arguments: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("The tool's arguments, matching its input schema."),
    }),
    presentation: {
      label: {
        pending: "Calling an MCP tool",
        completed: "Called an MCP tool",
      },
    },
    async execute({ name, arguments: args }, context) {
      try {
        return toAgentResult(
          await gateway.callTool({
            name,
            arguments: args ?? {},
            principal: {
              tokenId: `thread:${context.threadId}`,
              threadId: context.threadId,
              projectId: context.projectId,
              hostId: null,
            },
            signal: context.signal,
          }),
        );
      } catch (error) {
        return failure(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_test_connection",
    description:
      "Check that bb can reach one MCP connection, and report the server's name, protocol version and tool count, or the error.",
    parameters: z.strictObject({
      connection: z.string().describe("The connection's short name."),
    }),
    presentation: {
      label: {
        pending: "Testing an MCP connection",
        completed: "Tested an MCP connection",
      },
    },
    async execute({ connection }) {
      try {
        return json(await service.test(connection));
      } catch (error) {
        if (error instanceof ConnectionError) return failure(error);
        throw error;
      }
    },
  });

  registerManageTools(bb, deps.manage);

  bb.agents.configure(() => ({
    tools: [...AGENT_TOOL_NAMES],
    skills: ["mcp-gateway"],
  }));

  bb.agents.contributeInstructions((context) => {
    const enabled = service.visible(scopeOf(context));
    if (enabled.length === 0) return null;
    const names = enabled
      .map((connection) => `${connection.slug} (${connection.name})`)
      .join(", ");
    return (
      `bb is connected to these MCP servers: ${names}. ` +
      "Find their tools with bb_mcp_search_tools and call one with bb_mcp_call_tool."
    );
  });
}
