import type {
  BbPluginApi,
  PluginAgentToolResult,
  PluginMentionItem,
} from "@get-bb/plugin-sdk";
import type { SkillFile } from "@modelcontextprotocol/client/ext/skills";
import { rankByWords } from "@bb/text-utils";
import { Buffer } from "node:buffer";
import { z } from "zod";
import type { SkillLoader, SkillSummary } from "./skill-loader.js";

export const SKILL_TOOL_NAMES = [
  "bb_mcp_list_skills",
  "bb_mcp_load_skill",
  "bb_mcp_read_skill_file",
] as const;

const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 100;
const MENTION_LIMIT = 20;
const MENTION_LOAD_TIMEOUT_MS = 60_000;
const TEXT_MAX = 60_000;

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

export function rankSkills(
  skills: SkillSummary[],
  query: string,
): SkillSummary[] {
  return rankByWords(skills, query, (skill) => ({
    name: `${skill.name} ${skill.connection}`,
    text: skill.description,
  }));
}

export function skillFileResult(file: SkillFile): PluginAgentToolResult {
  if (file.text !== undefined) {
    return {
      content: [
        {
          type: "text",
          text:
            file.text.length <= TEXT_MAX
              ? file.text
              : `${file.text.slice(0, TEXT_MAX)}\n… (cut)`,
        },
      ],
    };
  }
  const mimeType = file.mimeType ?? "application/octet-stream";
  if (mimeType.startsWith("image/")) {
    return {
      content: [
        {
          type: "image",
          data: Buffer.from(file.bytes).toString("base64"),
          mimeType,
        },
      ],
    };
  }
  return {
    content: [
      {
        type: "text",
        text: `[${mimeType} content of ${file.uri}, ${file.bytes.length} bytes, which bb cannot show to an agent]`,
      },
    ],
  };
}

export function registerSkillTools(
  bb: Pick<BbPluginApi, "agents">,
  loader: SkillLoader,
): void {
  bb.agents.registerTool({
    name: "bb_mcp_list_skills",
    description:
      "List the skills bb's MCP connections serve: workflow instructions a server ships for its tools. Load one with bb_mcp_load_skill before doing its kind of task.",
    parameters: z.strictObject({
      query: z.string().optional().describe("Words to look for."),
      connection: z
        .string()
        .optional()
        .describe("Only this connection's (its short name)."),
      limit: z.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
    }),
    presentation: {
      label: { pending: "Listing MCP skills", completed: "Listed MCP skills" },
    },
    async execute({ query, connection, limit }, context) {
      try {
        const { skills, failed } = await loader.list(
          {
            tokenId: `thread:${context.threadId}`,
            threadId: context.threadId,
            projectId: context.projectId,
            hostId: null,
          },
          context.signal,
        );
        const ranked = rankSkills(
          skills.filter(
            (skill) =>
              connection === undefined || skill.connection === connection,
          ),
          query ?? "",
        );
        const unreachable = failed.filter(
          (entry) => connection === undefined || entry.slug === connection,
        );
        return JSON.stringify(
          {
            skills: ranked
              .slice(0, limit ?? LIST_LIMIT_DEFAULT)
              .map((skill) => ({
                skill: skill.skill,
                name: skill.name,
                description: skill.description,
                connection: skill.connection,
                approved: skill.approved,
              })),
            matched: ranked.length,
            ...(unreachable.length === 0
              ? {}
              : {
                  unreachable: unreachable.map((entry) => ({
                    connection: entry.slug,
                    error: entry.error,
                  })),
                }),
          },
          null,
          2,
        );
      } catch (error) {
        return failure(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_load_skill",
    description:
      "Load a skill of an MCP connection by its address from bb_mcp_list_skills. The person approves a skill before its first load and again when it changes; the call waits for them.",
    parameters: z.strictObject({
      skill: z
        .string()
        .describe(
          "The skill's address, for example skill://docs/refunds/SKILL.md.",
        ),
      reason: z
        .string()
        .optional()
        .describe("One sentence for the person on why, shown on the card."),
    }),
    presentation: {
      label: {
        pending: "Loading an MCP skill",
        completed: "Loaded an MCP skill",
      },
    },
    async execute({ skill, reason }, context) {
      try {
        const outcome = await loader.load(
          {
            threadId: context.threadId,
            projectId: context.projectId,
            via: "tool",
          },
          { skill, reason: reason ?? null },
          context.signal,
        );
        if (outcome.status === "refused") return failure(outcome.message);
        return {
          content: [
            {
              type: "text",
              text:
                outcome.status === "loaded" ? outcome.text : outcome.message,
            },
          ],
        };
      } catch (error) {
        return failure(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "bb_mcp_read_skill_file",
    description:
      "Read a file of a skill loaded with bb_mcp_load_skill, by its path relative to the skill (references/GUIDE.md).",
    parameters: z.strictObject({
      skill: z
        .string()
        .describe("The skill's address, as given to bb_mcp_load_skill."),
      file: z.string().describe("Path relative to the skill."),
    }),
    presentation: {
      label: {
        pending: "Reading an MCP skill's file",
        completed: "Read an MCP skill's file",
      },
    },
    async execute({ skill, file }, context) {
      try {
        return skillFileResult(
          await loader.readFile(
            {
              threadId: context.threadId,
              projectId: context.projectId,
              via: "tool",
            },
            { skill, file },
            context.signal,
          ),
        );
      } catch (error) {
        return failure(error);
      }
    },
  });
}

const mentionSchema = z.strictObject({
  t: z.string().nullable(),
  p: z.string().nullable(),
  s: z.string(),
});

export function mentionId(input: {
  threadId: string | null;
  projectId: string | null;
  skill: string;
}): string {
  return Buffer.from(
    JSON.stringify({ t: input.threadId, p: input.projectId, s: input.skill }),
  ).toString("base64url");
}

export function registerSkillMentions(
  bb: Pick<BbPluginApi, "ui">,
  loader: SkillLoader,
): void {
  bb.ui.registerMentionProvider({
    id: "mcp-skills",
    label: "MCP skills",
    triggers: ["$"],
    async search(context): Promise<PluginMentionItem[]> {
      const { skills } = await loader.list(
        {
          tokenId:
            context.threadId === null
              ? "bb-skills"
              : `thread:${context.threadId}`,
          threadId: context.threadId,
          projectId: context.projectId,
          hostId: null,
        },
        context.experimental_signal,
      );
      return rankSkills(skills, context.query)
        .slice(0, MENTION_LIMIT)
        .map((skill) => ({
          id: mentionId({
            threadId: context.threadId,
            projectId: context.projectId,
            skill: skill.skill,
          }),
          title: skill.name,
          subtitle: `${skill.connection} · ${skill.description}`,
        }));
    },
    async resolve(itemId) {
      const picked = mentionSchema.parse(
        JSON.parse(Buffer.from(itemId, "base64url").toString("utf8")),
      );
      const outcome = await loader.load(
        { threadId: picked.t, projectId: picked.p, via: "mention" },
        { skill: picked.s, consented: true },
        AbortSignal.timeout(MENTION_LOAD_TIMEOUT_MS),
      );
      if (outcome.status !== "loaded") throw new Error(outcome.message);
      return { context: outcome.text };
    },
  });
}
