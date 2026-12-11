#!/usr/bin/env node

import { experimental_selectedSkillMentions as selectedSkillMentions } from "@get-bb/plugin-sdk/provider-bridge";
import { ClaudeContextUsageCollector } from "./context-usage.js";
import { readIsolatedClaudeContextUsage } from "./context-usage-probe.js";

import {
  type PendingInteractionGrantedPermissionProfile,
  type PendingInteractionPayload,
  type PermissionEscalation,
  type ReasoningLevel,
  type ServiceTier,
  type ThreadDelta,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  threadStartParamsSchema as canonicalThreadStartParamsSchema,
  turnStartParamsSchema as canonicalTurnStartParamsSchema,
  turnSteerParamsSchema as canonicalTurnSteerParamsSchema,
  type InitializeResult,
  createBridgeIo,
  createBridgeLineHandler,
  createPendingToolCallTracker,
  decodeBridgeJsonRpcResponse,
  runBridgeRequest,
  shouldAutoDenyInteractiveRequest,
  experimental_buildProviderCliEnv as buildProviderCliEnv,
  type BridgeJsonRpcResponse,
  type BridgeToolCallRequest,
  type McpElicitation,
  type UnansweredInteractionCause,
  experimental_buildMcpElicitationResult as buildMcpElicitationResult,
  experimental_defineProviderBridge,
  experimental_mcpElicitationResponseSchema as mcpElicitationResponseSchema,
  experimental_normalizeMcpElicitation as normalizeMcpElicitation,
  experimental_unansweredInteractionErrorMessage,
  experimental_unansweredInteractionWarning,
  PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
  experimental_OAuthCallbackUrlError as OAuthCallbackUrlError,
  experimental_readOAuthSignInTarget as readOAuthSignInTarget,
  experimental_validateLoopbackOAuthCallbackUrl as validateLoopbackOAuthCallbackUrl,
} from "@get-bb/plugin-sdk/provider-bridge";
import { randomUUID } from "node:crypto";
import { join as joinPath, resolve as resolvePath } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CanUseTool,
  type ElicitationResult,
  type HookCallback,
  type OnElicitation,
  type PermissionResult,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  createClaudeDeltaTranslator,
  type ClaudeDeltaTranslator,
} from "../delta-translation.js";
import {
  buildClaudeApprovalInteractionPayload,
  buildClaudeInteractiveResponse,
  claudeInteractionOutcomeSchema,
  buildClaudeUserQuestionPayload,
} from "../interactions.js";
import {
  buildClaudeSessionParams,
  buildClaudeTurnParams,
  type ClaudeCodeSkillRoot,
} from "../session-params.js";
import {
  CLAUDE_CODE_MCP_SIGN_IN_MIN_VERSION,
  isBypassPermissionsAvailable,
  SdkSession,
  type SdkSessionOptions,
} from "./sdk-session.js";
import { MissingClaudeCliError } from "./missing-cli-error.js";
import {
  claudeConfigDirectory,
  forkClaudeSession,
  readClaudeForkBoundary,
} from "./session-fork.js";
import {
  createClaudeCodeBridgeModelListMemo,
  listClaudeCodeBridgeModels,
} from "./model-list.js";
import {
  PROVIDER_COMMANDS_STATE_KIND,
  createClaudeCodeBridgeCommandListMemo,
  listClaudeCodeBridgeCommands,
  toProviderCommandsState,
} from "./provider-commands.js";
import {
  claudeThreadForkParamsSchema,
  claudeThreadResumeParamsSchema,
  claudeThreadStartParamsSchema,
  claudeTurnStartParamsSchema,
  claudeTurnSteerParamsSchema,
  decodeClaudeCodeJsonRpcRequest,
  type ClaudeCodeJsonRpcRequest,
  type ThreadBackgroundTaskStopParams,
  type ThreadMcpSignInCompleteParams,
  type ThreadMcpSignInStartParams,
  type ThreadForkParams,
  type ThreadResumeParams,
  type ThreadStartParams,
  type ThreadStopParams,
  type TurnStartParams,
  type TurnSteerParams,
} from "./commands.js";
import {
  getClaudeProviderHealth,
  getClaudeProviderInstallationRun,
  getClaudeProviderInstallationStatus,
  getClaudeProviderUsage,
} from "./provider-maintenance.js";
import {
  buildChromeExtraArgs,
  buildClaudeFeatureEnv,
  buildReadonlyDenialMessage,
  buildMutableFlagSettings,
  buildSessionOptions,
  buildWorkspaceWriteDenialMessage,
  toSdkEffort,
  type BuildSessionOptionsArgs,
  type PermissionEscalationWorkContext,
} from "./session-options.js";
import {
  createClaudeSkillPluginsRoot,
  ensureClaudeSkillPlugin,
  filterClaudeSkillRoots,
  claudeSkillsConfigDirectory,
} from "./skill-plugins.js";
import {
  buildBridgeMcpServer,
  getAllowedToolNames,
  type ToolCallForwarder,
} from "./tool-proxy-mcp.js";
import { buildContributedMcpServers } from "./contributed-mcp-servers.js";
import { BB_BRIDGE_MCP_SERVER_NAME } from "../tool-classification.js";
import {
  type ClaudeInteractiveResponse,
  type ClaudePermissionMode,
  type ClaudePermissionRequestApprovalParams,
  type ClaudePermissionRule,
  type ClaudeSuggestedPermissionUpdate,
  type ClaudeUserQuestionInput,
  type ClaudeUserQuestionRequestParams,
  CLAUDE_BASH_TOOL_NAME,
  CLAUDE_EXIT_PLAN_MODE_TOOL_NAME,
  CLAUDE_USER_QUESTION_TOOL_NAME,
  claudeExitPlanModeInputSchema,
  claudeSuggestedPermissionUpdateSchema,
  claudeUserQuestionInputSchema,
  getSuggestedRules,
  toPendingInteractionPermissionProfile,
} from "../interactive-contract.js";

const promptInputItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
    mentions: z
      .array(
        z.object({
          start: z.number().int().nonnegative(),
          end: z.number().int().nonnegative(),
          resource: z
            .object({
              kind: z.string(),
              trigger: z.string().optional(),
              name: z.string().optional(),
              source: z.string().optional(),
            })
            .passthrough(),
        }),
      )
      .default([]),
  }),
  z.object({
    type: z.literal("image"),
    url: z.string(),
  }),
  z.object({
    type: z.literal("localImage"),
    path: z.string(),
  }),
  z.object({
    type: z.literal("localFile"),
    path: z.string(),
    name: z.string().optional(),
    sizeBytes: z.number().optional(),
    mimeType: z.string().optional(),
  }),
]);

const CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES = new Set([
  "Agent",
  "Task",
  "ListAgents",
]);

function subagentDisallowedTools(
  providerSubagentsEnabled: boolean,
): string[] | undefined {
  return providerSubagentsEnabled
    ? undefined
    : [...CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES];
}
const CLAUDE_WORKFLOW_TOOL_NAME = "Workflow";

interface BridgeEventNotification {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

interface ThreadIdRef {
  current: string;
}

interface CurrentThreadSessionArgs {
  sessionSerial: number;
  threadId: string;
}

interface CreateSdkCallbackArgs {
  sessionSerial: number;
  threadIdRef: ThreadIdRef;
}

interface PendingInteractiveRequestBase {
  itemId: string;
  resolve: (value: PermissionResult) => void;
  payload: PendingInteractionPayload;
}

interface PendingPermissionRequest extends PendingInteractiveRequestBase {
  kind: "permission_request";
  originalInput: Record<string, unknown>;
  permissions: PendingInteractionGrantedPermissionProfile;
  suggestedRules: ClaudePermissionRule[];
  toolName: string;
}

interface PendingUserQuestionRequest extends PendingInteractiveRequestBase {
  kind: "user_question";
}

type PendingToolRequest = PendingPermissionRequest | PendingUserQuestionRequest;

interface PendingMcpElicitationRequest {
  kind: "mcp_elicitation";
  answer: (response: BridgeJsonRpcResponse) => void;
  cancel: () => void;
}

type PendingInteractiveRequest =
  | PendingToolRequest
  | PendingMcpElicitationRequest;

interface ClaudeSessionPermissionGrant {
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string | null;
}

interface ClaudeSessionPermissionCoverageArgs {
  grants: ClaudeSessionPermissionGrant[];
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string;
}

interface ClaudeSessionPermissionGrantCoverageArgs {
  grant: ClaudeSessionPermissionGrant;
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string;
}

interface ClaudeSessionRestart {
  reason: string;
  showRuntimeNote: boolean;
}

interface ThreadSession {
  commandListGeneration: number;
  contextUsageCollector: ClaudeContextUsageCollector;
  session: SdkSession;
  attachment: ThreadAttachment;
  sessionSerial: number;
  closing: boolean;
  restartBeforeNextTurn: ClaudeSessionRestart | null;
  launchedWithBypassPermissions: boolean;
  recoveryHintRaisedThisTurn: "authRequired" | "rateLimited" | null;
  streamEnded: boolean;
  translator: ClaudeDeltaTranslator;
  checkMcpServerStatusAfterTurn: boolean;
  pendingMcpSignIns: Map<string, ClaudePendingMcpSignIn>;
  pendingInteractiveRequests: Map<string | number, PendingInteractiveRequest>;
  permissionEscalationByAgentId: Map<string, PermissionEscalation | null>;
  permissionEscalationByPromptId: Map<string, PermissionEscalation | null>;
  permissionEscalationBySubagentParentToolUseId: Map<
    string,
    PermissionEscalation | null
  >;
  permissionEscalationByToolUseId: Map<string, PermissionEscalation | null>;
}

interface ThreadAttachment {
  canResumeProviderSession: boolean;
  envSignature: string;
  sessionConstructionConfig: SessionConstructionConfig;
  sessionOptions: SdkSessionOptions;
  closing: boolean;
  residentSession: ThreadSession | null;
  permissionEscalation: PermissionEscalation | null;
  permissionMode: ClaudePermissionMode;
  liveSettings: ClaudeLiveSessionSettings;
  approvedPlanPermissionMode: ClaudePermissionMode;
  forkBoundary: string | null;
  providerThreadId?: string;
  publishedProviderCommands: string | null;
  mcpServersNeedingSignIn: Set<string>;
  sessionPermissionGrants: ClaudeSessionPermissionGrant[];
  threadIdRef: ThreadIdRef;
}

interface CreateThreadAttachmentArgs {
  canResumeProviderSession: boolean;
  permissionEscalation: PermissionEscalation | null;
  permissionMode: ClaudePermissionMode;
  liveSettings: ClaudeLiveSessionSettings;
  approvedPlanPermissionMode: ClaudePermissionMode;
  forkBoundary: string | null;
  providerThreadId?: string;
  sessionConstructionConfig: SessionConstructionConfig;
  sessionOptions: SdkSessionOptions;
  threadIdRef: ThreadIdRef;
}

type CanonicalTurnStartParams = z.infer<typeof canonicalTurnStartParamsSchema>;
type CanonicalTurnSteerParams = z.infer<typeof canonicalTurnSteerParamsSchema>;

interface CanonicalTurnAcceptance {
  clientRequestId: CanonicalTurnStartParams["clientRequestId"];
  providerThreadId: string;
}

interface SessionConstructionConfig {
  config: ThreadResumeParams["config"];
  dynamicTools: ThreadResumeParams["dynamicTools"];
  mcpServers: ThreadResumeParams["mcpServers"];
  sessionOptions: Omit<
    BuildSessionOptionsArgs,
    | "memoryEnabled"
    | "model"
    | "reasoningLevel"
    | "serviceTier"
    | "workflowsEnabled"
  >;
}

interface ClaudeLiveSessionSettings {
  commandDescriptionsEnabled: boolean;
  fullAccessApprovalsEnabled: boolean;
  memoryEnabled: boolean;
  model?: string;
  providerSubagentsEnabled: boolean;
  reasoningLevel?: ReasoningLevel;
  serviceTier: ServiceTier;
  workflowsEnabled: boolean;
}

type SessionConstructionParams =
  | ThreadStartParams
  | ThreadResumeParams
  | ThreadForkParams;

interface ReplaceThreadSessionArgs {
  attachment: ThreadAttachment;
  providerThreadId: string;
  restart: ClaudeSessionRestart;
  threadId: string;
  threadSession: ThreadSession;
}

interface ReplaceThreadSessionBeforeNextTurnArgs {
  attachment: ThreadAttachment;
  restart: ClaudeSessionRestart;
  threadId: string;
  threadSession: ThreadSession;
}

interface ClaudeCodeThreadStopResult {
  ok: true;
}

interface BuildInteractiveRequestParamsArgs {
  providerThreadId: string;
  threadId: string;
  toolName: string;
  toolUseId: string;
  input: Record<string, unknown>;
  decisionReason: string | undefined;
  promptText: string | undefined;
  blockedPath: string | undefined;
  suggestions: ClaudeSuggestedPermissionUpdate[] | undefined;
}

interface ForwardInteractiveRequestArgs extends BuildInteractiveRequestParamsArgs {
  signal: AbortSignal;
}

interface BuildUserQuestionRequestParamsArgs {
  input: ClaudeUserQuestionInput;
  providerThreadId: string;
  threadId: string;
  toolUseId: string;
}

interface ForwardUserQuestionRequestArgs extends BuildUserQuestionRequestParamsArgs {
  signal: AbortSignal;
}

let sessionSerialCounter = 0;
let interactiveRequestIdCounter = 0;

function nextInteractiveRequestId(): string {
  interactiveRequestIdCounter += 1;
  return `interaction-${interactiveRequestIdCounter}`;
}
let configuredSkillRoots: { id: string; path: string }[] | null = null;
let skillPluginsRoot: string | null = null;
let bridgeTempDir: string | null = null;

function assembleSkillPlugins(
  roots: readonly { id: string; path: string }[],
): ClaudeCodeSkillRoot[] {
  const takenNames = new Map<string, string>();
  const assembled: ClaudeCodeSkillRoot[] = [];
  for (const root of roots) {
    try {
      assembled.push({
        id: root.id,
        localPluginPath: ensureClaudeSkillPlugin({
          pluginsRoot: requireSkillPluginsRoot(),
          root: { id: root.id, path: root.path },
          takenNames,
        }),
      });
    } catch (error) {
      process.stderr.write(
        `claude bridge: skipping injected skill root "${root.id}": could not assemble its plugin: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  return assembled;
}

function requireSkillPluginsRoot(): string {
  if (skillPluginsRoot === null) {
    skillPluginsRoot = createClaudeSkillPluginsRoot(
      bridgeTempDir === null ? undefined : joinPath(bridgeTempDir, "skills"),
    );
  }
  return skillPluginsRoot;
}

const THREAD_STOP_CLOSE_TIMEOUT_MS = 4_000;
const CLAUDE_CHROME_SETTING_RESTART_REASON = "Claude in Chrome setting changed";

const { send, sendResult, sendError } = createBridgeIo<
  BridgeEventNotification | BridgeToolCallRequest
>();

const threadAttachments = new Map<string, ThreadAttachment>();
const closingSessions = new Map<string, Promise<void>>();
const toolCallTracker = createPendingToolCallTracker({ sendToolCall: send });
const { forwardToolCall, handleToolCallResponse } = toolCallTracker;

function resolvePendingSessionWork(
  threadSession: ThreadSession,
  message: string,
): void {
  threadSession.contextUsageCollector.cancel();
  toolCallTracker.resolvePendingToolCalls(threadSession, message);
  resolvePendingInteractiveRequests(threadSession, message);
}

function applyChromeSetting(
  attachment: ThreadAttachment,
  enabled: boolean | undefined,
): void {
  const sessionOptions = attachment.sessionConstructionConfig.sessionOptions;
  if (enabled === undefined || sessionOptions.chromeEnabled === enabled) {
    return;
  }
  sessionOptions.chromeEnabled = enabled;
  const extraArgs = buildChromeExtraArgs(enabled);
  if (extraArgs) {
    attachment.sessionOptions.extraArgs = extraArgs;
  } else {
    delete attachment.sessionOptions.extraArgs;
  }
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason: CLAUDE_CHROME_SETTING_RESTART_REASON,
      showRuntimeNote: false,
    };
  }
}

function applySubagentSetting(
  attachment: ThreadAttachment,
  enabled: boolean | undefined,
): void {
  if (
    enabled === undefined ||
    attachment.liveSettings.providerSubagentsEnabled === enabled
  ) {
    return;
  }
  const disallowedTools = subagentDisallowedTools(enabled);
  if (disallowedTools === undefined) {
    delete attachment.sessionOptions.disallowedTools;
  } else {
    attachment.sessionOptions.disallowedTools = disallowedTools;
  }
  attachment.liveSettings = {
    ...attachment.liveSettings,
    providerSubagentsEnabled: enabled,
  };
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason: "Claude Code subagent setting changed",
      showRuntimeNote: false,
    };
  }
}

function applyContextWindowSetting(
  attachment: ThreadAttachment,
  disabled: boolean | undefined,
): void {
  const sessionOptions = attachment.sessionConstructionConfig.sessionOptions;
  if (disabled === undefined || sessionOptions.disable1MContext === disabled) {
    return;
  }
  sessionOptions.disable1MContext = disabled;
  refreshSessionEnv(attachment);
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason: "Claude Code 1M context setting changed",
      showRuntimeNote: false,
    };
  }
}

function applyArtifactSetting(
  attachment: ThreadAttachment,
  enabled: boolean | undefined,
): void {
  const sessionOptions = attachment.sessionConstructionConfig.sessionOptions;
  if (enabled === undefined || sessionOptions.artifactsEnabled === enabled) {
    return;
  }
  sessionOptions.artifactsEnabled = enabled;
  refreshSessionEnv(attachment);
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason: "Claude Artifacts setting changed",
      showRuntimeNote: false,
    };
  }
}

function refreshSessionEnv(attachment: ThreadAttachment): void {
  attachment.sessionOptions.env = {
    ...buildSessionEnv(
      readConfigEnvOverrides(attachment.sessionConstructionConfig.config),
    ),
    ...buildClaudeFeatureEnv(
      attachment.sessionConstructionConfig.sessionOptions,
    ),
    ...forkBoundaryEnv(attachment.forkBoundary),
  };
}

function forkBoundaryEnv(forkBoundary: string | null): NodeJS.ProcessEnv {
  return forkBoundary === null
    ? {}
    : { CLAUDE_CODE_RESUME_SOURCE_ALIVE: forkBoundary };
}

async function applyPermissionSettings(
  attachment: ThreadAttachment,
  params: TurnStartParams | TurnSteerParams,
): Promise<boolean> {
  const construction = attachment.sessionConstructionConfig.sessionOptions;
  const writeRoots =
    params.permissionScope === "workspace"
      ? params.additionalWorkspaceWriteRoots
      : [];
  const sandboxEnabled = params.sandboxEnabled ?? construction.sandboxEnabled;
  if (
    attachment.approvedPlanPermissionMode === params.permissionMode &&
    construction.permissionScope === params.permissionScope &&
    construction.sandboxEnabled === sandboxEnabled &&
    isDeepStrictEqual(
      construction.additionalWorkspaceWriteRoots ?? [],
      writeRoots,
    )
  ) {
    return false;
  }
  const writeRootRemoved =
    construction.permissionScope === "workspace" &&
    params.permissionScope === "workspace" &&
    (construction.additionalWorkspaceWriteRoots ?? []).some(
      (root) => !writeRoots.includes(root),
    );
  const permissionMode =
    attachment.permissionMode === "plan" ? "plan" : params.permissionMode;
  const nextConstruction = {
    ...construction,
    permissionMode,
    permissionScope: params.permissionScope,
    additionalWorkspaceWriteRoots: writeRoots,
    sandboxEnabled,
  };
  const rebuilt = buildSessionOptions(
    {
      ...nextConstruction,
      ...attachment.liveSettings,
      permissionMode: params.permissionMode,
    },
    attachment.sessionOptions.env ?? {},
  );
  const permissions = {
    additionalDirectories: [...(rebuilt.additionalDirectories ?? [])],
  };
  const permissionSettings = {
    ...(rebuilt.sandbox ? { sandbox: rebuilt.sandbox } : {}),
    permissions,
  };
  const sandboxTurnedOff =
    attachment.sessionOptions.sandbox !== undefined &&
    rebuilt.sandbox === undefined;
  attachment.sessionPermissionGrants = [];
  const resident = attachment.residentSession;
  const needsRestart =
    params.permissionMode === "bypassPermissions" &&
    resident !== null &&
    !resident.launchedWithBypassPermissions;
  if (resident && !needsRestart) {
    await resident.session.applyPermissionSettings(permissionSettings);
    if (attachment.permissionMode !== permissionMode) {
      await resident.session.setPermissionMode(permissionMode);
    }
  }
  resident?.translator.configureSandbox(rebuilt.sandbox?.enabled === true);
  attachment.sessionConstructionConfig.sessionOptions = nextConstruction;
  attachment.permissionMode = permissionMode;
  attachment.approvedPlanPermissionMode = params.permissionMode;
  const currentSettings =
    typeof attachment.sessionOptions.settings === "object"
      ? attachment.sessionOptions.settings
      : {};
  attachment.sessionOptions.settings = { ...currentSettings, permissions };
  attachment.sessionOptions.permissionMode = permissionMode;
  attachment.sessionOptions.allowBypassPermissions =
    rebuilt.allowBypassPermissions;
  if (rebuilt.sandbox) {
    attachment.sessionOptions.sandbox = rebuilt.sandbox;
  } else {
    delete attachment.sessionOptions.sandbox;
  }
  if (rebuilt.additionalDirectories) {
    attachment.sessionOptions.additionalDirectories =
      rebuilt.additionalDirectories;
  } else {
    delete attachment.sessionOptions.additionalDirectories;
  }
  if (resident && needsRestart) {
    resident.restartBeforeNextTurn = {
      reason: "Claude Code permissions changed",
      showRuntimeNote: false,
    };
  } else if (resident && sandboxTurnedOff) {
    resident.restartBeforeNextTurn = {
      reason: "Claude Code sandbox turned off",
      showRuntimeNote: false,
    };
  } else if (resident && writeRootRemoved) {
    resident.restartBeforeNextTurn = {
      reason: "Claude Code writable folders changed",
      showRuntimeNote: false,
    };
  }
  return needsRestart;
}

function createForwardToolCall(getThreadId: () => string): ToolCallForwarder {
  return (toolName, args) => {
    const threadId = getThreadId();
    const attachment = threadAttachments.get(threadId);
    const threadSession = attachment?.residentSession;
    if (
      !attachment ||
      attachment.closing ||
      !threadSession ||
      threadSession.closing
    ) {
      return Promise.resolve({
        content: "Thread session not found",
        isError: true,
      });
    }
    return forwardToolCall({
      arguments: args,
      providerThreadId: attachment.providerThreadId ?? threadId,
      scope: threadSession,
      threadId,
      toolName,
    });
  };
}

async function closeThreadSession(args: {
  graceful?: boolean;
  message: string;
  threadId: string;
}): Promise<void> {
  const existingClose = closingSessions.get(args.threadId);
  if (existingClose) {
    return existingClose;
  }

  const attachment = threadAttachments.get(args.threadId);
  if (!attachment) {
    return;
  }

  attachment.closing = true;
  const threadSession = attachment.residentSession;
  if (threadSession) {
    threadSession.closing = true;
    resolvePendingSessionWork(threadSession, args.message);
  }
  const closePromise = Promise.resolve()
    .then(async () => {
      if (threadSession) {
        await closeClaudeThreadSession(threadSession, args.graceful !== false);
      }
    })
    .finally(() => {
      if (threadAttachments.get(args.threadId) === attachment) {
        threadAttachments.delete(args.threadId);
      }
      closingSessions.delete(args.threadId);
    });
  closingSessions.set(args.threadId, closePromise);
  return closePromise;
}

async function closeThreadSessionsGracefully(message: string): Promise<void> {
  await Promise.all(
    Array.from(threadAttachments.keys()).map((threadId) =>
      closeThreadSession({ graceful: true, message, threadId }),
    ),
  );
}

function permissionPathCovers(
  grantPath: string,
  requestedPath: string,
): boolean {
  const normalizedGrantPath = resolvePath(grantPath);
  const normalizedRequestedPath = resolvePath(requestedPath);
  if (normalizedGrantPath === normalizedRequestedPath) {
    return true;
  }
  const grantPrefix = normalizedGrantPath.endsWith("/")
    ? normalizedGrantPath
    : `${normalizedGrantPath}/`;
  return normalizedRequestedPath.startsWith(grantPrefix);
}

function permissionPathListCovers(
  grantedPaths: string[],
  requestedPaths: string[],
): boolean {
  return requestedPaths.every((requestedPath) =>
    grantedPaths.some((grantedPath) =>
      permissionPathCovers(grantedPath, requestedPath),
    ),
  );
}

function fileSystemPermissionsCover(
  granted: PendingInteractionGrantedPermissionProfile["fileSystem"],
  requested: PendingInteractionGrantedPermissionProfile["fileSystem"],
): boolean {
  if (requested === null) {
    return true;
  }
  if (granted === null) {
    return false;
  }
  const grantedReadPaths = [...granted.read, ...granted.write];
  return (
    permissionPathListCovers(grantedReadPaths, requested.read) &&
    permissionPathListCovers(granted.write, requested.write)
  );
}

function networkPermissionsCover(
  granted: PendingInteractionGrantedPermissionProfile["network"],
  requested: PendingInteractionGrantedPermissionProfile["network"],
): boolean {
  return requested?.enabled === true ? granted?.enabled === true : true;
}

function sessionPermissionGrantCovers(
  args: ClaudeSessionPermissionGrantCoverageArgs,
): boolean {
  if (args.grant.toolName !== null && args.grant.toolName !== args.toolName) {
    return false;
  }
  return (
    networkPermissionsCover(
      args.grant.permissions.network,
      args.permissions.network,
    ) &&
    fileSystemPermissionsCover(
      args.grant.permissions.fileSystem,
      args.permissions.fileSystem,
    )
  );
}

function hasClaudeSessionPermissionGrant(
  args: ClaudeSessionPermissionCoverageArgs,
): boolean {
  if (
    args.permissions.network === null &&
    args.permissions.fileSystem === null
  ) {
    return false;
  }
  return args.grants.some((grant) =>
    sessionPermissionGrantCovers({
      grant,
      permissions: args.permissions,
      toolName: args.toolName,
    }),
  );
}

function shouldCacheClaudeSessionPermission(
  response: ClaudeInteractiveResponse,
): boolean {
  return (
    response.kind === "permission_request" &&
    response.behavior === "allow" &&
    (response.decisionClassification === "user_permanent" ||
      response.updatedPermissions !== undefined)
  );
}

function logBridgeError(message: string): void {
  process.stderr.write(`claude-code bridge: ${message}\n`);
}

async function pushPromptInput(
  threadSession: ThreadSession,
  input: string,
  permissionEscalation: PermissionEscalation | null,
): Promise<string> {
  const promptId = randomUUID();
  threadSession.permissionEscalationByPromptId.set(
    promptId,
    permissionEscalation,
  );
  try {
    await threadSession.session.pushInput(input, promptId);
  } catch (error) {
    threadSession.permissionEscalationByPromptId.delete(promptId);
    throw error;
  }
  return promptId;
}

async function applyLiveSessionSettings(
  threadSession: ThreadSession,
  threadId: string,
  next: ClaudeLiveSessionSettings,
): Promise<void> {
  const current = threadSession.attachment.liveSettings;
  if (current.model !== next.model) {
    threadSession.contextUsageCollector.invalidateCapacity();
    await threadSession.session.setModel(next.model);
    seedModelContextWindowHint(threadSession, threadId, next.model);
  }

  if (
    current.memoryEnabled !== next.memoryEnabled ||
    current.reasoningLevel !== next.reasoningLevel ||
    current.serviceTier !== next.serviceTier ||
    current.workflowsEnabled !== next.workflowsEnabled
  ) {
    await threadSession.session.applyMutableSettings({
      effort:
        next.reasoningLevel === undefined
          ? undefined
          : toSdkEffort(next.reasoningLevel),
      settings: buildMutableFlagSettings({
        memoryEnabled: next.memoryEnabled,
        reasoningLevel: next.reasoningLevel,
        workflowsEnabled: next.workflowsEnabled,
        serviceTier: next.serviceTier,
      }),
    });
  }

  threadSession.translator.configureCommandDescriptions(
    next.commandDescriptionsEnabled,
  );
  threadSession.attachment.liveSettings = next;
}

const PROVIDER_CATALOG_MEMO_TTL_MS = 2 * 60_000;
const listCommandsMemoized = createClaudeCodeBridgeCommandListMemo({
  list: (cwd, envVars) =>
    listClaudeCodeBridgeCommands(cwd, buildSessionEnv(envVars)),
  ttlMs: PROVIDER_CATALOG_MEMO_TTL_MS,
});
const listModelsMemoized = createClaudeCodeBridgeModelListMemo({
  list: (envVars) => listClaudeCodeBridgeModels(buildSessionEnv(envVars)),
  ttlMs: PROVIDER_CATALOG_MEMO_TTL_MS,
});

function sendThreadDeltas(
  threadId: string,
  deltas: readonly ThreadDelta[],
): void {
  if (deltas.length === 0) {
    return;
  }
  send({
    jsonrpc: "2.0",
    method: THREAD_DELTA_NOTIFICATION_METHOD,
    params: { threadId, deltas: [...deltas] },
  });
}

function sendSessionReset(
  threadId: string,
  context: "kept" | "replaced",
): void {
  sendThreadDeltas(threadId, [
    { kind: "session.reset" },
    ...(context === "replaced"
      ? [
          {
            kind: "contextWindow" as const,
            used: null,
            estimated: true,
            attach: "currentOrLast" as const,
          },
        ]
      : []),
  ]);
}

function emitForSession(
  threadSession: ThreadSession,
  threadId: string,
  method: string,
  params: Record<string, unknown>,
): void {
  const deltas = threadSession.translator.translate(
    { jsonrpc: "2.0", method, params },
    { threadId },
  );
  sendThreadDeltas(threadId, deltas);
  for (const delta of deltas) {
    if (delta.kind === "provider.error" && delta.willRetry !== true) {
      const category = delta.errorInfo?.category;
      const kind =
        category === "unauthorized"
          ? "authRequired"
          : category === "rate-limit"
            ? "rateLimited"
            : null;
      if (kind !== null) {
        emitTerminalAccountErrorHint(
          threadSession,
          threadId,
          kind,
          delta.detail ?? delta.message,
        );
      }
    }
    if (delta.kind === "turn.boundary" || delta.kind === "session.reset") {
      threadSession.recoveryHintRaisedThisTurn = null;
    }
  }
}

function emitTerminalAccountErrorHint(
  threadSession: ThreadSession,
  threadId: string,
  kind: "authRequired" | "rateLimited",
  message: string,
): void {
  if (threadSession.recoveryHintRaisedThisTurn === kind) {
    return;
  }
  threadSession.recoveryHintRaisedThisTurn = kind;
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.providerRecovery,
    params: {
      threadId,
      kind,
      message,
      retryable: false,
    },
  });
}

function getAssistantMessageErrorText(message: SDKMessage): string {
  if (message.type === "assistant") {
    const text = message.message.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    if (text.length > 0) {
      return text;
    }
    return `Claude reported ${message.error ?? "an account error"}`;
  }
  return "Claude reported an account error";
}

function getAssistantMessageRecoveryKind(
  message: SDKMessage,
): "authRequired" | "rateLimited" | null {
  if (message.type !== "assistant") {
    return null;
  }
  switch (message.error) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
      return "authRequired";
    case "rate_limit":
      return "rateLimited";
    default:
      return null;
  }
}

function emitSessionError(
  threadSession: ThreadSession,
  threadId: string,
  message: string,
): void {
  if (threadSession.translator.hasOpenTurn(threadId)) {
    emitForSession(threadSession, threadId, "error", { threadId, message });
  }
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.error,
    params: {
      threadId,
      providerThreadId: threadSession.attachment.providerThreadId ?? threadId,
      message,
    },
  });
}

function emitSessionReplacement(args: {
  providerThreadId: string | null;
  reason: string;
  showRuntimeNote?: boolean;
  threadId: string;
  threadSession: ThreadSession;
}): void {
  sendThreadDeltas(
    args.threadId,
    args.threadSession.translator.buildSessionSettlementDeltas(args.threadId),
  );
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.sessionReplaced,
    params: {
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      reason: args.reason,
      contextLost: false,
      showRuntimeNote: args.showRuntimeNote ?? false,
    },
  });
}

function emitCanonicalTurnInputAccepted(
  threadSession: ThreadSession,
  acceptance: CanonicalTurnAcceptance,
  threadId: string,
  promptId: string,
): void {
  threadSession.attachment.canResumeProviderSession = true;
  threadSession.contextUsageCollector.invalidate();
  threadSession.translator.trackPushedPrompt(threadId, promptId);
  sendThreadDeltas(
    threadId,
    threadSession.translator.acceptInput(threadId, acceptance.clientRequestId),
  );
}

function sendThreadIdentity(threadId: string, providerThreadId: string): void {
  send({
    jsonrpc: "2.0",
    method: "thread/identity",
    params: {
      threadId,
      providerThreadId,
      sessionRestorable: true,
    },
  });
}

function nextSessionSerial(): number {
  sessionSerialCounter += 1;
  return sessionSerialCounter;
}

function toSessionConstructionConfig(
  params: SessionConstructionParams,
): SessionConstructionConfig {
  return {
    config: params.config,
    dynamicTools: params.dynamicTools,
    mcpServers: params.mcpServers,
    sessionOptions: {
      additionalWorkspaceWriteRoots: params.additionalWorkspaceWriteRoots,
      baseInstructions: params.baseInstructions,
      chromeEnabled: params.chromeEnabled,
      disable1MContext: params.disable1MContext,
      artifactsEnabled: params.artifactsEnabled,
      cwd: params.cwd,
      instructionMode: params.instructionMode,
      permissionMode: params.permissionMode,
      permissionScope: params.permissionScope,
      plugins: params.plugins,
      sandboxEnabled: params.sandboxEnabled,
    },
  };
}

function toInitialLiveSessionSettings(
  params: SessionConstructionParams,
): ClaudeLiveSessionSettings {
  return {
    commandDescriptionsEnabled: params.commandDescriptionsEnabled ?? false,
    fullAccessApprovalsEnabled: params.fullAccessApprovalsEnabled,
    memoryEnabled: params.memoryEnabled ?? true,
    ...(params.model !== undefined ? { model: params.model } : {}),
    providerSubagentsEnabled: params.providerSubagentsEnabled ?? true,
    ...(params.reasoningLevel !== undefined
      ? { reasoningLevel: params.reasoningLevel }
      : {}),
    serviceTier: params.serviceTier,
    workflowsEnabled: params.workflowsEnabled,
  };
}

function withTurnLiveSessionSettings(
  current: ClaudeLiveSessionSettings,
  params: TurnStartParams | TurnSteerParams,
): ClaudeLiveSessionSettings {
  const model = params.model ?? current.model;
  const reasoningLevel = params.reasoningLevel ?? current.reasoningLevel;
  return {
    commandDescriptionsEnabled:
      params.commandDescriptionsEnabled ?? current.commandDescriptionsEnabled,
    fullAccessApprovalsEnabled:
      params.fullAccessApprovalsEnabled ?? current.fullAccessApprovalsEnabled,
    memoryEnabled: params.memoryEnabled ?? current.memoryEnabled,
    ...(model !== undefined ? { model } : {}),
    providerSubagentsEnabled:
      params.providerSubagentsEnabled ?? current.providerSubagentsEnabled,
    ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
    serviceTier: params.serviceTier ?? current.serviceTier,
    workflowsEnabled: params.workflowsEnabled ?? current.workflowsEnabled,
  };
}

function seedModelContextWindowHint(
  threadSession: ThreadSession,
  threadId: string,
  model: string | undefined,
): void {
  if (model === undefined) {
    return;
  }
  threadSession.translator.setClaudeModelContextWindowHint(threadId, model);
}

function createThreadAttachment(
  args: CreateThreadAttachmentArgs,
): ThreadAttachment {
  const attachment: ThreadAttachment = {
    canResumeProviderSession: args.canResumeProviderSession,
    envSignature: environmentSignature(
      readConfigEnvOverrides(args.sessionConstructionConfig.config),
    ),
    sessionConstructionConfig: args.sessionConstructionConfig,
    sessionOptions: args.sessionOptions,
    closing: false,
    residentSession: null,
    permissionEscalation: args.permissionEscalation,
    permissionMode: args.permissionMode,
    liveSettings: args.liveSettings,
    approvedPlanPermissionMode: args.approvedPlanPermissionMode,
    forkBoundary: args.forkBoundary,
    ...(args.providerThreadId
      ? { providerThreadId: args.providerThreadId }
      : {}),
    publishedProviderCommands: null,
    mcpServersNeedingSignIn: new Set(),
    sessionPermissionGrants: [],
    threadIdRef: args.threadIdRef,
  };
  attachment.residentSession = createThreadSession(attachment);
  return attachment;
}

function createThreadSession(attachment: ThreadAttachment): ThreadSession {
  const sessionSerial = nextSessionSerial();
  const session = new SdkSession(
    attachment.sessionOptions,
    createOnSdkMessage({
      sessionSerial,
      threadIdRef: attachment.threadIdRef,
    }),
    createOnSdkDone({
      sessionSerial,
      threadIdRef: attachment.threadIdRef,
    }),
  );

  const translator = createClaudeDeltaTranslator({
    cwd: attachment.sessionConstructionConfig.sessionOptions.cwd,
    sandboxEnabled: attachment.sessionOptions.sandbox?.enabled === true,
    commandDescriptionsEnabled:
      attachment.liveSettings.commandDescriptionsEnabled,
  });
  translator.configureInjectedTools(
    (attachment.sessionConstructionConfig.dynamicTools ?? []).map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );
  const threadSession: ThreadSession = {
    commandListGeneration: 0,
    contextUsageCollector: new ClaudeContextUsageCollector(),
    session,
    attachment,
    sessionSerial,
    closing: false,
    restartBeforeNextTurn: null,
    launchedWithBypassPermissions:
      attachment.sessionOptions.allowBypassPermissions &&
      isBypassPermissionsAvailable(),
    recoveryHintRaisedThisTurn: null,
    streamEnded: false,
    translator,
    checkMcpServerStatusAfterTurn: false,
    pendingMcpSignIns: new Map(),
    pendingInteractiveRequests: new Map(),
    permissionEscalationByAgentId: new Map(),
    permissionEscalationByPromptId: new Map(),
    permissionEscalationBySubagentParentToolUseId: new Map(),
    permissionEscalationByToolUseId: new Map(),
  };
  seedModelContextWindowHint(
    threadSession,
    attachment.threadIdRef.current,
    attachment.liveSettings.model,
  );
  return threadSession;
}

function startResidentThreadSession(
  attachment: ThreadAttachment,
  resumeProviderThreadId?: string,
): ThreadSession {
  const threadSession = attachment.residentSession;
  if (!threadSession) {
    throw new Error("Claude thread attachment has no resident session");
  }
  try {
    threadSession.session.start(resumeProviderThreadId);
  } catch (error) {
    threadSession.closing = true;
    attachment.residentSession = null;
    throw error;
  }
  return threadSession;
}

function getTrackedPermissionEscalation(
  values: Map<string, PermissionEscalation | null>,
  key: string | undefined,
): PermissionEscalation | null | undefined {
  if (key === undefined || !values.has(key)) {
    return undefined;
  }
  return values.get(key) ?? null;
}

function resolvePermissionEscalationForWork(
  threadSession: ThreadSession,
  context: PermissionEscalationWorkContext,
): PermissionEscalation | null {
  const toolPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByToolUseId,
    context.toolUseId,
  );
  if (toolPermissionEscalation !== undefined) {
    return toolPermissionEscalation;
  }

  const agentPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByAgentId,
    context.agentId,
  );
  if (agentPermissionEscalation !== undefined) {
    return agentPermissionEscalation;
  }

  const promptPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByPromptId,
    context.promptId,
  );
  return promptPermissionEscalation === undefined
    ? threadSession.attachment.permissionEscalation
    : promptPermissionEscalation;
}

function trackSdkAssistantPermissionEscalation(
  threadSession: ThreadSession,
  message: SDKMessage,
): void {
  if (message.type !== "assistant") {
    return;
  }

  const parentToolUseId = message.parent_tool_use_id ?? undefined;
  const parentPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationBySubagentParentToolUseId,
    parentToolUseId,
  );
  const permissionEscalation =
    parentPermissionEscalation === undefined
      ? threadSession.attachment.permissionEscalation
      : parentPermissionEscalation;

  for (const content of message.message.content) {
    if (content.type !== "tool_use") {
      continue;
    }
    threadSession.permissionEscalationByToolUseId.set(
      content.id,
      permissionEscalation,
    );
    if (CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(content.name)) {
      threadSession.permissionEscalationBySubagentParentToolUseId.set(
        content.id,
        permissionEscalation,
      );
    }
  }
}

function buildSessionTrackingHooks(
  threadIdRef: ThreadIdRef,
): NonNullable<SdkSessionOptions["hooks"]> {
  const trackPermissionRequest: HookCallback = async (input, toolUseId) => {
    if (
      input.hook_event_name !== "PermissionRequest" ||
      toolUseId === undefined
    ) {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      threadSession.permissionEscalationByToolUseId.set(
        toolUseId,
        resolvePermissionEscalationForWork(threadSession, {
          ...(input.agent_id !== undefined ? { agentId: input.agent_id } : {}),
          ...(input.prompt_id !== undefined
            ? { promptId: input.prompt_id }
            : {}),
        }),
      );
    }
    return { continue: true };
  };

  const trackPreToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      const permissionEscalation = resolvePermissionEscalationForWork(
        threadSession,
        {
          ...(input.agent_id !== undefined ? { agentId: input.agent_id } : {}),
          ...(input.prompt_id !== undefined
            ? { promptId: input.prompt_id }
            : {}),
        },
      );
      threadSession.permissionEscalationByToolUseId.set(
        input.tool_use_id,
        permissionEscalation,
      );
      if (CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(input.tool_name)) {
        threadSession.permissionEscalationBySubagentParentToolUseId.set(
          input.tool_use_id,
          permissionEscalation,
        );
      }
      if (
        !threadSession.attachment.liveSettings.providerSubagentsEnabled &&
        CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(input.tool_name)
      ) {
        return {
          continue: true,
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason:
              "bb has disabled Claude Code native subagents; use bb delegation instead.",
          },
        };
      }
      if (
        !threadSession.attachment.liveSettings.workflowsEnabled &&
        input.tool_name === CLAUDE_WORKFLOW_TOOL_NAME
      ) {
        return {
          continue: true,
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason:
              "bb has disabled the Claude Code Workflow tool.",
          },
        };
      }
    }
    return { continue: true };
  };

  const trackSubagentStart: HookCallback = async (input) => {
    if (input.hook_event_name !== "SubagentStart") {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      threadSession.permissionEscalationByAgentId.set(
        input.agent_id,
        resolvePermissionEscalationForWork(threadSession, {
          ...(input.prompt_id !== undefined
            ? { promptId: input.prompt_id }
            : {}),
        }),
      );
    }
    return { continue: true };
  };

  const clearSubagent: HookCallback = async (input) => {
    if (input.hook_event_name === "SubagentStop") {
      threadAttachments
        .get(threadIdRef.current)
        ?.residentSession?.permissionEscalationByAgentId.delete(input.agent_id);
    }
    return { continue: true };
  };

  const clearToolUse: HookCallback = async (input) => {
    if (
      input.hook_event_name === "PostToolUse" ||
      input.hook_event_name === "PostToolUseFailure" ||
      input.hook_event_name === "PermissionDenied"
    ) {
      threadAttachments
        .get(threadIdRef.current)
        ?.residentSession?.permissionEscalationByToolUseId.delete(
          input.tool_use_id,
        );
    }
    return { continue: true };
  };

  return {
    PermissionDenied: [{ hooks: [clearToolUse] }],
    PermissionRequest: [{ hooks: [trackPermissionRequest] }],
    PostToolUse: [{ hooks: [clearToolUse] }],
    PostToolUseFailure: [{ hooks: [clearToolUse] }],
    PreToolUse: [{ hooks: [trackPreToolUse] }],
    SubagentStart: [{ hooks: [trackSubagentStart] }],
    SubagentStop: [{ hooks: [clearSubagent] }],
  };
}

function buildTrackedSessionOptions(
  params: SessionConstructionParams,
  env: NodeJS.ProcessEnv,
  threadIdRef: ThreadIdRef,
): SdkSessionOptions {
  const sessionOptions = buildSessionOptions(
    {
      ...toSessionConstructionConfig(params).sessionOptions,
      ...toInitialLiveSessionSettings(params),
      permissionMode: params.approvedPlanPermissionMode,
    },
    env,
  );
  sessionOptions.permissionMode = params.permissionMode;
  const disallowedTools = subagentDisallowedTools(
    params.providerSubagentsEnabled ?? true,
  );
  if (disallowedTools !== undefined) {
    sessionOptions.disallowedTools = disallowedTools;
  }
  sessionOptions.hooks = buildSessionTrackingHooks(threadIdRef);
  sessionOptions.recordThreadId = () => threadIdRef.current;
  return sessionOptions;
}

function replaceThreadSession(args: ReplaceThreadSessionArgs): ThreadSession {
  args.threadSession.closing = true;
  resolvePendingSessionWork(args.threadSession, args.restart.reason);
  emitSessionReplacement({
    providerThreadId: args.providerThreadId,
    reason: args.restart.reason,
    showRuntimeNote: args.restart.showRuntimeNote,
    threadId: args.threadId,
    threadSession: args.threadSession,
  });
  args.threadSession.session.stop();

  const replacementSession = createThreadSession(args.attachment);
  args.attachment.residentSession = replacementSession;
  startResidentThreadSession(
    args.attachment,
    args.attachment.canResumeProviderSession
      ? args.providerThreadId
      : undefined,
  );
  sendThreadIdentity(args.threadId, args.providerThreadId);
  sendSessionReset(args.threadId, "kept");
  return replacementSession;
}

function replaceThreadSessionBeforeNextTurn(
  args: ReplaceThreadSessionBeforeNextTurnArgs,
): ThreadSession | undefined {
  const providerThreadId =
    args.attachment.providerThreadId ??
    args.threadSession.session.getSessionId();
  if (!providerThreadId) {
    return undefined;
  }

  args.attachment.providerThreadId = providerThreadId;
  return replaceThreadSession({
    attachment: args.attachment,
    providerThreadId,
    restart: args.restart,
    threadId: args.threadId,
    threadSession: args.threadSession,
  });
}

async function getWritableThreadSession(
  threadId: string,
  intent: "new-turn" | "steer",
): Promise<ThreadSession | undefined> {
  const attachment = threadAttachments.get(threadId);
  if (!attachment || attachment.closing) {
    return undefined;
  }
  const threadSession = attachment.residentSession;
  if (!threadSession) {
    return undefined;
  }
  const replacement: ClaudeSessionRestart | null = threadSession.streamEnded
    ? {
        reason: "Thread session replaced after Claude SDK stream ended",
        showRuntimeNote: false,
      }
    : intent === "new-turn"
      ? threadSession.restartBeforeNextTurn
      : null;
  if (replacement === null) {
    return threadSession;
  }
  return replaceThreadSessionBeforeNextTurn({
    attachment,
    restart: replacement,
    threadId,
    threadSession,
  });
}

function getAuthenticationFailureRestartReason(
  message: SDKMessage,
): string | null {
  if (message.type !== "assistant") {
    return null;
  }
  switch (message.error) {
    case "authentication_failed":
      return "Claude session restarted after authentication failed";
    case "oauth_org_not_allowed":
      return "Claude session restarted after OAuth organization authorization failed";
    default:
      return null;
  }
}

function getCurrentThreadSession(
  args: CurrentThreadSessionArgs,
): ThreadSession | undefined {
  const threadSession = threadAttachments.get(args.threadId)?.residentSession;
  if (
    !threadSession ||
    threadSession.closing ||
    threadSession.sessionSerial !== args.sessionSerial
  ) {
    return undefined;
  }
  return threadSession;
}

function publishProviderCommands(
  threadSession: ThreadSession,
  commands: unknown,
): void {
  if (threadSession.closing) {
    return;
  }
  const state = toProviderCommandsState(commands);
  const serialized = JSON.stringify(state);
  const { attachment } = threadSession;
  if (
    attachment.publishedProviderCommands === serialized ||
    (attachment.publishedProviderCommands === null &&
      state.commands.length === 0)
  ) {
    return;
  }
  attachment.publishedProviderCommands = serialized;
  sendThreadDeltas(attachment.threadIdRef.current, [
    {
      kind: "extension.state",
      extensionKind: PROVIDER_COMMANDS_STATE_KIND,
      payload: state,
    },
  ]);
}

function refreshProviderCommands(threadSession: ThreadSession): void {
  threadSession.commandListGeneration += 1;
  const generation = threadSession.commandListGeneration;
  void threadSession.session.supportedCommands().then(
    (commands) => {
      if (generation === threadSession.commandListGeneration) {
        publishProviderCommands(threadSession, commands);
      }
    },
    () => {},
  );
}

const CLAUDE_MCP_MANUAL_SIGN_IN_DETAILS =
  "If Sign in doesn't work, run /mcp in Claude Code on the machine running this thread and sign in, then send a message.";

const CLAUDE_MCP_MANUAL_ONLY_SIGN_IN_DETAILS =
  "Run /mcp in Claude Code on the machine running this thread and sign in, then send a message.";

const CLAUDE_MCP_SIGN_IN_VERSION_UNKNOWN =
  "bb can't tell this Claude Code version yet. Send a message, then sign in again.";

const CLAUDE_MCP_SIGN_IN_UNSUPPORTED = `This Claude Code version can't sign in from bb. Update Claude Code to ${CLAUDE_CODE_MCP_SIGN_IN_MIN_VERSION} or later, or run /mcp in Claude Code on the machine running this thread and sign in, then send a message.`;

type ClaudeMcpSignInTarget = NonNullable<
  ReturnType<typeof readOAuthSignInTarget>
>;

interface ClaudePendingMcpSignIn {
  target: ClaudeMcpSignInTarget;
  startedAt: number;
}

export const CLAUDE_MCP_SIGN_IN_WAIT_MS = 5 * 60_000;

function claudeMcpSignInScopeUnsupported(server: string): string {
  return `Claude Code registers each MCP server name once, so bb can't sign in to a scoped "${server}". Run /mcp in Claude Code on the machine running this thread and sign in, then send a message.`;
}

interface ClaudeMcpServerState {
  name: string;
  status: string;
  source?: string | undefined;
  scope?: string | undefined;
}

function announceClaudeMcpSignIns(
  threadSession: ThreadSession,
  threadId: string,
  servers: readonly ClaudeMcpServerState[],
): void {
  const needingSignIn = threadSession.attachment.mcpServersNeedingSignIn;
  const bbSignIn = threadSession.session.supportsMcpSignIn();
  const deltas: ThreadDelta[] = [];
  let pending = false;
  for (const server of servers) {
    if (server.source === "claudeai" || server.scope === "claudeai") {
      continue;
    }
    if (server.status === "pending") {
      pending = true;
    } else if (server.status === "connected") {
      needingSignIn.delete(server.name);
    } else if (
      server.status === "needs-auth" &&
      !needingSignIn.has(server.name)
    ) {
      needingSignIn.add(server.name);
      deltas.push({
        kind: "provider.warning",
        category: "general",
        summary: `MCP server "${server.name}" needs you to sign in again`,
        details: bbSignIn
          ? CLAUDE_MCP_MANUAL_SIGN_IN_DETAILS
          : CLAUDE_MCP_MANUAL_ONLY_SIGN_IN_DETAILS,
        mcpSignIn: bbSignIn
          ? { server: server.name, bbSignIn: true }
          : { server: server.name },
      });
    }
  }
  threadSession.checkMcpServerStatusAfterTurn = pending;
  if (deltas.length > 0) {
    sendThreadDeltas(threadId, deltas);
  }
}

function createOnSdkMessage(
  args: CreateSdkCallbackArgs,
): (message: SDKMessage) => void {
  let sessionAnnounced = false;
  return (message: SDKMessage) => {
    const threadSession = getCurrentThreadSession({
      sessionSerial: args.sessionSerial,
      threadId: args.threadIdRef.current,
    });
    if (!threadSession) return;
    if (
      message.type === "assistant" ||
      message.type === "user" ||
      message.type === "stream_event"
    ) {
      threadSession.contextUsageCollector.invalidate();
    }
    if (message.type === "system" && message.subtype === "init") {
      sessionAnnounced = true;
    }
    const providerThreadId = sessionAnnounced
      ? (message.session_id?.trim() ?? "")
      : "";
    if (
      providerThreadId.length > 0 &&
      threadSession.attachment.providerThreadId !== providerThreadId
    ) {
      threadSession.attachment.providerThreadId = providerThreadId;
      sendThreadIdentity(args.threadIdRef.current, providerThreadId);
    }
    const authenticationFailureRestartReason =
      getAuthenticationFailureRestartReason(message);
    if (authenticationFailureRestartReason !== null) {
      threadSession.restartBeforeNextTurn = {
        reason: authenticationFailureRestartReason,
        showRuntimeNote: false,
      };
    }
    trackSdkAssistantPermissionEscalation(threadSession, message);
    emitForSession(threadSession, args.threadIdRef.current, "sdk/message", {
      threadId: args.threadIdRef.current,
      message,
    });
    if (message.type === "system" && message.subtype === "init") {
      announceClaudeMcpSignIns(
        threadSession,
        args.threadIdRef.current,
        message.mcp_servers,
      );
      refreshProviderCommands(threadSession);
    } else if (
      message.type === "system" &&
      message.subtype === "commands_changed"
    ) {
      threadSession.commandListGeneration += 1;
      publishProviderCommands(threadSession, message.commands);
    }
    if (
      message.type === "result" &&
      threadSession.checkMcpServerStatusAfterTurn
    ) {
      threadSession.checkMcpServerStatusAfterTurn = false;
      void threadSession.session.mcpServerStatus().then(
        (servers) => {
          if (!threadSession.closing) {
            announceClaudeMcpSignIns(
              threadSession,
              args.threadIdRef.current,
              servers,
            );
          }
        },
        () => {},
      );
    }
    if (
      message.type === "result" ||
      (message.type === "system" &&
        (message.subtype === "init" || message.subtype === "compact_boundary"))
    ) {
      if (message.type === "system" && message.subtype === "compact_boundary") {
        sendThreadDeltas(args.threadIdRef.current, [
          {
            kind: "contextWindow",
            used: null,
            estimated: true,
            attach: "currentOrLast",
          },
        ]);
      }
      if (providerThreadId) {
        void threadSession.contextUsageCollector.capture({
          read: (signal) =>
            readIsolatedClaudeContextUsage({
              sessionOptions: threadSession.attachment.sessionOptions,
              providerSessionId: providerThreadId,
              dynamicTools:
                threadSession.attachment.sessionConstructionConfig
                  .dynamicTools ?? [],
              signal,
            }),
          providerSessionId: providerThreadId,
          isCurrent: () =>
            getCurrentThreadSession({
              sessionSerial: args.sessionSerial,
              threadId: args.threadIdRef.current,
            }) === threadSession && !threadSession.streamEnded,
          publish: (snapshot, snapshotCurrent) => {
            const capacity =
              threadSession.translator.setClaudeReportedContextWindow(
                args.threadIdRef.current,
                snapshot.contextWindowTokens,
              );
            sendThreadDeltas(
              args.threadIdRef.current,
              snapshotCurrent
                ? [
                    {
                      kind: "contextWindow",
                      used: snapshot.usedTokens,
                      size: snapshot.contextWindowTokens,
                      estimated: snapshot.estimated,
                      snapshot,
                      attach: "currentOrLast",
                    },
                  ]
                : capacity,
            );
          },
        });
      }
    }
    const recoveryKind = getAssistantMessageRecoveryKind(message);
    if (recoveryKind !== null) {
      emitTerminalAccountErrorHint(
        threadSession,
        args.threadIdRef.current,
        recoveryKind,
        getAssistantMessageErrorText(message),
      );
    }
  };
}

function createOnSdkDone(
  args: CreateSdkCallbackArgs,
): (error?: unknown) => void {
  return (error?: unknown) => {
    const threadSession = getCurrentThreadSession({
      sessionSerial: args.sessionSerial,
      threadId: args.threadIdRef.current,
    });
    if (!threadSession) return;

    threadSession.streamEnded = true;
    sendThreadDeltas(
      args.threadIdRef.current,
      threadSession.translator.buildBackgroundTaskSettlementDeltas(
        args.threadIdRef.current,
      ),
    );
    resolvePendingSessionWork(
      threadSession,
      "Claude SDK stream ended before pending work completed",
    );

    if (!error) return;

    const message = error instanceof Error ? error.message : String(error);

    emitSessionError(threadSession, args.threadIdRef.current, message);
  };
}

function findSessionByPendingInteractiveRequest(
  id: string | number,
): ThreadSession | undefined {
  for (const attachment of threadAttachments.values()) {
    const threadSession = attachment.residentSession;
    if (threadSession?.pendingInteractiveRequests.has(id)) {
      return threadSession;
    }
  }

  return undefined;
}

function withdrawInteractiveRequest(
  threadSession: ThreadSession,
  requestId: string | number,
): boolean {
  if (!threadSession.pendingInteractiveRequests.delete(requestId)) {
    return false;
  }
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.requestCancelled,
    params: { requestId },
  });
  return true;
}

function resolvePendingInteractiveRequests(
  threadSession: ThreadSession,
  message: string,
): void {
  for (const [requestId, pending] of threadSession.pendingInteractiveRequests) {
    withdrawInteractiveRequest(threadSession, requestId);
    if (pending.kind === "mcp_elicitation") {
      pending.cancel();
      continue;
    }
    pending.resolve({
      behavior: "deny",
      interrupt: true,
      message,
      toolUseID: pending.itemId,
    });
  }
}

async function closeClaudeThreadSession(
  threadSession: ThreadSession,
  graceful: boolean,
): Promise<void> {
  if (graceful) {
    await threadSession.session.closeGracefully(THREAD_STOP_CLOSE_TIMEOUT_MS);
  } else {
    threadSession.session.stop();
  }
}

function buildSessionEnv(
  envVars: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const sessionEnv: NodeJS.ProcessEnv = {
    ...buildProviderCliEnv(envVars),
    CLAUDE_CODE_ENTRYPOINT: "cli",
  };
  delete sessionEnv.CLAUDE_AGENT_SDK_CLIENT_APP;
  return sessionEnv;
}

const sessionConfigEnvVarsSchema = z.record(z.string(), z.string());

function readConfigEnvOverrides(
  config: Record<string, unknown> | undefined,
): Record<string, string> {
  const parsed = sessionConfigEnvVarsSchema.safeParse(config?.["envVars"]);
  return parsed.success ? parsed.data : {};
}

function environmentSignature(env: Readonly<Record<string, string>>): string {
  return JSON.stringify(
    Object.entries(env).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function applyTurnEnvironment(
  attachment: ThreadAttachment,
  config: TurnStartParams["config"],
): void {
  if (config === undefined) {
    return;
  }
  const envOverrides = readConfigEnvOverrides(config);
  const signature = environmentSignature(envOverrides);
  if (attachment.envSignature === signature) {
    return;
  }
  attachment.envSignature = signature;
  attachment.sessionConstructionConfig = {
    ...attachment.sessionConstructionConfig,
    config,
  };
  refreshSessionEnv(attachment);
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason:
        "Execution settings changed; the Claude session was rebuilt to apply them.",
      showRuntimeNote: true,
    };
  }
}

function parseClaudeSuggestedPermissionUpdates(
  value: unknown,
): ClaudeSuggestedPermissionUpdate[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const parsedUpdates = value.flatMap((entry) => {
    const parsed = claudeSuggestedPermissionUpdateSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });

  return parsedUpdates.length > 0 ? parsedUpdates : undefined;
}

function buildInteractiveRequestParams(
  args: BuildInteractiveRequestParamsArgs,
): ClaudePermissionRequestApprovalParams {
  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    turnId: null,
    itemId: args.toolUseId,
    toolName: args.toolName,
    input: args.input,
    reason: args.decisionReason ?? args.promptText ?? null,
    permissions: toPendingInteractionPermissionProfile({
      toolName: args.toolName,
      blockedPath: args.blockedPath,
      suggestions: args.suggestions,
    }),
    suggestedRules: getSuggestedRules(args.suggestions),
  };
}

function buildUserQuestionRequestParams(
  args: BuildUserQuestionRequestParamsArgs,
): ClaudeUserQuestionRequestParams {
  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    turnId: null,
    itemId: args.toolUseId,
    questions: args.input.questions,
  };
}

function decodePendingInteractiveResponse(
  pending: PendingToolRequest,
  result: unknown,
):
  | { response: ClaudeInteractiveResponse }
  | { unanswered: UnansweredInteractionCause } {
  const outcome = claudeInteractionOutcomeSchema.safeParse({
    payload: pending.payload,
    resolution: result,
  });
  if (!outcome.success) {
    return { unanswered: { kind: "unreadable-resolution" } };
  }
  try {
    return {
      response: buildClaudeInteractiveResponse(
        outcome.data,
        pending.kind === "permission_request" ? pending.suggestedRules : [],
      ),
    };
  } catch (error) {
    return {
      unanswered: {
        kind: "unmappable-answer",
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

function buildInteractivePermissionResult(
  pending: PendingToolRequest,
  response: ClaudeInteractiveResponse,
): PermissionResult {
  switch (pending.kind) {
    case "permission_request":
      if (response.kind !== "permission_request") {
        return {
          behavior: "deny",
          message: "Interactive response kind mismatch",
          toolUseID: pending.itemId,
        };
      }
      if (response.behavior === "deny") {
        return {
          behavior: "deny",
          message: response.message,
          ...(response.interrupt === undefined
            ? {}
            : { interrupt: response.interrupt }),
          ...(response.decisionClassification === undefined
            ? {}
            : { decisionClassification: response.decisionClassification }),
          toolUseID: pending.itemId,
        };
      }
      return {
        behavior: "allow",
        updatedInput: pending.originalInput,
        ...(response.updatedPermissions === undefined
          ? {}
          : { updatedPermissions: response.updatedPermissions }),
        ...(response.decisionClassification === undefined
          ? {}
          : { decisionClassification: response.decisionClassification }),
        toolUseID: pending.itemId,
      };
    case "user_question":
      if (response.kind !== "user_question") {
        return {
          behavior: "deny",
          message: "Interactive response kind mismatch",
          toolUseID: pending.itemId,
        };
      }
      return {
        behavior: "allow",
        updatedInput: response.updatedInput,
        toolUseID: pending.itemId,
      };
  }
}

function denyWithoutUser(
  threadId: string,
  toolUseId: string,
  cause: UnansweredInteractionCause,
): PermissionResult {
  sendThreadDeltas(threadId, [
    experimental_unansweredInteractionWarning({
      cause,
      answer: { kind: "error" },
    }),
  ]);
  return {
    behavior: "deny",
    message: experimental_unansweredInteractionErrorMessage(cause),
    toolUseID: toolUseId,
  };
}

function createForwardInteractiveRequest(
  threadIdRef: ThreadIdRef,
): (args: ForwardInteractiveRequestArgs) => Promise<PermissionResult> {
  return (args) =>
    new Promise<PermissionResult>((resolve) => {
      const threadSession = threadAttachments.get(
        threadIdRef.current,
      )?.residentSession;
      if (!threadSession) {
        resolve({
          behavior: "deny",
          message: "Thread session not found",
          toolUseID: args.toolUseId,
        });
        return;
      }

      let params: ClaudePermissionRequestApprovalParams;
      try {
        params = buildInteractiveRequestParams(args);
      } catch (error) {
        resolve(
          denyWithoutUser(args.threadId, args.toolUseId, {
            kind: "unshowable-request",
            detail: error instanceof Error ? error.message : String(error),
          }),
        );
        return;
      }

      const requestId = nextInteractiveRequestId();

      const finish = (result: PermissionResult): void => {
        args.signal.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const onAbort = (): void => {
        if (!withdrawInteractiveRequest(threadSession, requestId)) {
          return;
        }
        finish({
          behavior: "deny",
          message: "Interactive request cancelled",
          toolUseID: args.toolUseId,
        });
      };

      const payload = buildClaudeApprovalInteractionPayload(params);

      args.signal.addEventListener("abort", onAbort, { once: true });
      threadSession.pendingInteractiveRequests.set(requestId, {
        itemId: args.toolUseId,
        kind: "permission_request",
        payload,
        originalInput: args.input,
        permissions: params.permissions,
        suggestedRules: params.suggestedRules,
        resolve: finish,
        toolName: args.toolName,
      });

      send({
        jsonrpc: "2.0",
        id: requestId,
        method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
        params: {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          turnId: null,
          payload,
        },
      });
    });
}

function createForwardUserQuestionRequest(
  threadIdRef: ThreadIdRef,
): (args: ForwardUserQuestionRequestArgs) => Promise<PermissionResult> {
  return (args) =>
    new Promise<PermissionResult>((resolve) => {
      const threadSession = threadAttachments.get(
        threadIdRef.current,
      )?.residentSession;
      if (!threadSession) {
        resolve({
          behavior: "deny",
          message: "Thread session not found",
          toolUseID: args.toolUseId,
        });
        return;
      }

      const params = buildUserQuestionRequestParams(args);
      const requestId = nextInteractiveRequestId();

      const finish = (result: PermissionResult): void => {
        args.signal.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const onAbort = (): void => {
        if (!withdrawInteractiveRequest(threadSession, requestId)) {
          return;
        }
        finish({
          behavior: "deny",
          message: "User question request cancelled",
          toolUseID: args.toolUseId,
        });
      };

      const payload = buildClaudeUserQuestionPayload(params);

      args.signal.addEventListener("abort", onAbort, { once: true });
      threadSession.pendingInteractiveRequests.set(requestId, {
        itemId: args.toolUseId,
        kind: "user_question",
        payload,
        resolve: finish,
      });

      send({
        jsonrpc: "2.0",
        id: requestId,
        method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
        params: {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          turnId: null,
          payload,
        },
      });
    });
}

const CLAUDE_MCP_ELICITATION_KIND = "provider-claude-code/mcp-elicitation";

const requestAnswerResolutionSchema = z.object({
  kind: z.literal("request_answer"),
  value: z.unknown(),
});

type McpElicitationOutcome =
  | { kind: "answered"; result: ElicitationResult }
  | { kind: "unanswered"; cause: UnansweredInteractionCause; cancel: boolean };

function mcpElicitationTitle(message: string): string {
  const title = message.trim();
  if (title.length <= PLUGIN_INTERACTION_MAX_TITLE_LENGTH) return title;
  let truncated = "";
  for (const codePoint of title) {
    if (
      truncated.length + codePoint.length >=
      PLUGIN_INTERACTION_MAX_TITLE_LENGTH
    )
      break;
    truncated += codePoint;
  }
  return `${truncated.trimEnd()}…`;
}

function mcpElicitationOutcome(
  elicitation: McpElicitation,
  response: BridgeJsonRpcResponse,
): McpElicitationOutcome {
  if ("error" in response) {
    return {
      kind: "unanswered",
      cause: {
        kind: "runtime-error",
        message: response.error.message ?? "the interaction failed",
      },
      cancel: true,
    };
  }
  const resolution = requestAnswerResolutionSchema.safeParse(response.result);
  if (!resolution.success) {
    return {
      kind: "unanswered",
      cause: { kind: "unreadable-resolution" },
      cancel: true,
    };
  }
  try {
    const result = buildMcpElicitationResult(
      elicitation,
      mcpElicitationResponseSchema.parse(resolution.data.value),
    );
    return {
      kind: "answered",
      result:
        result.action === "accept" && result.content !== null
          ? { action: "accept", content: result.content }
          : { action: result.action },
    };
  } catch (error) {
    return {
      kind: "unanswered",
      cause: {
        kind: "unmappable-answer",
        detail: error instanceof Error ? error.message : String(error),
      },
      cancel: false,
    };
  }
}

function createOnElicitation(threadIdRef: ThreadIdRef): OnElicitation {
  return (request, { signal }) =>
    new Promise<ElicitationResult>((resolve, reject) => {
      const threadId = threadIdRef.current;
      const attachment = threadAttachments.get(threadId);
      const threadSession = attachment?.residentSession;
      if (!threadSession) {
        reject(new Error("Thread session not found"));
        return;
      }
      if (attachment.closing || threadSession.closing || signal.aborted) {
        resolve({ action: "cancel" });
        return;
      }
      const elicitation = normalizeMcpElicitation({
        serverName: request.serverName,
        message: request.message,
        mode: request.mode ?? "form",
        requestedSchema: request.requestedSchema,
        url: request.url,
        elicitationId: request.elicitationId,
      });
      const requestId = nextInteractiveRequestId();
      const onAbort = (): void => {
        if (withdrawInteractiveRequest(threadSession, requestId)) {
          resolve({ action: "cancel" });
        }
      };
      const settle = (result: ElicitationResult | Error): void => {
        signal.removeEventListener("abort", onAbort);
        if (result instanceof Error) {
          reject(result);
        } else {
          resolve(result);
        }
      };
      threadSession.pendingInteractiveRequests.set(requestId, {
        kind: "mcp_elicitation",
        cancel: () => settle({ action: "cancel" }),
        answer: (response) => {
          const outcome = mcpElicitationOutcome(elicitation, response);
          if (outcome.kind === "answered") {
            settle(outcome.result);
            return;
          }
          sendThreadDeltas(threadId, [
            experimental_unansweredInteractionWarning({
              cause: outcome.cause,
              answer: outcome.cancel
                ? { kind: "value", value: "cancel" }
                : { kind: "error" },
            }),
          ]);
          settle(
            outcome.cancel
              ? { action: "cancel" }
              : new Error(
                  experimental_unansweredInteractionErrorMessage(outcome.cause),
                ),
          );
        },
      });
      signal.addEventListener("abort", onAbort, { once: true });
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
        params: {
          threadId,
          providerThreadId:
            threadSession.attachment.providerThreadId ?? threadId,
          turnId: null,
          payload: {
            kind: CLAUDE_MCP_ELICITATION_KIND,
            title: mcpElicitationTitle(elicitation.message),
            data: elicitation,
          },
        },
      });
    });
}

async function enterPlanModeIfRequested(
  threadSession: ThreadSession,
  params: TurnStartParams | TurnSteerParams,
): Promise<void> {
  if (
    params.claudeCodePermissionMode !== "plan" ||
    threadSession.attachment.permissionMode === "plan"
  ) {
    return;
  }
  await threadSession.session.setPermissionMode("plan");
  threadSession.attachment.permissionMode = "plan";
}

async function restoreApprovedPlanPermissionMode(
  threadSession: ThreadSession,
): Promise<void> {
  const attachment = threadSession.attachment;
  if (attachment.permissionMode === attachment.approvedPlanPermissionMode) {
    return;
  }
  await threadSession.session.setPermissionMode(
    attachment.approvedPlanPermissionMode,
  );
  attachment.permissionMode = attachment.approvedPlanPermissionMode;
  attachment.sessionConstructionConfig.sessionOptions.permissionMode =
    attachment.permissionMode;
}

function createCanUseTool(threadIdRef: ThreadIdRef): CanUseTool {
  const forwardInteractiveRequest =
    createForwardInteractiveRequest(threadIdRef);
  const forwardUserQuestionRequest =
    createForwardUserQuestionRequest(threadIdRef);

  return async (toolName, input, options) => {
    await new Promise<void>((resolve) => setImmediate(resolve));

    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (!threadSession) {
      return {
        behavior: "deny",
        message: "Thread session not found",
        toolUseID: options.toolUseID,
      };
    }

    if (toolName === CLAUDE_USER_QUESTION_TOOL_NAME) {
      const parsedInput = claudeUserQuestionInputSchema.safeParse(input);
      if (!parsedInput.success) {
        return denyWithoutUser(threadIdRef.current, options.toolUseID, {
          kind: "unshowable-request",
          detail: "the AskUserQuestion input is invalid",
        });
      }
      return forwardUserQuestionRequest({
        threadId: threadIdRef.current,
        providerThreadId:
          threadSession.attachment.providerThreadId ?? threadIdRef.current,
        toolUseId: options.toolUseID,
        input: parsedInput.data,
        signal: options.signal,
      });
    }

    if (toolName === CLAUDE_EXIT_PLAN_MODE_TOOL_NAME) {
      if (!claudeExitPlanModeInputSchema.safeParse(input).success) {
        return denyWithoutUser(threadIdRef.current, options.toolUseID, {
          kind: "unshowable-request",
          detail: "the ExitPlanMode input is invalid",
        });
      }
      return forwardInteractiveRequest({
        threadId: threadIdRef.current,
        providerThreadId:
          threadSession.attachment.providerThreadId ?? threadIdRef.current,
        toolName,
        toolUseId: options.toolUseID,
        input,
        decisionReason: undefined,
        promptText: undefined,
        blockedPath: undefined,
        suggestions: undefined,
        signal: options.signal,
      });
    }

    const interactiveRequestPolicy = {
      permissionEscalation: resolvePermissionEscalationForWork(threadSession, {
        ...(options.agentID !== undefined ? { agentId: options.agentID } : {}),
        toolUseId: options.toolUseID,
      }),
    };
    const suggestions = parseClaudeSuggestedPermissionUpdates(
      options.suggestions,
    );

    const requestedPermissions = toPendingInteractionPermissionProfile({
      toolName,
      blockedPath: options.blockedPath,
      suggestions,
    });
    if (
      toolName === CLAUDE_BASH_TOOL_NAME &&
      shouldAutoDenyInteractiveRequest(interactiveRequestPolicy) &&
      typeof input === "object" &&
      input !== null &&
      (input as { dangerouslyDisableSandbox?: unknown })
        .dangerouslyDisableSandbox === true
    ) {
      return {
        behavior: "deny",
        message: buildWorkspaceWriteDenialMessage(),
        toolUseID: options.toolUseID,
      };
    }
    if (
      hasClaudeSessionPermissionGrant({
        grants: threadSession.attachment.sessionPermissionGrants,
        permissions: requestedPermissions,
        toolName,
      })
    ) {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID,
        decisionClassification: "user_permanent",
      };
    }

    if (
      threadSession.attachment.permissionMode === "bypassPermissions" &&
      (!isBypassPermissionsAvailable() ||
        !threadSession.attachment.liveSettings.fullAccessApprovalsEnabled)
    ) {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID,
      };
    }

    if (shouldAutoDenyInteractiveRequest(interactiveRequestPolicy)) {
      const policyMessage =
        threadSession.attachment.permissionMode === "acceptEdits" ||
        threadSession.attachment.permissionMode === "auto"
          ? buildWorkspaceWriteDenialMessage()
          : buildReadonlyDenialMessage();
      return {
        behavior: "deny",
        message: options.decisionReason?.trim() || policyMessage,
        toolUseID: options.toolUseID,
      };
    }

    return forwardInteractiveRequest({
      threadId: threadIdRef.current,
      providerThreadId:
        threadSession.attachment.providerThreadId ?? threadIdRef.current,
      toolName,
      toolUseId: options.toolUseID,
      input,
      decisionReason: options.decisionReason,
      promptText: options.title ?? options.description,
      blockedPath: options.blockedPath,
      suggestions,
      signal: options.signal,
    });
  };
}

async function handleRequest(request: ClaudeCodeJsonRpcRequest): Promise<void> {
  switch (request.method) {
    case "initialize":
      const result: InitializeResult = {
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        capabilities: {
          sessionRestore: true,
          threadArchive: false,
          threadRename: false,
          threadGoalClear: false,
          mcpSignIn: true,
          fork: "checkpoint",
          approvalEnforcedBy: "provider",
          grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
          steerMode: "inject",
          skills: { configure: true },
          commands: { list: true },
          mcpServers: { http: true },
        },
      };
      sendResult(request.id, result);
      break;
    case "model/list":
      try {
        sendResult(
          request.id,
          await listModelsMemoized(request.params.envVars ?? {}),
        );
      } catch (error) {
        if (error instanceof MissingClaudeCliError) {
          sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
            error.message,
          );
          break;
        }
        throw error;
      }
      break;
    case "commands/list":
      try {
        sendResult(
          request.id,
          await listCommandsMemoized(
            request.params.cwd,
            request.params.envVars ?? {},
          ),
        );
      } catch (error) {
        if (error instanceof MissingClaudeCliError) {
          sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
            error.message,
          );
          break;
        }
        throw error;
      }
      break;
    case "provider/health":
      sendResult(
        request.id,
        await getClaudeProviderHealth(
          buildSessionEnv(request.params.envVars ?? {}),
        ),
      );
      break;
    case "provider/usage":
      sendResult(
        request.id,
        await getClaudeProviderUsage(
          buildSessionEnv(request.params.envVars ?? {}),
        ),
      );
      break;
    case "provider/installation/status":
      sendResult(
        request.id,
        await getClaudeProviderInstallationStatus(
          buildSessionEnv(request.params.envVars ?? {}),
          request.params.checkUpdates,
        ),
      );
      break;
    case "provider/installation/run":
      sendResult(
        request.id,
        await getClaudeProviderInstallationRun(
          buildSessionEnv(request.params.envVars ?? {}),
          request.params.action,
        ),
      );
      break;
    case "thread/start":
      await handleThreadStart(
        request.id,
        claudeThreadStartParamsSchema.parse(
          await toClaudeSessionParams(request.params),
        ),
      );
      break;
    case "thread/resume":
      await handleThreadResume(
        request.id,
        claudeThreadResumeParamsSchema.parse({
          ...(await toClaudeSessionParams(request.params)),
          providerThreadId: request.params.providerThreadId,
        }),
      );
      break;
    case "thread/fork":
      await handleThreadFork(
        request.id,
        claudeThreadForkParamsSchema.parse({
          ...(await toClaudeSessionParams(request.params)),
          sourceProviderThreadId: request.params.sourceProviderThreadId,
          ...(request.params.sourceProviderCheckpointId !== undefined
            ? {
                sourceProviderCheckpointId:
                  request.params.sourceProviderCheckpointId,
              }
            : {}),
        }),
      );
      break;
    case "turn/start":
      await handleTurnStart(request.id, request.params);
      break;
    case "turn/steer":
      await handleTurnSteer(request.id, request.params);
      break;
    case "thread/stop":
      await handleThreadStop(request.id, request.params);
      break;
    case "thread/discard":
      sendResult(request.id, await closeThreadForStop(request.params.threadId));
      break;
    case "thread/backgroundTask/stop":
      await handleBackgroundTaskStop(request.id, request.params);
      break;
    case "thread/mcpSignIn/start":
      await handleMcpSignInStart(request.id, request.params);
      break;
    case "thread/mcpSignIn/complete":
      await handleMcpSignInComplete(request.id, request.params);
      break;
    case "skills/configure":
      configuredSkillRoots = request.params.roots;
      sendResult(request.id, { ok: true });
      break;
  }
}

async function attachThreadSession(
  id: string | number,
  params: SessionConstructionParams,
  providerThreadId: string,
  origin: "start" | "resume" | "fork",
  forkBoundary: string | null,
  resumeProviderSession = origin !== "start",
): Promise<void> {
  const threadIdRef = { current: params.threadId };
  const env = {
    ...buildSessionEnv(readConfigEnvOverrides(params.config)),
    ...forkBoundaryEnv(forkBoundary),
  };
  const sessionOptions = buildTrackedSessionOptions(params, env, threadIdRef);
  if (!resumeProviderSession) {
    sessionOptions.sessionId = providerThreadId;
  }
  sessionOptions.canUseTool = createCanUseTool(threadIdRef);
  sessionOptions.onElicitation = createOnElicitation(threadIdRef);
  if (params.dynamicTools && params.dynamicTools.length > 0) {
    const mcpServer = buildBridgeMcpServer(
      params.dynamicTools,
      createForwardToolCall(() => threadIdRef.current),
    );
    sessionOptions.mcpServers = { [BB_BRIDGE_MCP_SERVER_NAME]: mcpServer };
    sessionOptions.allowedTools = getAllowedToolNames(params.dynamicTools);
  }
  const contributedMcpServers = buildContributedMcpServers(
    params.mcpServers ?? [],
    (message) => process.stderr.write(`claude bridge: ${message}\n`),
  );
  if (Object.keys(contributedMcpServers).length > 0) {
    sessionOptions.mcpServers = {
      ...contributedMcpServers,
      ...sessionOptions.mcpServers,
    };
  }

  const attachment = createThreadAttachment({
    canResumeProviderSession: resumeProviderSession,
    liveSettings: toInitialLiveSessionSettings(params),
    permissionEscalation: params.permissionEscalation,
    permissionMode: params.permissionMode,
    approvedPlanPermissionMode: params.approvedPlanPermissionMode,
    forkBoundary,
    providerThreadId,
    sessionConstructionConfig: toSessionConstructionConfig(params),
    sessionOptions,
    threadIdRef,
  });
  threadAttachments.set(params.threadId, attachment);
  try {
    const threadSession = startResidentThreadSession(
      attachment,
      resumeProviderSession ? providerThreadId : undefined,
    );
    if (!resumeProviderSession) {
      await threadSession.session.waitForInitialization();
    }
  } catch (error) {
    await closeThreadSession({
      graceful: false,
      message: "Claude session failed to initialize",
      threadId: params.threadId,
    });
    throw error;
  }

  sendThreadIdentity(params.threadId, providerThreadId);
  sendSessionReset(params.threadId, origin === "resume" ? "kept" : "replaced");
  sendResult(id, { providerThreadId, sessionRestorable: true });
}

async function handleThreadStart(
  id: string | number,
  params: ThreadStartParams,
): Promise<void> {
  const existing = threadAttachments.get(params.threadId);
  if (existing) {
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId: params.threadId,
    });
  }

  await attachThreadSession(id, params, randomUUID(), "start", null);
}

async function handleThreadResume(
  id: string | number,
  params: ThreadResumeParams,
): Promise<void> {
  const threadId = params.threadId;
  const requestedProviderThreadId = params.providerThreadId ?? undefined;
  if (requestedProviderThreadId === undefined) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      "thread/resume requires a providerThreadId",
    );
    return;
  }
  const sessionConstructionConfig = toSessionConstructionConfig(params);

  const existing = threadAttachments.get(threadId);
  const existingSession = existing?.residentSession;
  if (
    existing &&
    requestedProviderThreadId &&
    !existing.closing &&
    !existingSession?.streamEnded &&
    existing.providerThreadId === requestedProviderThreadId &&
    isDeepStrictEqual(
      existing.sessionConstructionConfig,
      sessionConstructionConfig,
    )
  ) {
    const liveSettings = toInitialLiveSessionSettings(params);
    if (existingSession) {
      await applyLiveSessionSettings(
        existingSession,
        params.threadId,
        liveSettings,
      );
    }
    existing.permissionEscalation = params.permissionEscalation;
    sendResult(id, {
      providerThreadId: requestedProviderThreadId,
      sessionRestorable: true,
    });
    return;
  }

  const forkBoundary =
    existing?.providerThreadId === requestedProviderThreadId
      ? existing.forkBoundary
      : await readSessionForkBoundary(params, requestedProviderThreadId);
  const replaced = threadAttachments.get(threadId);
  if (replaced) {
    const replacedSession = replaced.residentSession;
    if (!replaced.closing && replacedSession) {
      emitSessionReplacement({
        providerThreadId: requestedProviderThreadId ?? null,
        reason:
          "Claude session restarted: construction-scoped settings changed",
        threadId,
        threadSession: replacedSession,
      });
    }
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId,
    });
  }

  const resumeProviderSession =
    existing?.providerThreadId !== requestedProviderThreadId ||
    existing.canResumeProviderSession;
  await attachThreadSession(
    id,
    params,
    requestedProviderThreadId,
    "resume",
    forkBoundary,
    resumeProviderSession,
  );
}

function readSessionForkBoundary(
  params: SessionConstructionParams,
  providerThreadId: string,
): Promise<string | null> {
  return readClaudeForkBoundary(
    claudeConfigDirectory(
      buildSessionEnv(readConfigEnvOverrides(params.config)),
      params.cwd,
    ),
    providerThreadId,
  );
}

async function handleThreadFork(
  id: string | number,
  params: ThreadForkParams,
): Promise<void> {
  const threadId = params.threadId;

  const existing = threadAttachments.get(threadId);
  if (existing) {
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId,
    });
  }

  let forkedProviderThreadId: string;
  let forkBoundary: string | null;
  try {
    forkedProviderThreadId = await forkClaudeSession({
      configDirectory: claudeConfigDirectory(
        buildSessionEnv(readConfigEnvOverrides(params.config)),
        params.cwd,
      ),
      sourceSessionId: params.sourceProviderThreadId,
      upToMessageId: params.sourceProviderCheckpointId,
    });
    forkBoundary = await readSessionForkBoundary(
      params,
      forkedProviderThreadId,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
    return;
  }

  await attachThreadSession(
    id,
    params,
    forkedProviderThreadId,
    "fork",
    forkBoundary,
  );
}

async function toClaudeSessionParams(
  params: z.infer<typeof canonicalThreadStartParamsSchema>,
): Promise<Record<string, unknown>> {
  const roots =
    configuredSkillRoots === null
      ? undefined
      : assembleSkillPlugins(
          await filterClaudeSkillRoots({
            roots: configuredSkillRoots,
            cwd: params.cwd,
            pluginsRoot: requireSkillPluginsRoot(),
            claudeDir: claudeSkillsConfigDirectory(
              buildSessionEnv(params.options.envVars ?? {}),
            ),
          }),
        );
  return buildClaudeSessionParams({
    threadId: params.threadId,
    cwd: params.cwd,
    options: params.options,
    instructionMode: params.instructionMode,
    dynamicTools: params.dynamicTools,
    mcpServers: params.mcpServers,
    skillRoots: roots,
  });
}

async function runTurnInput(
  id: string | number,
  params: TurnStartParams | TurnSteerParams,
  acceptance: CanonicalTurnAcceptance,
  intent: "new-turn" | "steer",
): Promise<void> {
  const promptText = buildPromptText(params.input);
  if (promptText === undefined) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, "Missing input text");
    return;
  }

  const attachment = threadAttachments.get(params.threadId);
  if (attachment) {
    if ("config" in params) {
      applyTurnEnvironment(attachment, params.config);
    }
    applyChromeSetting(attachment, params.chromeEnabled);
    applySubagentSetting(attachment, params.providerSubagentsEnabled);
    applyContextWindowSetting(attachment, params.disable1MContext);
    applyArtifactSetting(attachment, params.artifactsEnabled);
  }

  let permissionRestartRequired = false;
  try {
    permissionRestartRequired = attachment
      ? await applyPermissionSettings(attachment, params)
      : false;
  } catch (error) {
    sendError(
      id,
      -32000,
      error instanceof Error ? error.message : String(error),
    );
    return;
  }
  const threadSession = await getWritableThreadSession(
    params.threadId,
    permissionRestartRequired ? "new-turn" : intent,
  );
  if (!threadSession) {
    sendError(id, -32000, "No active session");
    return;
  }

  if (!threadSession.session.canPushInput()) {
    sendError(id, -32000, "Claude SDK input stream is closed");
    return;
  }
  try {
    await applyLiveSessionSettings(
      threadSession,
      params.threadId,
      withTurnLiveSessionSettings(
        threadSession.attachment.liveSettings,
        params,
      ),
    );
    await enterPlanModeIfRequested(threadSession, params);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
    return;
  }

  try {
    await threadSession.session.waitForInitialization();
    const promptId = await pushPromptInput(
      threadSession,
      promptText,
      params.permissionEscalation,
    );
    emitCanonicalTurnInputAccepted(
      threadSession,
      acceptance,
      params.threadId,
      promptId,
    );
    threadSession.attachment.permissionEscalation = params.permissionEscalation;
    sendResult(id, { threadId: params.threadId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
  }
}

async function handleTurnStart(
  id: string | number,
  params: CanonicalTurnStartParams,
): Promise<void> {
  await runTurnInput(
    id,
    claudeTurnStartParamsSchema.parse(
      buildClaudeTurnParams({
        threadId: params.threadId,
        providerThreadId: params.providerThreadId,
        input: params.input,
        options: params.options,
      }),
    ),
    {
      clientRequestId: params.clientRequestId,
      providerThreadId: params.providerThreadId,
    },
    "new-turn",
  );
}

async function handleTurnSteer(
  id: string | number,
  params: CanonicalTurnSteerParams,
): Promise<void> {
  await runTurnInput(
    id,
    claudeTurnSteerParamsSchema.parse(
      buildClaudeTurnParams({
        threadId: params.threadId,
        providerThreadId: params.providerThreadId,
        expectedTurnId: params.expectedTurnId,
        input: params.input,
        options: params.options,
      }),
    ),
    {
      clientRequestId: params.clientRequestId,
      providerThreadId: params.providerThreadId,
    },
    "steer",
  );
}

async function closeThreadForStop(
  threadId: string,
): Promise<ClaudeCodeThreadStopResult> {
  await closeThreadSession({
    graceful: true,
    message: "Thread stopped while awaiting permission approval",
    threadId,
  });
  return { ok: true };
}

async function handleThreadStop(
  id: string | number,
  params: ThreadStopParams,
): Promise<void> {
  const threadSession = threadAttachments.get(params.threadId)?.residentSession;
  if (
    params.intent === "interrupt" &&
    threadSession != null &&
    !threadSession.closing
  ) {
    sendThreadDeltas(
      params.threadId,
      threadSession.translator.buildSessionSettlementDeltas(params.threadId),
    );
  }
  sendResult(id, await closeThreadForStop(params.threadId));
}

async function handleBackgroundTaskStop(
  id: string | number,
  params: ThreadBackgroundTaskStopParams,
): Promise<void> {
  const threadSession = threadAttachments.get(params.threadId)?.residentSession;
  if (threadSession == null || threadSession.closing) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `Thread ${params.threadId} has no running Claude session`,
    );
    return;
  }
  await threadSession.session.stopTask(params.familyId);
  sendResult(id, {});
}

function liveMcpSignInSession(threadId: string): ThreadSession | null {
  const threadSession = threadAttachments.get(threadId)?.residentSession;
  return threadSession == null ||
    threadSession.closing ||
    threadSession.streamEnded
    ? null
    : threadSession;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUnsupportedControlRequestError(error: unknown): boolean {
  return /mcp_authenticate|mcp_oauth_callback_url/u.test(errorText(error));
}

async function isMcpServerConnected(
  threadSession: ThreadSession,
  server: string,
): Promise<boolean> {
  const statuses = await threadSession.session.mcpServerStatus();
  return statuses.some(
    (status) => status.name === server && status.status === "connected",
  );
}

function finishMcpSignIn(threadSession: ThreadSession, server: string): void {
  threadSession.pendingMcpSignIns.delete(server);
  threadSession.attachment.mcpServersNeedingSignIn.delete(server);
}

async function handleMcpSignInStart(
  id: string | number,
  params: ThreadMcpSignInStartParams,
): Promise<void> {
  const threadSession = liveMcpSignInSession(params.threadId);
  if (threadSession === null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      "The agent session has ended. Send a message, then sign in again.",
    );
    return;
  }
  const support = await threadSession.session.resolveMcpSignInSupport();
  if (support !== "supported") {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      support === "version-unknown"
        ? CLAUDE_MCP_SIGN_IN_VERSION_UNKNOWN
        : CLAUDE_MCP_SIGN_IN_UNSUPPORTED,
    );
    return;
  }
  if (params.scope !== null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      claudeMcpSignInScopeUnsupported(params.server),
    );
    return;
  }
  try {
    if (await isMcpServerConnected(threadSession, params.server)) {
      finishMcpSignIn(threadSession, params.server);
      sendResult(id, { authorizationUrl: null });
      return;
    }
    const { authUrl } = await threadSession.session.authenticateMcpServer(
      params.server,
    );
    if (authUrl === null) {
      finishMcpSignIn(threadSession, params.server);
      sendResult(id, { authorizationUrl: null });
      return;
    }
    const target = readOAuthSignInTarget(authUrl);
    if (target === null || !/^https?:$/u.test(new URL(authUrl).protocol)) {
      sendError(
        id,
        BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
        `Claude returned a sign-in page for ${params.server} that bb can't use.`,
      );
      return;
    }
    threadSession.pendingMcpSignIns.set(params.server, {
      target,
      startedAt: Date.now(),
    });
    sendResult(id, { authorizationUrl: authUrl });
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      isUnsupportedControlRequestError(error)
        ? CLAUDE_MCP_SIGN_IN_UNSUPPORTED
        : `Claude couldn't start the sign-in to ${params.server}: ${errorText(error)}`,
    );
  }
}

async function handleMcpSignInComplete(
  id: string | number,
  params: ThreadMcpSignInCompleteParams,
): Promise<void> {
  const threadSession = liveMcpSignInSession(params.threadId);
  if (threadSession === null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      "The agent session has ended. Start the sign-in again.",
    );
    return;
  }
  if (params.scope !== null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      claudeMcpSignInScopeUnsupported(params.server),
    );
    return;
  }
  if (params.callbackUrl === undefined) {
    try {
      const signedIn = await isMcpServerConnected(threadSession, params.server);
      if (signedIn) {
        finishMcpSignIn(threadSession, params.server);
        sendResult(id, { signedIn });
        return;
      }
      const pending = threadSession.pendingMcpSignIns.get(params.server);
      if (
        pending !== undefined &&
        Date.now() - pending.startedAt > CLAUDE_MCP_SIGN_IN_WAIT_MS
      ) {
        threadSession.pendingMcpSignIns.delete(params.server);
        sendError(
          id,
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          `The sign-in to ${params.server} didn't finish. Restart sign-in to try again.`,
        );
        return;
      }
      sendResult(id, { signedIn });
    } catch (error) {
      sendError(
        id,
        BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
        `Claude couldn't check the sign-in to ${params.server}: ${errorText(error)}`,
      );
    }
    return;
  }
  const target = threadSession.pendingMcpSignIns.get(params.server)?.target;
  if (target === undefined) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `Start the sign-in to ${params.server} again.`,
    );
    return;
  }
  let callback: URL;
  try {
    callback = validateLoopbackOAuthCallbackUrl({
      value: params.callbackUrl,
      target,
    });
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      error instanceof OAuthCallbackUrlError
        ? error.message
        : "That address isn't from this sign-in.",
    );
    return;
  }
  try {
    await threadSession.session.submitMcpOAuthCallbackUrl(
      params.server,
      callback.toString(),
    );
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `${params.server} didn't accept the sign-in: ${errorText(error)}`,
    );
    return;
  }
  finishMcpSignIn(threadSession, params.server);
  try {
    await threadSession.session.reconnectMcpServer(params.server);
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `Signed in, but ${params.server} didn't reconnect: ${errorText(error)}. Send a message to try again.`,
    );
    return;
  }
  sendResult(id, { signedIn: true });
}

function localAttachmentMarker(args: {
  kind: "image" | "file";
  path: string;
  name?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
}): string {
  const namePart = args.name && args.name.length > 0 ? ` "${args.name}"` : "";
  const details: string[] = [];
  if (args.mimeType) details.push(args.mimeType);
  if (args.sizeBytes !== undefined) details.push(`${args.sizeBytes} bytes`);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `[Attached ${args.kind}${namePart}${suffix}. It is on disk at ${args.path} — use the Read tool to view it.]`;
}

function buildPromptText(input: unknown): string | undefined {
  if (typeof input === "string") {
    return input.length > 0 ? input : undefined;
  }
  if (!Array.isArray(input)) return undefined;

  const chunks: string[] = [];
  const skills: {
    chunkIndex: number;
    start: number;
    end: number;
    name: string;
  }[] = [];
  for (const item of input) {
    const parsed = promptInputItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const entry = parsed.data;
    switch (entry.type) {
      case "text":
        if (entry.text.length > 0) {
          const chunkIndex = chunks.push(entry.text) - 1;
          for (const mention of selectedSkillMentions(entry)) {
            skills.push({
              chunkIndex,
              start: mention.start,
              end: mention.end,
              name: mention.resource.name,
            });
          }
        }
        break;
      case "image":
        chunks.push(`[Attached image: ${entry.url}]`);
        break;
      case "localImage":
        chunks.push(localAttachmentMarker({ kind: "image", path: entry.path }));
        break;
      case "localFile":
        chunks.push(
          localAttachmentMarker({
            kind: "file",
            path: entry.path,
            name: entry.name,
            mimeType: entry.mimeType,
            sizeBytes: entry.sizeBytes,
          }),
        );
        break;
    }
  }

  const [skill] = skills;
  if (skills.length === 1 && skill) {
    const chunk = chunks[skill.chunkIndex]!;
    const leading =
      skill.chunkIndex === 0 && chunk.slice(0, skill.start).trim() === "";
    const reference = leading ? "" : chunk.slice(skill.start + 1, skill.end);
    chunks[skill.chunkIndex] =
      `${chunk.slice(0, skill.start)}${reference}${chunk.slice(skill.end)}`;
    const argumentsText = chunks.join("\n");
    const separator = argumentsText.startsWith(" ") ? "" : " ";
    return `/${skill.name}${argumentsText ? `${separator}${argumentsText}` : ""}`;
  }
  for (const { chunkIndex, start } of skills) {
    const chunk = chunks[chunkIndex]!;
    chunks[chunkIndex] = `${chunk.slice(0, start)}/${chunk.slice(start + 1)}`;
  }

  return chunks.length > 0 ? chunks.join("\n") : undefined;
}

function handleParsedMessage(parsed: unknown): void {
  const response = decodeBridgeJsonRpcResponse(parsed);
  if (response && handleToolCallResponse(response)) {
    return;
  }

  const threadSession = response
    ? findSessionByPendingInteractiveRequest(response.id)
    : undefined;
  if (response && threadSession) {
    const pending = threadSession.pendingInteractiveRequests.get(response.id)!;
    threadSession.pendingInteractiveRequests.delete(response.id);
    const threadId = threadSession.attachment.threadIdRef.current;
    if (pending.kind === "mcp_elicitation") {
      pending.answer(response);
      return;
    }
    if ("error" in response) {
      pending.resolve(
        denyWithoutUser(threadId, pending.itemId, {
          kind: "runtime-error",
          message: response.error.message ?? "the interaction failed",
        }),
      );
      return;
    }

    const decoded = decodePendingInteractiveResponse(pending, response.result);
    if ("unanswered" in decoded) {
      pending.resolve(
        denyWithoutUser(threadId, pending.itemId, decoded.unanswered),
      );
      return;
    }
    const interactiveResponse = decoded.response;
    if (
      pending.kind === "permission_request" &&
      pending.toolName !== CLAUDE_BASH_TOOL_NAME &&
      shouldCacheClaudeSessionPermission(interactiveResponse)
    ) {
      threadSession.attachment.sessionPermissionGrants.push({
        permissions: pending.permissions,
        toolName: pending.toolName,
      });
    }

    if (
      pending.kind === "permission_request" &&
      pending.toolName === CLAUDE_EXIT_PLAN_MODE_TOOL_NAME &&
      interactiveResponse.behavior === "allow"
    ) {
      void restoreApprovedPlanPermissionMode(threadSession).catch(
        (error: unknown) => {
          const message = `Failed to leave Plan mode: ${error instanceof Error ? error.message : String(error)}`;
          sendThreadDeltas(threadSession.attachment.threadIdRef.current, [
            { kind: "provider.error", message },
          ]);
        },
      );
    }

    pending.resolve(
      buildInteractivePermissionResult(pending, interactiveResponse),
    );
    return;
  }

  const decoded = decodeClaudeCodeJsonRpcRequest(parsed);
  switch (decoded.kind) {
    case "not_a_request":
      return;
    case "unknown_method":
      logBridgeError(`Unknown method: ${decoded.method}`);
      sendError(
        decoded.id,
        BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
        `Unknown method: ${decoded.method}`,
      );
      return;
    case "invalid_params": {
      const message = `Invalid params for ${decoded.method}: ${decoded.issues}`;
      logBridgeError(message);
      sendError(decoded.id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, message);
      return;
    }
    case "request": {
      runBridgeRequest({
        request: decoded.request,
        handleRequest,
        sendError,
      });
      return;
    }
  }
}

export const handleLine = createBridgeLineHandler({ handleParsedMessage });

let shuttingDown = false;

function shutdownGracefully(message: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  void closeThreadSessionsGracefully(message).finally(() => {
    process.exit(0);
  });
}

export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  start: (context) => {
    bridgeTempDir = context.tempDir;
  },
  onSigterm: () => {
    shutdownGracefully(
      "Bridge shutting down while awaiting permission approval",
    );
  },
  onSigint: () => {
    shutdownGracefully("Bridge interrupted while awaiting permission approval");
  },
  onClose: () => {
    shutdownGracefully("Bridge closed while awaiting permission approval");
  },
});
