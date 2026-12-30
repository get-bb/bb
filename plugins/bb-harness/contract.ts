import {
  defineService,
  local,
  type ServerBridgeHost,
  type ServerBridge,
} from "@get-bb/plugin";
import { z } from "zod";
import type { AgentDocuments } from "./agent-document-contract.js";
import type { AgentFlow } from "./agent-flow-contract.js";
export {
  defineAgentDocument,
  type AgentDocument,
  type AgentDocuments,
} from "./agent-document-contract.js";
export type { AgentFlow } from "./agent-flow-contract.js";

export const capabilitySchema = z
  .strictObject({
    webSearch: z.boolean(),
    bbSdk: z.boolean(),
    machines: z.boolean(),
    filesystem: z.boolean(),
    shell: z.boolean(),
    skills: z.boolean(),
    browser: z.boolean(),
    pluginTools: z.boolean(),
    subagents: z.boolean(),
  })
  .partial();
export type AgentCapabilities = z.infer<typeof capabilitySchema>;

const count = z.int().nonnegative();
const duration = z.int().positive();
const compaction = z.strictObject({
  enabled: z.boolean().optional(),
  reserveTokens: count.optional(),
  keepRecentTokens: count.optional(),
  backgroundTokens: count.optional(),
});
const queue = z.enum(["all", "one-at-a-time"]);
const execution = z.enum(["parallel", "sequential"]);

export const settingsSchema = z.strictObject({
  stream: z
    .strictObject({
      transport: z
        .enum(["auto", "sse", "websocket", "websocket-cached"])
        .optional(),
      timeoutMs: duration.optional(),
      websocketConnectTimeoutMs: duration.optional(),
      maxRetries: count.optional(),
      maxRetryDelayMs: count.optional(),
      cacheRetention: z.enum(["none", "short", "long"]).optional(),
      thinkingBudgets: z
        .strictObject({
          minimal: count.optional(),
          low: count.optional(),
          medium: count.optional(),
          high: count.optional(),
        })
        .optional(),
    })
    .optional(),
  retry: z
    .strictObject({
      enabled: z.boolean().optional(),
      maxRetries: count.optional(),
      baseDelayMs: count.optional(),
      maxAgentDelayMs: count.optional(),
    })
    .optional(),
  progress: z
    .strictObject({
      partialIntervalMs: count.optional(),
      outputIntervalMs: count.optional(),
      persistWithinMs: count.optional(),
    })
    .optional(),
  toolExecution: execution.optional(),
  steeringMode: queue.optional(),
  followUpMode: queue.optional(),
  afterFailedRun: z.enum(["keep", "continue", "withdraw"]).optional(),
  contextRetentionMs: count.optional(),
  documentRetentionMs: count.optional(),
  restartLimit: duration.optional(),
});

export const turnSchema = z.strictObject({
  sections: z
    .record(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), z.string())
    .optional(),
  context: z.string().optional(),
  maxTurns: duration.optional(),
  compaction: compaction
    .extend({
      modelOverrides: z.record(z.string(), compaction).optional(),
    })
    .optional(),
});

export type AgentTurn = z.infer<typeof turnSchema>;
export type AgentSettings = z.infer<typeof settingsSchema>;

export interface AgentToolContext {
  threadId: string;
  callId: string;
  program?: true;
  documents: AgentDocuments;
  model: { provider: string; modelId: string };
  signal: AbortSignal;
  output(text: string): void;
}

export type AgentToolResult =
  | string
  | {
      text: string;
      isError?: boolean;
      terminate?: boolean;
    };

export interface AgentTool {
  name: string;
  description: string;
  parameters: object;
  replay?: "unsafe" | "safe";
  executionMode?: "parallel" | "sequential";
  outputLimits?: {
    maxBytes?: number;
    maxLines?: number;
    retain?: "head" | "tail";
  };
  execute(input: unknown, ctx: AgentToolContext): Promise<AgentToolResult>;
}

export function agentTool<S extends z.ZodObject>(
  definition: Omit<AgentTool, "parameters" | "execute"> & {
    input: S;
    execute(
      input: z.output<S>,
      ctx: AgentToolContext,
    ): Promise<AgentToolResult>;
  },
): AgentTool {
  const { input, execute, ...options } = definition;
  const { $schema: _schema, ...parameters } = z.toJSONSchema(input, {
    target: "draft-7",
    io: "input",
  });
  return {
    ...options,
    parameters,
    execute: (args, ctx) => execute(input.parse(args), ctx),
  };
}

export interface AgentToolCall {
  name: string;
  callId: string;
  arguments: Readonly<Record<string, unknown>>;
}
type MaybeAsync<T> = T | Promise<T>;
export interface AgentHooks {
  beforeTool?(
    threadId: string,
    call: AgentToolCall,
  ): MaybeAsync<{ block: string } | undefined>;
  afterTool?(
    threadId: string,
    call: AgentToolCall,
    result: { text: string; isError: boolean },
  ): MaybeAsync<void>;
  afterResponse?(
    threadId: string,
    response: {
      text: string;
      stopReason: string;
      usage: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
      };
    },
  ): MaybeAsync<void>;
  onRunEnd?(
    threadId: string,
    end: { kind: "answered" | "unanswered"; reason: string },
  ): MaybeAsync<void>;
  beforeCompact?(
    threadId: string,
    request: {
      reason: "manual" | "threshold" | "overflow";
      instructions?: string;
      messages: readonly { role: string; text: string }[];
    },
  ): MaybeAsync<
    { kind: "decline" } | { kind: "summary"; summary: string } | undefined
  >;
}

export const runtimeSchema = z.union([
  z.literal("bb-harness"),
  z.strictObject({
    toolMode: z.enum(["direct", "both", "code-only"]).default("direct"),
    backgroundJobs: z.boolean().default(false),
  }),
]);

export interface AgentProgram {
  fixtures?: Record<string, unknown>;
  code: string;
  store: Record<string, unknown>;
  signal: AbortSignal;
}
export interface AgentProgramResult {
  value: unknown;
  store: Record<string, unknown>;
}

export interface AgentProfile {
  programPluginTools?: boolean;
  programTools?: readonly string[];
  delivery?: { mode: "final"; progress?: boolean; quietResponse?: string };
  runtime?: z.input<typeof runtimeSchema>;
  instructions: string;
  prepareTurn?(
    threadId: string,
    model: { provider: string; modelId: string },
    documents: AgentDocuments,
  ): MaybeAsync<AgentTurn>;
  capabilities?:
    | AgentCapabilities
    | ((threadId: string) => MaybeAsync<AgentCapabilities>);
  flow?: AgentFlow;
  tools?: readonly AgentTool[];
  settings?: AgentSettings;
  hooks?: AgentHooks;
}

export const HarnessAgents = defineService(
  "bb--harness/agents",
  {
    runProgram:
      local<
        (threadId: string, program: AgentProgram) => Promise<AgentProgramResult>
      >(),
    createBridge:
      local<(host: ServerBridgeHost, profile: AgentProfile) => ServerBridge>(),
  },
  { version: "1.1" },
);
