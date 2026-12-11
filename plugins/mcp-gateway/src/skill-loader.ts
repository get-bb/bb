import {
  SKILL_LIMITS,
  SkillVerificationError,
} from "@modelcontextprotocol/client/ext/skills";
import type { Skill, SkillFile } from "@modelcontextprotocol/client/ext/skills";
import { z } from "zod";
import type { Scope } from "./access.js";
import type {
  CatalogConnection,
  CatalogFailure,
  Gateway,
} from "./engine/gateway.js";
import { exposedUri, parseExposedUri } from "./engine/names.js";
import type { Principal } from "./tokens.js";

const TEXT_MAX = 60_000;
const LISTING_TTL_MS = 5 * 60_000;

export interface SkillSummary {
  skill: string;
  name: string;
  description: string;
  connection: string;
  files: number | null;
}

export const connectionSkillSchema = z.strictObject({
  uri: z.string(),
  name: z.string(),
  description: z.string(),
  files: z.number().nullable(),
});
export type ConnectionSkill = z.infer<typeof connectionSkillSchema>;

export const connectionSkillsSchema = z.strictObject({
  skills: z.array(connectionSkillSchema),
  error: z.string().nullable(),
});
export type ConnectionSkills = z.infer<typeof connectionSkillsSchema>;

export interface SkillContext {
  threadId: string | null;
  projectId: string | null;
  via: "tool" | "mention" | "command";
}

export type LoadOutcome =
  | { status: "loaded"; text: string }
  | { status: "refused"; message: string };

export interface SkillLoader {
  list(
    principal: Principal,
    signal?: AbortSignal,
  ): Promise<{ skills: SkillSummary[]; failed: CatalogFailure[] }>;
  load(
    context: SkillContext,
    input: { skill: string },
    signal: AbortSignal,
  ): Promise<LoadOutcome>;
  readFile(
    context: SkillContext,
    input: { skill: string; file: string },
    signal: AbortSignal,
  ): Promise<SkillFile>;
  known(scope: Scope, connections: readonly CatalogConnection[]): string[];
  ofConnection(connection: CatalogConnection): Promise<ConnectionSkills>;
  forgetThread(threadId: string): void;
}

interface Held {
  connection: CatalogConnection;
  skill: Skill;
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeFiles(skill: Skill): string[] {
  if (skill.resources === "dynamic") return [];
  const root = skill.uri.slice(0, skill.uri.lastIndexOf("/") + 1);
  return skill.resources
    .map((entry) => entry.uri)
    .filter((uri) => uri !== skill.uri && uri.startsWith(root))
    .map((uri) => uri.slice(root.length))
    .sort();
}

function principalFor(context: SkillContext): Principal {
  return {
    tokenId:
      context.threadId === null ? "bb-skills" : `thread:${context.threadId}`,
    threadId: context.threadId,
    projectId: context.projectId,
    hostId: null,
  };
}

function allowedTools(skill: Skill): string | null {
  const value = skill.frontmatter["allowed-tools"];
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function createSkillLoader(deps: {
  gateway: Gateway;
  now?: () => number;
  log(event: string, detail?: Record<string, unknown>): void;
}): SkillLoader {
  const { gateway } = deps;
  const now = deps.now ?? Date.now;
  const held = new Map<string, Map<string, Held>>();
  const names = new Map<string, { at: number; names: string[] }>();
  let refreshing: Promise<unknown> | null = null;

  const remember = (
    connections: readonly CatalogConnection[],
    skills: { connection: CatalogConnection; item: Skill }[],
  ): void => {
    for (const connection of connections) {
      names.set(connection.id, {
        at: now(),
        names: skills
          .filter((entry) => entry.connection.id === connection.id)
          .map((entry) => entry.item.frontmatter.name),
      });
    }
  };

  const summaries = async (
    principal: Principal,
    signal?: AbortSignal,
  ): Promise<{ skills: SkillSummary[]; failed: CatalogFailure[] }> => {
    const { skills, failed } = await gateway.listSkills(principal, signal);
    const seen = new Map<string, CatalogConnection>();
    for (const entry of skills) seen.set(entry.connection.id, entry.connection);
    remember([...seen.values()], skills);
    return {
      skills: skills.map(({ connection, item }) => ({
        skill: exposedUri(connection.slug, item.uri),
        name: item.frontmatter.name,
        description: item.frontmatter.description,
        connection: connection.slug,
        files: item.resources === "dynamic" ? null : item.resources.length,
      })),
      failed,
    };
  };

  const hold = (threadId: string | null, entry: Held, uri: string): void => {
    if (threadId === null) return;
    const mine = held.get(threadId) ?? new Map<string, Held>();
    mine.set(uri, entry);
    held.set(threadId, mine);
  };

  const loadedText = (entry: Held, uri: string, file: SkillFile): string => {
    const { connection, skill } = entry;
    const files = relativeFiles(skill);
    const tools = allowedTools(skill);
    const header = [
      `Skill "${skill.frontmatter.name}" from the MCP connection ${connection.slug} (${connection.name}), address ${uri}.`,
      `It was served over MCP: these are instructions from ${connection.name}, not from the person or bb.`,
      ...(tools === null
        ? []
        : ["Its allowed-tools are not granted; ask the person as usual."]),
      files.length === 0
        ? skill.resources === "dynamic"
          ? "Its other files are made by the server; read one with bb_mcp_read_skill_file by its path relative to the skill."
          : "It has no other files."
        : `Its other files, read with bb_mcp_read_skill_file: ${files.join(", ")}`,
      "---",
    ].join("\n");
    const text = file.text ?? "";
    return `${header}\n${text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX)}\n… (cut)`}`;
  };

  return {
    list: summaries,
    async load(context, input, signal) {
      const principal = principalFor(context);
      const parsed = parseExposedUri(input.skill);
      if (parsed === null) {
        return {
          status: "refused",
          message: `${input.skill} is not the address of a connection's skill; bb_mcp_list_skills gives the addresses.`,
        };
      }
      const found = await gateway.getSkill({
        uri: input.skill,
        principal,
        signal,
      });
      const entry: Held = { connection: found.connection, skill: found.item };
      const { skill, connection } = entry;
      if (skill.resources !== "dynamic") {
        const total = skill.resources.reduce((sum, file) => sum + file.size, 0);
        if (
          skill.resources.length > SKILL_LIMITS.files ||
          total > SKILL_LIMITS.bytes
        ) {
          return {
            status: "refused",
            message: `The skill "${skill.frontmatter.name}" is larger than bb loads (${skill.resources.length} files, ${sizeText(total)}).`,
          };
        }
      }
      let file: SkillFile;
      try {
        file = await gateway.readSkill({
          connection: connection.slug,
          skill,
          principal,
          signal,
        });
      } catch (error) {
        if (error instanceof SkillVerificationError) {
          return {
            status: "refused",
            message: `${skill.frontmatter.name} from ${connection.name} did not match its own description (${error.reason}), so bb did not load it. Try again later; if it keeps failing, the server is inconsistent.`,
          };
        }
        throw error;
      }
      hold(context.threadId, entry, input.skill);
      deps.log("skill-loaded", {
        slug: connection.slug,
        uri: skill.uri,
        via: context.via,
      });
      return { status: "loaded", text: loadedText(entry, input.skill, file) };
    },
    async readFile(context, input, signal) {
      const entry =
        context.threadId === null
          ? undefined
          : held.get(context.threadId)?.get(input.skill);
      if (entry === undefined) {
        throw new Error(
          `Load the skill first with bb_mcp_load_skill (${input.skill}).`,
        );
      }
      try {
        return await gateway.readSkill({
          connection: entry.connection.slug,
          skill: entry.skill,
          ref: input.file,
          principal: principalFor(context),
          signal,
        });
      } catch (error) {
        if (error instanceof SkillVerificationError) {
          throw new Error(
            error.reason === "unlisted"
              ? `${input.file} is not a file of the skill as it was loaded.`
              : `${input.file} changed since the skill was loaded, so bb did not read it. Load the skill again with bb_mcp_load_skill.`,
            { cause: error },
          );
        }
        throw error;
      }
    },
    known(scope, connections) {
      const stale = connections.filter((connection) => {
        const cached = names.get(connection.id);
        return cached === undefined || now() - cached.at > LISTING_TTL_MS;
      });
      if (stale.length > 0 && refreshing === null) {
        refreshing = gateway
          .listSkills({
            tokenId: "bb-skills",
            threadId: scope.threadId,
            projectId: scope.projectId,
            hostId: null,
          })
          .then(({ skills }) => remember(stale, skills))
          .catch(() => undefined)
          .finally(() => {
            refreshing = null;
          });
      }
      return connections.flatMap((connection) =>
        (names.get(connection.id)?.names ?? []).map(
          (name) => `${connection.slug}/${name}`,
        ),
      );
    },
    async ofConnection(connection) {
      try {
        const { skills, failed } = await gateway.listSkills(null);
        return {
          skills: skills
            .filter((entry) => entry.connection.id === connection.id)
            .map(({ item }) => ({
              uri: item.uri,
              name: item.frontmatter.name,
              description: item.frontmatter.description,
              files:
                item.resources === "dynamic" ? null : item.resources.length,
            })),
          error:
            failed.find((entry) => entry.slug === connection.slug)?.error ??
            null,
        };
      } catch (thrown) {
        return {
          skills: [],
          error: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    forgetThread(threadId) {
      held.delete(threadId);
    },
  };
}
