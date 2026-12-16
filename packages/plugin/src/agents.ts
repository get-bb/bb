import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as v from "valibot";
import { defineService, hook, local } from "./contract.js";

export interface AgentCall {
  threadId: string;
  projectId: string;
  callId: string;
  signal: AbortSignal;
}
export type AgentToolResult =
  | string
  | {
      content: (
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      )[];
      isError?: boolean;
    };
export interface AgentTool<Input> {
  name: string;
  description: string;
  instructions?: string;
  alwaysListed?: boolean;
  presentation?: {
    label?: { pending: string; completed: string };
    icon?: { glyph: string };
    suppress?: boolean;
    tint?: { light: string; dark: string };
  };
  input: StandardSchemaV1<unknown, Input>;
  execute(
    input: Input,
    call: AgentCall,
  ): AgentToolResult | Promise<AgentToolResult>;
}

const id = v.pipe(v.string(), v.nonEmpty());
export const Agents = defineService("agents", {
  tool: local<<Input>(tool: AgentTool<Input>) => void>(),
  configure: hook({
    input: v.object({
      thread: v.object({ id }),
      project: v.object({ id }),
      origin: v.object({ pluginId: v.nullable(id) }),
    }),
    output: v.strictObject({
      tools: v.array(
        v.union([
          id,
          v.strictObject({
            name: id,
            parameters: v.record(v.string(), v.unknown()),
          }),
        ]),
      ),
      skills: v.array(id),
      instructions: v.optional(v.string()),
    }),
  }),
});

const text = v.nullable(v.string());
const session = v.object({
  pluginMetadata: v.unknown(),
  thread: v.object({
    id,
    title: text,
    parentThreadId: text,
    sourceThreadId: text,
  }),
  project: v.object({
    id,
    kind: v.picklist(["standard", "personal"]),
    name: v.string(),
    gitRemoteUrl: text,
  }),
  environment: v.nullable(
    v.object({
      id,
      name: text,
      path: text,
      branchName: text,
      workspaceProvisionType: v.nullable(
        v.picklist(["unmanaged", "managed-worktree", "personal"]),
      ),
    }),
  ),
  host: v.nullable(v.object({ id, name: v.string() })),
  provider: v.object({
    id,
    model: v.string(),
    capabilities: v.object({ supportsNativeUserQuestion: v.boolean() }),
  }),
  origin: v.object({ kind: v.nullable(v.literal("fork")), pluginId: text }),
});
export type AgentSession = v.InferOutput<typeof session>;
export const AgentSessions = defineService("agents/sessions", {
  configure: hook({ input: session, output: Agents.members.configure.output }),
});
export const AgentInstructions = defineService("agents/instructions", {
  section: hook({
    input: v.object({ threadId: id, projectId: id }),
    output: text,
  }),
});
const address = {
  name: id,
  headers: v.optional(v.record(v.string(), v.string())),
};
export const AgentServers = defineService("agents/mcp", {
  servers: hook({
    input: session,
    output: v.nullable(
      v.pipe(
        v.array(
          v.union([
            v.strictObject({ ...address, route: id }),
            v.strictObject({ ...address, url: id }),
          ]),
        ),
        v.maxLength(16),
      ),
    ),
  }),
});
export interface AgentToolSource {
  list(context: AgentSession): {
    tools: readonly {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      namespace?: string;
    }[];
    namespaces?: readonly { name: string; description: string }[];
  } | null;
  execute(
    name: string,
    input: unknown,
    call: AgentCall,
  ): AgentToolResult | Promise<AgentToolResult>;
  presentation?: AgentTool<unknown>["presentation"];
}
export const AgentSources = defineService("agents/sources", {
  register: local<(source: AgentToolSource) => void>(),
});
