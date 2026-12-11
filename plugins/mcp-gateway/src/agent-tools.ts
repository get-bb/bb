import type {
  BbPluginApi,
  PluginAgentToolContentPart,
  PluginAgentToolResult,
} from "@get-bb/plugin-sdk";
import type {
  CallToolResult,
  ContentBlock,
  GetPromptResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import { rankByWords } from "@bb/text-utils";
import { z } from "zod";
import type { Scope } from "./access.js";
import type { AppsService } from "./apps/service.js";
import { ConnectionError } from "./connections.js";
import type { CatalogTool, Gateway } from "./engine/gateway.js";
import {
  isManageToolName,
  MANAGE_TOOL_NAMES,
  registerManageTools,
  toToolResult,
} from "./manage-tools.js";
import { REGISTRY_TOOL_NAMES } from "./registry.js";
import type { Manage } from "./manage.js";
import type { ConnectionService, ToolSummary } from "./service.js";
import { waitingLine } from "./tool-review.js";
import type { ToolSnapshots } from "./projected.js";
import type { SkillLoader } from "./skill-loader.js";
import { SKILL_TOOL_NAMES, registerSkillTools } from "./skill-tools.js";
import type { Management } from "./thread-policy.js";
import type { Principal } from "./tokens.js";

export const AGENT_TOOL_NAMES = [
  "bb_mcp_list_connections",
  "bb_mcp_search_tools",
  "bb_mcp_call_tool",
  "bb_mcp_test_connection",
  "bb_mcp_list_resources",
  "bb_mcp_read_resource",
  "bb_mcp_get_prompt",
  ...SKILL_TOOL_NAMES,
  ...MANAGE_TOOL_NAMES,
  ...REGISTRY_TOOL_NAMES,
] as const;

const SEARCH_LIMIT_DEFAULT = 8;
const SEARCH_LIMIT_MAX = 25;
const RESULT_TEXT_MAX = 60_000;
const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 100;
const SKILLS_NAMED_MAX = 20;

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function scopeOf(context: { threadId: string; projectId: string }): Scope {
  return { threadId: context.threadId, projectId: context.projectId };
}

function principalOf(context: {
  threadId: string;
  projectId: string;
}): Principal {
  return {
    tokenId: `thread:${context.threadId}`,
    threadId: context.threadId,
    projectId: context.projectId,
    hostId: null,
  };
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

export function rankTools(tools: ToolSummary[], query: string): ToolSummary[] {
  return rankByWords(tools, query, (tool) => ({
    name: tool.name,
    text: `${tool.title ?? ""} ${tool.description ?? ""}`,
  }));
}

function clip(text: string): string {
  return text.length <= RESULT_TEXT_MAX
    ? text
    : `${text.slice(0, RESULT_TEXT_MAX)}\n[cut: ${text.length - RESULT_TEXT_MAX} more characters]`;
}

function agentParts(blocks: ContentBlock[]): PluginAgentToolContentPart[] {
  const content: PluginAgentToolContentPart[] = [];
  for (const part of blocks) {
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
  return content;
}

export function toAgentResult(result: CallToolResult): PluginAgentToolResult {
  const content = agentParts(result.content);
  if (result.structuredContent !== undefined && content.length === 0) {
    content.push({ type: "text", text: clip(json(result.structuredContent)) });
  }
  if (content.length === 0)
    content.push({ type: "text", text: "(no content)" });
  return result.isError === true ? { content, isError: true } : { content };
}

export function readToAgentResult(
  result: ReadResourceResult,
): PluginAgentToolResult {
  const content: PluginAgentToolContentPart[] = result.contents.map((entry) => {
    if ("text" in entry) return { type: "text", text: clip(entry.text) };
    const mimeType = entry.mimeType ?? "application/octet-stream";
    if (mimeType.startsWith("image/")) {
      return { type: "image", data: entry.blob, mimeType };
    }
    return {
      type: "text",
      text: `[${mimeType} content of ${entry.uri}, about ${Math.floor((entry.blob.length * 3) / 4)} bytes, which bb cannot show to an agent]`,
    };
  });
  return {
    content:
      content.length === 0 ? [{ type: "text", text: "(no content)" }] : content,
  };
}

export function promptToAgentResult(
  result: GetPromptResult,
): PluginAgentToolResult {
  const content: PluginAgentToolContentPart[] = [];
  if (result.description !== undefined) {
    content.push({ type: "text", text: result.description });
  }
  for (const message of result.messages) {
    for (const part of agentParts([message.content])) {
      content.push(
        part.type === "text"
          ? { type: "text", text: `${message.role}: ${part.text}` }
          : part,
      );
    }
  }
  return {
    content:
      content.length === 0
        ? [{ type: "text", text: "(no messages)" }]
        : content,
  };
}

export async function callThroughGateway(
  gateway: Pick<Gateway, "callTool">,
  input: { name: string; arguments: Record<string, unknown> },
  context: {
    threadId: string;
    projectId: string;
    callId?: string;
    signal: AbortSignal;
  },
  apps: AppsService | null = null,
): Promise<PluginAgentToolResult> {
  try {
    const capture = apps?.begin({
      name: input.name,
      arguments: input.arguments,
      context: {
        threadId: context.threadId,
        projectId: context.projectId,
        callId: typeof context.callId === "string" ? context.callId : null,
        signal: context.signal,
      },
    });
    const result = await gateway.callTool({
      name: input.name,
      arguments: input.arguments,
      principal: principalOf(context),
      signal: context.signal,
    });
    await capture?.settle(result).catch(() => undefined);
    return toAgentResult(result);
  } catch (error) {
    return failure(error);
  }
}

export function connectionsLine(
  enabled: readonly {
    slug: string;
    name: string;
    needsSignIn?: boolean;
    machine?: { refusedAt: number | null } | null;
  }[],
  tools: readonly CatalogTool[] | null,
): string {
  const counts = new Map<string, number>();
  for (const entry of tools ?? []) {
    if (!entry.enabled) continue;
    counts.set(
      entry.connection.slug,
      (counts.get(entry.connection.slug) ?? 0) + 1,
    );
  }
  return enabled
    .map((connection) => {
      if ((connection.machine?.refusedAt ?? null) !== null)
        return `${connection.slug} (${connection.name}, credentials refused)`;
      if (connection.needsSignIn === true)
        return `${connection.slug} (${connection.name}, needs sign-in)`;
      const count = counts.get(connection.slug);
      return tools === null || count === undefined
        ? `${connection.slug} (${connection.name})`
        : `${connection.slug} (${connection.name}, ${count} ${count === 1 ? "tool" : "tools"})`;
    })
    .join(", ");
}

export function registerAgentTools(
  bb: Pick<BbPluginApi, "agents">,
  deps: {
    service: ConnectionService;
    gateway: Gateway;
    manage: Manage;
    snapshots?: ToolSnapshots;
    skills: SkillLoader;
    management?(threadId: string): Management;
    apps?: AppsService;
  },
): void {
  const { service, gateway } = deps;
  const apps = deps.apps ?? null;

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
          ...(entry.command === null
            ? { url: entry.url }
            : { command: entry.command }),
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
          ...(listing.waiting === undefined
            ? {}
            : { waitingForReview: listing.waiting.map(waitingLine) }),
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
    execute: ({ name, arguments: args }, context) =>
      callThroughGateway(
        gateway,
        { name, arguments: args ?? {} },
        context,
        apps,
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_test_connection",
    description:
      "Check that bb can reach one MCP connection, and report the server's name, protocol version and tool count, or the error. " +
      "For a connection that runs a command nobody has approved yet, this asks the person to approve it in a card first.",
    parameters: z.strictObject({
      connection: z.string().describe("The connection's short name."),
    }),
    presentation: {
      label: {
        pending: "Testing an MCP connection",
        completed: "Tested an MCP connection",
      },
    },
    async execute({ connection }, context) {
      try {
        const probe = await service.test(connection);
        if (!probe.ok && probe.reason === "needs_approval") {
          return toToolResult(
            await deps.manage.approveLaunch(
              {
                threadId: context.threadId,
                projectId: context.projectId,
                signal: context.signal,
                via: "tool",
              },
              { connection },
            ),
          );
        }
        return json(probe);
      } catch (error) {
        if (error instanceof ConnectionError) return failure(error);
        throw error;
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_list_resources",
    description:
      "List the resources, resource templates and prompts of bb's MCP connections. " +
      "Read a resource with bb_mcp_read_resource (fill a template's {placeholders} first) and get a prompt with bb_mcp_get_prompt.",
    parameters: z.strictObject({
      query: z
        .string()
        .optional()
        .describe("Words to look for in names and descriptions."),
      connection: z
        .string()
        .optional()
        .describe("Only this connection's (its short name)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(LIST_LIMIT_MAX)
        .optional()
        .describe(
          `How many of each kind to return. Default ${LIST_LIMIT_DEFAULT}.`,
        ),
    }),
    presentation: {
      label: {
        pending: "Listing MCP resources",
        completed: "Listed MCP resources",
      },
    },
    async execute({ query, connection, limit }, context) {
      try {
        const scope = scopeOf(context);
        const [listed, prompted] = await Promise.all([
          gateway.listResources(scope),
          gateway.listPrompts(scope),
        ]);
        const mine = <T extends { connection: { slug: string } }>(
          entries: T[],
        ): T[] =>
          connection === undefined
            ? entries
            : entries.filter((entry) => entry.connection.slug === connection);
        const shown = limit ?? LIST_LIMIT_DEFAULT;
        const words = query ?? "";
        const resources = rankByWords(
          mine(listed.resources),
          words,
          ({ item }) => ({
            name: `${item.name} ${item.uri}`,
            text: `${item.title ?? ""} ${item.description ?? ""}`,
          }),
        );
        const templates = rankByWords(
          mine(listed.templates),
          words,
          ({ item }) => ({
            name: `${item.name} ${item.uriTemplate}`,
            text: `${item.title ?? ""} ${item.description ?? ""}`,
          }),
        );
        const prompts = rankByWords(
          mine(prompted.prompts),
          words,
          ({ item }) => ({
            name: item.name,
            text: `${item.title ?? ""} ${item.description ?? ""}`,
          }),
        );
        const failed = [...listed.failed, ...prompted.failed].filter(
          (entry, index, all) =>
            (connection === undefined || entry.slug === connection) &&
            all.findIndex((other) => other.slug === entry.slug) === index,
        );
        return json({
          resources: resources
            .slice(0, shown)
            .map(({ item, connection: from }) => ({
              uri: item.uri,
              name: item.name,
              connection: from.slug,
              ...(item.description === undefined
                ? {}
                : { description: item.description }),
              ...(item.mimeType === undefined
                ? {}
                : { mimeType: item.mimeType }),
            })),
          templates: templates
            .slice(0, shown)
            .map(({ item, connection: from }) => ({
              uriTemplate: item.uriTemplate,
              name: item.name,
              connection: from.slug,
              ...(item.description === undefined
                ? {}
                : { description: item.description }),
            })),
          prompts: prompts
            .slice(0, shown)
            .map(({ item, connection: from }) => ({
              name: item.name,
              connection: from.slug,
              ...(item.description === undefined
                ? {}
                : { description: item.description }),
              ...(item.arguments === undefined || item.arguments.length === 0
                ? {}
                : {
                    arguments: item.arguments.map((argument) => ({
                      name: argument.name,
                      required: argument.required === true,
                      ...(argument.description === undefined
                        ? {}
                        : { description: argument.description }),
                    })),
                  }),
            })),
          matched: {
            resources: resources.length,
            templates: templates.length,
            prompts: prompts.length,
          },
          ...(failed.length === 0
            ? {}
            : {
                unreachable: failed.map((entry) => ({
                  connection: entry.slug,
                  error: entry.error,
                })),
              }),
        });
      } catch (error) {
        return failure(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_read_resource",
    description:
      "Read a resource of one of bb's MCP connections by the address bb_mcp_list_resources or a tool result gives (it starts with the connection's short name).",
    parameters: z.strictObject({
      uri: z
        .string()
        .describe(
          "The resource's address, for example docs+file:///README.md.",
        ),
    }),
    presentation: {
      label: {
        pending: "Reading an MCP resource",
        completed: "Read an MCP resource",
      },
    },
    async execute({ uri }, context) {
      try {
        return readToAgentResult(
          await gateway.readResource({
            uri,
            principal: principalOf(context),
            signal: context.signal,
          }),
        );
      } catch (error) {
        return failure(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_get_prompt",
    description:
      "Get a prompt of one of bb's MCP connections by its full name (<connection>__<prompt>, as bb_mcp_list_resources returns it), filled with its arguments.",
    parameters: z.strictObject({
      name: z
        .string()
        .describe("Full prompt name, for example sentry__triage."),
      arguments: z
        .record(z.string(), z.string())
        .optional()
        .describe("The prompt's arguments, each a string."),
    }),
    presentation: {
      label: {
        pending: "Getting an MCP prompt",
        completed: "Got an MCP prompt",
      },
    },
    async execute({ name, arguments: args }, context) {
      try {
        return promptToAgentResult(
          await gateway.getPrompt({
            name,
            arguments: args ?? {},
            principal: principalOf(context),
            signal: context.signal,
          }),
        );
      } catch (error) {
        return failure(error);
      }
    },
  });

  registerSkillTools(bb, deps.skills);
  registerManageTools(bb, deps.manage);

  bb.agents.configure((context) => ({
    tools:
      deps.management?.(context.thread.id) === "off"
        ? AGENT_TOOL_NAMES.filter((name) => !isManageToolName(name))
        : [...AGENT_TOOL_NAMES],
    skills: ["mcp-gateway"],
  }));

  bb.agents.contributeInstructions((context) => {
    const scope = scopeOf(context);
    const enabled = service.visible(scope);
    if (enabled.length === 0) return null;
    const names = connectionsLine(enabled, deps.snapshots?.get(scope) ?? null);
    const skills = deps.skills.known(scope, enabled);
    return (
      `bb is connected to these MCP servers: ${names}. ` +
      "Find their tools with bb_mcp_search_tools and call one with bb_mcp_call_tool; their resources and prompts with bb_mcp_list_resources." +
      (enabled.some((connection) => connection.needsSignIn)
        ? " One that needs sign-in shows no tools until the person signs in; bb_mcp_sign_in asks them."
        : "") +
      (enabled.some(
        (connection) => (connection.machine?.refusedAt ?? null) !== null,
      )
        ? " One whose credentials were refused signs bb in as a machine; the person enters new ones in Settings → MCP connections, or bb_mcp_update_connection with clientCredentials asks them."
        : "") +
      (skills.length === 0
        ? ""
        : ` Their skills (load one with bb_mcp_load_skill before its kind of task): ${skills.slice(0, SKILLS_NAMED_MAX).join(", ")}${skills.length > SKILLS_NAMED_MAX ? ", … (bb_mcp_list_skills)" : ""}.`)
    );
  });
}
