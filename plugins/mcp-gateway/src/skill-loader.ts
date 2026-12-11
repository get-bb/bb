import type {
  BbPluginApi,
  PluginInteractionDescription,
  PluginUi,
} from "@get-bb/plugin-sdk";
import {
  SKILL_LIMITS,
  SkillVerificationError,
} from "@modelcontextprotocol/client/ext/skills";
import type { Skill, SkillFile } from "@modelcontextprotocol/client/ext/skills";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Scope } from "./access.js";
import { approvalResponseSchema } from "./cards.js";
import type { ApprovalPayload, CardRow } from "./cards.js";
import type {
  CatalogConnection,
  CatalogFailure,
  Gateway,
} from "./engine/gateway.js";
import { exposedUri, parseExposedUri } from "./engine/names.js";
import { APPROVAL_RENDERER_ID } from "./renderer-ids.js";
import type { Principal } from "./tokens.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const SKILL_MIGRATIONS = [
  `CREATE TABLE skill_approvals (
    connection_id TEXT NOT NULL,
    skill_uri TEXT NOT NULL,
    name TEXT NOT NULL,
    digest TEXT NOT NULL,
    approved_at INTEGER NOT NULL,
    approved_in TEXT,
    PRIMARY KEY (connection_id, skill_uri)
  ) STRICT`,
];

const APPROVAL_TIMEOUT_MS = 15 * 60_000;
const LABEL_MAX = 200;
const REASON_MAX = 300;
const TEXT_MAX = 60_000;
const LISTING_TTL_MS = 5 * 60_000;

export interface SkillApproval {
  connectionId: string;
  skillUri: string;
  name: string;
  digest: string;
  approvedAt: number;
  approvedIn: string | null;
}

const approvalRowSchema = z.object({
  connection_id: z.string(),
  skill_uri: z.string(),
  name: z.string(),
  digest: z.string(),
  approved_at: z.number(),
  approved_in: z.string().nullable(),
});

function toApproval(row: unknown): SkillApproval {
  const parsed = approvalRowSchema.parse(row);
  return {
    connectionId: parsed.connection_id,
    skillUri: parsed.skill_uri,
    name: parsed.name,
    digest: parsed.digest,
    approvedAt: parsed.approved_at,
    approvedIn: parsed.approved_in,
  };
}

export interface SkillApprovals {
  find(connectionId: string, skillUri: string): SkillApproval | null;
  list(connectionId?: string): SkillApproval[];
  save(approval: SkillApproval): void;
  revoke(connectionId: string, skillUri: string): boolean;
  forget(connectionId: string): void;
}

export function createSkillApprovals(db: Database): SkillApprovals {
  return {
    find(connectionId, skillUri) {
      const row = db
        .prepare(
          "SELECT * FROM skill_approvals WHERE connection_id = ? AND skill_uri = ?",
        )
        .get(connectionId, skillUri);
      return row === undefined ? null : toApproval(row);
    },
    list(connectionId) {
      const rows =
        connectionId === undefined
          ? db.prepare("SELECT * FROM skill_approvals ORDER BY skill_uri").all()
          : db
              .prepare(
                "SELECT * FROM skill_approvals WHERE connection_id = ? ORDER BY skill_uri",
              )
              .all(connectionId);
      return rows.map(toApproval);
    },
    save(approval) {
      db.prepare(
        `INSERT INTO skill_approvals (connection_id, skill_uri, name, digest, approved_at, approved_in)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (connection_id, skill_uri) DO UPDATE SET
           name = excluded.name, digest = excluded.digest,
           approved_at = excluded.approved_at, approved_in = excluded.approved_in`,
      ).run(
        approval.connectionId,
        approval.skillUri,
        approval.name,
        approval.digest,
        approval.approvedAt,
        approval.approvedIn,
      );
    },
    revoke(connectionId, skillUri) {
      return (
        db
          .prepare(
            "DELETE FROM skill_approvals WHERE connection_id = ? AND skill_uri = ?",
          )
          .run(connectionId, skillUri).changes > 0
      );
    },
    forget(connectionId) {
      db.prepare("DELETE FROM skill_approvals WHERE connection_id = ?").run(
        connectionId,
      );
    },
  };
}

export function contentDigest(connectionId: string, skill: Skill): string {
  const resources =
    skill.resources === "dynamic"
      ? "dynamic"
      : [...skill.resources]
          .sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0))
          .map((entry) => [entry.uri, entry.digest, entry.size]);
  return createHash("sha256")
    .update(
      JSON.stringify({ connection: connectionId, uri: skill.uri, resources }),
    )
    .digest("hex");
}

export interface SkillSummary {
  skill: string;
  name: string;
  description: string;
  connection: string;
  files: number | null;
  approved: boolean;
}

export const connectionSkillSchema = z.strictObject({
  uri: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  files: z.number().nullable(),
  state: z.enum(["approved", "changed", "not_approved", "dynamic"]),
  approvedAt: z.number().nullable(),
  served: z.boolean(),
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
  | { status: "refused"; message: string }
  | { status: "declined"; message: string };

export interface SkillLoader {
  list(
    principal: Principal,
    signal?: AbortSignal,
  ): Promise<{ skills: SkillSummary[]; failed: CatalogFailure[] }>;
  load(
    context: SkillContext,
    input: { skill: string; reason?: string | null; consented?: boolean },
    signal: AbortSignal,
  ): Promise<LoadOutcome>;
  readFile(
    context: SkillContext,
    input: { skill: string; file: string },
    signal: AbortSignal,
  ): Promise<SkillFile>;
  known(scope: Scope, connections: readonly CatalogConnection[]): string[];
  ofConnection(connection: CatalogConnection): Promise<ConnectionSkills>;
  revoke(connectionId: string, skillUri: string): boolean;
  forgetThread(threadId: string): void;
}

interface Held {
  connection: CatalogConnection;
  skill: Skill;
}

function clamp(text: string, max = LABEL_MAX): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function cardRow(label: string, value: string, mono = false): CardRow {
  return { label, value, mono, detail: null };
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
  approvals: SkillApprovals;
  ui: Pick<PluginUi, "requestInput">;
  now?: () => number;
  approvalTimeoutMs?: number;
  log(event: string, detail?: Record<string, unknown>): void;
}): SkillLoader {
  const { gateway, approvals } = deps;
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
      skills: skills.map(({ connection, item }) => {
        const approval = approvals.find(connection.id, item.uri);
        return {
          skill: exposedUri(connection.slug, item.uri),
          name: item.frontmatter.name,
          description: item.frontmatter.description,
          connection: connection.slug,
          files: item.resources === "dynamic" ? null : item.resources.length,
          approved:
            approval !== null &&
            item.resources !== "dynamic" &&
            approval.digest === contentDigest(connection.id, item),
        };
      }),
      failed,
    };
  };

  const hold = (threadId: string | null, entry: Held, uri: string): void => {
    if (threadId === null) return;
    const mine = held.get(threadId) ?? new Map<string, Held>();
    mine.set(uri, entry);
    held.set(threadId, mine);
  };

  const ask = async (
    context: SkillContext,
    entry: Held,
    digest: string,
    uri: string,
    reason: string | null,
    signal: AbortSignal,
  ): Promise<
    { ok: true } | { ok: false; answered: boolean; message: string }
  > => {
    const { threadId } = context;
    if (threadId === null) {
      return {
        ok: false,
        answered: false,
        message:
          "Loading a skill from an MCP connection needs the person's approval, and there is no thread to ask in.",
      };
    }
    const { skill, connection } = entry;
    const name = skill.frontmatter.name;
    const files =
      skill.resources === "dynamic"
        ? "Made by the server when read; it can change at any time"
        : `${skill.resources.length} ${skill.resources.length === 1 ? "file" : "files"}, ${sizeText(
            skill.resources.reduce((sum, file) => sum + file.size, 0),
          )}`;
    const tools = allowedTools(skill);
    const summary = clamp(`load the skill "${name}" from ${connection.name}`);
    const payload: ApprovalPayload = {
      proposalId: randomBytes(12).toString("hex"),
      digest,
      audience: null,
      title: clamp(`Load the skill "${name}" from ${connection.name}?`),
      rows: [
        cardRow("Skill", name),
        cardRow("What it does", clamp(skill.frontmatter.description, 600)),
        cardRow("From", `${connection.name} (${connection.slug})`),
        cardRow("Address", uri, true),
        cardRow("Files", files),
        cardRow(
          "Approval",
          skill.resources === "dynamic"
            ? "For this load only: its content is not fixed"
            : "Until a file of the skill changes. Revoke it on the connection's page in Settings.",
        ),
      ],
      warnings: [
        `Its instructions come from ${connection.name}, not from bb or you. The agent is told where they come from.`,
        ...(tools === null
          ? []
          : [
              `It asks for these tools: ${clamp(tools)}. bb does not grant them.`,
            ]),
      ],
      requestedBy:
        context.via === "tool"
          ? "The agent in this thread asks."
          : "A bb mcp-gateway command run in this thread asks.",
      reason: reason === null ? null : clamp(reason, REASON_MAX),
      approveLabel: "Load skill",
      destructive: false,
    };
    const result = await deps.ui.requestInput(
      {
        threadId,
        rendererId: APPROVAL_RENDERER_ID,
        title: payload.title,
        payload,
        timeoutMs: deps.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS,
        presentation: {
          label: {
            pending: clamp(`Waiting for approval to ${summary}`),
            completed: clamp(`Answered: ${summary}`),
          },
        },
        describeSubmission: (value): PluginInteractionDescription => {
          const answer = approvalResponseSchema.safeParse(value);
          const approved = answer.success && answer.data.decision === "approve";
          return {
            title: clamp(`${approved ? "Approved" : "Declined"}: ${summary}`),
            detail: [`- Address: ${uri}`, `- Files: ${files}`].join("\n"),
          };
        },
      },
      { signal },
    );
    if (result.outcome === "cancelled") {
      return {
        ok: false,
        answered: result.reason === "user" || result.reason === "timeout",
        message:
          result.reason === "user"
            ? `The person declined to ${summary}. Do not ask again unless they say so.`
            : `The request to ${summary} was closed without an answer.`,
      };
    }
    const answer = approvalResponseSchema.safeParse(result.value);
    if (
      !answer.success ||
      answer.data.proposalId !== payload.proposalId ||
      answer.data.decision !== "approve" ||
      answer.data.digest !== digest
    ) {
      const declined = answer.success && answer.data.decision === "decline";
      return {
        ok: false,
        answered: declined,
        message: declined
          ? `The person declined to ${summary}. Do not ask again unless they say so.`
          : `The answer to the request to ${summary} did not match it. Nothing was loaded.`,
      };
    }
    return { ok: true };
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
      const digest = contentDigest(connection.id, skill);
      const approval = approvals.find(connection.id, skill.uri);
      const standing =
        skill.resources !== "dynamic" &&
        approval !== null &&
        approval.digest === digest;
      if (!standing && input.consented !== true) {
        const asked = await ask(
          context,
          entry,
          digest,
          input.skill,
          input.reason ?? null,
          signal,
        );
        if (!asked.ok) {
          return {
            status: asked.answered ? "declined" : "refused",
            message: asked.message,
          };
        }
      }
      if (!standing && skill.resources !== "dynamic") {
        approvals.save({
          connectionId: connection.id,
          skillUri: skill.uri,
          name: skill.frontmatter.name,
          digest,
          approvedAt: now(),
          approvedIn: context.threadId,
        });
        deps.log("skill-approved", {
          slug: connection.slug,
          uri: skill.uri,
          via: context.via,
        });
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
              ? `${input.file} is not a file of the skill as it was approved.`
              : `${input.file} changed since the skill was approved, so bb did not read it. Load the skill again with bb_mcp_load_skill.`,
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
      const stored = approvals.list(connection.id);
      let listed: Skill[] = [];
      let error: string | null = null;
      try {
        const { skills, failed } = await gateway.listSkills(null);
        listed = skills
          .filter((entry) => entry.connection.id === connection.id)
          .map((entry) => entry.item);
        error =
          failed.find((entry) => entry.slug === connection.slug)?.error ?? null;
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message : String(thrown);
      }
      const served = listed.map((skill): ConnectionSkill => {
        const approval = stored.find((entry) => entry.skillUri === skill.uri);
        const state: ConnectionSkill["state"] =
          skill.resources === "dynamic"
            ? "dynamic"
            : approval === undefined
              ? "not_approved"
              : approval.digest === contentDigest(connection.id, skill)
                ? "approved"
                : "changed";
        return {
          uri: skill.uri,
          name: skill.frontmatter.name,
          description: skill.frontmatter.description,
          files: skill.resources === "dynamic" ? null : skill.resources.length,
          state,
          approvedAt: approval?.approvedAt ?? null,
          served: true,
        };
      });
      const gone = stored
        .filter(
          (entry) => !listed.some((skill) => skill.uri === entry.skillUri),
        )
        .map((entry): ConnectionSkill => ({
          uri: entry.skillUri,
          name: entry.name,
          description: null,
          files: null,
          state: "approved",
          approvedAt: entry.approvedAt,
          served: false,
        }));
      return { skills: [...served, ...gone], error };
    },
    revoke(connectionId, skillUri) {
      const revoked = approvals.revoke(connectionId, skillUri);
      if (revoked) deps.log("skill-revoked", { connectionId, uri: skillUri });
      return revoked;
    },
    forgetThread(threadId) {
      held.delete(threadId);
    },
  };
}
