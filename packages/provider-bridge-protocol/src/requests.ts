import {
  clientTurnRequestIdSchema,
  dynamicToolSchema,
  instructionModeSchema,
  promptInputSchema,
  threadProviderCommandsStateSchema,
} from "@bb/domain";
import { z } from "zod";
import { bridgeExecutionOptionsSchema } from "./execution-options.js";

export const BRIDGE_REQUEST_METHODS = {
  initialize: "initialize",
  modelList: "model/list",
  commandList: "commands/list",
  providerHealth: "provider/health",
  providerUsage: "provider/usage",
  providerInstallationStatus: "provider/installation/status",
  providerInstallationRun: "provider/installation/run",
  threadStart: "thread/start",
  threadResume: "thread/resume",
  threadFork: "thread/fork",
  threadStop: "thread/stop",
  threadDiscard: "thread/discard",
  threadNameSet: "thread/name/set",
  threadArchive: "thread/archive",
  threadUnarchive: "thread/unarchive",
  threadGoalClear: "thread/goal/clear",
  threadBackgroundTaskStop: "thread/backgroundTask/stop",
  threadMcpSignInStart: "thread/mcpSignIn/start",
  threadMcpSignInComplete: "thread/mcpSignIn/complete",
  turnStart: "turn/start",
  turnSteer: "turn/steer",
  skillsConfigure: "skills/configure",
} as const;

export const bridgeMcpServerSchema = z
  .object({
    type: z.literal("http"),
    name: z.string().min(1),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()),
  })
  .passthrough();
export type BridgeMcpServer = z.infer<typeof bridgeMcpServerSchema>;

const sessionConstructionFields = {
  threadId: z.string().min(1),
  cwd: z.string().min(1),
  options: bridgeExecutionOptionsSchema,
  dynamicTools: z.array(dynamicToolSchema).optional(),
  mcpServers: z.array(bridgeMcpServerSchema).optional(),
  disallowedTools: z.array(z.string().min(1)).optional(),
  instructionMode: instructionModeSchema,
};

export const modelListParamsSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    envVars: z.record(z.string(), z.string()).optional(),
    selectedModel: z.string().min(1).optional(),
  })
  .passthrough();

export const commandListParamsSchema = z
  .object({
    cwd: z.string().min(1),
    envVars: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export const commandListResultSchema = threadProviderCommandsStateSchema;
export type CommandListResult = z.infer<typeof commandListResultSchema>;

export const threadStartParamsSchema = z
  .object({
    ...sessionConstructionFields,
    input: z.array(promptInputSchema).optional(),
  })
  .passthrough();

export const threadResumeParamsSchema = z
  .object({
    ...sessionConstructionFields,
    providerThreadId: z.string().min(1),
    providerThreadPrompted: z.boolean().optional(),
  })
  .passthrough();

export const threadForkParamsSchema = z
  .object({
    ...sessionConstructionFields,
    sourceProviderThreadId: z.string().min(1),
    sourceProviderCheckpointId: z.string().min(1).optional(),
  })
  .passthrough();

export const threadStopParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    intent: z.enum(["interrupt", "release"]),
    activeTurnId: z.string().min(1).nullable(),
  })
  .passthrough();

const threadRefParams = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
  })
  .passthrough();

export const threadDiscardParamsSchema = threadRefParams;
export const threadArchiveParamsSchema = threadRefParams;
export const threadUnarchiveParamsSchema = threadRefParams;
export const threadGoalClearParamsSchema = threadRefParams;

export const threadBackgroundTaskStopParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    familyId: z.string().min(1),
  })
  .passthrough();

export const mcpServerNameSchema = z.string().trim().min(1).max(256);

export const mcpServerScopeSchema = mcpServerNameSchema.nullable();

export const MCP_SIGN_IN_CALLBACK_URL_MAX_LENGTH = 16_384;

export const threadMcpSignInStartParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    server: mcpServerNameSchema,
    scope: mcpServerScopeSchema.default(null),
  })
  .passthrough();

export const threadMcpSignInStartResultSchema = z
  .object({
    authorizationUrl: z.url({ protocol: /^https?$/ }).nullable(),
  })
  .passthrough();

export const threadMcpSignInCompleteParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    server: mcpServerNameSchema,
    scope: mcpServerScopeSchema.default(null),
    callbackUrl: z
      .string()
      .trim()
      .min(1)
      .max(MCP_SIGN_IN_CALLBACK_URL_MAX_LENGTH)
      .optional(),
  })
  .passthrough();

export const threadMcpSignInCompleteResultSchema = z
  .object({
    signedIn: z.boolean(),
  })
  .passthrough();

export const threadNameSetParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    title: z.string().min(1),
  })
  .passthrough();

const turnInputFields = {
  threadId: z.string().min(1),
  providerThreadId: z.string().min(1),
  input: z.array(promptInputSchema),
  clientRequestId: clientTurnRequestIdSchema,
  options: bridgeExecutionOptionsSchema,
};

export const turnStartParamsSchema = z.object(turnInputFields).passthrough();

export const turnSteerParamsSchema = z
  .object({
    ...turnInputFields,
    expectedTurnId: z.string().min(1),
    interrupt: z.boolean().optional(),
  })
  .passthrough();

export const skillsConfigureRootSchema = z
  .object({
    id: z.string().min(1),
    path: z.string().min(1),
    skills: z.array(
      z
        .object({
          name: z.string().min(1),
          description: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export type SkillsConfigureRoot = z.infer<typeof skillsConfigureRootSchema>;

export const skillsConfigureParamsSchema = z
  .object({
    roots: z.array(skillsConfigureRootSchema),
  })
  .passthrough();

export const threadIdentityResultSchema = z
  .object({
    providerThreadId: z.string().min(1),
    sessionRestorable: z.boolean().optional(),
  })
  .passthrough();
