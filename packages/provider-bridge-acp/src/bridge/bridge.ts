import {
  isStandaloneBuiltinCompactCommand,
  pendingInteractionResolutionSchema,
  reasoningEffortsForLevels,
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
  userQuestionPendingInteractionResolutionSchema,
} from "@bb/domain";
import type {
  AvailableModel,
  ExtensionKind,
  JsonValue,
  PromptInput,
  ReasoningLevel,
  SessionOptionSelections,
  ThreadEventTokenUsageBreakdown,
  ThreadSessionOption,
} from "@bb/domain";
import { acpLaunchSpecSchema, type AcpLaunchSpec } from "../launch-spec.js";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
} from "@bb/provider-bridge-protocol";
import type {
  BridgeExecutionOptions,
  InitializeResult,
  ThreadDelta,
} from "@bb/provider-bridge-protocol";
import {
  BridgeRecoveryError,
  bridgeRequestEnvelopeSchema,
  createBridgeIo,
  createBridgeLineHandler,
  decodeBridgeJsonRpcResponse,
  decodeToolCallResponsePayload,
  experimental_defineProviderBridge,
  mimeTypeFromExtension,
  runBridgeRequest,
  buildProviderCliEnv,
  unansweredInteractionErrorMessage,
  unansweredInteractionWarning,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type {
  BridgeJsonRpcResponse,
  BridgeToolCallContent,
  BridgeToolCallImage,
  UnansweredInteractionCause,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { execPortableFile } from "@bb/process-utils";
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs, readFileSync, statSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, isAbsolute, basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  ACP_COMPACTION_COMPLETED_METHOD,
  ACP_COMPACTION_STARTED_METHOD,
  ACP_DEFAULT_MODEL_ID,
  ACP_FS_WRITE_METHOD,
  ACP_TURN_COMPLETED_METHOD,
  ACP_PROMPT_INTERRUPTED_METHOD,
  ACP_TURN_STARTED_METHOD,
  ACP_UPDATE_METHOD,
  ACP_WARNING_METHOD,
  acpBridgeCommandSchema,
  type AcpBridgeCommand,
  type AcpBridgeNativeReasoning,
  type AcpBridgePermissionCli,
  type AcpBridgeReasoningCli,
  acpBridgeCommandMethodValues,
} from "../bridge-protocol.js";
import {
  createAcpDeltaTranslator,
  SYSTEM_INSTRUCTIONS_OPEN_TAG,
  type AcpDeltaTranslator,
} from "../delta-translation.js";
import {
  compactionOutcomeForEndTurn,
  grokContextUsageFromPromptResult,
  grokContextWindowSizeFromSessionModels,
  resolveAcpDialect,
  type AcpDialect,
  type AcpNativeQuestion,
} from "../dialect.js";
import {
  grokPromptUsageFromResult,
  nextPromptTokenUsage,
  promptUsageFromResult,
} from "../prompt-usage.js";
import type { AcpMaintenanceDialect } from "./provider-maintenance.js";
import { describeAcpSignIn } from "../auth-guidance.js";
import {
  applyOpenCodeSessionPermissions,
  openCodeUsesSessionPermissions,
} from "./opencode-session-permissions.js";
import {
  planAcpElicitation,
  readAcpElicitationResponse,
  type AcpElicitationResponse,
} from "../elicitation.js";
import {
  buildAcpPermissionInteractionPayload,
  resolveAcpPermissionDecision,
  acpSessionGrantKey,
} from "../interactions.js";
import {
  buildAcpModelListParams,
  buildAcpModelSelectionParams,
  buildAcpSessionParams,
  type AcpAgentCommandParam,
  type AcpModelListParams,
  type AcpSessionParams,
  type AcpSkillRoot,
} from "../session-params.js";
import {
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
  getAcpProviderUsage,
} from "./provider-maintenance.js";
import {
  type AcpConfigOption,
  acpConfigStateResultSchema,
  acpPromptResultSchema,
  acpReadTextFileParamsSchema,
  acpRequestPermissionParamsSchema,
  acpSessionForkResultSchema,
  acpSessionNewResultSchema,
  acpSessionNotificationParamsSchema,
  acpAgentMessageChunkUpdateSchema,
  acpCompactionUpdateSchema,
  extractAcpContentText,
  readAcpExtensionCompactionNotification,
  readAcpMetaCompaction,
  type AcpExtensionCompaction,
  acpUsageUpdateSchema,
  type AcpCompactionUpdate,
  type AcpSessionUpdate,
  type AcpConfigStateResult,
  type AcpSessionModels,
  type AcpUsageUpdate,
  acpStopReasonSchema,
  acpWriteTextFileParamsSchema,
  type AcpContentBlock,
  type AcpPermissionOption,
  type AcpToolKind,
} from "../wire.js";
import {
  ACP_CORE_CLIENT_REQUEST_METHODS,
  AcpAgentResponseError,
  createAcpAgentConnection,
  requestAcpInitialize,
  type AcpAgentConnection,
  type AcpAgentRequestResponder,
} from "./agent-connection.js";
import type { AcpAgentCapabilities } from "../client/capabilities.js";
import {
  SESSION_STEERING,
  type AcpSessionSteering,
  type AcpSteerAgent,
  type AcpSteerOutcome,
} from "../steering.js";
import { ACP_RESOURCE_NOT_FOUND_CODE } from "../client/acp-client.js";
import {
  createAcpSessionModel,
  type AcpSessionModel,
} from "../session/session-model.js";
import { isJsonObject } from "../session/decode.js";
import {
  isUserSelectableSessionOption,
  toThreadProviderCommandsState,
  toThreadSessionOptionsState,
} from "../session/thread-state.js";
import type { AcpSessionEvent } from "../session/session-types.js";
import {
  buildAgentModelCatalog,
  buildAcpNativeReasoningSupport,
  buildModelCatalogFromConfigOptions,
  buildModelCatalogFromSessionModels,
  acpNativeReasoningLevelToValue,
  findAcpModelConfigOption,
  findAcpFastConfigOption,
  findAcpThoughtLevelConfigOption,
  parseAgentModelLines,
  splitPrimaryModels,
  type AcpNativeModelSupport,
  type AgentModelCatalog,
} from "./model-catalog.js";
import { bridgeProxyTools, planBridgeToolListing } from "./deferred-tools.js";
import {
  ACP_BRIDGE_MCP_SERVER_NAME,
  buildAcpMcpServerConfig,
  dynamicToolBridgeRequestSchema,
  runAcpDynamicToolMcpServer,
  type AcpMcpServerConfig,
} from "./tool-proxy-mcp.js";
import {
  readWorkspaceMcpServers,
  toContributedMcpServers,
  type AcpSessionMcpServer,
} from "./workspace-mcp-servers.js";

interface AcpSessionPolicy {
  permissionMode: "accept-edits" | "full";
  workspaceWriteRoots: string[];
}

interface PendingAcpPermission {
  responder: AcpAgentRequestResponder;
  options: AcpPermissionOption[];
  withdrawal: AbortController;
}

interface AcpPendingTurnInput {
  clientRequestId: string;
  accepted: boolean;
  agentMayHaveIt?: boolean;
  input: PromptInput[];
  requestId: AcpBridgeRequestId | null;
  options: BridgeExecutionOptions;
  source: "turn" | "steer";
  interrupt: boolean;
}

interface AcpNativeConfigState {
  configOptions: readonly AcpConfigOption[] | undefined;
  models: AcpSessionModels | undefined;
}

type AcpSessionRebuildCause = "cancel-error" | "lost-session";

interface AcpTurnRebuild {
  replaced: AcpThreadSession;
  queuedInputs: AcpPendingTurnInput[];
}

interface AcpThreadSlot {
  released: boolean;
  startingTurn: boolean;
  turnRebuild: AcpTurnRebuild | undefined;
}

interface AcpThreadSession {
  bbThreadId: string;
  slot: AcpThreadSlot;
  construction: AcpSessionParams;
  nativeConfig: AcpNativeConfigState;
  providerThreadId: string;
  cwd: string;
  dialect: AcpDialect;
  translator: AcpDeltaTranslator;
  connection: AcpAgentConnection;
  model: AcpSessionModel;
  promptWorkOpen: boolean;
  agentTurnQuietTimer: ReturnType<typeof setTimeout> | undefined;
  agentUpdateCount: number;
  publishedThreadState: Map<string, string>;
  capabilities: AcpAgentCapabilities | undefined;
  supportsImageInput: boolean;
  supportsLoadSession: boolean;
  policy: AcpSessionPolicy;
  pendingInstructions: string | undefined;
  activePromptKind: "turn" | "compaction" | "agent" | null;
  compactionAgentMessage: string;
  compactionUpdateOutcome: AcpCompactionUpdateOutcome | undefined;
  openAgentCompactionIds: Set<string>;
  finishedAgentCompactionIds: Set<string>;
  openExtensionCompactionIds: Map<string, string>;
  awaitingLateCompactionReport: boolean;
  queuedInputs: AcpPendingTurnInput[];
  steering: AcpSessionSteering | undefined;
  steersInFlight: Map<AcpPendingTurnInput, Promise<void>>;
  promptOptions: BridgeExecutionOptions | undefined;
  promptRequestPending: boolean;
  cancelRequested: boolean;
  steerCancelHeld: boolean;
  followUpStarting: boolean;
  turnStartedAtMs: number | undefined;
  rebuildBeforeNextPrompt: AcpSessionRebuildCause | null;
  loading: boolean;
  loadingSessionId: string | undefined;
  pendingLoadUsageUpdate: AcpUsageUpdate | undefined;
  grokContextWindowSize: number | undefined;
  promptUsageTotal: ThreadEventTokenUsageBreakdown | null;
  stopping: boolean;
  disposal: Promise<void> | undefined;
  turnSettled: Promise<void> | undefined;
  pendingPermissions: Set<PendingAcpPermission>;
  sessionGrants: Set<string>;
  pendingElicitations: Map<AcpAgentRequestResponder, AbortController>;
  pendingToolCalls: Set<AbortController>;
  deferStartEmit: AcpDeferredStartEmitter | undefined;
  awaitingFirstPrompt: boolean;
  turnOutputCount: number;
}

type AcpDeferredStartEmitter = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
  rawUpdate?: unknown,
) => void;

const slotsByBbThreadId = new Map<string, AcpThreadSlot>();
const sessionsByBbThreadId = new Map<string, AcpThreadSession>();
const agentConnections = new Set<AcpAgentConnection>();
let shuttingDown = false;

function createBridgeAgentConnection(
  options: Parameters<typeof createAcpAgentConnection>[0],
): AcpAgentConnection {
  if (shuttingDown) {
    throw new Error("ACP bridge is shutting down");
  }
  const connection = createAcpAgentConnection({
    ...options,
    onExit: (info) => {
      agentConnections.delete(connection);
      options.onExit(info);
    },
  });
  agentConnections.add(connection);
  return connection;
}

const bbThreadIdByProviderThreadId = new Map<string, string>();
const unrestoredThreads = new Map<
  string,
  {
    construction: AcpSessionParams;
    providerThreadId: string;
    instructionsPending: boolean;
    promptUsageTotal: ThreadEventTokenUsageBreakdown | null;
  }
>();
const pendingRuntimeRequests = new Map<
  number,
  (response: BridgeJsonRpcResponse) => void
>();
let runtimeRequestIdCounter = 0;
let dynamicToolBridgePromise: Promise<AcpDynamicToolBridge> | null = null;

const FOLLOW_UP_STARTUP_GRACE_MS = 2_000;
const THREAD_STOP_CANCEL_TIMEOUT_MS = 4_000;
const STEER_ANSWER_TIMEOUT_MS = 4_000;
const SHUTDOWN_CANCEL_TIMEOUT_MS = 1_500;
const AGENT_TURN_QUIET_MS = 5_000;
const SESSION_BUSY_QUIET_MS = 2_000;
const SESSION_BUSY_MAX_WAITS = 300;
const SESSION_BUSY_MAX_RETRIES = 3;
const ACP_SESSION_BUSY_ERROR_CODE = -32003;
const ACP_LOST_SESSION_MESSAGE =
  /\bsession\b(?:\s+\S+)?\s+not found|\bsession lock unavailable\b/i;
const ACP_SESSION_SETUP_TIMEOUT_MS = 300_000;
const ACP_SESSION_CONFIG_TIMEOUT_MS = 60_000;
const ACP_AUTHENTICATE_TIMEOUT_MS = 120_000;

interface BridgeNotification {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

interface BridgeRuntimeRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: Record<string, unknown>;
}

const { send, sendResult, sendError } = createBridgeIo<
  BridgeNotification | BridgeRuntimeRequest
>();

type AcpBridgeRequestId = Parameters<typeof sendResult>[0];

function sendNotification(
  method: string,
  params: Record<string, unknown>,
): void {
  send({ jsonrpc: "2.0", method, params });
}

function sendRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  runtimeRequestIdCounter += 1;
  const requestId = runtimeRequestIdCounter;
  let abort: () => void;
  const responsePromise = new Promise<unknown>(
    (resolveResponse, rejectResponse) => {
      abort = () => {
        if (!pendingRuntimeRequests.delete(requestId)) return;
        sendNotification(BRIDGE_NOTIFICATION_METHODS.requestCancelled, {
          requestId,
        });
        rejectResponse(new Error("ACP dynamic tool call cancelled"));
      };
      signal?.addEventListener("abort", abort, { once: true });
      pendingRuntimeRequests.set(requestId, (response) => {
        if ("error" in response) {
          rejectResponse(
            new Error(response.error.message ?? "Runtime request failed"),
          );
          return;
        }
        resolveResponse(response.result);
      });
    },
  );
  send({
    jsonrpc: "2.0",
    id: requestId,
    method,
    params,
  });
  return responsePromise.finally(() =>
    signal?.removeEventListener("abort", abort),
  );
}

let configuredSkillRoots: AcpSkillRoot[] | null = null;

function sendThreadDeltas(
  threadId: string,
  deltas: readonly ThreadDelta[],
): void {
  if (deltas.length === 0) {
    return;
  }
  sendNotification(THREAD_DELTA_NOTIFICATION_METHOD, {
    threadId,
    deltas: [...deltas],
  });
}

function rememberGrokContextWindow(
  session: AcpThreadSession,
  models: unknown,
): void {
  if (session.dialect.id !== "grok") {
    return;
  }
  const size = grokContextWindowSizeFromSessionModels(models);
  if (size !== undefined) {
    session.grokContextWindowSize = size;
  }
}

function emitGrokContextWindow(session: AcpThreadSession, used: number): void {
  if (
    session.dialect.id !== "grok" ||
    session.grokContextWindowSize === undefined
  ) {
    return;
  }
  const cost = session.model.snapshot().usage?.cost ?? undefined;
  sendThreadDeltas(session.bbThreadId, [
    {
      kind: "contextWindow",
      used,
      size: session.grokContextWindowSize,
      estimated: false,
      attach: "open",
      ...(cost === undefined ? {} : { cost }),
    },
  ]);
}

function emitPromptTokenUsage(
  session: AcpThreadSession,
  result: unknown,
): void {
  const usage =
    promptUsageFromResult(result) ??
    (session.dialect.id === "grok"
      ? grokPromptUsageFromResult(result)
      : undefined);
  if (usage === undefined) {
    return;
  }
  const { last, total } = nextPromptTokenUsage(session.promptUsageTotal, usage);
  session.promptUsageTotal = total;
  sendThreadDeltas(session.bbThreadId, [
    {
      kind: "usage",
      last,
      total,
      modelContextWindow:
        session.model.snapshot().usage?.size ??
        session.grokContextWindowSize ??
        null,
    },
  ]);
}

function emitForSession(
  session: AcpThreadSession,
  method: string,
  params: Record<string, unknown>,
): void {
  sendThreadDeltas(
    session.bbThreadId,
    session.translator.translateAcpEvent(
      { jsonrpc: "2.0", method, params },
      { threadId: session.bbThreadId },
    ),
  );
  releaseHeldSteerCancel(session);
}

function releaseHeldSteerCancel(session: AcpThreadSession): void {
  if (session.steerCancelHeld) {
    requestSteerCancel(session);
  }
}

function emitSessionError(session: AcpThreadSession, message: string): void {
  for (const controller of session.pendingToolCalls) controller.abort();
  if (session.activePromptKind !== null) {
    emitForSession(session, "error", {
      threadId: session.bbThreadId,
      message,
    });
  }
  sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
    threadId: session.bbThreadId,
    ...(session.providerThreadId !== ""
      ? { providerThreadId: session.providerThreadId }
      : {}),
    message,
  });
}

function resolveBridgeProcessArgsForMcpServer(
  mode: "--mcp-stdio" | "--mcp-http-proxy",
): string[] {
  return [...process.execArgv, fileURLToPath(import.meta.url), mode];
}

function resolveBridgeProcessEnvForMcpServer(): AcpMcpServerConfig["env"] {
  const electronRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
  if (electronRunAsNode === undefined) {
    return [];
  }

  return [{ name: "ELECTRON_RUN_AS_NODE", value: electronRunAsNode }];
}

async function forwardDynamicToolCall(
  args: {
    arguments: Record<string, unknown>;
    callId: string;
    threadId: string;
    tool: string;
  },
  signal: AbortSignal,
): Promise<
  | {
      ok: true;
      content: string;
      contentBlocks: BridgeToolCallContent[];
      images: BridgeToolCallImage[];
      isError?: boolean;
    }
  | { ok: false; error: string }
> {
  const session = sessionsByBbThreadId.get(args.threadId);
  if (
    !session ||
    !session.providerThreadId ||
    session.stopping ||
    session.connection.exited
  ) {
    return { ok: false, error: "No active ACP session for dynamic tool call." };
  }

  const controller = new AbortController();
  session.pendingToolCalls.add(controller);
  session.translator.noteInjectedToolCall(
    session.bbThreadId,
    args.tool,
    args.arguments,
  );
  try {
    const result = await sendRuntimeRequest(
      "item/tool/call",
      {
        providerThreadId: session.providerThreadId,
        threadId: session.bbThreadId,
        turnId: null,
        callId: args.callId,
        tool: args.tool,
        arguments: args.arguments,
      },
      AbortSignal.any([signal, controller.signal]),
    );
    return { ok: true, ...decodeToolCallResponsePayload(result) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    session.pendingToolCalls.delete(controller);
  }
}

function handleDynamicToolBridgeSocket(
  bridge: AcpDynamicToolBridge,
  socket: Socket,
): void {
  const controller = new AbortController();
  socket.once("close", () => controller.abort());
  let handled = false;
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    if (handled) return;
    buffer += chunk;
    const newlineIndex = buffer.indexOf("\n");
    if (newlineIndex === -1) {
      return;
    }
    handled = true;
    const line = buffer.slice(0, newlineIndex);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      socket.end(`${JSON.stringify({ ok: false, error: "Invalid JSON" })}\n`);
      return;
    }
    const request = dynamicToolBridgeRequestSchema.safeParse(parsed);
    if (!request.success || request.data.token !== bridge.token) {
      socket.end(
        `${JSON.stringify({ ok: false, error: "Invalid dynamic tool request" })}\n`,
      );
      return;
    }
    if (request.data.kind === "initialized") {
      process.stderr.write(
        `acp bridge: "${ACP_BRIDGE_MCP_SERVER_NAME}" answered initialize for thread "${request.data.threadId}" (${request.data.toolCount} tools)\n`,
      );
      socket.end(`${JSON.stringify({ ok: true, content: "" })}\n`);
      return;
    }
    void forwardDynamicToolCall(request.data, controller.signal).then(
      (response) => {
        if (controller.signal.aborted) return;
        socket.end(`${JSON.stringify(response)}\n`);
      },
    );
  });
}

async function ensureDynamicToolBridge(): Promise<AcpDynamicToolBridge> {
  if (dynamicToolBridgePromise) {
    return dynamicToolBridgePromise;
  }

  dynamicToolBridgePromise = new Promise((resolveBridge, rejectBridge) => {
    const host = "127.0.0.1";
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      void dynamicToolBridgePromise?.then((bridge) => {
        handleDynamicToolBridgeSocket(bridge, socket);
      });
    });
    server.once("error", rejectBridge);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        rejectBridge(
          new Error("ACP dynamic tool bridge did not bind a TCP port"),
        );
        return;
      }
      resolveBridge({
        host,
        port: address.port,
        server,
        sockets,
        token: randomBytes(32).toString("hex"),
      });
    });
  });

  return dynamicToolBridgePromise;
}

async function buildSessionMcpServers(args: {
  params: AcpSessionParams;
  env: NodeJS.ProcessEnv;
  capabilities: AcpAgentCapabilities;
  warn: (summary: string) => void;
}): Promise<AcpSessionMcpServer[]> {
  const contributedServers = toContributedMcpServers({
    mcpServers: args.params.mcpServers ?? [],
    capabilities: args.capabilities.mcp,
    reservedNames: new Set([ACP_BRIDGE_MCP_SERVER_NAME]),
    stdioProxy: ({ name, url, headers }) => ({
      name,
      command: process.execPath,
      args: resolveBridgeProcessArgsForMcpServer("--mcp-http-proxy"),
      env: [
        ...resolveBridgeProcessEnvForMcpServer(),
        { name: "BB_ACP_MCP_HTTP", value: JSON.stringify({ url, headers }) },
      ],
    }),
    log: (message) =>
      process.stderr.write(
        `acp bridge: ${message} for thread "${args.params.threadId}"\n`,
      ),
  });
  const workspaceServers = await readWorkspaceMcpServers({
    cwd: args.params.cwd,
    env: args.env,
    capabilities: args.capabilities.mcp,
    reservedNames: new Set([
      ACP_BRIDGE_MCP_SERVER_NAME,
      ...contributedServers.map((server) => server.name),
    ]),
    warn: args.warn,
  });
  if (workspaceServers.length > 0) {
    process.stderr.write(
      `acp bridge: passing ${workspaceServers.length} workspace MCP servers for thread "${args.params.threadId}" (${workspaceServers.map((server) => server.name).join(", ")})\n`,
    );
  }
  const bridgeServer = await buildDynamicToolMcpServer(args.params);
  return [
    ...(bridgeServer === null ? [] : [bridgeServer]),
    ...contributedServers,
    ...workspaceServers,
  ];
}

async function buildDynamicToolMcpServer(
  params: AcpSessionParams,
): Promise<AcpMcpServerConfig | null> {
  const dynamicTools = params.dynamicTools ?? [];
  if (dynamicTools.length === 0) {
    return null;
  }
  const bridge = await ensureDynamicToolBridge();
  const config = buildAcpMcpServerConfig({
    bridgeArgs: resolveBridgeProcessArgsForMcpServer("--mcp-stdio"),
    command: process.execPath,
    deferTools: params.deferBridgeTools,
    dynamicTools,
    host: bridge.host,
    port: bridge.port,
    runtimeEnv: resolveBridgeProcessEnvForMcpServer(),
    threadId: params.threadId,
    token: bridge.token,
  });
  process.stderr.write(
    `acp bridge: built "${config.name}" session MCP config for thread "${params.threadId}" (${dynamicTools.length} tools)\n`,
  );
  return config;
}

const ACP_DEFAULT_MODEL: AvailableModel = {
  id: ACP_DEFAULT_MODEL_ID,
  model: ACP_DEFAULT_MODEL_ID,
  displayName: "Agent default",
  description: "Model selection is managed by the connected ACP agent.",
  reasoningDiscovery: "unknown",
  supportedReasoningEfforts: [],
  defaultReasoningEffort: "medium",
  supportedServiceTiers: [],
  isDefault: true,
};

const MODEL_LIST_TIMEOUT_MS = 30_000;
const ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS = 5_000;
const AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE =
  "ACP agent is not authenticated.";

function reasoningSupportFromCli(
  reasoningCli:
    | Pick<AcpBridgeReasoningCli, "supportedLevels" | "defaultLevel">
    | undefined,
):
  | Pick<
      AvailableModel,
      | "reasoningDiscovery"
      | "supportedReasoningEfforts"
      | "defaultReasoningEffort"
    >
  | undefined {
  if (reasoningCli === undefined) {
    return undefined;
  }
  const supportedLevels = reasoningCli.supportedLevels;
  const defaultReasoningEffort =
    reasoningCli.defaultLevel !== undefined &&
    supportedLevels.includes(reasoningCli.defaultLevel)
      ? reasoningCli.defaultLevel
      : supportedLevels.includes("medium")
        ? "medium"
        : supportedLevels[0];
  return {
    reasoningDiscovery: "known",
    supportedReasoningEfforts: reasoningEffortsForLevels(supportedLevels),
    defaultReasoningEffort,
  };
}

function applyReasoningCliToModel(
  model: AvailableModel,
  reasoningCli: AcpBridgeReasoningCli | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromCli(reasoningCli);
  return reasoningSupport === undefined
    ? model
    : {
        ...model,
        ...reasoningSupport,
      };
}

function modelHasNoAdvertisedReasoning(model: AvailableModel): boolean {
  return model.supportedReasoningEfforts.length === 0;
}

function applyNativeReasoningHintToModel(
  model: AvailableModel,
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromCli(nativeReasoning);
  return reasoningSupport === undefined || !modelHasNoAdvertisedReasoning(model)
    ? model
    : {
        ...model,
        ...reasoningSupport,
      };
}

function applyConfiguredReasoningToModel(
  model: AvailableModel,
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel {
  return args.reasoningCli !== undefined
    ? applyReasoningCliToModel(model, args.reasoningCli)
    : applyNativeReasoningHintToModel(model, args.nativeReasoning);
}

function applyConfiguredReasoningToModels(
  models: readonly AvailableModel[],
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel[] {
  return models.map((model) => applyConfiguredReasoningToModel(model, args));
}

function resolveHintReasoningValue(args: {
  hint: Pick<AcpBridgeReasoningCli, "supportedLevels" | "levelValues">;
  reasoningLevel: ReasoningLevel;
}): string | undefined {
  const override = args.hint.levelValues?.[args.reasoningLevel];
  if (override !== undefined) {
    return override;
  }
  return args.hint.supportedLevels.includes(args.reasoningLevel)
    ? args.reasoningLevel
    : undefined;
}

function nativeReasoningToThoughtLevelOption(
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AcpConfigOption | undefined {
  if (nativeReasoning === undefined) {
    return undefined;
  }
  const options = nativeReasoning.supportedLevels.flatMap((level) => {
    const value = resolveHintReasoningValue({
      hint: nativeReasoning,
      reasoningLevel: level,
    });
    return value === undefined
      ? []
      : [
          {
            value,
            name: value,
          },
        ];
  });
  const currentValue =
    nativeReasoning.defaultLevel === undefined
      ? undefined
      : resolveHintReasoningValue({
          hint: nativeReasoning,
          reasoningLevel: nativeReasoning.defaultLevel,
        });
  return {
    id: nativeReasoning.configId,
    category: "thought_level",
    type: "select",
    ...(currentValue !== undefined ? { currentValue } : {}),
    options,
  };
}

function permissionCliArgsForMode(
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: AcpSessionPolicy["permissionMode"],
): string[] {
  if (permissionCli === undefined) {
    return [];
  }
  switch (permissionMode) {
    case "full":
      return permissionCli.full ?? [];
    case "accept-edits":
      return permissionCli.workspaceWrite ?? [];
  }
}

function applyPermissionCliArgs(
  agentArgs: readonly string[],
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: AcpSessionPolicy["permissionMode"],
): string[] {
  const permissionArgs = permissionCliArgsForMode(
    permissionCli,
    permissionMode,
  );
  if (permissionArgs.length === 0) {
    return [...agentArgs];
  }
  const insertAfterArgs = Math.min(
    permissionCli?.insertAfterArgs ?? 0,
    agentArgs.length,
  );
  return [
    ...agentArgs.slice(0, insertAfterArgs),
    ...permissionArgs,
    ...agentArgs.slice(insertAfterArgs),
  ];
}

interface AcpDynamicToolBridge {
  host: string;
  port: number;
  server: Server;
  sockets: Set<Socket>;
  token: string;
}

let cachedModelCatalog: { key: string; catalog: AgentModelCatalog } | null =
  null;
const SESSION_MODEL_DISCOVERY_TTL_MS = 60_000;
let cachedSessionDiscoveredModels: {
  key: string;
  models: AvailableModel[];
  fetchedAt: number;
} | null = null;

function resolveAcpAuthMethodId(
  authMethods: readonly { id: string }[],
  env: Record<string, string | undefined>,
): string | undefined {
  const methodIds = new Set(authMethods.map((method) => method.id));
  if (methodIds.size === 0) {
    return undefined;
  }
  if (env.XAI_API_KEY && methodIds.has("xai.api_key")) {
    return "xai.api_key";
  }
  if (methodIds.has("cached_token")) {
    return "cached_token";
  }
  return undefined;
}

async function authenticateAcpAgent(args: {
  connection: AcpAgentConnection;
  env: Record<string, string | undefined>;
  capabilities: AcpAgentCapabilities;
}): Promise<void> {
  const methodId = resolveAcpAuthMethodId(
    args.capabilities.authMethods,
    args.env,
  );
  if (methodId === undefined) {
    return;
  }
  try {
    await args.connection.request({
      method: "authenticate",
      params: { methodId, _meta: { headless: true } },
      resultSchema: z.unknown(),
      timeoutMs: ACP_AUTHENTICATE_TIMEOUT_MS,
    });
  } catch (error) {
    throw new AcpAuthRequiredError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function loadAgentModelCatalog(
  listCommand: AcpAgentCommandParam,
): Promise<AgentModelCatalog | null> {
  const stdout = await execPortableFile(listCommand.command, listCommand.args, {
    cwd: listCommand.cwd ?? process.cwd(),
    env: buildProviderCliEnv(listCommand.envVars),
    maxBuffer: 1024 * 1024,
    timeout: MODEL_LIST_TIMEOUT_MS,
  }).then(
    ({ stdout }) => stdout,
    (error: unknown) => {
      if (isMissingExecutableError(error)) throw error;
      const output = z
        .object({ stdout: z.string(), stderr: z.string() })
        .safeParse(error);
      if (
        isAuthRequiredModelListError(
          error,
          output.success ? output.data.stdout : "",
          output.success ? output.data.stderr : "",
        )
      ) {
        throw new AcpModelListAuthRequiredError();
      }
      return null;
    },
  );
  const key = JSON.stringify(listCommand);
  if (stdout === null) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" failed\n`,
    );
    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }
  const catalog = buildAgentModelCatalog(parseAgentModelLines(stdout));
  if (!catalog) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" printed no models\n`,
    );
    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }
  cachedModelCatalog = { key, catalog };
  return catalog;
}

let cachedDeclaredSessionOptions: {
  key: string;
  options: ThreadSessionOption[];
  fetchedAt: number;
} | null = null;

function declaredSessionOptionsKey(agent: AcpAgentCommandParam): string {
  return JSON.stringify({ agent });
}

function rememberDeclaredSessionOptions(
  key: string,
  sessionSetup: unknown,
): void {
  const model = createAcpSessionModel({ generation: 1 });
  if (isJsonObject(sessionSetup)) {
    model.applySessionSetup(sessionSetup);
  }
  cachedDeclaredSessionOptions = {
    key,
    options: toThreadSessionOptionsState(model.snapshot().configOptions)
      .options,
    fetchedAt: Date.now(),
  };
}

function freshDeclaredSessionOptions(
  key: string,
): ThreadSessionOption[] | null {
  return cachedDeclaredSessionOptions?.key === key &&
    Date.now() - cachedDeclaredSessionOptions.fetchedAt <
      SESSION_MODEL_DISCOVERY_TTL_MS
    ? cachedDeclaredSessionOptions.options
    : null;
}

const ACP_DISCOVERY_SESSION_DELETE_TIMEOUT_MS = 2_000;
const ACP_DISCOVERY_SESSION_RESTORE_TIMEOUT_MS = 10_000;
const ACP_DISCOVERY_SESSION_CLI_DELETE_TIMEOUT_MS = 15_000;

interface AcpDiscoverySession {
  capabilities: AcpAgentCapabilities;
  sessionId: string;
}

function discoverySessionCliDeleteArgs(args: {
  dialectId: string;
  agentArgs: readonly string[];
  sessionId: string;
}): string[] | null {
  if (
    args.dialectId !== "opencode" ||
    args.agentArgs.at(-1) !== "acp" ||
    !/^[A-Za-z0-9_-]+$/u.test(args.sessionId)
  ) {
    return null;
  }
  return [...args.agentArgs.slice(0, -1), "session", "delete", args.sessionId];
}

async function endDiscoveryConnection(args: {
  connection: AcpAgentConnection;
  agent: AcpAgentCommandParam;
  env: Record<string, string | undefined>;
  dialectId: string;
  session: AcpDiscoverySession | null;
}): Promise<void> {
  const { connection, agent, session } = args;
  const agentDeletes = session?.capabilities.session.delete === true;
  if (session !== null && agentDeletes) {
    await connection
      .request({
        method: "session/delete",
        params: { sessionId: session.sessionId },
        resultSchema: z.unknown(),
        timeoutMs: ACP_DISCOVERY_SESSION_DELETE_TIMEOUT_MS,
      })
      .catch(() => undefined);
  }
  await connection.kill();
  if (session === null || agentDeletes) {
    return;
  }
  const cliArgs = discoverySessionCliDeleteArgs({
    dialectId: args.dialectId,
    agentArgs: agent.args,
    sessionId: session.sessionId,
  });
  if (cliArgs === null) {
    return;
  }
  void execPortableFile(agent.command, cliArgs, {
    cwd: agent.cwd ?? process.cwd(),
    env: args.env,
    maxBuffer: 64 * 1024,
    timeout: ACP_DISCOVERY_SESSION_CLI_DELETE_TIMEOUT_MS,
  }).catch(() => undefined);
}

async function resolveModelListWorkspace(
  cwd: string | undefined,
): Promise<string | undefined> {
  if (cwd === undefined) {
    return undefined;
  }
  const stats = await fs.stat(cwd).catch(() => null);
  return stats?.isDirectory() === true ? cwd : undefined;
}

function inModelListWorkspace(
  params: AcpModelListParams,
  workspace: string | undefined,
): AcpModelListParams {
  if (workspace === undefined) {
    return params;
  }
  const place = (command: AcpAgentCommandParam): AcpAgentCommandParam =>
    command.cwd === undefined ? { ...command, cwd: workspace } : command;
  return {
    ...params,
    ...(params.listCommand === undefined
      ? {}
      : { listCommand: place(params.listCommand) }),
    ...(params.agent === undefined ? {} : { agent: place(params.agent) }),
    ...(params.optionsAgent === undefined
      ? {}
      : { optionsAgent: place(params.optionsAgent) }),
  };
}

async function loadDeclaredSessionOptions(
  agent: AcpAgentCommandParam,
  dialectId: string,
): Promise<ThreadSessionOption[]> {
  const key = declaredSessionOptionsKey(agent);
  const cached = freshDeclaredSessionOptions(key);
  if (cached !== null) {
    return cached;
  }
  const childEnv = buildProviderCliEnv(agent.envVars);
  const connection = createBridgeAgentConnection({
    command: agent.command,
    args: agent.args,
    cwd: agent.cwd ?? process.cwd(),
    env: childEnv,
    recordThreadId: null,
    onResponse: (method, result) => {
      if (method === "session/new") {
        rememberDeclaredSessionOptions(key, result);
      }
    },
    onNotification: () => {},
    onRequest: (_method, _params, responder) => {
      responder.error(-32601, "ACP option discovery does not support requests");
    },
    onExit: () => {},
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutReached = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      void connection.kill();
      reject(
        new Error(
          `ACP option discovery timed out after ${MODEL_LIST_TIMEOUT_MS}ms`,
        ),
      );
    }, MODEL_LIST_TIMEOUT_MS);
  });
  let discoverySession: AcpDiscoverySession | null = null;
  try {
    await Promise.race([
      (async () => {
        const capabilities = await requestAcpInitialize(connection, {
          fsAccess: false,
        });
        await authenticateAcpAgent({
          connection,
          env: childEnv,
          capabilities,
        });
        const newSession = await connection.request({
          method: "session/new",
          params: { cwd: agent.cwd ?? process.cwd(), mcpServers: [] },
          resultSchema: z.unknown(),
        });
        const sessionId = isJsonObject(newSession)
          ? newSession["sessionId"]
          : undefined;
        if (typeof sessionId === "string") {
          discoverySession = { capabilities, sessionId };
        }
      })(),
      timeoutReached,
    ]);
  } catch (error) {
    process.stderr.write(
      `acp bridge: ACP option discovery for "${agent.command}" failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    await endDiscoveryConnection({
      connection,
      agent,
      env: childEnv,
      dialectId,
      session: discoverySession,
    });
  }
  return settleDeclaredSessionOptions(key);
}

function settleDeclaredSessionOptions(key: string): ThreadSessionOption[] {
  const discovered = freshDeclaredSessionOptions(key);
  if (discovered !== null) {
    return discovered;
  }
  cachedDeclaredSessionOptions = { key, options: [], fetchedAt: Date.now() };
  return [];
}

function watchDiscoveryConfigUpdates() {
  const latestBySession = new Map<string, readonly AcpConfigOption[]>();
  let checkForUpdate: (() => void) | undefined;
  let closed = false;
  return {
    record(method: string, params: unknown) {
      if (method !== "session/update") {
        return;
      }
      const notification = acpSessionNotificationParamsSchema.safeParse(params);
      if (
        !notification.success ||
        notification.data.update.sessionUpdate !== "config_option_update"
      ) {
        return;
      }
      const state = acpConfigStateResultSchema.safeParse(
        notification.data.update,
      );
      if (state.success && state.data.configOptions) {
        latestBySession.set(
          notification.data.sessionId,
          state.data.configOptions,
        );
        checkForUpdate?.();
      }
    },
    latest(sessionId: string) {
      return latestBySession.get(sessionId);
    },
    close() {
      closed = true;
      checkForUpdate?.();
    },
    async waitForModelUpdate(
      sessionId: string,
      initialModelIds: ReadonlySet<string>,
      timeoutMs: number,
    ) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, timeoutMs);
        checkForUpdate = () => {
          const options = findAcpModelConfigOption(
            latestBySession.get(sessionId),
          )?.options;
          if (
            closed ||
            (options !== undefined &&
              (options.length !== initialModelIds.size ||
                options.some(({ value }) => !initialModelIds.has(value))))
          ) {
            clearTimeout(timeout);
            resolve();
          }
        };
        checkForUpdate();
      });
      checkForUpdate = undefined;
    },
  };
}

async function loadSessionDiscoveredModels(
  agent: AcpAgentCommandParam,
  dialectId: string,
  selectedModel: string | undefined,
): Promise<AvailableModel[] | null> {
  const key = declaredSessionOptionsKey(agent);
  if (
    selectedModel === undefined &&
    cachedSessionDiscoveredModels?.key === key &&
    Date.now() - cachedSessionDiscoveredModels.fetchedAt <
      SESSION_MODEL_DISCOVERY_TTL_MS
  ) {
    return cachedSessionDiscoveredModels.models;
  }

  const dialect = resolveAcpDialect({ dialectId, command: agent.command });
  const configUpdates = watchDiscoveryConfigUpdates();
  const childEnv = buildProviderCliEnv(agent.envVars);
  const connection = createBridgeAgentConnection({
    command: agent.command,
    args: agent.args,
    cwd: agent.cwd ?? process.cwd(),
    env: childEnv,
    recordThreadId: null,
    onResponse: (method, result) => {
      if (method === "session/new") {
        rememberDeclaredSessionOptions(
          declaredSessionOptionsKey(agent),
          result,
        );
      }
    },
    onNotification: (method, params) => configUpdates.record(method, params),
    onRequest: (_method, _params, responder) => {
      responder.error(-32601, "ACP model discovery does not support requests");
    },
    onExit: () => configUpdates.close(),
  });

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutReached = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      void connection.kill();
      reject(
        new Error(
          `The agent did not answer within ${MODEL_LIST_TIMEOUT_MS / 1000} seconds while bb asked it for its models`,
        ),
      );
    }, MODEL_LIST_TIMEOUT_MS);
  });

  let discoveredCapabilities: AcpAgentCapabilities | null = null;
  let discoverySession: AcpDiscoverySession | null = null;
  try {
    const newSession = await Promise.race([
      (async () => {
        const capabilities = await requestAcpInitialize(connection, {
          fsAccess: false,
        });
        discoveredCapabilities = capabilities;
        await authenticateAcpAgent({
          connection,
          env: childEnv,
          capabilities,
        });
        const created = await connection.request({
          method: "session/new",
          params: { cwd: agent.cwd ?? process.cwd(), mcpServers: [] },
          resultSchema: acpSessionNewResultSchema,
        });
        discoverySession = { capabilities, sessionId: created.sessionId };
        return created;
      })(),
      timeoutReached,
    ]);
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }

    if (dialect.modelCatalogUpdateTimeoutMs !== undefined) {
      const modelOption = findAcpModelConfigOption(newSession.configOptions);
      const initialModelIds = new Set(
        modelOption?.options?.map(({ value }) => value) ??
          newSession.models?.availableModels?.map(({ modelId }) => modelId),
      );
      await configUpdates.waitForModelUpdate(
        newSession.sessionId,
        initialModelIds,
        dialect.modelCatalogUpdateTimeoutMs,
      );
    }
    const configOptions =
      configUpdates.latest(newSession.sessionId) ?? newSession.configOptions;
    const modelOption = findAcpModelConfigOption(configOptions);
    const configOptionModels = buildModelCatalogFromConfigOptions(modelOption);
    const sessionModels = buildModelCatalogFromSessionModels(newSession.models);
    if (configOptionModels.length === 0 && sessionModels.length === 0) {
      return null;
    }

    if (configOptionModels.length === 0) {
      if (selectedModel === undefined) {
        cachedSessionDiscoveredModels = {
          key,
          models: sessionModels,
          fetchedAt: Date.now(),
        };
      }
      return sessionModels;
    }

    const declaredSupport =
      dialect.modelSupportFromSessionModels?.(newSession.models) ??
      new Map<string, AcpNativeModelSupport>();
    const probedSupport = await discoverAcpNativeModelSupport({
      connection,
      sessionId: newSession.sessionId,
      modelOption,
      configOptions,
      selectedModel:
        selectedModel !== undefined && declaredSupport.has(selectedModel)
          ? undefined
          : selectedModel,
    });
    const sessionDescriptions = new Map(
      sessionModels.map((model) => [model.id, model.description]),
    );
    const models = buildModelCatalogFromConfigOptions(
      modelOption,
      new Map([...declaredSupport, ...probedSupport]),
    ).map((model) =>
      model.description === ""
        ? { ...model, description: sessionDescriptions.get(model.id) ?? "" }
        : model,
    );
    if (selectedModel === undefined) {
      cachedSessionDiscoveredModels = { key, models, fetchedAt: Date.now() };
    }
    return models;
  } catch (error) {
    process.stderr.write(
      `acp bridge: ACP-native model discovery for "${agent.command}" failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
    throw withAcpSignInGuidance(error, {
      command: agent.command,
      args: agent.args,
      capabilities: discoveredCapabilities,
    });
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    await endDiscoveryConnection({
      connection,
      agent,
      env: childEnv,
      dialectId,
      session: discoverySession,
    });
    settleDeclaredSessionOptions(declaredSessionOptionsKey(agent));
  }
}

function acpNativeModelSupport(
  configOptions: readonly AcpConfigOption[] | undefined,
): AcpNativeModelSupport {
  return {
    ...buildAcpNativeReasoningSupport(
      findAcpThoughtLevelConfigOption(configOptions),
    ),
    supportedServiceTiers: findAcpFastConfigOption(
      configOptions,
    )?.options?.some((option) => option.value === "true")
      ? [{ id: "fast" }]
      : [],
  };
}

async function discoverAcpNativeModelSupport(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelOption: AcpConfigOption | undefined;
  configOptions: readonly AcpConfigOption[] | undefined;
  selectedModel: string | undefined;
}): Promise<ReadonlyMap<string, AcpNativeModelSupport>> {
  const modelOption = args.modelOption;
  const modelValues = new Set(
    (modelOption?.options ?? []).map((model) => model.value),
  );
  const supportByModel = new Map<string, AcpNativeModelSupport>();
  if (modelOption === undefined || modelValues.size === 0) {
    return supportByModel;
  }
  const currentValue = modelOption.currentValue;
  if (currentValue !== undefined && modelValues.has(currentValue)) {
    supportByModel.set(currentValue, acpNativeModelSupport(args.configOptions));
  }
  const selectedModel = args.selectedModel;
  if (
    selectedModel === undefined ||
    selectedModel === currentValue ||
    !modelValues.has(selectedModel)
  ) {
    return supportByModel;
  }

  const deadline = Date.now() + ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS;
  let probeError: unknown = null;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const configState: AcpConfigStateResult = await args.connection.request({
        method: "session/set_config_option",
        params: {
          sessionId: args.sessionId,
          configId: modelOption.id,
          value: selectedModel,
        },
        resultSchema: acpConfigStateResultSchema,
        timeoutMs: Math.max(1, deadline - Date.now()),
      });
      if (
        findAcpModelConfigOption(configState.configOptions)?.currentValue ===
        selectedModel
      ) {
        supportByModel.set(
          selectedModel,
          acpNativeModelSupport(configState.configOptions),
        );
        break;
      }
    }
  } catch (error) {
    probeError = error;
  }
  await restoreAcpDiscoverySessionConfig({
    connection: args.connection,
    sessionId: args.sessionId,
    modelOption,
    configOptions: args.configOptions,
  });
  if (probeError !== null) {
    throw new Error(
      `ACP-native reasoning discovery for model "${selectedModel}" failed: ${
        probeError instanceof Error ? probeError.message : String(probeError)
      }`,
      { cause: probeError },
    );
  }
  return supportByModel;
}

async function restoreAcpDiscoverySessionConfig(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelOption: AcpConfigOption;
  configOptions: readonly AcpConfigOption[] | undefined;
}): Promise<void> {
  const deadline = Date.now() + ACP_DISCOVERY_SESSION_RESTORE_TIMEOUT_MS;
  const setOption = (configId: string, value: string) =>
    args.connection.request({
      method: "session/set_config_option",
      params: { sessionId: args.sessionId, configId, value },
      resultSchema: acpConfigStateResultSchema,
      timeoutMs: Math.max(1, deadline - Date.now()),
    });
  const startingModel = args.modelOption.currentValue;
  if (startingModel === undefined) {
    return;
  }
  try {
    const restored = await setOption(args.modelOption.id, startingModel);
    for (const option of restored.configOptions ?? []) {
      const startingValue = args.configOptions?.find(
        (starting) => starting.id === option.id,
      )?.currentValue;
      if (
        option.id !== args.modelOption.id &&
        startingValue !== undefined &&
        option.currentValue !== startingValue
      ) {
        await setOption(option.id, startingValue);
      }
    }
  } catch (error) {
    process.stderr.write(
      `acp bridge: restoring the agent's settings after ACP-native reasoning discovery failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

function isMissingExecutableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT" &&
    "syscall" in error &&
    typeof error.syscall === "string" &&
    error.syscall.startsWith("spawn")
  );
}

class AcpAuthRequiredError extends BridgeRecoveryError {
  constructor(message: string) {
    super({
      code: -32000,
      message,
      recovery: { kind: "authRequired", message, retryable: false },
    });
    this.name = "AcpAuthRequiredError";
  }
}

class AcpModelListAuthRequiredError extends AcpAuthRequiredError {
  constructor() {
    super(AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE);
    this.name = "AcpModelListAuthRequiredError";
  }
}

function isAcpAuthRequiredText(...texts: readonly string[]): boolean {
  const text = texts.join("\n");
  return (
    text.includes("Authentication required") &&
    (text.includes("agent login") ||
      text.includes("auth token") ||
      text.includes("api key") ||
      text.includes("login"))
  );
}

function isAuthRequiredModelListError(
  error: unknown,
  stdout: string,
  stderr: string,
): boolean {
  return isAcpAuthRequiredText(
    error instanceof Error ? error.message : String(error),
    stdout,
    stderr,
  );
}

const ACP_AUTH_REQUIRED_ERROR_CODE = -32000;
const ACP_AUTH_REQUIRED_ERROR_MESSAGE = "Authentication required";

function isAcpAuthRequiredResponse(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    error.code === ACP_AUTH_REQUIRED_ERROR_CODE &&
    error.message.startsWith(ACP_AUTH_REQUIRED_ERROR_MESSAGE)
  );
}

function withAcpAuthRequiredRecovery(error: unknown): unknown {
  if (error instanceof AcpAuthRequiredError) return error;
  if (
    error instanceof Error &&
    (isAcpAuthRequiredResponse(error) || isAcpAuthRequiredText(error.message))
  ) {
    return new AcpAuthRequiredError(error.message);
  }
  return error;
}

function withAcpSignInGuidance(
  error: unknown,
  agent: {
    command: string;
    args: readonly string[];
    capabilities: AcpAgentCapabilities | null | undefined;
  },
): unknown {
  const typed = withAcpAuthRequiredRecovery(error);
  if (!(typed instanceof AcpAuthRequiredError)) {
    return error;
  }
  const guidance = agent.capabilities
    ? describeAcpSignIn({
        command: agent.command,
        args: agent.args,
        authMethods: agent.capabilities.authMethods,
      })
    : null;
  return guidance === null
    ? typed
    : new AcpAuthRequiredError(
        `${typed.message.replace(/[\s.!?:;]*$/u, "")}. ${guidance}`,
      );
}

async function resolveAgentLaunchArgs(
  params: AcpSessionParams,
): Promise<{ args: string[]; warning: string | undefined }> {
  const selection = params.modelSelection;
  const agentArgs = applyPermissionCliArgs(
    params.agent.args,
    params.permissionCli,
    params.permissionMode,
  );
  const prefixArgs: string[] = [];
  let warning: string | undefined;

  if (selection && "selectFlag" in selection) {
    let resolved: string | undefined;
    const variantReasoningLevel =
      params.reasoningCli === undefined ? selection.reasoningLevel : undefined;
    if (
      variantReasoningLevel !== undefined ||
      selection.serviceTier === "fast"
    ) {
      const key = JSON.stringify(selection.listCommand);
      const catalog =
        cachedModelCatalog?.key === key
          ? cachedModelCatalog.catalog
          : await loadAgentModelCatalog(selection.listCommand);
      resolved = catalog?.resolveVariant({
        model: selection.model,
        reasoningLevel: variantReasoningLevel,
        serviceTier: selection.serviceTier,
      });
      if (resolved === undefined && variantReasoningLevel !== undefined) {
        warning = `Model "${selection.model}" has no ${variantReasoningLevel} reasoning variant; launching it at its default effort.`;
      }
    }
    prefixArgs.push(selection.selectFlag, resolved ?? selection.model);
  }

  if (
    params.reasoningCli !== undefined &&
    params.launchReasoningLevel !== undefined
  ) {
    const reasoningValue = resolveHintReasoningValue({
      hint: params.reasoningCli,
      reasoningLevel: params.launchReasoningLevel,
    });
    if (reasoningValue !== undefined) {
      prefixArgs.push(params.reasoningCli.flag, reasoningValue);
    } else if (warning === undefined) {
      warning = `Reasoning level "${params.launchReasoningLevel}" is not supported by this ACP agent's launch flag; launching it at its default effort.`;
    }
  }

  return {
    args: [...prefixArgs, ...agentArgs],
    warning,
  };
}

async function selectAcpNativeModel(args: {
  session: AcpThreadSession;
  sessionId: string;
  modelSelection: AcpSessionParams["modelSelection"];
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
}): Promise<void> {
  const selection = args.modelSelection;
  if (!selection || !("modelId" in selection)) {
    return;
  }
  const { session } = args;
  const { configOptions, models } = session.nativeConfig;
  const modelOption = findAcpModelConfigOption(configOptions);
  const availableSessionModels = models?.availableModels ?? [];
  const sessionModelsIncludeSelection = availableSessionModels.some(
    (model) => model.modelId === selection.modelId,
  );
  const shouldSetModel =
    (modelOption && modelOption.currentValue !== selection.modelId) ||
    (!modelOption &&
      sessionModelsIncludeSelection &&
      models?.currentModelId !== selection.modelId);
  if (shouldSetModel) {
    let configState: AcpConfigStateResult | null = null;
    let setModel = !modelOption;
    if (modelOption) {
      try {
        configState = await session.connection.request({
          method: "session/set_config_option",
          params: {
            sessionId: args.sessionId,
            configId: modelOption.id,
            value: selection.modelId,
          },
          resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
      } catch (error) {
        if (!sessionModelsIncludeSelection) {
          throw error;
        }
        setModel = true;
      }
    }
    if (setModel) {
      configState = await session.connection.request({
        method: "session/set_model",
        params: { sessionId: args.sessionId, modelId: selection.modelId },
        resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
        timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
      });
    }
    const current = session.nativeConfig;
    session.nativeConfig = {
      configOptions:
        configState?.configOptions ??
        withAcpConfigValue(
          current.configOptions,
          modelOption?.id,
          selection.modelId,
        ),
      models:
        configState?.models ??
        (current.models && {
          ...current.models,
          currentModelId: selection.modelId,
        }),
    };
  }
  await selectAcpNativeReasoning({
    session,
    sessionId: args.sessionId,
    modelSelection: selection,
    nativeReasoning: args.nativeReasoning,
  });
  await selectAcpNativeServiceTier({
    session,
    sessionId: args.sessionId,
    modelSelection: selection,
  });
}

function withAcpConfigValue(
  configOptions: readonly AcpConfigOption[] | undefined,
  configId: string | undefined,
  value: string,
): readonly AcpConfigOption[] | undefined {
  return configOptions?.map((option) =>
    option.id === configId ? { ...option, currentValue: value } : option,
  );
}

function recordAcpConfigValue(
  session: AcpThreadSession,
  configState: AcpConfigStateResult | null,
  configId: string,
  value: string,
): void {
  session.nativeConfig = {
    ...session.nativeConfig,
    configOptions:
      configState?.configOptions ??
      withAcpConfigValue(session.nativeConfig.configOptions, configId, value),
  };
}

function acpNativeModelDrifted(
  nativeConfig: AcpNativeConfigState,
  modelSelection: AcpSessionParams["modelSelection"],
): boolean {
  if (!modelSelection || !("modelId" in modelSelection)) {
    return false;
  }
  const currentModelId =
    findAcpModelConfigOption(nativeConfig.configOptions)?.currentValue ??
    nativeConfig.models?.currentModelId;
  return (
    currentModelId !== undefined && currentModelId !== modelSelection.modelId
  );
}

async function selectAcpNativeReasoning(args: {
  session: AcpThreadSession;
  sessionId: string;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
}): Promise<void> {
  const reasoningLevel = args.modelSelection.reasoningLevel;
  if (reasoningLevel === undefined) {
    return;
  }
  const thoughtLevelOption =
    findAcpThoughtLevelConfigOption(args.session.nativeConfig.configOptions) ??
    nativeReasoningToThoughtLevelOption(args.nativeReasoning);
  if (!thoughtLevelOption) {
    return;
  }
  const value = acpNativeReasoningLevelToValue(
    reasoningLevel,
    thoughtLevelOption,
  );
  if (value === undefined) {
    return;
  }
  let configState: AcpConfigStateResult | null;
  try {
    configState = await args.session.connection.request({
      method: "session/set_config_option",
      params: {
        sessionId: args.sessionId,
        configId: thoughtLevelOption.id,
        value,
      },
      resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
      timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
    });
  } catch {
    return;
  }
  recordAcpConfigValue(args.session, configState, thoughtLevelOption.id, value);
}

async function selectAcpNativeServiceTier(args: {
  session: AcpThreadSession;
  sessionId: string;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
}): Promise<void> {
  const serviceTier = args.modelSelection.serviceTier;
  if (serviceTier === undefined) {
    return;
  }
  const fastOption = findAcpFastConfigOption(
    args.session.nativeConfig.configOptions,
  );
  const value = serviceTier === "fast" ? "true" : "false";
  if (!fastOption?.options?.some((option) => option.value === value)) {
    return;
  }
  const configState = await args.session.connection.request({
    method: "session/set_config_option",
    params: {
      sessionId: args.sessionId,
      configId: fastOption.id,
      value,
    },
    resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
    timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
  });
  recordAcpConfigValue(args.session, configState, fastOption.id, value);
}

function textWithBbSkillCommandsSpelledOut(
  session: AcpThreadSession,
  item: Extract<PromptInput, { type: "text" }>,
): string {
  const bbSkillNames = new Set(
    (configuredSkillRoots ?? []).flatMap((root) =>
      root.skills.map((skill) => skill.name),
    ),
  );
  if (bbSkillNames.size === 0) {
    return item.text;
  }
  const advertised = new Set(
    session.model.snapshot().commands.map((command) => command.name),
  );
  const mentions = item.mentions
    .flatMap((mention) =>
      mention.resource.kind === "command" &&
      mention.resource.source === "skill" &&
      mention.resource.trigger === "/" &&
      bbSkillNames.has(mention.resource.name) &&
      !advertised.has(mention.resource.name) &&
      item.text.slice(mention.start, mention.end) ===
        `/${mention.resource.name}`
        ? [
            {
              start: mention.start,
              end: mention.end,
              name: mention.resource.name,
            },
          ]
        : [],
    )
    .sort((a, b) => b.start - a.start);
  const firstCharacter = item.text.search(/\S/u);
  let text = item.text;
  let nextStart = text.length;
  for (const mention of mentions) {
    if (mention.end > nextStart) {
      continue;
    }
    const leadsText =
      mention.start === firstCharacter &&
      text.slice(mention.end).trim().length > 0;
    text = `${text.slice(0, mention.start)}Use the bb skill "${mention.name}"${leadsText ? ":" : ""}${text.slice(mention.end)}`;
    nextStart = mention.start;
  }
  return text;
}

function buildPromptContentBlocks(
  session: AcpThreadSession,
  input: PromptInput[],
): AcpContentBlock[] {
  const instructions = session.pendingInstructions;
  if (!instructions) {
    return buildInputContentBlocks(session, input);
  }
  session.pendingInstructions = undefined;
  return [
    {
      type: "text",
      text: `${SYSTEM_INSTRUCTIONS_OPEN_TAG}\n${instructions}\n</system_instructions>`,
    },
    ...buildInputContentBlocks(session, input),
  ];
}

function buildInputContentBlocks(
  session: AcpThreadSession,
  input: PromptInput[],
): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = [];
  for (const item of input) {
    switch (item.type) {
      case "text":
        blocks.push({
          type: "text",
          text: textWithBbSkillCommandsSpelledOut(session, item),
        });
        break;
      case "image":
        blocks.push({ type: "text", text: `[image attachment: ${item.url}]` });
        break;
      case "localImage": {
        if (!session.supportsImageInput) {
          blocks.push({
            type: "text",
            text: `[image attachment on disk: ${item.path}]`,
          });
          break;
        }
        try {
          const data = readFileSync(item.path).toString("base64");
          blocks.push({
            type: "image",
            data,
            mimeType: mimeTypeFromExtension(item.path),
          });
        } catch {
          blocks.push({
            type: "text",
            text: `[unreadable image attachment: ${item.path}]`,
          });
        }
        break;
      }
      case "localFile":
        blocks.push({
          type: "resource_link",
          uri: `file://${item.path}`,
          name: item.name ?? basename(item.path),
        });
        break;
    }
  }

  return blocks;
}

function findOptionIdByKinds(
  options: AcpPermissionOption[],
  kinds: AcpPermissionOption["kind"][],
): string | undefined {
  for (const kind of kinds) {
    const option = options.find((candidate) => candidate.kind === kind);
    if (option) {
      return option.optionId;
    }
  }
  return undefined;
}

function pickPermissionOptionId(
  options: AcpPermissionOption[],
  decision: "allow_once" | "allow_for_session" | "deny",
): string | undefined {
  switch (decision) {
    case "allow_once":
      return findOptionIdByKinds(options, ["allow_once", "allow_always"]);
    case "allow_for_session":
      return findOptionIdByKinds(options, ["allow_once", "allow_always"]);
    case "deny":
      return findOptionIdByKinds(options, ["reject_once", "reject_always"]);
  }
}

function answerWithoutUser(
  session: AcpThreadSession,
  responder: AcpAgentRequestResponder,
  cause: UnansweredInteractionCause,
): void {
  sendThreadDeltas(session.bbThreadId, [
    unansweredInteractionWarning({ cause, answer: { kind: "error" } }),
  ]);
  responder.error(
    cause.kind === "unshowable-request" ? -32602 : -32603,
    unansweredInteractionErrorMessage(cause),
  );
}

function runtimeErrorCause(error: unknown): UnansweredInteractionCause {
  return {
    kind: "runtime-error",
    message: error instanceof Error ? error.message : String(error),
  };
}

function respondPermission(
  session: AcpThreadSession,
  pending: PendingAcpPermission,
  decision: "allow_once" | "allow_for_session" | "deny",
): void {
  const optionId = pickPermissionOptionId(pending.options, decision);
  if (optionId === undefined) {
    answerWithoutUser(session, pending.responder, {
      kind: "unmappable-answer",
      detail: `the agent offered no option for ${decision.replaceAll("_", " ")}`,
    });
    return;
  }
  pending.responder.result({ outcome: { outcome: "selected", optionId } });
}

function withdrawPendingQuestions(
  session: AcpThreadSession,
  detail: string,
): void {
  const cause: UnansweredInteractionCause = { kind: "withdrawn", detail };
  const permissions = [...session.pendingPermissions];
  const elicitations = [...session.pendingElicitations];
  session.pendingPermissions.clear();
  session.pendingElicitations.clear();
  for (const pending of permissions) {
    answerWithoutUser(session, pending.responder, cause);
    pending.withdrawal.abort();
  }
  for (const [responder, withdrawal] of elicitations) {
    answerWithoutUser(session, responder, cause);
    withdrawal.abort();
  }
}

function cancelPendingPermissions(session: AcpThreadSession): void {
  const permissions = [...session.pendingPermissions];
  const elicitations = [...session.pendingElicitations];
  session.pendingPermissions.clear();
  session.pendingElicitations.clear();
  for (const pending of permissions) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });
    pending.withdrawal.abort();
  }
  for (const [responder, withdrawal] of elicitations) {
    responder.result({ action: "cancel" });
    withdrawal.abort();
  }
}

const COMPACTION_QUESTION_CAUSE: UnansweredInteractionCause = {
  kind: "unshowable-request",
  detail: "the agent asked while bb was compacting the conversation",
};

function handleElicitationRequest(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  if (session.stopping || session.cancelRequested) {
    responder.result({ action: "cancel" });
    return;
  }
  if (session.activePromptKind === "compaction") {
    answerWithoutUser(session, responder, COMPACTION_QUESTION_CAUSE);
    return;
  }
  const plan = planAcpElicitation(params, {
    descriptionIsHeading:
      session.dialect.elicitationDescriptionIsHeading === true,
  });
  if (plan.kind === "unsupported") {
    answerWithoutUser(session, responder, {
      kind: "unshowable-request",
      detail: plan.reason,
    });
    return;
  }
  if (session.activePromptKind === null) {
    openAgentTurn(session);
  }
  const withdrawal = new AbortController();
  session.pendingElicitations.set(responder, withdrawal);
  releaseHeldSteerCancel(session);
  void sendRuntimeRequest(
    BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
    {
      providerThreadId: session.providerThreadId,
      threadId: session.bbThreadId,
      turnId: null,
      payload: plan.payload,
    },
    withdrawal.signal,
  )
    .then((result) => {
      if (!session.pendingElicitations.delete(responder)) {
        return;
      }
      const resolution =
        userQuestionPendingInteractionResolutionSchema.safeParse(result);
      if (!resolution.success) {
        answerWithoutUser(session, responder, {
          kind: "unreadable-resolution",
        });
        return;
      }
      const response = plan.toResponse(resolution.data);
      if ("unmappable" in response) {
        answerWithoutUser(session, responder, {
          kind: "unmappable-answer",
          detail: response.unmappable,
        });
        return;
      }
      responder.result(response);
    })
    .catch((error: unknown) => {
      if (!session.pendingElicitations.delete(responder)) {
        return;
      }
      answerWithoutUser(session, responder, runtimeErrorCause(error));
    });
}

function handleNativeQuestionRequest(
  session: AcpThreadSession,
  nativeQuestion: AcpNativeQuestion,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const elicitation = nativeQuestion.toElicitation(params);
  if (elicitation === null) {
    answerWithoutUser(session, responder, {
      kind: "unshowable-request",
      detail: `bb could not read the agent's ${nativeQuestion.method} request`,
    });
    return;
  }
  const answer = (response: AcpElicitationResponse) =>
    responder.result(nativeQuestion.toResponse(params, response));
  handleElicitationRequest(session, elicitation, {
    result: (value) => answer(readAcpElicitationResponse(value)),
    error: () => answer({ action: "cancel" }),
  });
}

function isNonFileToolKind(kind: AcpToolKind | undefined): boolean {
  return (
    kind === "execute" ||
    kind === "fetch" ||
    kind === "search" ||
    kind === "think" ||
    kind === "switch_mode"
  );
}

function handlePermissionRequest(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const parsed = acpRequestPermissionParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid session/request_permission params");
    return;
  }

  if (session.stopping || session.cancelRequested) {
    responder.result({ outcome: { outcome: "cancelled" } });
    return;
  }
  if (session.activePromptKind === "compaction") {
    answerWithoutUser(session, responder, COMPACTION_QUESTION_CAUSE);
    return;
  }

  const toolCall = parsed.data.toolCall;
  const sameSession =
    session.providerThreadId !== "" &&
    parsed.data.sessionId === session.providerThreadId;
  if (sameSession && isJsonObject(params)) {
    session.translator.noteDroppedDiff(
      session.bbThreadId,
      params["toolCall"],
      toolCall,
    );
  }
  const bound =
    sameSession && toolCall?.toolCallId !== undefined
      ? session.translator.notePermissionToolCall(session.bbThreadId, {
          toolCallId: toolCall.toolCallId,
          ...(toolCall.content !== undefined
            ? { content: toolCall.content }
            : {}),
          ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
          ...(toolCall.kind !== undefined ? { kind: toolCall.kind } : {}),
          ...(toolCall.rawKind !== undefined
            ? { rawKind: toolCall.rawKind }
            : {}),
          ...(toolCall.locations !== undefined
            ? { locations: toolCall.locations }
            : {}),
          ...(toolCall.rawInput !== undefined
            ? { rawInput: toolCall.rawInput }
            : {}),
          ...(toolCall.rawOutput !== undefined
            ? { rawOutput: toolCall.rawOutput }
            : {}),
        })
      : toolCall?.toolCallId !== undefined
        ? { toolCallId: toolCall.toolCallId, event: undefined }
        : undefined;
  const pending: PendingAcpPermission = {
    responder,
    options: parsed.data.options,
    withdrawal: new AbortController(),
  };

  const normalizedToolCall =
    toolCall?.toolCallId !== undefined && bound !== undefined
      ? {
          toolCallId: bound.toolCallId,
          ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
          ...(toolCall.kind !== undefined ? { kind: toolCall.kind } : {}),
          ...(toolCall.rawKind !== undefined
            ? { rawKind: toolCall.rawKind }
            : {}),
          ...(toolCall.content !== undefined
            ? { content: toolCall.content }
            : {}),
          ...(toolCall.rawInput !== undefined
            ? { rawInput: toolCall.rawInput }
            : {}),
          ...(toolCall.locations !== undefined
            ? { locations: toolCall.locations }
            : {}),
          startedToolCall: bound.event,
          injectedTool: sameSession
            ? session.translator.getInjectedToolBinding(
                session.bbThreadId,
                bound.toolCallId,
              )
            : undefined,
        }
      : undefined;

  const payload = buildAcpPermissionInteractionPayload({
    toolCall: normalizedToolCall,
    options: parsed.data.options,
    cwd: session.cwd,
    classifyToolCall: session.dialect.classifyToolCall,
  });
  const file = bound?.fileApproval;
  const fileSubject =
    payload.kind === "approval" && payload.subject.kind === "file_change"
      ? payload.subject
      : undefined;
  const knownNonFile = !fileSubject && isNonFileToolKind(toolCall?.kind);
  const requiresAllowOnce = !sameSession || !knownNonFile;
  if (
    requiresAllowOnce &&
    !pending.options.some((option) => option.kind === "allow_once")
  ) {
    const reject = pending.options.find(
      (option) => option.kind === "reject_once",
    );
    responder.result({
      outcome: reject
        ? { outcome: "selected", optionId: reject.optionId }
        : { outcome: "cancelled" },
    });
    return;
  }
  if (
    sameSession &&
    (session.policy.permissionMode === "full" ||
      namesSessionBridgeTool(session, toolCall))
  ) {
    respondPermission(session, pending, "allow_once");
    return;
  }
  const currentGrantKey = () => {
    if (!sameSession || !toolCall?.toolCallId?.trim()) return null;
    if (knownNonFile) return acpSessionGrantKey(payload);
    if (!fileSubject) return null;
    return file?.grantKey(fileSubject.writeScope) ?? null;
  };
  const grantKey = currentGrantKey();
  if (
    grantKey === null &&
    requiresAllowOnce &&
    payload.kind === "approval" &&
    payload.availableDecisions.includes("allow_once")
  ) {
    payload.availableDecisions = payload.availableDecisions.filter(
      (decision) => decision !== "allow_for_session",
    );
  }
  if (
    grantKey !== null &&
    (session.sessionGrants.has(grantKey) ||
      (file && acceptsWorkspaceEdit(session, payload, file.paths)))
  ) {
    respondPermission(session, pending, "allow_once");
    return;
  }
  if (session.activePromptKind === null) {
    openAgentTurn(session);
    if (file && toolCall?.toolCallId !== undefined) {
      session.translator.retainPendingFileApproval(
        session.bbThreadId,
        toolCall.toolCallId,
        file,
      );
    }
  }
  session.pendingPermissions.add(pending);
  releaseHeldSteerCancel(session);
  void sendRuntimeRequest(
    BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
    {
      providerThreadId: session.providerThreadId,
      threadId: session.bbThreadId,
      turnId: null,
      payload,
    },
    pending.withdrawal.signal,
  )
    .then((result) => {
      if (!session.pendingPermissions.delete(pending)) {
        return;
      }
      const resolution = pendingInteractionResolutionSchema.safeParse(result);
      const response = resolution.success
        ? resolveAcpPermissionDecision({
            payload,
            resolution: resolution.data,
          })
        : null;
      if (response === null) {
        answerWithoutUser(session, pending.responder, {
          kind: "unreadable-resolution",
        });
        return;
      }
      if (
        response.decision === "allow_for_session" &&
        grantKey !== null &&
        currentGrantKey() === grantKey
      ) {
        session.sessionGrants.add(grantKey);
      }
      respondPermission(session, pending, response.decision);
    })
    .catch((error: unknown) => {
      if (!session.pendingPermissions.delete(pending)) {
        return;
      }
      answerWithoutUser(session, pending.responder, runtimeErrorCause(error));
    });
}

function namesSessionBridgeTool(
  session: AcpThreadSession,
  toolCall: { name?: string; kind?: AcpToolKind } | undefined,
): boolean {
  if (
    toolCall?.name === undefined ||
    (toolCall.kind !== undefined && toolCall.kind !== "other")
  ) {
    return false;
  }
  const name = toolCall.name;
  const tools = session.construction.dynamicTools ?? [];
  return [
    ...tools,
    ...bridgeProxyTools(
      planBridgeToolListing(tools, session.construction.deferBridgeTools),
    ),
  ].some(
    (tool) =>
      name === `mcp_${ACP_BRIDGE_MCP_SERVER_NAME}_${tool.name}` ||
      name === `mcp__${ACP_BRIDGE_MCP_SERVER_NAME}__${tool.name}`,
  );
}

function acceptsWorkspaceEdit(
  session: AcpThreadSession,
  payload: ReturnType<typeof buildAcpPermissionInteractionPayload>,
  paths: Iterable<string>,
): boolean {
  if (
    session.policy.permissionMode !== "accept-edits" ||
    payload.kind !== "approval" ||
    payload.subject.kind !== "file_change"
  ) {
    return false;
  }
  const writeScope = payload.subject.writeScope;
  return (
    typeof writeScope === "string" &&
    isPathInsideRoots(writeScope, session.policy.workspaceWriteRoots) &&
    [...paths].every((path) =>
      isPathInsideRoots(path, session.policy.workspaceWriteRoots),
    )
  );
}

function isPathInsideRoots(targetPath: string, roots: string[]): boolean {
  const resolvedTarget = resolve(targetPath);
  return roots.some((root) => {
    const relativePath = relative(resolve(root), resolvedTarget);
    return (
      relativePath === "" ||
      (!relativePath.startsWith("..") && !isAbsolute(relativePath))
    );
  });
}

function sliceFileContent(
  content: string,
  line: number | null | undefined,
  limit: number | null | undefined,
): string {
  if (line == null && limit == null) {
    return content;
  }
  const lines = content.split("\n");
  const startIndex = line == null ? 0 : Math.max(0, line - 1);
  const endIndex = limit == null ? lines.length : startIndex + limit;
  return lines.slice(startIndex, endIndex).join("\n");
}

async function handleFsReadTextFile(
  params: unknown,
  responder: AcpAgentRequestResponder,
): Promise<void> {
  const parsed = acpReadTextFileParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/read_text_file params");
    return;
  }
  try {
    const content = await fs.readFile(parsed.data.path, "utf8");
    responder.result({
      content: sliceFileContent(content, parsed.data.line, parsed.data.limit),
    });
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function handleFsWriteTextFile(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): Promise<void> {
  const parsed = acpWriteTextFileParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/write_text_file params");
    return;
  }

  if (
    session.policy.permissionMode === "accept-edits" &&
    !isPathInsideRoots(parsed.data.path, session.policy.workspaceWriteRoots)
  ) {
    responder.error(
      -32000,
      `File writes outside the thread's folders are denied by BB's accept-edits permission mode: ${parsed.data.path}`,
    );
    return;
  }

  try {
    let oldText: string | undefined;
    try {
      oldText = await fs.readFile(parsed.data.path, "utf8");
    } catch {
      oldText = undefined;
    }
    await fs.mkdir(dirname(parsed.data.path), { recursive: true });
    await fs.writeFile(parsed.data.path, parsed.data.content, "utf8");

    emitForSession(session, ACP_FS_WRITE_METHOD, {
      threadId: session.bbThreadId,
      path: parsed.data.path,
      kind: oldText === undefined ? "add" : "update",
      ...(oldText === undefined ? {} : { oldText }),
      content: parsed.data.content,
    });
    responder.result({});
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function liveSessionForThread(
  bbThreadId: string,
): AcpThreadSession | undefined {
  const session = sessionsByBbThreadId.get(bbThreadId);
  if (!session || session.stopping || session.providerThreadId === "") {
    return undefined;
  }
  return session;
}

function releaseThreadSlot(
  bbThreadId: string,
  intent: "interrupt" | "release",
): void {
  const slot = slotsByBbThreadId.get(bbThreadId);
  if (slot === undefined) {
    return;
  }
  slot.released = true;
  slotsByBbThreadId.delete(bbThreadId);
  if (slot.turnRebuild !== undefined && intent === "interrupt") {
    emitForSession(slot.turnRebuild.replaced, ACP_TURN_COMPLETED_METHOD, {
      threadId: bbThreadId,
      stopReason: "cancelled",
    });
  }
}

function claimThreadSlot(bbThreadId: string): AcpThreadSlot {
  releaseThreadSlot(bbThreadId, "interrupt");
  const slot: AcpThreadSlot = {
    released: false,
    startingTurn: false,
    turnRebuild: undefined,
  };
  slotsByBbThreadId.set(bbThreadId, slot);
  return slot;
}

function releasedDuringConstruction(bbThreadId: string): Error {
  return new Error(
    `ACP session for thread "${bbThreadId}" was released during construction`,
  );
}

function removeSession(session: AcpThreadSession): void {
  for (const controller of session.pendingToolCalls) controller.abort();
  if (sessionsByBbThreadId.get(session.bbThreadId) === session) {
    sessionsByBbThreadId.delete(session.bbThreadId);
  }
  if (
    bbThreadIdByProviderThreadId.get(session.providerThreadId) ===
    session.bbThreadId
  ) {
    bbThreadIdByProviderThreadId.delete(session.providerThreadId);
  }
}

function getSessionByProviderThreadId(
  providerThreadId: string,
): AcpThreadSession | undefined {
  const bbThreadId = bbThreadIdByProviderThreadId.get(providerThreadId);
  return bbThreadId ? sessionsByBbThreadId.get(bbThreadId) : undefined;
}

type AcpSessionStartRequest =
  | { kind: "start"; params: AcpSessionParams }
  | {
      kind: "resume";
      params: AcpSessionParams;
      resumeProviderThreadId: string;
      continuesTurn: boolean;
      instructionsPending: boolean;
    }
  | {
      kind: "fork";
      params: AcpSessionParams;
      sourceProviderThreadId: string;
    };

function fileCreatedSince(
  path: string,
  sinceMs: number | undefined,
): boolean | undefined {
  if (sinceMs === undefined) {
    return undefined;
  }
  try {
    const { birthtimeMs } = statSync(path);
    return birthtimeMs > 0 ? birthtimeMs >= sinceMs : undefined;
  } catch {
    return undefined;
  }
}

function dialectLaunchEnv(
  dialectId: string,
  permissionMode: AcpSessionParams["permissionMode"],
): Record<string, string> {
  if (dialectId !== "opencode") {
    return {};
  }
  const outsideEdits = permissionMode === "full" ? "allow" : "ask";
  return {
    OPENCODE_CLIENT: "acp",
    OPENCODE_ENABLE_QUESTION_TOOL: "false",
    OPENCODE_PERMISSION: JSON.stringify({
      edit: "allow",
      bash: outsideEdits,
      webfetch: outsideEdits,
      external_directory: outsideEdits,
    }),
  };
}

function additionalSessionDirectories(
  params: AcpSessionParams,
  capabilities: AcpAgentCapabilities,
): { additionalDirectories?: string[] } {
  const directories = params.additionalDirectories.filter(
    (root) => root !== params.cwd,
  );
  return directories.length > 0 && capabilities.session.additionalDirectories
    ? { additionalDirectories: directories }
    : {};
}

async function startAgentSession(
  request: AcpSessionStartRequest,
  slot: AcpThreadSlot,
): Promise<AcpThreadSession> {
  const params = request.params;
  const bbThreadId = params.threadId;

  const existing = sessionsByBbThreadId.get(bbThreadId);
  if (existing) {
    await stopSession(existing);
  }
  if (slot.released) {
    throw releasedDuringConstruction(bbThreadId);
  }

  const dialect = resolveAcpDialect({
    ...(params.dialectId === undefined ? {} : { dialectId: params.dialectId }),
    command: params.agent.command,
  });
  const translator = createAcpDeltaTranslator({
    cwd: params.cwd,
    dialect,
    fileCreatedThisTurn: (path) =>
      fileCreatedSince(path, session.turnStartedAtMs),
  });
  translator.configureInjectedTools(
    [
      ...(params.dynamicTools ?? []),
      ...bridgeProxyTools(
        planBridgeToolListing(
          params.dynamicTools ?? [],
          params.deferBridgeTools,
        ),
      ),
    ].map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );
  const deferredEmits: {
    method: string;
    params: Record<string, unknown>;
    sessionId: string | undefined;
    rawUpdate: unknown;
  }[] = [];
  const emitStartNotification: AcpDeferredStartEmitter = (
    method,
    notificationParams,
    sessionId,
    rawUpdate,
  ) => {
    deferredEmits.push({
      method,
      params: notificationParams,
      sessionId,
      rawUpdate,
    });
  };

  const launch = await resolveAgentLaunchArgs(params);
  if (slot.released) {
    throw releasedDuringConstruction(bbThreadId);
  }
  if (launch.warning) {
    emitStartNotification(ACP_WARNING_METHOD, {
      threadId: bbThreadId,
      summary: launch.warning,
    });
  }
  const agentLabel = [params.agent.command, ...params.agent.args].join(" ");
  let session: AcpThreadSession;
  const childEnv = buildProviderCliEnv({
    ...params.envVars,
    ...dialectLaunchEnv(dialect.id, params.permissionMode),
  });
  const connection = createBridgeAgentConnection({
    command: params.agent.command,
    args: launch.args,
    cwd: params.cwd,
    env: childEnv,
    recordThreadId: bbThreadId,
    requestMethods: [
      ...ACP_CORE_CLIENT_REQUEST_METHODS,
      ...(dialect.clientRequestMethods ?? []),
      ...(dialect.nativeQuestion === undefined
        ? []
        : [dialect.nativeQuestion.method]),
    ],
    onResponse: (method, result) => noteAgentResponse(session, method, result),
    onNotification: (method, notificationParams) =>
      handleAgentNotification(session, method, notificationParams),
    onRequest: (method, requestParams, responder) =>
      handleAgentRequest(session, method, requestParams, responder),
    isSessionIdle: () => session.activePromptKind === null,
    onExit: (info) => {
      const wasCurrent = sessionsByBbThreadId.get(bbThreadId) === session;
      cancelPendingPermissions(session);
      if (!wasCurrent || session.stopping || session.providerThreadId === "") {
        removeSession(session);
        return;
      }
      acceptUnansweredSteers(session);
      if (!connection.exitedCleanlyWhileIdle) {
        emitSessionError(
          session,
          `ACP agent "${agentLabel}" exited unexpectedly` +
            `${info.code !== null ? ` (code ${info.code})` : ""}` +
            `${info.stderrTail ? `: ${info.stderrTail}` : ""}`,
        );
      }
      setActivePromptKind(session, null);
    },
  });
  session = {
    bbThreadId,
    slot,
    construction: params,
    nativeConfig: { configOptions: undefined, models: undefined },
    providerThreadId: "",
    cwd: params.cwd,
    dialect,
    translator,
    connection,
    model: createAcpSessionModel({ generation: 1 }),
    promptWorkOpen: false,
    agentTurnQuietTimer: undefined,
    agentUpdateCount: 0,
    turnOutputCount: 0,
    publishedThreadState: new Map(),
    capabilities: undefined,
    supportsImageInput: false,
    supportsLoadSession: false,
    policy: {
      permissionMode: params.permissionMode,
      workspaceWriteRoots: params.workspaceWriteRoots,
    },
    pendingInstructions: params.instructions,
    activePromptKind: null,
    compactionAgentMessage: "",
    compactionUpdateOutcome: undefined,
    openAgentCompactionIds: new Set(),
    finishedAgentCompactionIds: new Set(),
    openExtensionCompactionIds: new Map(),
    awaitingLateCompactionReport: false,
    queuedInputs: [],
    steering: undefined,
    steersInFlight: new Map(),
    promptOptions: undefined,
    promptRequestPending: false,
    cancelRequested: false,
    steerCancelHeld: false,
    followUpStarting: false,
    turnStartedAtMs: undefined,
    rebuildBeforeNextPrompt: null,
    loading: false,
    loadingSessionId: undefined,
    pendingLoadUsageUpdate: undefined,
    grokContextWindowSize: undefined,
    promptUsageTotal: null,
    stopping: false,
    disposal: undefined,
    turnSettled: undefined,
    pendingPermissions: new Set(),
    sessionGrants: new Set(),
    pendingElicitations: new Map(),
    pendingToolCalls: new Set(),
    deferStartEmit: emitStartNotification,
    awaitingFirstPrompt: true,
  };
  sessionsByBbThreadId.set(bbThreadId, session);

  try {
    const capabilities = await requestAcpInitialize(connection, {
      fsAccess: true,
      elicitation: true,
    });
    session.capabilities = capabilities;
    session.steering = capabilities.steering
      ? SESSION_STEERING
      : dialect.steering?.(capabilities);
    await authenticateAcpAgent({
      connection,
      env: childEnv,
      capabilities,
    });
    session.supportsImageInput = capabilities.prompt.image;
    const supportsLoadSession = capabilities.session.load;
    const supportsFork = capabilities.session.fork;
    if (request.kind === "fork" && !supportsFork) {
      throw new Error(
        `ACP agent "${agentLabel}" does not advertise session/fork support.`,
      );
    }
    session.supportsLoadSession =
      supportsLoadSession || capabilities.session.resume;
    const mcpServers = await buildSessionMcpServers({
      params,
      env: childEnv,
      capabilities,
      warn: (summary) =>
        emitStartNotification(ACP_WARNING_METHOD, {
          threadId: bbThreadId,
          summary,
        }),
    });

    let sessionId: string | undefined;
    let loadedConfigOptions: readonly AcpConfigOption[] | undefined;
    let loadedModels: AcpSessionModels | undefined;
    let createdFreshSession = false;
    let forkHandoffProviderThreadId: string | undefined;
    if (request.kind === "fork") {
      const source = getSessionByProviderThreadId(
        request.sourceProviderThreadId,
      );
      const handoffSource =
        source !== undefined &&
        !source.stopping &&
        !source.connection.exited &&
        source.capabilities?.session.fork === true &&
        source.capabilities.session.close === true &&
        (capabilities.session.resume || supportsLoadSession)
          ? source
          : undefined;
      const forkedSession = await (
        handoffSource?.connection ?? connection
      ).request({
        method: "session/fork",
        params: {
          sessionId: request.sourceProviderThreadId,
          cwd: params.cwd,
          mcpServers: handoffSource === undefined ? mcpServers : [],
          ...additionalSessionDirectories(params, capabilities),
        },
        resultSchema: acpSessionForkResultSchema,
        timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
      });
      if (
        forkedSession.sessionId === request.sourceProviderThreadId ||
        getSessionByProviderThreadId(forkedSession.sessionId) !== undefined
      ) {
        throw new Error(
          `ACP agent "${agentLabel}" returned an active session ID for session/fork.`,
        );
      }
      loadedConfigOptions = forkedSession.configOptions;
      loadedModels = forkedSession.models;
      if (handoffSource === undefined) {
        sessionId = forkedSession.sessionId;
        rememberGrokContextWindow(session, forkedSession.models);
      } else {
        forkHandoffProviderThreadId = forkedSession.sessionId;
        await handoffSource.connection.request({
          method: "session/close",
          params: { sessionId: forkedSession.sessionId },
          resultSchema: z.unknown(),
          timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
        });
      }
    }
    const resumeProviderThreadId =
      request.kind === "resume"
        ? request.resumeProviderThreadId
        : forkHandoffProviderThreadId;
    if (
      resumeProviderThreadId !== undefined &&
      (capabilities.session.resume || supportsLoadSession)
    ) {
      const restoreMethod = capabilities.session.resume
        ? "session/resume"
        : "session/load";
      session.loading = true;
      session.loadingSessionId = resumeProviderThreadId;
      session.pendingLoadUsageUpdate = undefined;
      session.model.beginReplay();
      try {
        const configState = await connection.request({
          method: restoreMethod,
          params: {
            sessionId: resumeProviderThreadId,
            cwd: params.cwd,
            mcpServers,
            ...additionalSessionDirectories(params, capabilities),
          },
          resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
          timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
        });
        if (configState?.configOptions !== undefined) {
          loadedConfigOptions = configState.configOptions;
        }
        if (configState?.models !== undefined) {
          loadedModels = configState.models;
        }
        rememberGrokContextWindow(session, configState?.models);
        sessionId = resumeProviderThreadId;
      } catch (error) {
        if (isAcpAuthRequiredResponse(error) || request.kind === "fork") {
          throw error;
        }
        sessionId = undefined;
        session.loading = false;
        session.loadingSessionId = undefined;
        session.pendingLoadUsageUpdate = undefined;
      } finally {
        session.model.endReplay();
      }
    }

    if (sessionId === undefined) {
      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;
      const systemPromptParams = params.instructions
        ? dialect.systemPromptParams?.(params.instructions, capabilities)
        : undefined;
      const newSession = await connection.request({
        method: "session/new",
        params: {
          cwd: params.cwd,
          mcpServers,
          ...additionalSessionDirectories(params, capabilities),
          ...systemPromptParams,
        },
        resultSchema: acpSessionNewResultSchema,
        timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
      });
      if (systemPromptParams !== undefined) {
        session.pendingInstructions = undefined;
      }
      sessionId = newSession.sessionId;
      createdFreshSession = true;
      rememberGrokContextWindow(session, newSession.models);
      session.nativeConfig = {
        configOptions: newSession.configOptions,
        models: newSession.models,
      };
      await selectAcpNativeModel({
        session,
        sessionId,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      if (request.kind === "resume") {
        emitStartNotification(ACP_WARNING_METHOD, {
          threadId: bbThreadId,
          summary: `${agentLabel} could not restore the previous session; continuing in a fresh session without in-agent history.`,
        });
      }
    } else {
      session.nativeConfig = {
        configOptions: loadedConfigOptions,
        models: loadedModels,
      };
      const instructionsStillPending =
        request.kind === "resume" &&
        request.instructionsPending &&
        params.instructions !== undefined &&
        dialect.systemPromptParams?.(params.instructions, capabilities) ===
          undefined;
      if (!instructionsStillPending) {
        session.pendingInstructions = undefined;
      }
      await selectAcpNativeModel({
        session,
        sessionId,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      const loadUsageUpdate = session.pendingLoadUsageUpdate;
      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;
      if (loadUsageUpdate) {
        emitStartNotification(ACP_UPDATE_METHOD, {
          threadId: session.bbThreadId,
          update: loadUsageUpdate,
        });
      }
    }

    if (session.stopping) {
      throw releasedDuringConstruction(bbThreadId);
    }
    if (
      dialect.id === "opencode" &&
      openCodeUsesSessionPermissions(capabilities.agentInfo?.version)
    ) {
      await applyOpenCodeSessionPermissions({
        agentCommand: params.agent.command,
        agentArgs: params.agent.args,
        cwd: params.cwd,
        env: childEnv,
        sessionId,
        permissionMode: params.permissionMode,
      });
    }
    if (connection.exited) {
      throw new Error(
        `ACP agent "${agentLabel}" exited while its session was being set up`,
      );
    }
    session.providerThreadId = sessionId;
    bbThreadIdByProviderThreadId.set(sessionId, bbThreadId);
    sendNotification(BRIDGE_NOTIFICATION_METHODS.threadIdentity, {
      threadId: bbThreadId,
      providerThreadId: sessionId,
      sessionRestorable: session.supportsLoadSession,
    });
    if (request.kind !== "resume" || !request.continuesTurn) {
      sendThreadDeltas(bbThreadId, [{ kind: "session.reset" }]);
    }
    publishSessionSnapshot(session);
    if (createdFreshSession) {
      emitGrokContextWindow(session, 0);
    }
    session.deferStartEmit = undefined;
    for (const deferred of deferredEmits) {
      if (
        deferred.sessionId !== undefined &&
        deferred.sessionId !== sessionId
      ) {
        continue;
      }
      if (deferred.method === ACP_UPDATE_METHOD) {
        emitSessionUpdate(
          session,
          deferred.params["update"],
          deferred.rawUpdate ?? deferred.params["update"],
        );
      } else {
        emitForSession(session, deferred.method, deferred.params);
      }
    }
    deferredEmits.length = 0;
    unrestoredThreads.delete(bbThreadId);
    return session;
  } catch (error) {
    session.stopping = true;
    session.deferStartEmit = undefined;
    await connection.kill();
    removeSession(session);
    throw withAcpSignInGuidance(error, {
      command: params.agent.command,
      args: params.agent.args,
      capabilities: session.capabilities,
    });
  }
}

function stopSession(
  session: AcpThreadSession,
  cancelTimeoutMs = THREAD_STOP_CANCEL_TIMEOUT_MS,
): Promise<void> {
  session.disposal ??= interruptSession(session, cancelTimeoutMs);
  return session.disposal;
}

async function interruptSession(
  session: AcpThreadSession,
  cancelTimeoutMs: number,
): Promise<void> {
  session.stopping = true;
  dropUnsentTurnInputs(
    session,
    "ACP session stopped before the steer was sent",
  );
  cancelPendingPermissions(session);

  if (session.activePromptKind !== null && !session.connection.exited) {
    session.connection.notify("session/cancel", {
      sessionId: session.providerThreadId,
    });
    if (session.turnSettled) {
      await Promise.race([
        session.turnSettled,
        new Promise<void>((resolveTimeout) =>
          setTimeout(resolveTimeout, cancelTimeoutMs),
        ),
      ]);
    }
  }
  settleInterruptedPrompt(session);

  await session.connection.kill();
  removeSession(session);
}

function settleInterruptedPrompt(session: AcpThreadSession): void {
  switch (session.activePromptKind) {
    case "turn":
      finishTurn(session, "cancelled");
      return;
    case "agent":
      finishAgentTurn(session, "cancelled");
      return;
    case "compaction":
      finishCompaction(session, { status: "interrupted" });
      return;
    case null:
      return;
  }
}

function setActivePromptKind(
  session: AcpThreadSession,
  kind: AcpThreadSession["activePromptKind"],
): void {
  session.activePromptKind = kind;
  if (kind === "turn" || kind === "compaction") {
    clearAgentTurnQuietTimer(session);
    if (!session.promptWorkOpen) {
      session.promptWorkOpen = true;
      session.model.promptSubmitted();
    }
    return;
  }
  if (kind === null) {
    clearAgentTurnQuietTimer(session);
    session.openAgentCompactionIds.clear();
    if (session.promptWorkOpen) {
      session.promptWorkOpen = false;
      session.model.promptSettled({ stopReason: "end_turn" });
    }
    session.model.agentWorkSettled("end_turn");
    session.model.closeUnfinishedToolCalls("cancelled");
  }
}

function clearAgentTurnQuietTimer(session: AcpThreadSession): void {
  if (session.agentTurnQuietTimer !== undefined) {
    clearTimeout(session.agentTurnQuietTimer);
    session.agentTurnQuietTimer = undefined;
  }
}

function agentTurnHasOpenWork(session: AcpThreadSession): boolean {
  return (
    session.pendingPermissions.size > 0 ||
    session.pendingElicitations.size > 0 ||
    session.pendingToolCalls.size > 0 ||
    session.openAgentCompactionIds.size > 0 ||
    session.model.hasUnfinishedToolCalls()
  );
}

function armAgentTurnQuietTimer(session: AcpThreadSession): void {
  clearAgentTurnQuietTimer(session);
  const timer = setTimeout(() => {
    if (session.agentTurnQuietTimer !== timer) {
      return;
    }
    session.agentTurnQuietTimer = undefined;
    if (session.activePromptKind !== "agent" || session.stopping) {
      return;
    }
    if (agentTurnHasOpenWork(session)) {
      armAgentTurnQuietTimer(session);
      return;
    }
    finishAgentTurn(session, "end_turn");
  }, AGENT_TURN_QUIET_MS);
  timer.unref?.();
  session.agentTurnQuietTimer = timer;
}

function openAgentTurn(session: AcpThreadSession): void {
  setActivePromptKind(session, "agent");
  emitForSession(session, ACP_TURN_STARTED_METHOD, {
    threadId: session.bbThreadId,
  });
  armAgentTurnQuietTimer(session);
}

function finishAgentTurn(
  session: AcpThreadSession,
  stopReason: "end_turn" | "cancelled",
): void {
  if (session.activePromptKind !== "agent") {
    return;
  }
  for (const controller of session.pendingToolCalls) controller.abort();
  setActivePromptKind(session, null);
  emitForSession(session, ACP_TURN_COMPLETED_METHOD, {
    threadId: session.bbThreadId,
    stopReason,
  });
}

function startsAgentWork(events: readonly AcpSessionEvent[]): boolean {
  return events.some(
    (event) =>
      event.type === "work" &&
      event.work.state !== "idle" &&
      event.work.initiator === "agent",
  );
}

function publishThreadState(
  session: AcpThreadSession,
  kind: ExtensionKind,
  payload: JsonValue,
  isEmpty: boolean,
): void {
  if (session.providerThreadId === "" || session.stopping) {
    return;
  }
  const serialized = JSON.stringify(payload);
  const published = session.publishedThreadState.get(kind);
  if (published === serialized || (published === undefined && isEmpty)) {
    return;
  }
  session.publishedThreadState.set(kind, serialized);
  sendThreadDeltas(session.bbThreadId, [
    { kind: "extension.state", extensionKind: kind, payload },
  ]);
}

async function applySessionOptionSelections(
  session: AcpThreadSession,
  selections: SessionOptionSelections,
): Promise<void> {
  for (const [optionId, value] of Object.entries(selections)) {
    const option = session.model
      .snapshot()
      .configOptions.find((candidate) => candidate.id === optionId);
    if (
      option === undefined ||
      !isUserSelectableSessionOption(option) ||
      option.currentValue === value
    ) {
      continue;
    }
    const offered =
      option.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string" &&
          option.values.some((candidate) => candidate.value === value);
    if (!offered) {
      continue;
    }
    let result: unknown;
    try {
      if (option.setMethod === "session/set_mode") {
        await session.connection.request({
          method: "session/set_mode",
          params: { sessionId: session.providerThreadId, modeId: value },
          resultSchema: z.unknown(),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
      } else {
        result = await session.connection.request({
          method: "session/set_config_option",
          params: {
            sessionId: session.providerThreadId,
            configId: option.id,
            ...(option.type === "boolean" ? { type: "boolean" } : {}),
            value,
          },
          resultSchema: z.unknown(),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
      }
    } catch (error) {
      emitForSession(session, ACP_WARNING_METHOD, {
        threadId: session.bbThreadId,
        summary: `The agent did not apply ${option.name.trim() === "" ? option.id : option.name}`,
        details: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!isJsonObject(result) || !("configOptions" in result)) {
      publishSessionStateEvents(
        session,
        session.model.applyConfigOptionValue(optionId, value),
      );
    }
  }
}

function publishSessionSnapshot(session: AcpThreadSession): void {
  const snapshot = session.model.snapshot();
  const commands = toThreadProviderCommandsState(snapshot.commands);
  publishThreadState(
    session,
    THREAD_PROVIDER_COMMANDS_STATE_KIND,
    commands,
    commands.commands.length === 0,
  );
  const options = toThreadSessionOptionsState(snapshot.configOptions);
  publishThreadState(
    session,
    THREAD_SESSION_OPTIONS_STATE_KIND,
    options,
    options.options.length === 0,
  );
}

function publishSessionStateEvents(
  session: AcpThreadSession,
  events: readonly AcpSessionEvent[],
): void {
  if (
    events.some(
      (event) => event.type === "commands" || event.type === "configOptions",
    )
  ) {
    publishSessionSnapshot(session);
  }
}

function noteAgentResponse(
  session: AcpThreadSession,
  method: string,
  result: unknown,
): void {
  if (!isJsonObject(result)) {
    return;
  }
  switch (method) {
    case "session/new":
    case "session/load":
    case "session/resume":
    case "session/fork":
      if (session.providerThreadId !== "") {
        return;
      }
      publishSessionStateEvents(
        session,
        session.model.applySessionSetup(result),
      );
      return;
    case "session/set_config_option":
    case "session/set_model":
      if ("configOptions" in result) {
        publishSessionStateEvents(
          session,
          session.model.applyConfigOptions(result["configOptions"]),
        );
      }
      return;
  }
}

function emitSessionUpdate(
  session: AcpThreadSession,
  update: unknown,
  rawUpdate: unknown,
): void {
  const turnOutput = isTurnOutputUpdate(update);
  if (
    turnOutput &&
    session.awaitingFirstPrompt &&
    session.activePromptKind === null
  ) {
    return;
  }
  const events = session.model.applySessionUpdate(rawUpdate);
  publishSessionStateEvents(session, events);
  session.agentUpdateCount += 1;
  if (turnOutput) {
    session.turnOutputCount += 1;
  }
  if (session.activePromptKind === null && startsAgentWork(events)) {
    openAgentTurn(session);
  } else if (session.activePromptKind === "agent") {
    armAgentTurnQuietTimer(session);
  }
  session.translator.noteDroppedDiff(session.bbThreadId, rawUpdate, update);
  emitForSession(session, ACP_UPDATE_METHOD, {
    threadId: session.bbThreadId,
    update,
  });
}

function releaseSession(session: AcpThreadSession): Promise<void> {
  session.disposal ??= detachSession(session);
  return session.disposal;
}

async function detachSession(session: AcpThreadSession): Promise<void> {
  session.stopping = true;
  clearAgentTurnQuietTimer(session);
  dropQueuedTurnInputs(
    session,
    "ACP session released before the steer was sent",
  );
  cancelPendingPermissions(session);
  await session.connection.kill();
  removeSession(session);
}

function deliverSteer(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): void {
  const steering = session.steering;
  const prompt = buildInputContentBlocks(session, pending.input);
  const previous = session.queuedInputs.at(-1);
  const hasQueuedFallback = session.queuedInputs.some(
    (queued) => !session.steersInFlight.has(queued),
  );
  session.queuedInputs.push(pending);
  if (
    steering === undefined ||
    hasQueuedFallback ||
    !canSteerRunningPrompt(session, pending) ||
    !steering.takes(prompt)
  ) {
    if (pending.interrupt) {
      requestSteerCancel(session);
    }
    return;
  }
  const priorDelivery =
    previous && !previous.accepted
      ? session.steersInFlight.get(previous)
      : undefined;
  const delivery = pushSteer(
    session,
    steering,
    pending,
    prompt,
    priorDelivery,
  ).finally(() => {
    session.steersInFlight.delete(pending);
  });
  session.steersInFlight.set(pending, delivery);
}

function canSteerRunningPrompt(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): boolean {
  return (
    session.promptRequestPending &&
    !session.stopping &&
    !session.cancelRequested &&
    !session.connection.exited &&
    session.promptOptions !== undefined &&
    isDeepStrictEqual(
      steerablePromptOptions(pending.options),
      steerablePromptOptions(session.promptOptions),
    )
  );
}

function steerablePromptOptions(options: BridgeExecutionOptions) {
  const { instructions: _instructions, envVars: _envVars, ...rest } = options;
  return rest;
}

function steerAgent(session: AcpThreadSession): AcpSteerAgent {
  return {
    sessionId: session.providerThreadId,
    request: (method, params, resultSchema) =>
      session.connection.request({ method, params, resultSchema }),
  };
}

async function pushSteer(
  session: AcpThreadSession,
  steering: AcpSessionSteering,
  pending: AcpPendingTurnInput,
  prompt: AcpContentBlock[],
  priorDelivery: Promise<void> | undefined,
): Promise<void> {
  if (priorDelivery) {
    await priorDelivery;
    if (!session.steersInFlight.has(pending)) return;
    if (
      session.queuedInputs[0] !== pending ||
      !canSteerRunningPrompt(session, pending)
    ) {
      if (pending.interrupt) requestSteerCancel(session);
      return;
    }
  }
  let outcome: AcpSteerOutcome;
  pending.agentMayHaveIt = true;
  try {
    outcome = await steering.send(steerAgent(session), {
      prompt,
      accept: () => acceptTurnInput(session, pending),
    });
  } catch (error) {
    outcome = error instanceof AcpAgentResponseError ? "refused" : "injected";
  }
  pending.agentMayHaveIt = outcome === "injected";
  const index = session.queuedInputs.indexOf(pending);
  if (index === -1) return;
  if (outcome === "injected") {
    session.queuedInputs.splice(index, 1);
    acceptTurnInput(session, pending);
    return;
  }
  if (outcome === "refused" && pending.interrupt) {
    requestSteerCancel(session);
  }
}

async function settleSteersInFlight(session: AcpThreadSession): Promise<void> {
  if (session.steersInFlight.size === 0) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolveTimeout) => {
    timer = setTimeout(resolveTimeout, STEER_ANSWER_TIMEOUT_MS);
  });
  await Promise.race([Promise.all(session.steersInFlight.values()), timedOut]);
  clearTimeout(timer);
  acceptUnansweredSteers(session);
}

function requestSteerCancel(session: AcpThreadSession): void {
  if (
    session.stopping ||
    session.cancelRequested ||
    !session.promptRequestPending ||
    session.connection.exited
  ) {
    session.steerCancelHeld = false;
    return;
  }
  if (mustHoldSteerCancel(session)) {
    session.steerCancelHeld = true;
    return;
  }
  session.steerCancelHeld = false;
  session.cancelRequested = true;
  cancelPendingPermissions(session);
  session.connection.notify("session/cancel", {
    sessionId: session.providerThreadId,
  });
}

function mustHoldSteerCancel(session: AcpThreadSession): boolean {
  return (
    session.pendingPermissions.size === 0 &&
    session.pendingElicitations.size === 0 &&
    (session.followUpStarting ||
      session.translator.hasSteerBlockingToolCalls({
        threadId: session.bbThreadId,
      }))
  );
}

function holdSteerCancelsWhileStarting(
  session: AcpThreadSession,
): ReturnType<typeof setTimeout> {
  session.followUpStarting = true;
  return setTimeout(() => {
    session.followUpStarting = false;
    releaseHeldSteerCancel(session);
  }, FOLLOW_UP_STARTUP_GRACE_MS);
}

function startsWithSlashCommand(input: readonly PromptInput[]): boolean {
  const first = input[0];
  return first?.type === "text" && /^\s*\/[\w:.-]+(\s|$)/u.test(first.text);
}

function takeInputsForSamePrompt(
  session: AcpThreadSession,
  first: AcpPendingTurnInput,
): AcpPendingTurnInput[] {
  if (startsWithSlashCommand(first.input)) {
    return [];
  }
  const end = session.queuedInputs.findIndex(
    (queued) =>
      session.steersInFlight.has(queued) ||
      startsWithSlashCommand(queued.input) ||
      !isDeepStrictEqual(
        steerablePromptOptions(queued.options),
        steerablePromptOptions(first.options),
      ),
  );
  return session.queuedInputs.splice(
    0,
    end === -1 ? session.queuedInputs.length : end,
  );
}

function acceptTurnInput(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): void {
  if (pending.accepted) {
    return;
  }
  pending.accepted = true;
  sendThreadDeltas(session.bbThreadId, [
    { kind: "input.accepted", clientRequestId: pending.clientRequestId },
  ]);
  const requestId = takeTurnInputRequestId(pending);
  if (requestId !== null) {
    sendResult(requestId, { threadId: session.bbThreadId });
  }
}

function dropTurnInput(pending: AcpPendingTurnInput, reason: string): void {
  const requestId = takeTurnInputRequestId(pending);
  if (requestId !== null) {
    sendError(requestId, -32000, reason);
  }
}

function takeTurnInputRequestId(
  pending: AcpPendingTurnInput,
): AcpBridgeRequestId | null {
  const requestId = pending.requestId;
  pending.requestId = null;
  return requestId;
}

function acceptUnansweredSteers(session: AcpThreadSession): void {
  session.steersInFlight.clear();
  for (const pending of session.queuedInputs.splice(0)) {
    if (pending.agentMayHaveIt) {
      acceptTurnInput(session, pending);
    } else {
      session.queuedInputs.push(pending);
    }
  }
}

function dropUnsentTurnInputs(session: AcpThreadSession, reason: string): void {
  for (const pending of session.queuedInputs.splice(0)) {
    if (pending.agentMayHaveIt) {
      session.queuedInputs.push(pending);
    } else {
      session.steersInFlight.delete(pending);
      dropTurnInput(pending, reason);
    }
  }
}

function dropQueuedTurnInputs(session: AcpThreadSession, reason: string): void {
  acceptUnansweredSteers(session);
  dropUnsentTurnInputs(session, reason);
}

function finishTurn(
  session: AcpThreadSession,
  stopReason: z.infer<typeof acpStopReasonSchema>,
): void {
  if (session.activePromptKind !== "turn") {
    return;
  }
  session.turnStartedAtMs = undefined;
  for (const controller of session.pendingToolCalls) controller.abort();
  setActivePromptKind(session, null);
  dropQueuedTurnInputs(session, "ACP turn ended before the steer was sent");
  session.promptRequestPending = false;
  session.cancelRequested = false;
  session.promptOptions = undefined;
  emitForSession(session, ACP_TURN_COMPLETED_METHOD, {
    threadId: session.bbThreadId,
    stopReason,
  });
}

function isLostSessionError(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    (error.code === ACP_RESOURCE_NOT_FOUND_CODE ||
      ACP_LOST_SESSION_MESSAGE.test(error.message))
  );
}

function scheduleRebuildIfSessionLost(
  session: AcpThreadSession,
  error: unknown,
): void {
  if (isLostSessionError(error)) {
    session.rebuildBeforeNextPrompt ??= "lost-session";
  }
}

function isSessionBusyError(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    error.code === ACP_SESSION_BUSY_ERROR_CODE &&
    isJsonObject(error.data) &&
    error.data["reason"] === "session_busy"
  );
}

async function waitForAgentQuiet(session: AcpThreadSession): Promise<boolean> {
  for (let waits = 0; waits < SESSION_BUSY_MAX_WAITS; waits += 1) {
    const updatesBefore = session.agentUpdateCount;
    await new Promise<void>((resolveWait) => {
      setTimeout(resolveWait, SESSION_BUSY_QUIET_MS);
    });
    if (
      session.stopping ||
      session.connection.exited ||
      session.cancelRequested
    ) {
      return false;
    }
    if (
      session.agentUpdateCount === updatesBefore &&
      !session.model.hasUnfinishedToolCalls()
    ) {
      return true;
    }
  }
  return false;
}

const TURN_OUTPUT_UPDATE_KINDS = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "compaction_update",
]);

function isTurnOutputUpdate(update: unknown): boolean {
  const kind = isJsonObject(update) ? update["sessionUpdate"] : undefined;
  return typeof kind === "string" && TURN_OUTPUT_UPDATE_KINDS.has(kind);
}

function runTurn(
  session: AcpThreadSession,
  firstInput: AcpPendingTurnInput,
  turnAlreadyOpen = false,
): void {
  setActivePromptKind(session, "turn");
  session.awaitingLateCompactionReport = false;
  if (!turnAlreadyOpen) {
    emitForSession(session, ACP_TURN_STARTED_METHOD, {
      threadId: session.bbThreadId,
    });
  }
  session.awaitingFirstPrompt = false;
  const outputBeforeTurn = session.turnOutputCount;

  session.turnSettled = (async () => {
    let pending = firstInput;
    for (;;) {
      if (session.stopping) {
        dropTurnInput(pending, "ACP session is stopping");
        return;
      }

      let stopReason: z.infer<typeof acpStopReasonSchema>;
      session.cancelRequested = false;
      try {
        const previousSession = session;
        const reconciled = reconcileExecutionSettings(
          session,
          pending.options,
          pending.source,
        );
        session = reconciled instanceof Promise ? await reconciled : reconciled;
        if (session.stopping) {
          dropTurnInput(pending, "ACP session is stopping");
          return;
        }
        setActivePromptKind(session, "turn");
        session.turnSettled = previousSession.turnSettled;
        session.awaitingFirstPrompt = false;
        const prompt = buildPromptContentBlocks(session, pending.input);
        let busyRetries = 0;
        session.turnStartedAtMs ??= Date.now();
        for (;;) {
          const joined = takeInputsForSamePrompt(session, pending);
          for (const queued of joined) {
            prompt.push(...buildInputContentBlocks(session, queued.input));
          }
          session.promptRequestPending = true;
          session.steerCancelHeld = false;
          session.promptOptions = pending.options;
          const promptResult = session.connection.request({
            method: "session/prompt",
            params: { sessionId: session.providerThreadId, prompt },
            resultSchema: acpPromptResultSchema,
          });
          for (const sent of [pending, ...joined]) {
            acceptTurnInput(session, sent);
          }
          const startupHold =
            pending.source === "steer"
              ? holdSteerCancelsWhileStarting(session)
              : undefined;
          try {
            const result = await promptResult;
            stopReason = result.stopReason;
            emitPromptTokenUsage(session, result);
            const grokUsage = grokContextUsageFromPromptResult(result);
            if (grokUsage !== undefined) {
              emitGrokContextWindow(session, grokUsage.used);
            }
            break;
          } catch (error) {
            if (
              !isSessionBusyError(error) ||
              busyRetries >= SESSION_BUSY_MAX_RETRIES ||
              session.stopping ||
              session.cancelRequested
            ) {
              throw error;
            }
            busyRetries += 1;
            session.promptRequestPending = false;
            if (!(await waitForAgentQuiet(session))) {
              throw error;
            }
          } finally {
            clearTimeout(startupHold);
            session.followUpStarting = false;
          }
        }
      } catch (error) {
        session.rebuildBeforeNextPrompt = session.cancelRequested
          ? "cancel-error"
          : null;
        scheduleRebuildIfSessionLost(session, error);
        session.promptRequestPending = false;
        cancelPendingPermissions(session);
        await settleSteersInFlight(session);
        dropTurnInput(pending, "ACP turn failed before the prompt was sent");
        dropQueuedTurnInputs(
          session,
          "ACP turn failed before the steer was sent",
        );
        if (session.stopping) {
          return;
        }
        session.cancelRequested = false;
        const message = error instanceof Error ? error.message : String(error);
        if (!session.connection.exited) {
          emitSessionError(session, message);
        } else if (session.activePromptKind === "turn") {
          emitForSession(session, "error", {
            threadId: session.bbThreadId,
            message,
          });
        }
        setActivePromptKind(session, null);
        return;
      }
      session.promptRequestPending = false;
      await settleSteersInFlight(session);

      if (!session.stopping) {
        const next = session.queuedInputs.shift();
        if (next) {
          if (stopReason === "cancelled") {
            emitForSession(session, ACP_PROMPT_INTERRUPTED_METHOD, {
              threadId: session.bbThreadId,
            });
          }
          pending = next;
          continue;
        }
      }

      if (
        stopReason === "end_turn" &&
        !session.stopping &&
        session.turnOutputCount === outputBeforeTurn
      ) {
        emitForSession(session, ACP_WARNING_METHOD, {
          threadId: session.bbThreadId,
          summary: "The agent ended the turn without replying",
          details:
            "The agent reported no error and sent nothing back. If this keeps happening, check that the agent runs and is signed in on the machine that hosts the thread.",
        });
      }
      finishTurn(session, stopReason);
      return;
    }
  })();
}

function reconcileExecutionSettings(
  session: AcpThreadSession,
  options: BridgeExecutionOptions,
  source: AcpPendingTurnInput["source"],
): AcpThreadSession | Promise<AcpThreadSession> {
  if (options.permissionMode === "auto") {
    throw new Error('ACP does not support permission mode "auto".');
  }
  const launchSpec = decodeLaunchSpec(options.providerOptions);
  const envVars =
    Object.keys(options.envVars ?? {}).length > 0
      ? {
          ...(launchSpec?.env ?? {}),
          ...options.envVars,
        }
      : session.construction.envVars;
  const workspaceWriteRoots =
    options.providerOptions?.additionalWorkspaceWriteRoots !== undefined
      ? [
          session.cwd,
          ...decodeAdditionalWorkspaceWriteRoots(options.providerOptions),
        ]
      : session.policy.workspaceWriteRoots;
  const additionalDirectories =
    options.providerOptions === undefined
      ? session.construction.additionalDirectories
      : decodeAdditionalDirectories(options.providerOptions);
  const modelParams =
    launchSpec === null
      ? session.construction
      : buildAcpModelSelectionParams(launchSpec, options);
  const construction: AcpSessionParams = {
    ...session.construction,
    modelSelection: modelParams.modelSelection,
    launchReasoningLevel: modelParams.launchReasoningLevel,
    envVars,
    permissionMode: options.permissionMode,
    workspaceWriteRoots,
    additionalDirectories,
  };
  const launchModelChanged = !isDeepStrictEqual(
    launchModelSelection(session.construction),
    launchModelSelection(construction),
  );
  if (launchModelChanged && !session.supportsLoadSession) {
    throw new Error(
      "This ACP agent cannot restore its session. Start a new thread to change the launch-time model or reasoning level.",
    );
  }
  const launchArgsChanged =
    !isDeepStrictEqual(
      permissionCliArgsForMode(
        session.construction.permissionCli,
        session.construction.permissionMode,
      ),
      permissionCliArgsForMode(
        construction.permissionCli,
        construction.permissionMode,
      ),
    ) ||
    !isDeepStrictEqual(
      dialectLaunchEnv(session.dialect.id, session.construction.permissionMode),
      dialectLaunchEnv(session.dialect.id, construction.permissionMode),
    ) ||
    launchModelChanged;
  const additionalDirectoriesChanged =
    session.capabilities !== undefined &&
    session.supportsLoadSession &&
    !isDeepStrictEqual(
      additionalSessionDirectories(session.construction, session.capabilities),
      additionalSessionDirectories(construction, session.capabilities),
    );
  const envChanged = !isDeepStrictEqual(
    envVars ?? {},
    session.construction.envVars ?? {},
  );
  const restart =
    session.connection.exited ||
    session.rebuildBeforeNextPrompt !== null ||
    launchArgsChanged ||
    additionalDirectoriesChanged ||
    (envChanged && source === "turn");
  withdrawPendingQuestions(session, "a new prompt started before you answered");
  session.policy = {
    permissionMode: options.permissionMode,
    workspaceWriteRoots,
  };
  if (restart) {
    return rebuildAgentSession(session, construction);
  }
  const liveConstruction: AcpSessionParams = {
    ...construction,
    envVars: session.construction.envVars,
  };
  if (
    isDeepStrictEqual(
      liveConstruction.modelSelection,
      session.construction.modelSelection,
    ) &&
    !acpNativeModelDrifted(
      session.nativeConfig,
      liveConstruction.modelSelection,
    )
  ) {
    session.construction = liveConstruction;
    return session;
  }
  return applyNativeModelSelection(session, liveConstruction);
}

function launchModelSelection(params: AcpSessionParams): {
  modelSelection: AcpSessionParams["modelSelection"];
  launchReasoningLevel: AcpSessionParams["launchReasoningLevel"];
} {
  return {
    modelSelection:
      params.modelSelection && "selectFlag" in params.modelSelection
        ? params.modelSelection
        : undefined,
    launchReasoningLevel: params.launchReasoningLevel,
  };
}

async function applyNativeModelSelection(
  session: AcpThreadSession,
  construction: AcpSessionParams,
): Promise<AcpThreadSession> {
  await selectAcpNativeModel({
    session,
    sessionId: session.providerThreadId,
    modelSelection: construction.modelSelection,
    nativeReasoning: construction.nativeReasoning,
  });
  session.construction = construction;
  return session;
}

async function rebuildAgentSession(
  session: AcpThreadSession,
  construction: AcpSessionParams,
): Promise<AcpThreadSession> {
  const previousProviderThreadId = session.providerThreadId;
  const reason = session.connection.exited
    ? session.connection.exitedCleanlyWhileIdle
      ? "The ACP agent exited while idle; its session was rebuilt before continuing."
      : "The ACP agent exited unexpectedly; its session was rebuilt before continuing."
    : session.rebuildBeforeNextPrompt === "cancel-error"
      ? "The ACP agent failed during cancellation; its session was rebuilt before continuing."
      : session.rebuildBeforeNextPrompt === "lost-session"
        ? "The ACP agent lost its session; the session was rebuilt before continuing."
        : "Execution settings changed; the ACP session was rebuilt to apply them.";
  const slot = session.slot;
  const continuingTurn = session.activePromptKind === "turn";
  const queuedInputs = session.queuedInputs.splice(0);
  if (continuingTurn) {
    slot.turnRebuild = { replaced: session, queuedInputs };
    emitForSession(session, ACP_PROMPT_INTERRUPTED_METHOD, {
      threadId: session.bbThreadId,
    });
    for (const controller of session.pendingToolCalls) controller.abort();
    setActivePromptKind(session, null);
    session.promptRequestPending = false;
    session.cancelRequested = false;
  }
  const instructionsPending = session.pendingInstructions !== undefined;
  let replacement: AcpThreadSession;
  try {
    replacement = await startAgentSession(
      {
        kind: "resume",
        params: construction,
        resumeProviderThreadId: previousProviderThreadId,
        continuesTurn: continuingTurn,
        instructionsPending,
      },
      slot,
    );
  } catch (error) {
    slot.turnRebuild = undefined;
    if (slot.released) {
      throw error;
    }
    unrestoredThreads.set(session.bbThreadId, {
      construction,
      providerThreadId: previousProviderThreadId,
      instructionsPending,
      promptUsageTotal: session.promptUsageTotal,
    });
    if (continuingTurn) {
      const message = error instanceof Error ? error.message : String(error);
      emitForSession(session, "error", {
        threadId: session.bbThreadId,
        message,
      });
      emitSessionError(session, message);
    }
    throw error;
  }
  slot.turnRebuild = undefined;
  if (continuingTurn) {
    setActivePromptKind(replacement, "turn");
    replacement.turnSettled = session.turnSettled;
  }
  replacement.queuedInputs.push(...queuedInputs);
  for (const grant of session.sessionGrants) {
    replacement.sessionGrants.add(grant);
  }
  replacement.promptUsageTotal = session.promptUsageTotal;
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: session.bbThreadId,
    providerThreadId: replacement.providerThreadId,
    reason,
    contextLost: replacement.providerThreadId !== previousProviderThreadId,
  });
  return replacement;
}

async function restoreUnrestoredThread(
  bbThreadId: string,
  slot: AcpThreadSlot,
): Promise<AcpThreadSession | undefined> {
  const unrestored = unrestoredThreads.get(bbThreadId);
  if (unrestored === undefined) {
    return undefined;
  }
  const replacement = await startAgentSession(
    {
      kind: "resume",
      params: unrestored.construction,
      resumeProviderThreadId: unrestored.providerThreadId,
      continuesTurn: false,
      instructionsPending: unrestored.instructionsPending,
    },
    slot,
  );
  replacement.promptUsageTotal = unrestored.promptUsageTotal;
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: bbThreadId,
    providerThreadId: replacement.providerThreadId,
    reason:
      "The ACP agent exited while its session was being restored; the session was restored before continuing.",
    contextLost: replacement.providerThreadId !== unrestored.providerThreadId,
  });
  return replacement;
}

function startCompaction(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): void {
  setActivePromptKind(session, "compaction");
  session.awaitingFirstPrompt = false;
  session.compactionAgentMessage = "";
  session.compactionUpdateOutcome = undefined;
  session.awaitingLateCompactionReport = true;
  emitForSession(session, ACP_COMPACTION_STARTED_METHOD, {
    threadId: session.bbThreadId,
  });

  const finish = (outcome: Record<string, unknown>): void => {
    finishCompaction(session, outcome);
  };

  const promptResult = session.connection.request({
    method: "session/prompt",
    params: {
      sessionId: session.providerThreadId,
      prompt: [{ type: "text", text: "/compact" }],
    },
    resultSchema: acpPromptResultSchema,
  });
  acceptTurnInput(session, pending);

  session.turnSettled = promptResult
    .then((result) => {
      emitPromptTokenUsage(session, result);
      const grokUsage = grokContextUsageFromPromptResult(result);
      if (grokUsage !== undefined) {
        emitGrokContextWindow(session, grokUsage.used);
      }
      finish(
        result.stopReason === "end_turn"
          ? (session.compactionUpdateOutcome ??
              compactionOutcomeForEndTurn(
                session.dialect,
                session.compactionAgentMessage,
              ))
          : result.stopReason === "cancelled"
            ? { status: "interrupted" }
            : {
                status: "failed",
                error: `Agent stopped compaction: ${result.stopReason}`,
              },
      );
    })
    .catch((error: unknown) => {
      scheduleRebuildIfSessionLost(session, error);
      finish({
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

function finishCompaction(
  session: AcpThreadSession,
  outcome: Record<string, unknown>,
): void {
  if (session.activePromptKind !== "compaction") {
    return;
  }
  emitForSession(session, ACP_COMPACTION_COMPLETED_METHOD, {
    threadId: session.bbThreadId,
    ...outcome,
  });
  setActivePromptKind(session, null);
  session.turnSettled = undefined;
}

const ACP_QUESTION_HANDLERS = new Map<
  string,
  (
    session: AcpThreadSession,
    params: unknown,
    responder: AcpAgentRequestResponder,
  ) => void
>([
  ["session/request_permission", handlePermissionRequest],
  ["elicitation/create", handleElicitationRequest],
]);

export const ACP_QUESTION_REQUEST_METHODS = [...ACP_QUESTION_HANDLERS.keys()];

function handleAgentRequest(
  session: AcpThreadSession,
  method: string,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const question = ACP_QUESTION_HANDLERS.get(method);
  if (question !== undefined) {
    question(session, params, responder);
    return;
  }
  const nativeQuestion = session.dialect.nativeQuestion;
  if (nativeQuestion !== undefined && method === nativeQuestion.method) {
    handleNativeQuestionRequest(session, nativeQuestion, params, responder);
    return;
  }
  switch (method) {
    case "fs/read_text_file":
      void handleFsReadTextFile(params, responder);
      return;
    case "fs/write_text_file":
      void handleFsWriteTextFile(session, params, responder);
      return;
    default:
      handleDialectRequest(session, method, params, responder);
  }
}

function handleDialectRequest(
  session: AcpThreadSession,
  method: string,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const outcome = session.dialect.handleClientRequest?.(method, params);
  if (outcome === undefined) {
    responder.error(-32601, `Unsupported ACP client method "${method}"`);
    return;
  }
  if (outcome.delegation !== undefined) {
    sendThreadDeltas(
      session.bbThreadId,
      session.translator.noteDelegationReport(
        session.bbThreadId,
        outcome.delegation,
      ),
    );
  }
  responder.result(outcome.result);
}

function handleAgentNotification(
  session: AcpThreadSession,
  method: string,
  params: unknown,
): void {
  if (session.stopping) {
    return;
  }
  if (method === "session/update") {
    handleSessionUpdateNotification(session, params);
    return;
  }
  const extension = readAcpExtensionCompactionNotification(method, params);
  if (
    extension === undefined ||
    session.loading ||
    session.providerThreadId === "" ||
    extension.sessionId !== session.providerThreadId
  ) {
    return;
  }
  const update = compactionUpdateFromExtension(session, extension.compaction);
  applyLiveSessionUpdate(session, update, update);
}

function handleSessionUpdateNotification(
  session: AcpThreadSession,
  params: unknown,
): void {
  const parsed = acpSessionNotificationParamsSchema.safeParse(params);
  if (!parsed.success) {
    return;
  }
  const rawUpdate = isJsonObject(params) ? params["update"] : undefined;
  if (session.loading) {
    if (parsed.data.sessionId === session.loadingSessionId) {
      session.model.applySessionUpdate(rawUpdate);
      if (parsed.data.update.sessionUpdate === "usage_update") {
        const usageUpdate = acpUsageUpdateSchema.safeParse(parsed.data.update);
        if (usageUpdate.success) {
          session.pendingLoadUsageUpdate = usageUpdate.data;
        }
      }
    }
    return;
  }
  if (session.providerThreadId === "") {
    session.deferStartEmit?.(
      ACP_UPDATE_METHOD,
      { threadId: session.bbThreadId, update: parsed.data.update },
      parsed.data.sessionId,
      rawUpdate,
    );
    return;
  }
  if (parsed.data.sessionId !== session.providerThreadId) {
    return;
  }
  if (parsed.data.update.sessionUpdate === "config_option_update") {
    const configState = acpConfigStateResultSchema.safeParse(
      parsed.data.update,
    );
    if (configState.success && configState.data.configOptions) {
      session.nativeConfig = {
        ...session.nativeConfig,
        configOptions: configState.data.configOptions,
      };
    }
  }
  const metaCompaction = readAcpMetaCompaction(parsed.data.update);
  applyLiveSessionUpdate(
    session,
    metaCompaction === undefined
      ? parsed.data.update
      : compactionUpdateFromExtension(session, metaCompaction),
    rawUpdate,
  );
}

function compactionUpdateFromExtension(
  session: AcpThreadSession,
  compaction: AcpExtensionCompaction,
): AcpCompactionUpdate {
  const compactionId =
    compaction.compactionId ??
    session.openExtensionCompactionIds.get(compaction.extension) ??
    `${compaction.extension}:${randomUUID()}`;
  if (TERMINAL_COMPACTION_STATUSES.has(compaction.status)) {
    session.openExtensionCompactionIds.delete(compaction.extension);
  } else if (compaction.compactionId === undefined) {
    session.openExtensionCompactionIds.set(compaction.extension, compactionId);
  }
  return {
    sessionUpdate: "compaction_update",
    compactionId,
    status: compaction.status,
    ...(compaction.error === undefined ? {} : { error: compaction.error }),
  };
}

function applyLiveSessionUpdate(
  session: AcpThreadSession,
  update: AcpSessionUpdate | AcpCompactionUpdate,
  rawUpdate: unknown,
): void {
  const parsedCompaction = acpCompactionUpdateSchema.safeParse(update);
  if (session.activePromptKind === "compaction") {
    if (parsedCompaction.success) {
      session.awaitingLateCompactionReport = false;
      recordCompactionUpdateOutcome(session, parsedCompaction.data);
      return;
    }
    const chunk = acpAgentMessageChunkUpdateSchema.safeParse(update);
    if (chunk.success) {
      session.compactionAgentMessage +=
        extractAcpContentText(chunk.data.content) ?? "";
    }
  } else if (parsedCompaction.success) {
    if (session.awaitingLateCompactionReport) {
      if (TERMINAL_COMPACTION_STATUSES.has(parsedCompaction.data.status)) {
        session.awaitingLateCompactionReport = false;
      }
      return;
    }
    trackAgentCompaction(session, parsedCompaction.data);
  }
  emitSessionUpdate(session, update, rawUpdate);
}

type AcpCompactionUpdateOutcome =
  | { status: "failed"; error: string }
  | { status: "interrupted" };

const TERMINAL_COMPACTION_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
]);

function recordCompactionUpdateOutcome(
  session: AcpThreadSession,
  update: AcpCompactionUpdate,
): void {
  if (update.status === "failed") {
    session.compactionUpdateOutcome = {
      status: "failed",
      error: update.error || "The agent reported that compaction failed",
    };
  } else if (update.status === "cancelled") {
    session.compactionUpdateOutcome = { status: "interrupted" };
  }
}

function trackAgentCompaction(
  session: AcpThreadSession,
  update: AcpCompactionUpdate,
): void {
  if (session.awaitingFirstPrompt && session.activePromptKind === null) {
    return;
  }
  if (session.finishedAgentCompactionIds.has(update.compactionId)) {
    return;
  }
  if (TERMINAL_COMPACTION_STATUSES.has(update.status)) {
    session.finishedAgentCompactionIds.add(update.compactionId);
    session.openAgentCompactionIds.delete(update.compactionId);
  } else {
    session.openAgentCompactionIds.add(update.compactionId);
  }
  if (session.activePromptKind === null) {
    openAgentTurn(session);
  }
}

type DecodedAcpBridgeRequest =
  | { kind: "request"; request: AcpBridgeCommand & { id: string | number } }
  | { kind: "unknown-method"; id: string | number; method: string }
  | {
      kind: "invalid-params";
      id: string | number;
      method: string;
      issues: string;
    }
  | { kind: "ignored" };

function decodeAcpBridgeJsonRpcRequest(raw: unknown): DecodedAcpBridgeRequest {
  const envelope = bridgeRequestEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return { kind: "ignored" };
  }
  const command = acpBridgeCommandSchema.safeParse({
    method: envelope.data.method,
    params: envelope.data.params ?? {},
  });
  if (command.success) {
    return {
      kind: "request",
      request: { ...command.data, id: envelope.data.id },
    };
  }
  if (
    !(acpBridgeCommandMethodValues as readonly string[]).includes(
      envelope.data.method,
    )
  ) {
    return {
      kind: "unknown-method",
      id: envelope.data.id,
      method: envelope.data.method,
    };
  }
  return {
    kind: "invalid-params",
    id: envelope.data.id,
    method: envelope.data.method,
    issues: command.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; "),
  };
}

async function handleModelList(
  id: string | number,
  params: AcpModelListParams,
  dialectId: string | undefined,
  selectedModel: string | undefined,
): Promise<void> {
  const dialect = resolveAcpDialect({
    dialectId,
    command: params.optionsAgent?.command ?? params.agent?.command ?? "",
  });
  const resolvedDialectId = dialect.id;
  const declaredOptions = (): Promise<ThreadSessionOption[]> =>
    params.optionsAgent
      ? loadDeclaredSessionOptions(params.optionsAgent, resolvedDialectId)
      : Promise.resolve([]);
  function withDeclaredOptions(
    models: readonly AvailableModel[],
    options: readonly ThreadSessionOption[],
  ): AvailableModel[] {
    return options.length === 0
      ? [...models]
      : models.map((model) => ({ ...model, sessionOptions: [...options] }));
  }
  async function sendModels(models: readonly AvailableModel[]): Promise<void> {
    sendResult(
      id,
      splitPrimaryModels(
        withDeclaredOptions(
          applyConfiguredReasoningToModels(
            models.map((model) => dialect.presentModel?.(model) ?? model),
            {
              reasoningCli: params.reasoningCli,
              nativeReasoning: params.nativeReasoning,
            },
          ),
          await declaredOptions(),
        ),
        params.primaryModels,
      ),
    );
  }

  const catalog = params.listCommand
    ? await loadAgentModelCatalog(params.listCommand)
    : null;
  if (catalog) {
    await sendModels(catalog.models);
    return;
  }
  if (params.listCommand) {
    throw new Error(
      "ACP model list command failed to provide a model catalog.",
    );
  }
  const sessionDiscoveredModels = params.agent
    ? await loadSessionDiscoveredModels(
        params.agent,
        resolvedDialectId,
        selectedModel,
      )
    : null;
  if (sessionDiscoveredModels) {
    await sendModels(sessionDiscoveredModels);
    return;
  }
  sendResult(id, {
    models: withDeclaredOptions(
      [
        applyConfiguredReasoningToModel(ACP_DEFAULT_MODEL, {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        }),
      ],
      await declaredOptions(),
    ),
    selectedOnlyModels: [],
  });
}

function decodeLaunchSpec(
  providerOptions: Record<string, unknown> | undefined,
): AcpLaunchSpec | null {
  const launchSpec = acpLaunchSpecSchema.safeParse(
    providerOptions?.["acpLaunchSpec"],
  );
  return launchSpec.success ? launchSpec.data : null;
}

const acpProviderOptionsSchema = z
  .object({
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
    additionalDirectories: z.array(z.string()).optional(),
    acpDialect: z.string().min(1).optional(),
  })
  .passthrough();

function decodeAdditionalWorkspaceWriteRoots(
  providerOptions: Record<string, unknown> | undefined,
): string[] {
  return (
    acpProviderOptionsSchema.parse(providerOptions ?? {})
      .additionalWorkspaceWriteRoots ?? []
  );
}

function decodeAdditionalDirectories(
  providerOptions: Record<string, unknown> | undefined,
): string[] {
  const parsed = acpProviderOptionsSchema.parse(providerOptions ?? {});
  return (
    parsed.additionalDirectories ?? parsed.additionalWorkspaceWriteRoots ?? []
  );
}

function decodeDialectId(
  providerOptions: Record<string, unknown> | undefined,
): string | undefined {
  return acpProviderOptionsSchema.parse(providerOptions ?? {}).acpDialect;
}

function maintenanceTarget(
  providerOptions: Record<string, unknown> | undefined,
  envVars: Readonly<Record<string, string>> | undefined,
): {
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId: string;
  env: NodeJS.ProcessEnv;
} {
  const launchSpec = decodeLaunchSpec(providerOptions);
  const dialect = resolveAcpDialect({
    dialectId: decodeDialectId(providerOptions),
    command: launchSpec?.command ?? "",
  });
  return {
    maintenance: dialect.maintenance,
    command: launchSpec?.command ?? null,
    dialectId: dialect.id,
    env: buildProviderCliEnv({ ...launchSpec?.env, ...envVars }),
  };
}

async function startTurn(
  requestId: AcpBridgeRequestId,
  params: Extract<AcpBridgeCommand, { method: "turn/start" }>["params"],
  slot: AcpThreadSlot,
): Promise<void> {
  let session =
    liveSessionForThread(params.threadId) ??
    (await restoreUnrestoredThread(params.threadId, slot));
  if (session === undefined) {
    sendError(requestId, -32000, "No active ACP session");
    return;
  }
  if (session.activePromptKind === "agent") {
    finishAgentTurn(
      session,
      agentTurnHasOpenWork(session) ? "cancelled" : "end_turn",
    );
  }
  if (session.activePromptKind !== null) {
    sendError(requestId, -32000, "A turn is already active");
    return;
  }
  const reconciled = reconcileExecutionSettings(
    session,
    params.options,
    "turn",
  );
  session = reconciled instanceof Promise ? await reconciled : reconciled;
  if (params.options.sessionOptions !== undefined) {
    try {
      await applySessionOptionSelections(
        session,
        params.options.sessionOptions,
      );
    } catch (error) {
      scheduleRebuildIfSessionLost(session, error);
      throw error;
    }
  }
  if (slot.released) {
    sendError(requestId, -32000, "ACP session stopped before the turn started");
    return;
  }
  const pending: AcpPendingTurnInput = {
    clientRequestId: params.clientRequestId,
    accepted: false,
    input: params.input,
    requestId,
    options: params.options,
    source: "turn",
    interrupt: true,
  };
  if (isStandaloneBuiltinCompactCommand(params.input)) {
    startCompaction(session, pending);
  } else {
    runTurn(session, pending);
  }
}

async function handleRequest(
  request: AcpBridgeCommand & { id: string | number },
): Promise<void> {
  switch (request.method) {
    case "initialize":
      const result: InitializeResult = {
        ok: true,
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        capabilities: {
          sessionRestore: false,
          threadArchive: false,
          threadRename: false,
          threadGoalClear: false,
          fork: "tip",
          approvalEnforcedBy: "runtime",
          grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
          steerMode: "queue",
          skills: { configure: true },
          commands: { list: false },
          mcpServers: { http: true },
        },
      };
      sendResult(request.id, result);
      return;

    case "model/list": {
      await handleModelList(
        request.id,
        inModelListWorkspace(
          buildAcpModelListParams(
            decodeLaunchSpec(request.params.providerOptions),
            { envVars: request.params.envVars ?? {} },
          ),
          await resolveModelListWorkspace(request.params.cwd),
        ),
        decodeDialectId(request.params.providerOptions),
        request.params.selectedModel,
      );
      return;
    }

    case "provider/health":
      sendResult(
        request.id,
        await getAcpProviderHealth(
          maintenanceTarget(
            request.params.providerOptions,
            request.params.envVars,
          ),
        ),
      );
      return;

    case "provider/usage":
      sendResult(
        request.id,
        await getAcpProviderUsage(
          maintenanceTarget(
            request.params.providerOptions,
            request.params.envVars,
          ),
        ),
      );
      return;

    case "provider/installation/status":
      sendResult(
        request.id,
        await getAcpProviderInstallationStatus(
          maintenanceTarget(
            request.params.providerOptions,
            request.params.envVars,
          ),
        ),
      );
      return;

    case "provider/installation/run":
      sendResult(
        request.id,
        await getAcpProviderInstallationRun({
          ...maintenanceTarget(
            request.params.providerOptions,
            request.params.envVars,
          ),
          action: request.params.action,
        }),
      );
      return;

    case "thread/start":
    case "thread/resume":
    case "thread/fork": {
      if (
        request.method === "thread/fork" &&
        request.params.sourceProviderCheckpointId !== undefined
      ) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.FORK_CHECKPOINT_UNSUPPORTED,
          "ACP session/fork cannot fork at a checkpoint; only tip forks are supported",
        );
        return;
      }
      const params = request.params;
      const launchSpec = decodeLaunchSpec(params.options.providerOptions);
      if (launchSpec === null) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          `Invalid params for "${request.method}": options.providerOptions.acpLaunchSpec is required by the ACP bridge`,
        );
        return;
      }
      const sessionParams = buildAcpSessionParams({
        additionalDirectories: decodeAdditionalDirectories(
          params.options.providerOptions,
        ),
        additionalWorkspaceWriteRoots: decodeAdditionalWorkspaceWriteRoots(
          params.options.providerOptions,
        ),
        dialectId: decodeDialectId(params.options.providerOptions),
        cwd: params.cwd,
        dynamicTools: params.dynamicTools,
        mcpServers: params.mcpServers,
        options: {
          ...params.options,
          skillRoots: configuredSkillRoots ?? undefined,
        },
        launchSpec,
        providerLabel: launchSpec.displayName,
        threadId: params.threadId,
      });
      const slot = claimThreadSlot(params.threadId);
      let session: AcpThreadSession;
      try {
        session = await startAgentSession(
          request.method === "thread/resume"
            ? {
                kind: "resume",
                params: sessionParams,
                resumeProviderThreadId: request.params.providerThreadId,
                continuesTurn: false,
                instructionsPending:
                  request.params.providerThreadPrompted === false,
              }
            : request.method === "thread/fork"
              ? {
                  kind: "fork",
                  params: sessionParams,
                  sourceProviderThreadId: request.params.sourceProviderThreadId,
                }
              : { kind: "start", params: sessionParams },
          slot,
        );
      } catch (error) {
        if (!slot.released && !unrestoredThreads.has(params.threadId)) {
          releaseThreadSlot(params.threadId, "release");
        }
        throw error;
      }
      sendResult(request.id, {
        providerThreadId: session.providerThreadId,
        sessionRestorable: session.supportsLoadSession,
      });
      return;
    }

    case "turn/start": {
      const slot = slotsByBbThreadId.get(request.params.threadId);
      if (slot === undefined) {
        sendError(request.id, -32000, "No active ACP session");
        return;
      }
      if (slot.startingTurn || slot.turnRebuild !== undefined) {
        sendError(request.id, -32000, "A turn is already active");
        return;
      }
      slot.startingTurn = true;
      try {
        await startTurn(request.id, request.params, slot);
      } finally {
        slot.startingTurn = false;
      }
      return;
    }

    case "turn/steer": {
      const params = request.params;
      const pending: AcpPendingTurnInput = {
        clientRequestId: params.clientRequestId,
        accepted: false,
        input: params.input,
        requestId: null,
        options: params.options,
        source: "steer",
        interrupt: params.interrupt ?? true,
      };
      const rebuild = slotsByBbThreadId.get(params.threadId)?.turnRebuild;
      if (rebuild !== undefined) {
        rebuild.queuedInputs.push(pending);
        sendResult(request.id, { threadId: params.threadId });
        return;
      }
      const session = liveSessionForThread(params.threadId);
      if (session === undefined) {
        sendError(request.id, -32000, "No active ACP session");
        return;
      }
      if (session.activePromptKind === "agent") {
        sendResult(request.id, { threadId: params.threadId });
        runTurn(session, pending, true);
        return;
      }
      if (session.activePromptKind !== "turn") {
        const message = "No active turn to steer";
        sendError(request.id, BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN, message, {
          recovery: { kind: "staleTurn", message, retryable: false },
        });
        return;
      }
      deliverSteer(session, pending);
      sendResult(request.id, { threadId: params.threadId });
      return;
    }

    case "thread/stop": {
      releaseThreadSlot(request.params.threadId, request.params.intent);
      unrestoredThreads.delete(request.params.threadId);
      const session = sessionsByBbThreadId.get(request.params.threadId);
      if (session) {
        if (request.params.intent === "release") {
          await releaseSession(session);
        } else {
          await stopSession(session);
        }
      }
      sendResult(request.id, { ok: true });
      return;
    }

    case "thread/discard":
      sendResult(request.id, { ok: true });
      return;

    case "skills/configure":
      configuredSkillRoots = request.params.roots.map((root) => ({
        id: root.id,
        skillDirectoryRootPath: root.path,
        skills: root.skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
        })),
      }));
      sendResult(request.id, { ok: true });
      return;
  }
}

function handleParsedMessage(parsed: unknown): void {
  const response = decodeBridgeJsonRpcResponse(parsed);
  if (response && typeof response.id === "number") {
    const pending = pendingRuntimeRequests.get(response.id);
    if (pending) {
      pendingRuntimeRequests.delete(response.id);
      pending(response);
      return;
    }
  }

  const decoded = decodeAcpBridgeJsonRpcRequest(parsed);
  if (decoded.kind === "ignored") {
    return;
  }
  if (decoded.kind === "unknown-method") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Unknown method "${decoded.method}"`,
    );
    return;
  }
  if (decoded.kind === "invalid-params") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      `Invalid params for "${decoded.method}": ${decoded.issues}`,
    );
    return;
  }
  runBridgeRequest({
    request: decoded.request,
    handleRequest: (request) =>
      handleRequest(request).catch((error: unknown) => {
        throw withAcpAuthRequiredRecovery(error);
      }),
    sendError,
  });
}

export const handleLine = createBridgeLineHandler({ handleParsedMessage });

async function stopAllSessions(): Promise<void> {
  const sessions = Array.from(sessionsByBbThreadId.values());
  const sessionConnections = new Set(
    sessions.map((session) => session.connection),
  );
  const results = await Promise.allSettled([
    ...sessions
      .filter((session) => !session.stopping)
      .map((session) => stopSession(session, SHUTDOWN_CANCEL_TIMEOUT_MS)),
    ...Array.from(agentConnections)
      .filter((connection) => !sessionConnections.has(connection))
      .map((connection) => connection.kill()),
  ]);
  results.push(
    ...(await Promise.allSettled(
      Array.from(agentConnections, (connection) => connection.kill()),
    )),
  );
  for (const result of results) {
    if (result.status === "rejected") {
      process.stderr.write(
        `acp bridge: shutdown cleanup failed: ${String(result.reason)}\n`,
      );
    }
  }
  const dynamicToolBridge = dynamicToolBridgePromise
    ? await dynamicToolBridgePromise.catch(() => null)
    : null;
  if (!dynamicToolBridge) return;
  const { server, sockets } = dynamicToolBridge;
  await new Promise<void>((resolveClose) => {
    server.close(() => resolveClose());
    for (const socket of sockets) socket.destroy();
  });
}

function shutdownBridge(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  void stopAllSessions()
    .catch((error: unknown) => {
      process.stderr.write(`acp bridge: shutdown failed: ${String(error)}\n`);
    })
    .finally(() => process.exit(0));
}

if (process.argv.includes("--mcp-stdio")) {
  runAcpDynamicToolMcpServer();
} else if (process.argv.includes("--mcp-http-proxy")) {
  void import("./http-mcp-proxy.js")
    .then(({ runHttpMcpProxy }) => runHttpMcpProxy())
    .catch(() => {
      process.stderr.write("ACP MCP HTTP proxy could not start\n");
      process.exitCode = 1;
    });
}

export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  onClose: shutdownBridge,
  onSigterm: shutdownBridge,
  onSigint: shutdownBridge,
});
