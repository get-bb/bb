import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type {
  CanUseTool,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  type JsonValue,
  type RuntimePermissionPolicy,
  type RuntimePermissionScope,
} from "@get-bb/plugin/provider-bridge";

const { queryMock, contextQueryMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  contextQueryMock: vi.fn(),
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (args: {
    options?: { persistSession?: boolean; forkSession?: boolean };
  }) =>
    args.options?.persistSession === false && args.options.forkSession === true
      ? contextQueryMock(args)
      : queryMock(args),
  createSdkMcpServer: vi.fn(() => ({})),
  tool: vi.fn((_name, _desc, _schema, handler) => handler),
}));

import { handleLine } from "../bridge.js";
import { buildSessionOptions } from "../session-options.js";
import {
  type ClaudePermissionMode,
  type ClaudeUserQuestionInput,
} from "../../interactive-contract.js";
import { listClaudeCodeBridgeModels } from "../model-list.js";
import {
  assembleCapturedThreadEvents,
  createBridgeJsonRpcTestHarness,
} from "@get-bb/plugin/provider-bridge/testing";
import type {
  BridgeJsonRpcOutputMessage,
  ThreadEvent,
} from "@get-bb/plugin/provider-bridge/testing";

type BridgeSessionOptions = ReturnType<typeof buildSessionOptions>;
type BridgeSessionHooks = NonNullable<BridgeSessionOptions["hooks"]>;
type BridgePreToolUseHooks = NonNullable<BridgeSessionHooks["PreToolUse"]>;
type BridgePreToolUseHook = BridgePreToolUseHooks[number]["hooks"][number];
type BridgeJsonRpcTestHarness = ReturnType<
  typeof createBridgeJsonRpcTestHarness
>;
type SdkResultUsage = Extract<SDKMessage, { type: "result" }>["usage"];

interface AssistantToolUseMessageArgs {
  parentToolUseId: string | null;
  toolInput: Record<string, unknown>;
  toolName: string;
  toolUseId: string;
}

interface CanUseToolPolicyExpectation {
  behavior: "deny";
  messageIncludes: string;
}

interface CanUseToolPolicyCase {
  blockedPath?: string;
  decisionReason?: string;
  expected: CanUseToolPolicyExpectation;
  id: string;
  input: Record<string, unknown>;
  name: string;
  policy: RuntimePermissionPolicy;
  toolName: string;
}

interface ControlledClaudeQuery {
  mcpServerStatus: ReturnType<typeof vi.fn>;
  getContextUsage: ReturnType<typeof vi.fn>;
  applyFlagSettings: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit(message: SDKMessage): void;
  fail(error: Error): void;
  finish(): void;
  initializationResult: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  setModel: ReturnType<typeof vi.fn>;
  setPermissionMode: ReturnType<typeof vi.fn>;
  stopTask: ReturnType<typeof vi.fn>;
  supportedCommands: ReturnType<typeof vi.fn>;
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage>;
}

interface ClaudeQueryCallOptions {
  allowDangerouslySkipPermissions?: boolean;
  allowedTools?: string[];
  mcpServers?: BridgeSessionOptions["mcpServers"];
  canUseTool?: CanUseTool;
  env?: Record<string, string | undefined>;
  extraArgs?: Record<string, string | null>;
  hooks?: BridgeSessionHooks;
  model?: string;
  permissionMode?: ClaudePermissionMode;
  resume?: string;
  sandbox?: BridgeSessionOptions["sandbox"];
  settings?: BridgeSessionOptions["settings"];
  sessionId?: string;
  disallowedTools?: string[];
  settingSources?: string[];
  stderr?: (data: string) => void;
}

interface ClaudeQueryCall {
  options: ClaudeQueryCallOptions;
  prompt: AsyncIterable<SDKUserMessage>;
}

interface StaleResumeErrorMessageArgs {
  missingSessionId: string;
  sessionId: string;
}

interface TempClaudeExecutable {
  binDir: string;
  executablePath: string;
}

interface ControlledClaudeQueryMessageResult {
  result: IteratorResult<SDKMessage>;
  type: "result";
}

interface ControlledClaudeQueryErrorResult {
  error: Error;
  type: "error";
}

type ControlledClaudeQueryResult =
  | ControlledClaudeQueryMessageResult
  | ControlledClaudeQueryErrorResult;

const tempDirs: string[] = [];
const CLAUDE_EXECUTABLE_NAME =
  process.platform === "win32" ? "claude.exe" : "claude";

interface StartBridgeThreadArgs {
  bridge: BridgeJsonRpcTestHarness;
  threadId: string;
}

interface ResumeBridgeThreadArgs {
  bridge: BridgeJsonRpcTestHarness;
  permissionEscalation?: "ask" | "deny";
  providerThreadId: string | null;
  requestId: number;
  threadId: string;
}

interface StopBridgeThreadArgs {
  bridge: BridgeJsonRpcTestHarness;
  queries: ControlledClaudeQuery[];
  threadId: string;
}

interface ForwardAskUserQuestionArgs {
  bridge: BridgeJsonRpcTestHarness;
  input?: ClaudeUserQuestionInput;
  toolUseID: string;
}

interface ForwardedAskUserQuestion {
  questionRequest: BridgeJsonRpcOutputMessage;
  resultPromise: ReturnType<CanUseTool>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isClaudeQueryCall(value: unknown): value is ClaudeQueryCall {
  if (!isRecord(value) || !isRecord(value.options)) {
    return false;
  }
  const { prompt } = value;
  if (
    prompt === null ||
    typeof prompt !== "object" ||
    !(Symbol.asyncIterator in prompt)
  ) {
    return false;
  }
  return (
    value.options.canUseTool === undefined ||
    typeof value.options.canUseTool === "function"
  );
}

function getProviderThreadIdFromResult(
  message: BridgeJsonRpcOutputMessage,
): string {
  if (
    !isRecord(message.result) ||
    typeof message.result.providerThreadId !== "string"
  ) {
    throw new Error("Expected response result with providerThreadId");
  }
  return message.result.providerThreadId;
}

function getLatestQueryOptions(): ClaudeQueryCallOptions {
  return getLatestQueryCall().options;
}

function getLatestQueryCall(): ClaudeQueryCall {
  const latestCall = queryMock.mock.calls.at(-1)?.[0];
  if (!isClaudeQueryCall(latestCall)) {
    throw new Error("Expected Claude SDK query options");
  }
  return latestCall;
}

function getFailedTurns(messages: BridgeJsonRpcOutputMessage[]) {
  return assembleCapturedThreadEvents(messages, "claude-code").filter(
    (event) => event.type === "turn/completed" && event.status === "failed",
  );
}

function getBridgeErrorMessages(
  messages: BridgeJsonRpcOutputMessage[],
): string[] {
  return messages.flatMap((message) => {
    if (message.method !== "error" || !isRecord(message.params)) {
      return [];
    }
    return typeof message.params.message === "string"
      ? [message.params.message]
      : [];
  });
}

function getLastCanUseTool(): CanUseTool {
  const latestCall = queryMock.mock.calls.at(-1)?.[0];
  if (!isClaudeQueryCall(latestCall) || !latestCall.options.canUseTool) {
    throw new Error("Expected Claude SDK query to receive canUseTool");
  }
  return latestCall.options.canUseTool;
}

function createControlledClaudeQuery(): ControlledClaudeQuery {
  let finishNext: ((result: IteratorResult<SDKMessage>) => void) | undefined;
  let failNext: ((error: Error) => void) | undefined;
  const pendingResults: ControlledClaudeQueryResult[] = [];
  function pushResult(result: IteratorResult<SDKMessage>): void {
    if (finishNext) {
      const resolve = finishNext;
      finishNext = undefined;
      failNext = undefined;
      resolve(result);
      return;
    }
    pendingResults.push({ type: "result", result });
  }
  function pushError(error: Error): void {
    if (failNext) {
      const reject = failNext;
      finishNext = undefined;
      failNext = undefined;
      reject(error);
      return;
    }
    pendingResults.push({ type: "error", error });
  }
  const iterator: AsyncIterator<SDKMessage> = {
    next: () => {
      const pending = pendingResults.shift();
      if (pending?.type === "result") return Promise.resolve(pending.result);
      if (pending?.type === "error") return Promise.reject(pending.error);
      return new Promise<IteratorResult<SDKMessage>>((resolve, reject) => {
        finishNext = resolve;
        failNext = reject;
      });
    },
    return: async () => {
      finishNext = undefined;
      failNext = undefined;
      return { value: undefined, done: true };
    },
  };
  return {
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(() => {
      pushResult({ value: undefined, done: true });
    }),
    emit(message: SDKMessage): void {
      pushResult({ value: message, done: false });
    },
    fail(error: Error): void {
      pushError(error);
    },
    finish() {
      pushResult({ value: undefined, done: true });
    },
    mcpServerStatus: vi
      .fn()
      .mockResolvedValue([{ name: "bb-bridge", status: "connected" }]),
    getContextUsage: vi.fn().mockResolvedValue(null),
    initializationResult: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    supportedCommands: vi.fn().mockResolvedValue([]),
    [Symbol.asyncIterator]() {
      return iterator;
    },
  };
}

async function readNextPrompt(call: ClaudeQueryCall): Promise<SDKUserMessage> {
  const result = await call.prompt[Symbol.asyncIterator]().next();
  if (result.done) {
    throw new Error("Expected Claude prompt input");
  }
  return result.value;
}

async function readNextPromptText(call: ClaudeQueryCall): Promise<string> {
  const content = (await readNextPrompt(call)).message.content;
  if (typeof content !== "string") {
    throw new Error("Expected Claude prompt text content");
  }
  return content;
}

async function invokeBridgeHooks(
  matchers:
    | readonly {
        hooks: readonly BridgePreToolUseHook[];
      }[]
    | undefined,
  input: Parameters<BridgePreToolUseHook>[0],
  toolUseId?: string,
): Promise<Awaited<ReturnType<BridgePreToolUseHook>>[]> {
  const outputs: Awaited<ReturnType<BridgePreToolUseHook>>[] = [];
  for (const matcher of matchers ?? []) {
    for (const hook of matcher.hooks) {
      outputs.push(
        await hook(input, toolUseId, {
          signal: new AbortController().signal,
        }),
      );
    }
  }
  return outputs;
}

function createResultUsage(): SdkResultUsage {
  return {
    cache_creation: {
      ephemeral_1h_input_tokens: 0,
      ephemeral_5m_input_tokens: 0,
    },
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    fallback_credit: null,
    inference_geo: "",
    input_tokens: 0,
    iterations: [],
    output_tokens: 0,
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: {
      web_fetch_requests: 0,
      web_search_requests: 0,
    },
    service_tier: "standard",
    speed: "standard",
  };
}

function createStaleResumeErrorMessage(
  args: StaleResumeErrorMessageArgs,
): SDKMessage {
  return {
    type: "result",
    subtype: "error_during_execution",
    duration_ms: 0,
    duration_api_ms: 0,
    is_error: true,
    num_turns: 0,
    stop_reason: null,
    total_cost_usd: 0,
    usage: createResultUsage(),
    modelUsage: {},
    permission_denials: [],
    errors: [`No conversation found with session ID: ${args.missingSessionId}`],
    uuid: "00000000-0000-4000-8000-000000000001",
    session_id: args.sessionId,
  };
}

function createAuthenticationErrorMessage(sessionId: string): SDKMessage {
  return {
    type: "assistant",
    error: "authentication_failed",
    message: {
      id: "authentication-error-message",
      type: "message",
      role: "assistant",
      container: null,
      content: [
        {
          type: "text",
          text: "Failed to authenticate: OAuth session expired and could not be refreshed",
          citations: null,
        },
      ],
      context_management: null,
      diagnostics: null,
      model: "<synthetic>",
      stop_details: null,
      stop_reason: "stop_sequence",
      stop_sequence: "",
      usage: createResultUsage(),
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-4000-8000-000000000002",
    session_id: sessionId,
  };
}

function createSystemInitMessage(sessionId: string): SDKMessage {
  return {
    type: "system",
    subtype: "init",
    apiKeySource: "none",
    claude_code_version: "2.1.322",
    cwd: "/tmp/worktree",
    tools: [],
    mcp_servers: [],
    model: "claude-opus-5-5",
    permissionMode: "default",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
    uuid: "00000000-0000-4000-8000-000000000003",
    session_id: sessionId,
  };
}

function createSuccessfulResultMessage(sessionId: string): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    result: "ok",
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: createResultUsage(),
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-4000-8000-000000000004",
    session_id: sessionId,
  };
}

function createAssistantToolUseMessage(
  args: AssistantToolUseMessageArgs,
): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `message-${args.toolUseId}`,
      type: "message",
      role: "assistant",
      container: null,
      content: [
        {
          type: "tool_use",
          id: args.toolUseId,
          name: args.toolName,
          input: args.toolInput,
        },
      ],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-5",
      stop_details: null,
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: createResultUsage(),
    },
    parent_tool_use_id: args.parentToolUseId,
    uuid: `00000000-0000-4000-8000-${args.toolUseId}`,
    session_id: "session-1",
  };
}

function createTempClaudeExecutable(): TempClaudeExecutable {
  const binDir = mkdtempSync(join(tmpdir(), "bb-claude-path-"));
  tempDirs.push(binDir);
  const executablePath = join(binDir, CLAUDE_EXECUTABLE_NAME);
  writeFileSync(executablePath, "#!/bin/sh\nexit 0\n");
  chmodSync(executablePath, 0o755);
  return { binDir, executablePath };
}

function createBridgeUserQuestionInput(): ClaudeUserQuestionInput {
  return {
    questions: [
      {
        question: "Which deployment target should I use?",
        header: "Target",
        options: [
          {
            label: "Staging",
            description: "Deploy to staging.",
          },
          {
            label: "Production",
            description: "Deploy to production.",
          },
        ],
        multiSelect: false,
      },
    ],
  };
}

function canonicalOptions(args?: {
  permissionEscalation?: "ask" | "deny";
  providerOptions?: Record<string, JsonValue>;
}): Record<string, JsonValue> {
  return {
    permissionMode: "accept-edits",
    permissionScope: "workspace",
    approvalReviewer: "user",
    permissionEscalation: args?.permissionEscalation ?? "ask",
    instructions: "test",
    providerOptions: {
      workflowsEnabled: false,
      ...args?.providerOptions,
    },
  };
}

function canonicalTurnParams(args: {
  threadId: string;
  providerThreadId?: string;
  expectedTurnId?: string;
  input: JsonValue[];
  permissionEscalation?: "ask" | "deny";
  providerOptions?: Record<string, JsonValue>;
}): Record<string, JsonValue> {
  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId ?? args.threadId,
    ...(args.expectedTurnId !== undefined
      ? { expectedTurnId: args.expectedTurnId }
      : {}),
    clientRequestId: "creq_abcdefghjk",
    input: args.input,
    options: canonicalOptions(args),
  };
}

function planCommandInput(text: string): JsonValue[] {
  return [
    {
      type: "text",
      text: `/plan ${text}`,
      mentions: [
        {
          start: 0,
          end: "/plan".length,
          resource: {
            kind: "command",
            trigger: "/",
            name: "plan",
            source: "command",
            origin: "builtin",
            label: "plan",
            argumentHint: null,
          },
        },
      ],
    },
  ];
}

async function startBridgeThread(args: StartBridgeThreadArgs): Promise<void> {
  args.bridge.sendRequest(1, "thread/start", {
    cwd: "/tmp/worktree",
    instructionMode: "append",
    options: canonicalOptions({}),
    threadId: args.threadId,
  });
  await args.bridge.waitForResponse(1);
}

function sendResumeThread(args: ResumeBridgeThreadArgs): void {
  args.bridge.sendRequest(args.requestId, "thread/resume", {
    cwd: "/tmp/worktree",
    instructionMode: "append",
    options: canonicalOptions({
      ...(args.permissionEscalation
        ? { permissionEscalation: args.permissionEscalation }
        : {}),
    }),
    providerThreadId: args.providerThreadId,
    threadId: args.threadId,
  });
}

async function stopBridgeThread(args: StopBridgeThreadArgs): Promise<void> {
  args.bridge.sendRequest(2, "thread/stop", {
    threadId: args.threadId,
    providerThreadId: args.threadId,
    intent: "interrupt",
    activeTurnId: null,
  });
  await args.bridge.flushWork();
  args.queries[0]?.finish();
  await args.bridge.waitForResponse(2);
}

function interactionPayload(
  message: BridgeJsonRpcOutputMessage,
): Record<string, unknown> | undefined {
  if (message.method !== BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest) {
    return undefined;
  }
  const params = message.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return undefined;
  }
  const payload = params.payload;
  return typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : undefined;
}

function isApprovalInteraction(message: BridgeJsonRpcOutputMessage): boolean {
  return interactionPayload(message)?.kind === "approval";
}

async function waitForBridgeRequest(
  bridge: BridgeJsonRpcTestHarness,
  matches: (message: BridgeJsonRpcOutputMessage) => boolean,
): Promise<BridgeJsonRpcOutputMessage> {
  return vi.waitFor(() => {
    const request = bridge.messages.find(matches);
    if (request?.id === undefined) {
      throw new Error("Expected bridge request");
    }
    return request;
  });
}

function isUserQuestionInteraction(
  message: BridgeJsonRpcOutputMessage,
): boolean {
  return interactionPayload(message)?.kind === "user_question";
}

async function forwardAskUserQuestion({
  bridge,
  input = createBridgeUserQuestionInput(),
  toolUseID,
}: ForwardAskUserQuestionArgs): Promise<ForwardedAskUserQuestion> {
  const canUseTool = getLastCanUseTool();
  const resultPromise = canUseTool("AskUserQuestion", input, {
    requestId: "control-request",
    signal: new AbortController().signal,
    toolUseID,
  });
  const questionRequest = await waitForBridgeRequest(bridge, (message) =>
    isUserQuestionInteraction(message),
  );
  if (questionRequest?.id === undefined) {
    throw new Error("Expected AskUserQuestion JSON-RPC request id");
  }
  return {
    questionRequest,
    resultPromise,
  };
}

const sharedWorktreeRoot = mkdtempSync(
  join(tmpdir(), "bb-claude-shared-worktree-"),
);
const otherWorktreeRoot = mkdtempSync(
  join(tmpdir(), "bb-claude-other-worktree-"),
);

afterAll(() => {
  rmSync(sharedWorktreeRoot, { recursive: true, force: true });
  rmSync(otherWorktreeRoot, { recursive: true, force: true });
});

describe("bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextQueryMock.mockImplementation(() => createControlledClaudeQuery());
    queryMock.mockReturnValue({
      initializationResult: vi.fn().mockResolvedValue({
        account: {},
        models: [
          {
            value: "default",
            displayName: "Default (recommended)",
            description:
              "Opus 4.8 with 1M context [NEW] · Most capable for complex work",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
          },
          {
            value: "claude-haiku-4-5",
            displayName: "Haiku",
            description: "Haiku 4.5",
          },
          {
            value: "claude-sonnet-4-6",
            displayName: "Sonnet",
            description: "Sonnet 4.6 · Best for everyday tasks",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high"],
          },
          {
            value: "claude-sonnet-4-6[1m]",
            displayName: "Sonnet (1M context)",
            description: "Sonnet 4.6 with 1M context · Billed as extra usage",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high"],
          },
        ],
      }),
      close: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const tempDir of tempDirs.splice(0)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    [200_000, false],
    [1_000_000, false],
    [200_000, true],
    [1_000_000, true],
  ])(
    "uses the reported %i capacity from initialization through assistant messages and compaction (delayed: %s)",
    async (capacity, delayed) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      const contextReads = vi.fn().mockResolvedValue({
        categories: [{ name: "Provider category", tokens: 450 }],
        totalTokens: 450,
        rawMaxTokens: capacity,
        model: "claude-test",
        isAutoCompactEnabled: false,
      });
      contextQueryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        query.getContextUsage = contextReads;
        return query;
      });
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      let resolveReport!: (report: unknown) => void;
      const pending = new Promise<unknown>((resolve) => {
        resolveReport = resolve;
      });
      const threadId = "thread-context-snapshot";
      try {
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            permissionMode: "accept-edits",
            permissionScope: "workspace",
            approvalReviewer: "user",
            permissionEscalation: "ask",
            instructions: "test",
            providerOptions: { workflowsEnabled: false },
          },
        });
        await bridge.waitForResponse(1);
        bridge.sendRequest(
          2,
          "turn/start",
          canonicalTurnParams({
            threadId,
            providerThreadId: threadId,
            input: [{ type: "text", text: "hello" }],
          }),
        );
        await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(2);
        if (delayed) contextReads.mockReturnValueOnce(pending);
        queries[0].emit({
          type: "system",
          subtype: "init",
          apiKeySource: "none",
          claude_code_version: "2.1.285",
          cwd: "/tmp/worktree",
          tools: [],
          mcp_servers: [],
          model: "claude-opus-5-5",
          permissionMode: "default",
          slash_commands: [],
          output_style: "default",
          skills: [],
          plugins: [],
          uuid: "00000000-0000-4000-8000-000000000001",
          session_id: threadId,
        });
        if (delayed) {
          await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(1));
          queries[0].emit(
            createAssistantToolUseMessage({
              parentToolUseId: null,
              toolInput: { command: "pwd" },
              toolName: "Bash",
              toolUseId: "before-capacity",
            }),
          );
          await vi.waitFor(() => {
            const events = assembleCapturedThreadEvents(
              bridge.messages,
              "claude-code",
            );
            expect(
              events
                .filter(
                  (event) => event.type === "thread/contextWindowUsage/updated",
                )
                .at(-1)?.contextWindowUsage.usedTokens,
            ).toBe(0);
          });
          resolveReport({
            categories: [{ name: "Provider category", tokens: 450 }],
            totalTokens: 450,
            rawMaxTokens: capacity,
            model: "claude-opus-5-5",
            isAutoCompactEnabled: false,
          });
        }
        await vi.waitFor(() => {
          const events = assembleCapturedThreadEvents(
            bridge.messages,
            "claude-code",
          );
          if (delayed) {
            const usage = events
              .filter(
                (event) => event.type === "thread/contextWindowUsage/updated",
              )
              .at(-1)?.contextWindowUsage;
            expect(usage?.modelContextWindow).toBe(capacity);
            expect(usage?.usedTokens).not.toBe(450);
            expect(usage?.snapshot).toBeUndefined();
            return;
          }
          const snapshots = events.filter(
            (event) =>
              event.type === "thread/contextWindowUsage/updated" &&
              event.contextWindowUsage.snapshot,
          );
          expect(snapshots).toMatchObject([
            {
              contextWindowUsage: {
                usedTokens: 450,
                modelContextWindow: capacity,
                estimated: true,
                snapshot: {
                  providerSessionId: threadId,
                  providerTurnId: null,
                  usedTokens: 450,
                  categories: [
                    {
                      label: "Provider category",
                      kind: "used",
                      tokens: 450,
                      entries: [],
                    },
                  ],
                },
              },
            },
          ]);
        });
        expect(contextReads).toHaveBeenCalledTimes(1);
        queries[0].emit(
          createAssistantToolUseMessage({
            parentToolUseId: null,
            toolInput: { command: "pwd" },
            toolName: "Bash",
            toolUseId: "context-usage",
          }),
        );
        await vi.waitFor(() => {
          const events = assembleCapturedThreadEvents(
            bridge.messages,
            "claude-code",
          );
          const usage = events
            .filter(
              (event) => event.type === "thread/contextWindowUsage/updated",
            )
            .at(-1)?.contextWindowUsage;
          expect(usage).toMatchObject({ modelContextWindow: capacity });
          expect(usage?.snapshot).toBeUndefined();
        });
        queries[0].emit(createSuccessfulResultMessage(threadId));
        await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));
        contextReads.mockResolvedValue(null);
        queries[0].emit({
          type: "system",
          subtype: "compact_boundary",
          uuid: "00000000-0000-4000-8000-000000000001",
          session_id: threadId,
          compact_metadata: {
            trigger: "manual",
            pre_tokens: 450,
            post_tokens: 100,
          },
        });
        await vi.waitFor(() => {
          const usageEvents = assembleCapturedThreadEvents(
            bridge.messages,
            "claude-code",
          ).filter(
            (event) => event.type === "thread/contextWindowUsage/updated",
          );
          expect(usageEvents.at(-1)?.contextWindowUsage).toEqual({
            usedTokens: null,
            modelContextWindow: null,
            estimated: true,
          });
          expect(contextReads).toHaveBeenCalledTimes(3);
        });
      } finally {
        await stopBridgeThread({ bridge, queries, threadId });
        bridge.restore();
      }
    },
  );

  it("keeps context usage when a stale context read finishes after the next prompt is sent", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    const report = (rawMaxTokens: number) => ({
      categories: [{ name: "Provider category", tokens: 450 }],
      totalTokens: 450,
      rawMaxTokens,
      model: "claude-test",
      isAutoCompactEnabled: false,
    });
    const contextReads = vi.fn().mockResolvedValue(report(200_000));
    contextQueryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      query.getContextUsage = contextReads;
      return query;
    });
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    let resolveReport!: (report: unknown) => void;
    contextReads.mockReturnValueOnce(report(200_000)).mockReturnValueOnce(
      new Promise<unknown>((resolve) => {
        resolveReport = resolve;
      }),
    );
    const threadId = "thread-stale-context-read";
    const usageEvents = () =>
      assembleCapturedThreadEvents(bridge.messages, "claude-code").flatMap(
        (event) =>
          event.type === "thread/contextWindowUsage/updated"
            ? [event.contextWindowUsage]
            : [],
      );
    const startTurn = async (id: number, text: string) => {
      bridge.sendRequest(
        id,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(id);
    };
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions({}),
      });
      await bridge.waitForResponse(1);
      await startTurn(2, "first");
      queries[0].emit({
        type: "system",
        subtype: "init",
        apiKeySource: "none",
        claude_code_version: "2.1.285",
        cwd: "/tmp/worktree",
        tools: [],
        mcp_servers: [],
        model: "claude-opus-5-5",
        permissionMode: "default",
        slash_commands: [],
        output_style: "default",
        skills: [],
        plugins: [],
        uuid: "00000000-0000-4000-8000-000000000001",
        session_id: threadId,
      });
      await vi.waitFor(() =>
        expect(usageEvents().at(-1)?.snapshot?.usedTokens).toBe(450),
      );
      queries[0].emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "first-turn",
        }),
      );
      queries[0].emit(createSuccessfulResultMessage(threadId));
      await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));

      await startTurn(3, "second");
      queries[0].emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Working" },
        },
        parent_tool_use_id: null,
        uuid: "00000000-0000-4000-8000-000000000005",
        session_id: threadId,
      });
      resolveReport(report(1_000_000));
      await new Promise((resolve) => setImmediate(resolve));
      queries[0].emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "after-stale-read",
        }),
      );

      await vi.waitFor(() =>
        expect(usageEvents().at(-1)).toMatchObject({
          usedTokens: 0,
          modelContextWindow: 1_000_000,
        }),
      );
      expect(
        usageEvents()
          .slice(1)
          .map((usage) => usage.usedTokens),
      ).not.toContain(null);
    } finally {
      await stopBridgeThread({ bridge, queries, threadId });
      bridge.restore();
    }
  });

  it("does not report the pre-compaction request size when a stale read finishes after compaction", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    const report = {
      categories: [{ name: "Provider category", tokens: 450 }],
      totalTokens: 450,
      rawMaxTokens: 200_000,
      model: "claude-test",
      isAutoCompactEnabled: false,
    };
    let resolveReport!: (report: unknown) => void;
    const contextReads = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockReturnValueOnce(
        new Promise<unknown>((resolve) => {
          resolveReport = resolve;
        }),
      );
    contextQueryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      query.getContextUsage = contextReads;
      return query;
    });
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const threadId = "thread-stale-read-after-compaction";
    const usageEvents = () =>
      assembleCapturedThreadEvents(bridge.messages, "claude-code").flatMap(
        (event) =>
          event.type === "thread/contextWindowUsage/updated"
            ? [event.contextWindowUsage]
            : [],
      );
    try {
      await startBridgeThread({ bridge, threadId });
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "fill the context" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0].emit({
        type: "system",
        subtype: "init",
        apiKeySource: "none",
        claude_code_version: "2.1.285",
        cwd: "/tmp/worktree",
        tools: [],
        mcp_servers: [],
        model: "claude-opus-5-5",
        permissionMode: "default",
        slash_commands: [],
        output_style: "default",
        skills: [],
        plugins: [],
        uuid: "00000000-0000-4000-8000-000000000001",
        session_id: threadId,
      });
      await vi.waitFor(() =>
        expect(usageEvents().at(-1)?.snapshot?.usedTokens).toBe(450),
      );
      queries[0].emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "before-compaction",
        }),
      );
      await vi.waitFor(() => expect(usageEvents().at(-1)?.usedTokens).toBe(0));

      queries[0].emit({
        type: "system",
        subtype: "compact_boundary",
        uuid: "00000000-0000-4000-8000-000000000002",
        session_id: threadId,
        compact_metadata: {
          trigger: "auto",
          pre_tokens: 450,
          post_tokens: 100,
        },
      });
      await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));
      queries[0].emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Continuing" },
        },
        parent_tool_use_id: null,
        uuid: "00000000-0000-4000-8000-000000000003",
        session_id: threadId,
      });
      resolveReport(report);
      await new Promise((resolve) => setImmediate(resolve));
      await bridge.flushWork();

      expect(usageEvents().at(-1)).toEqual({
        usedTokens: null,
        modelContextWindow: null,
        estimated: true,
      });
    } finally {
      await stopBridgeThread({ bridge, queries, threadId });
      bridge.restore();
    }
  });

  it.each([
    { request: "thread/start", reportsUnknownUsage: true },
    { request: "thread/resume", reportsUnknownUsage: false },
  ] as const)(
    "$request reports context usage as unknown only for a new conversation",
    async ({ request, reportsUnknownUsage }) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      const threadId = `thread-usage-after-${request}`;
      try {
        bridge.sendRequest(1, request, {
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: canonicalOptions({}),
          threadId,
          ...(request === "thread/resume"
            ? { providerThreadId: "provider-thread-usage" }
            : {}),
        });
        await bridge.waitForResponse(1);

        const unknownUsage = assembleCapturedThreadEvents(
          bridge.messages,
          "claude-code",
        ).filter(
          (event) =>
            event.type === "thread/contextWindowUsage/updated" &&
            event.contextWindowUsage.usedTokens === null,
        );
        expect(unknownUsage).toHaveLength(reportsUnknownUsage ? 1 : 0);
      } finally {
        await stopBridgeThread({ bridge, queries, threadId });
        bridge.restore();
      }
    },
  );

  it("keeps prompts on the live session while automatic context reporting is blocked", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const live = createControlledClaudeQuery();
    const reports: ControlledClaudeQuery[] = [];
    queryMock.mockReturnValue(live);
    contextQueryMock.mockImplementation(() => {
      const report = createControlledClaudeQuery();
      report.getContextUsage.mockReturnValue(new Promise(() => {}));
      reports.push(report);
      return report;
    });
    const threadId = "thread-isolated-context";
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions({}),
        dynamicTools: [
          {
            name: "probe_tool",
            description: "Probe tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      await bridge.waitForResponse(1);
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: "first" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      live.emit(createSystemInitMessage(threadId));
      live.emit(createSuccessfulResultMessage(threadId));
      await bridge.flushWork();
      expect(reports).toHaveLength(2);
      expect(reports[0].close).toHaveBeenCalledOnce();
      expect(reports[1].getContextUsage).toHaveBeenCalledOnce();
      const reportOptions = contextQueryMock.mock.calls[1][0].options;
      expect(reportOptions).toMatchObject({
        resume: expect.any(String),
        forkSession: true,
        persistSession: false,
        settings: { disableAllHooks: true },
      });
      expect(reportOptions.hooks).toBeUndefined();
      const liveBridgeServer =
        getLatestQueryOptions().mcpServers?.["bb-bridge"];
      expect(reportOptions.mcpServers["bb-bridge"].instance).not.toBe(
        liveBridgeServer?.type === "sdk"
          ? liveBridgeServer.instance
          : undefined,
      );

      bridge.sendRequest(
        3,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: "continue while report is blocked" }],
        }),
      );
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "continue while report is blocked",
      );
      await bridge.waitForResponse(3);
      expect(live.getContextUsage).not.toHaveBeenCalled();
      expect(live.close).not.toHaveBeenCalled();
      expect(queryMock).toHaveBeenCalledOnce();

      live.emit(createSuccessfulResultMessage(threadId));
      await bridge.flushWork();
      expect(reports[1].close).toHaveBeenCalledOnce();
      expect(reports).toHaveLength(3);
      expect(
        assembleCapturedThreadEvents(bridge.messages, "claude-code").filter(
          (event) => event.type === "turn/completed",
        ),
      ).toHaveLength(2);
    } finally {
      await stopBridgeThread({ bridge, queries: [live], threadId });
      expect(
        reports.every((report) => report.close.mock.calls.length === 1),
      ).toBe(true);
      bridge.restore();
    }
  });

  it("publishes the session's live slash commands as provider commands", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      query.supportedCommands.mockResolvedValue([
        { name: "simplify", description: "Simplify code", argumentHint: "" },
        {
          name: "code-review",
          description: "Review the diff",
          argumentHint: "[low|high]",
        },
        { name: "doctor", description: "Health check", argumentHint: "" },
        { name: "model", description: "Set the model", argumentHint: "" },
        {
          name: "__remote-workflow",
          description: "Internal",
          argumentHint: "",
        },
      ]);
      queries.push(query);
      return query;
    });
    const threadId = "thread-provider-commands";
    const providerCommandStates = () =>
      assembleCapturedThreadEvents(bridge.messages, "claude-code").flatMap(
        (event) =>
          event.type === "thread/extensionState/updated" &&
          event.kind === "bb/provider-commands"
            ? [event.payload]
            : [],
      );
    const init = {
      type: "system",
      subtype: "init",
      apiKeySource: "none",
      claude_code_version: "2.1.301",
      cwd: "/tmp/worktree",
      tools: [],
      mcp_servers: [],
      model: "claude-opus-5-5",
      permissionMode: "default",
      slash_commands: [
        "simplify",
        "code-review",
        "doctor",
        "model",
        "__remote-workflow",
      ],
      terminal_slash_commands: ["doctor"],
      output_style: "default",
      skills: ["simplify", "code-review", "doctor"],
      plugins: [],
      uuid: "00000000-0000-4000-8000-000000000001",
      session_id: threadId,
    } satisfies SDKMessage;
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: { workflowsEnabled: false },
        },
      });
      await bridge.waitForResponse(1);
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "hello" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0].emit(init);
      await vi.waitFor(() =>
        expect(providerCommandStates()).toEqual([
          {
            commands: [
              { name: "simplify", description: "Simplify code" },
              {
                name: "code-review",
                description: "Review the diff",
                inputHint: "[low|high]",
              },
            ],
          },
        ]),
      );
      queries[0].emit({
        ...init,
        uuid: "00000000-0000-4000-8000-000000000002",
      });
      await vi.waitFor(() =>
        expect(queries[0].supportedCommands).toHaveBeenCalledTimes(2),
      );
      queries[0].emit({
        type: "system",
        subtype: "commands_changed",
        commands: [
          { name: "simplify", description: "Simplify code", argumentHint: "" },
          { name: "model", description: "Set the model", argumentHint: "" },
          {
            name: "deploy",
            description: "Discovered mid-session",
            argumentHint: "",
          },
        ],
        uuid: "00000000-0000-4000-8000-000000000003",
        session_id: threadId,
      });
      await vi.waitFor(() =>
        expect(providerCommandStates()).toEqual([
          expect.anything(),
          {
            commands: [
              { name: "simplify", description: "Simplify code" },
              { name: "deploy", description: "Discovered mid-session" },
            ],
          },
        ]),
      );
    } finally {
      await stopBridgeThread({ bridge, queries, threadId });
      bridge.restore();
    }
  });

  it("lists a folder's commands from Claude Code without sending a prompt", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const close = vi.fn();
    queryMock.mockReturnValue({
      initializationResult: vi.fn().mockResolvedValue({
        commands: [
          { name: "simplify", description: "Simplify code", argumentHint: "" },
          { name: "model", description: "Set the model", argumentHint: "" },
          {
            name: "bb-global-skills:bb-cli",
            description: "Injected by bb",
            argumentHint: "",
          },
        ],
      }),
      close,
    });

    try {
      bridge.sendRequest(1, "commands/list", {
        envVars: {},
        cwd: "/tmp/commands-project",
      });
      const response = await bridge.waitForResponse(1);

      expect(response.result).toEqual({
        commands: [{ name: "simplify", description: "Simplify code" }],
      });
      expect(queryMock).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({ cwd: "/tmp/commands-project" }),
      });
      expect(close).toHaveBeenCalledOnce();
    } finally {
      bridge.restore();
    }
  });

  it("answers model/list with the missing-executable code when the Claude CLI is absent", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    queryMock.mockReturnValue({
      initializationResult: vi
        .fn()
        .mockRejectedValue(
          new Error("Native CLI binary for darwin-arm64 not found at /tmp/cli"),
        ),
      close: vi.fn(),
    });

    try {
      bridge.sendRequest(1, "model/list", { envVars: {} });
      const missing = await bridge.waitForResponse(1);

      expect(missing.error?.code).toBe(
        BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
      );
      expect(missing.error?.message).toContain(
        "could not find the Claude Code CLI",
      );

      queryMock.mockReturnValue({
        initializationResult: vi
          .fn()
          .mockRejectedValue(new Error("Claude SDK stream closed")),
        close: vi.fn(),
      });
      bridge.sendRequest(2, "model/list", { envVars: {} });
      const other = await bridge.waitForResponse(2);

      expect(other.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR);
      expect(other.error?.message).toBe("Claude SDK stream closed");
    } finally {
      bridge.restore();
    }
  });

  it("lists models with each request's contributed environment", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    queryMock.mockImplementation(() => ({
      initializationResult: vi.fn().mockResolvedValue({
        models: [
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5",
          },
        ],
      }),
      close: vi.fn(),
    }));
    const pooled = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1/model-list-env-test",
      ANTHROPIC_AUTH_TOKEN: "pool-token",
    };

    try {
      bridge.sendRequest(1, "model/list", { envVars: pooled });
      expect((await bridge.waitForResponse(1)).error).toBeUndefined();
      bridge.sendRequest(2, "model/list", { envVars: pooled });
      expect((await bridge.waitForResponse(2)).error).toBeUndefined();
      bridge.sendRequest(3, "model/list", {
        envVars: { ...pooled, ANTHROPIC_AUTH_TOKEN: "other-token" },
      });
      expect((await bridge.waitForResponse(3)).error).toBeUndefined();

      const probeEnvs = queryMock.mock.calls.map(
        (call) => call[0]?.options.env,
      );
      expect(probeEnvs).toEqual([
        expect.objectContaining(pooled),
        expect.objectContaining({
          ...pooled,
          ANTHROPIC_AUTH_TOKEN: "other-token",
        }),
      ]);
    } finally {
      bridge.restore();
    }
  });

  it("forks a Claude session from the session config directory through the requested checkpoint", async () => {
    const root = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(root);
    const hostConfigDir = join(root, "host-config");
    const projectConfigDir = join(root, "project-config");
    const transcriptDir = join(projectConfigDir, "projects", "-tmp-worktree");
    mkdirSync(join(hostConfigDir, "projects"), { recursive: true });
    mkdirSync(transcriptDir, { recursive: true });
    vi.stubEnv("CLAUDE_CONFIG_DIR", hostConfigDir);
    const sourceSessionId = randomUUID();
    const messageIds = [randomUUID(), randomUUID(), randomUUID()];
    writeFileSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      [
        { role: "user", text: "first question" },
        { role: "assistant", text: "first answer" },
        { role: "user", text: "discarded follow-up" },
      ]
        .map((message, index) =>
          JSON.stringify({
            type: message.role,
            uuid: messageIds[index],
            parentUuid: index === 0 ? null : messageIds[index - 1],
            sessionId: sourceSessionId,
            cwd: "/tmp/worktree",
            isSidechain: false,
            timestamp: `2026-10-26T00:00:0${index}.000Z`,
            message: { role: message.role, content: message.text },
          }),
        )
        .join("\n") + "\n",
    );
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      bridge.sendRequest(1, "thread/fork", {
        threadId: "forked-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        sourceProviderThreadId: sourceSessionId,
        sourceProviderCheckpointId: messageIds[1],
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          envVars: { CLAUDE_CONFIG_DIR: projectConfigDir },
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });

      const response = await bridge.waitForResponse(1);
      expect(response.error).toBeUndefined();
      const { providerThreadId } = z
        .object({ providerThreadId: z.string() })
        .parse(response.result);
      expect(providerThreadId).not.toBe(sourceSessionId);
      const forkedTranscript = readFileSync(
        join(transcriptDir, `${providerThreadId}.jsonl`),
        "utf8",
      );
      expect(forkedTranscript).toContain("first question");
      expect(forkedTranscript).toContain("first answer");
      expect(forkedTranscript).not.toContain("discarded follow-up");
      expect(queryMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({ resume: providerThreadId }),
        }),
      );
    } finally {
      vi.unstubAllEnvs();
      await stopBridgeThread({
        bridge,
        queries,
        threadId: "forked-thread-1",
      });
      bridge.restore();
    }
  });

  it("resumes a forked Claude session with its fork time so it does not restore the source session's scheduled tasks", async () => {
    const root = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(root);
    const configDir = join(root, "config");
    const transcriptDir = join(configDir, "projects", "-tmp-worktree");
    mkdirSync(transcriptDir, { recursive: true });
    const sourceSessionId = randomUUID();
    const messageIds = [randomUUID(), randomUUID()];
    writeFileSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      [
        { role: "user", text: "schedule a job every minute" },
        { role: "assistant", text: "scheduled" },
      ]
        .map((message, index) =>
          JSON.stringify({
            type: message.role,
            uuid: messageIds[index],
            parentUuid: index === 0 ? null : messageIds[index - 1],
            sessionId: sourceSessionId,
            cwd: "/tmp/worktree",
            isSidechain: false,
            timestamp: `2026-10-26T00:00:0${index}.000Z`,
            message: { role: message.role, content: message.text },
          }),
        )
        .join("\n") + "\n",
    );
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const options = {
      ...canonicalOptions({}),
      envVars: { CLAUDE_CONFIG_DIR: configDir },
    };
    const resumedEnv = () =>
      getLatestQueryOptions().env?.CLAUDE_CODE_RESUME_SOURCE_ALIVE;

    try {
      const beforeFork = new Date().toISOString();
      bridge.sendRequest(1, "thread/fork", {
        threadId: "side-chat",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        sourceProviderThreadId: sourceSessionId,
        options,
      });
      const { providerThreadId } = z
        .object({ providerThreadId: z.string() })
        .parse((await bridge.waitForResponse(1)).result);
      const afterFork = new Date().toISOString();
      const forkTime = resumedEnv();
      expect(getLatestQueryOptions().resume).toBe(providerThreadId);
      expect(forkTime).toBeDefined();
      expect(forkTime! >= beforeFork && forkTime! <= afterFork).toBe(true);

      bridge.sendRequest(2, "turn/start", {
        threadId: "side-chat",
        providerThreadId,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "continue", mentions: [] }],
        options: {
          ...options,
          envVars: { ...options.envVars, PLUGIN_ACCESS_TOKEN: "rotated" },
        },
      });
      await bridge.flushWork();
      expect(queries).toHaveLength(2);
      expect(getLatestQueryOptions()).toMatchObject({
        env: { PLUGIN_ACCESS_TOKEN: "rotated" },
        resume: providerThreadId,
      });
      expect(resumedEnv()).toBe(forkTime);
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "continue",
      );
      await bridge.waitForResponse(2);

      bridge.sendRequest(3, "thread/resume", {
        threadId: "side-chat-after-restart",
        providerThreadPrompted: false,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId,
        options,
      });
      expect((await bridge.waitForResponse(3)).error).toBeUndefined();
      expect(getLatestQueryOptions().resume).toBe(providerThreadId);
      expect(resumedEnv()).toBe(forkTime);

      bridge.sendRequest(4, "thread/resume", {
        threadId: "source-thread",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId: sourceSessionId,
        options,
      });
      expect((await bridge.waitForResponse(4)).error).toBeUndefined();
      expect(getLatestQueryOptions().resume).toBe(sourceSessionId);
      expect(resumedEnv()).toBeUndefined();
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("keeps manager sessions on a plain string system prompt", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a manager.",
        cwd: "/tmp/worktree",
        instructionMode: "replace",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.cwd).toBe("/tmp/worktree");
    expect(options.systemPrompt).toBe("You are a manager.");
  });

  it.each([
    { artifactsEnabled: true, inherited: {}, expected: "1" },
    { artifactsEnabled: false, inherited: {}, expected: undefined },
    {
      artifactsEnabled: false,
      inherited: { CLAUDE_CODE_ARTIFACT: "1" },
      expected: "1",
    },
  ])(
    "sets CLAUDE_CODE_ARTIFACT=$expected with artifactsEnabled=$artifactsEnabled and inherited $inherited",
    ({ artifactsEnabled, inherited, expected }) => {
      const options = buildSessionOptions(
        {
          chromeEnabled: false,
          disable1MContext: false,
          artifactsEnabled,
          sandboxEnabled: true,
          serviceTier: "default",
          workflowsEnabled: false,
          baseInstructions: "You are a coder.",
          cwd: "/tmp/worktree",
          instructionMode: "append",
          permissionMode: "default",
          permissionScope: "workspace",
        },
        inherited,
      );

      expect(options.env?.CLAUDE_CODE_ARTIFACT).toBe(expected);
    },
  );

  it("decomposes ultracode into xhigh effort plus the ultracode settings flag", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        reasoningLevel: "ultracode",
        workflowsEnabled: true,
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.effort).toBe("xhigh");
    expect(options.settings).toEqual({
      autoMemoryEnabled: true,
      enableWorkflows: true,
      ultracode: true,
      fastMode: false,
    });
  });

  it("enables workflows without the ultracode flag at lower efforts", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        reasoningLevel: "high",
        workflowsEnabled: true,
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.effort).toBe("high");
    expect(options.settings).toEqual({
      autoMemoryEnabled: true,
      enableWorkflows: true,
      ultracode: false,
      fastMode: false,
    });
  });

  it("sets fast mode only for the fast service tier at session start", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        workflowsEnabled: false,
        serviceTier: "fast",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "default",
        permissionScope: "workspace",
        model: "claude-opus-5",
      },
      {},
    );

    expect(options.settings).toMatchObject({ fastMode: true });
  });

  it("passes the memory setting when workflows are not enabled", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        reasoningLevel: "xhigh",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.settings).toEqual({
      autoMemoryEnabled: true,
      enableWorkflows: false,
      ultracode: false,
      fastMode: false,
    });
  });

  it("disables Claude auto-memory reads and writes", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        memoryEnabled: false,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.settings).toEqual({
      autoMemoryEnabled: false,
      enableWorkflows: false,
      ultracode: false,
      fastMode: false,
    });
  });

  it("leaves standard sessions on the default Claude tool preset", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        reasoningLevel: "xhigh",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.cwd).toBe("/tmp/worktree");
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "You are a coder.",
    });
    expect(options.effort).toBe("xhigh");
    expect(options.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    });
  });

  it("allows bypass mode only for full access sessions, including ones starting in plan mode", () => {
    const sessionOptions = (
      permissionMode: ClaudePermissionMode,
      permissionScope: RuntimePermissionScope,
    ) =>
      buildSessionOptions(
        {
          chromeEnabled: false,
          disable1MContext: false,
          artifactsEnabled: false,
          sandboxEnabled: true,
          workflowsEnabled: false,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          permissionMode,
          permissionScope,
          serviceTier: "default",
        },
        {},
      );

    expect(sessionOptions("plan", "full").allowBypassPermissions).toBe(true);
    expect(
      sessionOptions("bypassPermissions", "full").allowBypassPermissions,
    ).toBe(true);
    expect(sessionOptions("plan", "workspace").allowBypassPermissions).toBe(
      false,
    );
    expect(
      sessionOptions("acceptEdits", "workspace").allowBypassPermissions,
    ).toBe(false);
  });

  it("uses a Claude executable discovered from PATH for SDK sessions", () => {
    const { binDir, executablePath } = createTempClaudeExecutable();
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      { PATH: binDir },
    );

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("falls back to well-known install locations when PATH discovery fails", () => {
    const homeDir = mkdtempSync(join(tmpdir(), "bb-claude-home-"));
    tempDirs.push(homeDir);
    const localBinDir = join(homeDir, ".local", "bin");
    mkdirSync(localBinDir, { recursive: true });
    const executablePath = join(localBinDir, CLAUDE_EXECUTABLE_NAME);
    writeFileSync(executablePath, "#!/bin/sh\nexit 0\n");
    chmodSync(executablePath, 0o755);

    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      { HOME: homeDir, USERPROFILE: homeDir, PATH: "/nonexistent-bb-test-dir" },
    );

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("trims explicit Claude executable overrides before forwarding", () => {
    const { executablePath } = createTempClaudeExecutable();
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "default",
        permissionScope: "workspace",
      },
      {
        BB_CLAUDE_CODE_EXECUTABLE: `  ${executablePath}  `,
        PATH: "/usr/bin",
      },
    );

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("rejects explicit Claude executable overrides that are not executable", () => {
    const binDir = mkdtempSync(join(tmpdir(), "bb-claude-path-"));
    tempDirs.push(binDir);
    const executablePath = join(binDir, "claude");

    expect(() =>
      buildSessionOptions(
        {
          chromeEnabled: false,
          disable1MContext: false,
          artifactsEnabled: false,
          sandboxEnabled: true,
          serviceTier: "default",
          workflowsEnabled: false,
          baseInstructions: "You are a coder.",
          cwd: "/tmp/worktree",
          instructionMode: "append",
          permissionMode: "default",
          permissionScope: "workspace",
        },
        {
          BB_CLAUDE_CODE_EXECUTABLE: executablePath,
          PATH: "/usr/bin",
        },
      ),
    ).toThrow("BB_CLAUDE_CODE_EXECUTABLE must point to an executable");
  });

  it("configures acceptEdits and auto sessions with the same Claude sandbox", () => {
    const acceptEditsOptions = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "acceptEdits",
        permissionScope: "workspace",
      },
      {},
    );
    const autoOptions = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "auto",
        permissionScope: "workspace",
      },
      {},
    );

    expect(acceptEditsOptions.permissionMode).toBe("acceptEdits");
    expect(acceptEditsOptions.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: false,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: true,
      network: { allowLocalBinding: true },
    });
    expect(autoOptions.permissionMode).toBe("auto");
    expect(autoOptions.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: false,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: true,
      network: { allowLocalBinding: true },
    });
  });

  it("keeps plan sessions on native gating without the workspace sandbox", () => {
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: true,
        serviceTier: "default",
        workflowsEnabled: false,
        additionalWorkspaceWriteRoots: ["/repo/.git/worktrees/bb13"],
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "plan",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.permissionMode).toBe("plan");
    expect(options.sandbox).toBeUndefined();
    expect(options.additionalDirectories).toBeUndefined();
  });

  it("leaves the Claude sandbox off when the sandbox setting is disabled", () => {
    const worktreeGitDir = mkdtempSync(join(tmpdir(), "bb-claude-roots-"));
    const options = buildSessionOptions(
      {
        chromeEnabled: false,
        disable1MContext: false,
        artifactsEnabled: false,
        sandboxEnabled: false,
        serviceTier: "default",
        workflowsEnabled: false,
        additionalWorkspaceWriteRoots: [worktreeGitDir],
        baseInstructions: "You are a coder.",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        permissionMode: "acceptEdits",
        permissionScope: "workspace",
      },
      {},
    );

    expect(options.permissionMode).toBe("acceptEdits");
    expect(options).not.toHaveProperty("sandbox");
    expect(options.additionalDirectories).toEqual([worktreeGitDir]);
    rmSync(worktreeGitDir, { recursive: true, force: true });
  });

  describe("Bash canUseTool policy", () => {
    const WORKSPACE_AUTO_DENY_POLICY = {
      permissionMode: "auto",
      permissionScope: "workspace",
      approvalReviewer: "automatic",
      permissionEscalation: "deny",
    } satisfies RuntimePermissionPolicy;

    const policyCases = [
      {
        id: "workspace-sandbox-deny",
        name: "auto workspace sandbox denies out-of-workspace Bash",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        blockedPath: "/tmp/project",
        input: {
          command: "git status --short",
          description: "Permission boundary test",
        },
        expected: {
          behavior: "deny",
          messageIncludes: "bb's folder sandbox allows work inside",
        },
      },
      {
        id: "escalation-deny-unsandboxed-bash",
        name: "escalation deny blocks unsandboxed Bash retry",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        decisionReason: "dangerouslyDisableSandbox",
        input: {
          command: "echo hi",
          dangerouslyDisableSandbox: true,
          description: "Permission boundary test",
        },
        expected: {
          behavior: "deny",
          messageIncludes: "bb's folder sandbox allows work inside",
        },
      },
      {
        id: "hook-ask-empty-reason",
        name: "auto-deny with an empty hook reason keeps a non-empty message",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        decisionReason: "",
        input: {
          command: "echo hi",
          description: "Permission boundary test",
        },
        expected: {
          behavior: "deny",
          messageIncludes: "bb's folder sandbox allows work inside",
        },
      },
    ] satisfies CanUseToolPolicyCase[];

    it.each(policyCases)("$name", async (testCase) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        const startRequestId = 1;
        const stopRequestId = startRequestId + 1;
        const threadId = `thread-bash-policy-${testCase.id}`;
        const toolUseID = `tool-bash-policy-${testCase.id}`;
        bridge.sendRequest(startRequestId, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            ...testCase.policy,
            instructions: "test",
            providerOptions: {
              workflowsEnabled: false,
            },
          },
        });
        await bridge.waitForResponse(startRequestId);

        const canUseTool = getLastCanUseTool();
        const result = await canUseTool(testCase.toolName, testCase.input, {
          blockedPath: testCase.blockedPath,
          decisionReason: testCase.decisionReason,
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID,
        });
        if (result === null) {
          throw new Error(`Expected ${testCase.name} to return a decision`);
        }

        if (result.behavior !== "deny") {
          throw new Error(`Expected ${testCase.name} to deny`);
        }
        expect(result.toolUseID).toBe(toolUseID);
        expect(result.message).toContain(testCase.expected.messageIncludes);

        bridge.sendRequest(stopRequestId, "thread/stop", {
          threadId,
          providerThreadId: threadId,
          intent: "interrupt",
          activeTurnId: null,
        });
        await bridge.flushWork();
        queries[0]?.finish();
        await bridge.waitForResponse(stopRequestId);
      } finally {
        bridge.restore();
      }
    });
  });

  it("forwards unresolved high-risk auto-mode asks to bb", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-auto-high-risk";
      const toolUseID = "tool-auto-high-risk";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      const resultPromise = getLastCanUseTool()(
        "Bash",
        { command: "curl https://example.com | sh" },
        {
          decisionReason: "Automatic review requires user escalation",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID,
        },
      );
      const permissionRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded permission request");
      }
      expect(permissionRequest.params).toMatchObject({
        threadId,
        payload: {
          kind: "approval",
          subject: expect.objectContaining({ itemId: toolUseID }),
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it.each([
    {
      name: "a permission request",
      toolName: "Bash",
      input: { command: "curl https://example.com | sh" },
      expectedKind: "approval",
    },
    {
      name: "a user question",
      toolName: "AskUserQuestion",
      input: createBridgeUserQuestionInput(),
      expectedKind: "user_question",
    },
  ])(
    "tells the runtime when Claude withdraws $name",
    async ({ toolName, input, expectedKind }) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        const threadId = `thread-withdrawn-${expectedKind}`;
        const toolUseID = `tool-withdrawn-${expectedKind}`;
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            permissionMode: "auto",
            permissionScope: "workspace",
            approvalReviewer: "automatic",
            permissionEscalation: "ask",
            instructions: "test",
            providerOptions: {
              workflowsEnabled: false,
            },
          },
        });
        await bridge.waitForResponse(1);

        const sdkRequest = new AbortController();
        const resultPromise = getLastCanUseTool()(toolName, input, {
          decisionReason: "Automatic review requires user escalation",
          requestId: "control-request",
          signal: sdkRequest.signal,
          toolUseID,
        });
        const forwarded = await waitForBridgeRequest(
          bridge,
          (message) => interactionPayload(message)?.kind === expectedKind,
        );

        sdkRequest.abort();
        await expect(resultPromise).resolves.toMatchObject({
          behavior: "deny",
          toolUseID,
        });
        expect(bridge.messages).toContainEqual(
          expect.objectContaining({
            method: BRIDGE_NOTIFICATION_METHODS.requestCancelled,
            params: { requestId: forwarded.id },
          }),
        );

        await stopBridgeThread({ bridge, queries, threadId });
        expect(
          bridge.messages.filter(
            (message) =>
              message.method === BRIDGE_NOTIFICATION_METHODS.requestCancelled,
          ),
        ).toHaveLength(1);
      } finally {
        bridge.restore();
      }
    },
  );

  it("forwards a sandbox network ask with a grantable network permission", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-sandbox-network";
      const toolUseID = "tool-sandbox-network";
      await startBridgeThread({ bridge, threadId });

      const resultPromise = getLastCanUseTool()(
        "SandboxNetworkAccess",
        { host: "registry.npmjs.org" },
        {
          description: "Allow network connection to registry.npmjs.org?",
          requestId: "control-request",
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "addRules",
              rules: [
                {
                  toolName: "WebFetch",
                  ruleContent: "domain:registry.npmjs.org",
                },
              ],
              behavior: "allow",
              destination: "localSettings",
            },
          ],
          toolUseID,
        },
      );
      const permissionRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded permission request");
      }
      expect(permissionRequest.params).toMatchObject({
        payload: {
          kind: "approval",
          reason: "Allow network connection to registry.npmjs.org?",
          subject: {
            kind: "permission_grant",
            itemId: toolUseID,
            permissions: { network: { enabled: true } },
          },
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: {
            decision: "allow_once",
            grantedPermissions: null,
          },
        }),
      );
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "allow",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("approves only Claude Code's suggested rule when a Bash command is allowed for the session", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-bash-session-rule";
      await startBridgeThread({ bridge, threadId });

      const npmPromise = getLastCanUseTool()(
        "Bash",
        { command: "npm --version" },
        {
          blockedPath: "/tmp/outside",
          decisionReason: "This command requires approval",
          requestId: "control-request-npm",
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "addRules",
              rules: [{ toolName: "Bash", ruleContent: "npm --version" }],
              behavior: "allow",
              destination: "localSettings",
            },
          ],
          toolUseID: "tool-npm",
        },
      );
      const npmRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (npmRequest?.id === undefined) {
        throw new Error("Expected forwarded npm permission request");
      }
      expect(npmRequest.params).toMatchObject({
        payload: {
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
          subject: {
            kind: "command",
            sessionGrant: {
              network: null,
              fileSystem: { read: ["/tmp/outside"], write: ["/tmp/outside"] },
            },
          },
        },
      });
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: npmRequest.id,
          result: {
            decision: "allow_for_session",
            grantedPermissions: {
              network: null,
              fileSystem: { read: ["/tmp/outside"], write: ["/tmp/outside"] },
            },
          },
        }),
      );
      await expect(npmPromise).resolves.toMatchObject({
        behavior: "allow",
        updatedPermissions: [
          {
            type: "addDirectories",
            directories: ["/tmp/outside"],
            destination: "session",
          },
          {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "npm --version" }],
            behavior: "allow",
            destination: "session",
          },
        ],
      });

      const pythonPromise = getLastCanUseTool()(
        "Bash",
        { command: "python3 -c 'print(42)'" },
        {
          blockedPath: "/tmp/outside",
          decisionReason: "This command requires approval",
          requestId: "control-request-python",
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "addRules",
              rules: [
                { toolName: "Bash", ruleContent: "python3 -c 'print(42)'" },
              ],
              behavior: "allow",
              destination: "localSettings",
            },
          ],
          toolUseID: "tool-python",
        },
      );
      const pythonRequest = await waitForBridgeRequest(
        bridge,
        (message) =>
          isApprovalInteraction(message) && message.id !== npmRequest.id,
      );
      if (pythonRequest?.id === undefined) {
        throw new Error("Expected forwarded python permission request");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: pythonRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(pythonPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID: "tool-python",
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("forwards a permissions.ask rule prompt that carries no permission hints", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-ask-rule";
      const toolUseID = "tool-ask-rule";
      await startBridgeThread({ bridge, threadId });

      const resultPromise = getLastCanUseTool()(
        "Bash",
        { command: "git push origin main" },
        {
          description: "Push the branch to origin",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID,
        },
      );
      const permissionRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded permission request");
      }
      expect(permissionRequest.params).toMatchObject({
        threadId,
        payload: {
          kind: "approval",
          availableDecisions: ["allow_once", "deny"],
          subject: expect.objectContaining({ itemId: toolUseID }),
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: { decision: "allow_once", grantedPermissions: null },
        }),
      );
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "allow",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("forwards a permissions.ask rule prompt in full access mode when Approvals in Full Access is on", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    const uidSpy =
      process.platform === "win32"
        ? null
        : vi.spyOn(process, "getuid").mockReturnValue(1000);
    try {
      const threadId = "thread-full-ask-rule";
      const toolUseID = "tool-full-ask-rule";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
            fullAccessApprovalsEnabled: true,
          },
        },
      });
      await bridge.waitForResponse(1);

      const resultPromise = getLastCanUseTool()(
        "Bash",
        { command: "git push origin main" },
        {
          description: "Push the branch to origin",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID,
        },
      );
      await bridge.flushWork();

      const permissionRequest = bridge.messages.find((message) =>
        isApprovalInteraction(message),
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded permission request");
      }
      expect(permissionRequest.params).toMatchObject({
        threadId,
        payload: {
          kind: "approval",
          subject: expect.objectContaining({ itemId: toolUseID }),
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      uidSpy?.mockRestore();
      bridge.restore();
    }
  });

  it("approves Claude Code's prompts in full access mode until a turn turns Approvals in Full Access on", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    const uidSpy =
      process.platform === "win32"
        ? null
        : vi.spyOn(process, "getuid").mockReturnValue(1000);
    try {
      const threadId = "thread-full-default-approvals";
      const fullAccessOptions = {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        instructions: "test",
      };
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...fullAccessOptions,
          providerOptions: { workflowsEnabled: false },
        },
      });
      await bridge.waitForResponse(1);
      expect(getLatestQueryCall().options.permissionMode).toBe(
        "bypassPermissions",
      );

      const safetyCheckOptions = {
        decisionReason:
          "Dangerous rm operation on possibly-empty variable path: $W/*.log",
        requestId: "control-request",
        signal: new AbortController().signal,
      };
      await expect(
        getLastCanUseTool()(
          "Bash",
          { command: "rm -f $W/*.log" },
          { ...safetyCheckOptions, toolUseID: "tool-before-opt-in" },
        ),
      ).resolves.toMatchObject({
        behavior: "allow",
        toolUseID: "tool-before-opt-in",
      });
      expect(
        bridge.messages.filter((message) => isApprovalInteraction(message)),
      ).toHaveLength(0);

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId: threadId,
        clientRequestId: "creq_abcdefghjk",
        input: [{ type: "text", text: "keep going", mentions: [] }],
        options: {
          ...fullAccessOptions,
          providerOptions: {
            workflowsEnabled: false,
            fullAccessApprovalsEnabled: true,
          },
        },
      });
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      expect(queries).toHaveLength(1);

      const afterOptIn = getLastCanUseTool()(
        "Bash",
        { command: "rm -f $W/*.log" },
        { ...safetyCheckOptions, toolUseID: "tool-after-opt-in" },
      );
      const permissionRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded permission request");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(afterOptIn).resolves.toMatchObject({
        behavior: "deny",
        toolUseID: "tool-after-opt-in",
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      uidSpy?.mockRestore();
      bridge.restore();
    }
  });

  it("keeps approving requests itself in full access mode when running as root", async ({
    skip,
  }) => {
    skip(process.platform === "win32", "Windows has no root uid");
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(0);
    try {
      const threadId = "thread-full-root";
      const toolUseID = "tool-full-root";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(getLatestQueryCall().options.permissionMode).toBe("default");
      await expect(
        getLastCanUseTool()(
          "Bash",
          { command: "npm --version" },
          {
            decisionReason: "This command requires approval",
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID,
          },
        ),
      ).resolves.toMatchObject({ behavior: "allow", toolUseID });
      expect(
        bridge.messages.filter((message) => isApprovalInteraction(message)),
      ).toHaveLength(0);

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      uidSpy.mockRestore();
      bridge.restore();
    }
  });

  it("keeps folder grants scoped and clears them on live permission changes", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-grant-then-escalation";
      await startBridgeThread({ bridge, threadId });

      const pathGrantPromise = getLastCanUseTool()(
        "Read",
        { file_path: "/tmp/outside/notes.txt" },
        {
          blockedPath: "/tmp/outside",
          requestId: "control-request-path",
          signal: new AbortController().signal,
          toolUseID: "tool-path-grant",
        },
      );
      const pathRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (pathRequest?.id === undefined) {
        throw new Error("Expected forwarded path permission request");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: pathRequest.id,
          result: {
            decision: "allow_for_session",
            grantedPermissions: {
              network: null,
              fileSystem: { read: ["/tmp/outside"], write: [] },
            },
          },
        }),
      );
      await expect(pathGrantPromise).resolves.toMatchObject({
        behavior: "allow",
      });

      const escalationPromise = getLastCanUseTool()(
        "Read",
        { file_path: "/tmp/outside/secrets.env" },
        {
          decisionReason: "Automatic review requires user escalation",
          requestId: "control-request-escalation",
          signal: new AbortController().signal,
          toolUseID: "tool-escalation",
        },
      );
      const escalationRequest = await waitForBridgeRequest(
        bridge,
        (message) =>
          isApprovalInteraction(message) && message.id !== pathRequest.id,
      );
      if (escalationRequest?.id === undefined) {
        throw new Error("Expected forwarded escalation permission request");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: escalationRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(escalationPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID: "tool-escalation",
      });

      const cachedRequestOptions = {
        blockedPath: "/tmp/outside",
        requestId: "control-request-cached",
        signal: new AbortController().signal,
        toolUseID: "tool-cached-grant",
      };
      await expect(
        getLastCanUseTool()(
          "Read",
          { file_path: "/tmp/outside/notes.txt" },
          cachedRequestOptions,
        ),
      ).resolves.toMatchObject({ behavior: "allow" });
      bridge.sendRequest(
        10,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: "change permission roots" }],
          providerOptions: {
            additionalWorkspaceWriteRoots: [sharedWorktreeRoot],
          },
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(10);
      expect(queries).toHaveLength(1);
      const afterChange = getLastCanUseTool()(
        "Read",
        { file_path: "/tmp/outside/notes.txt" },
        cachedRequestOptions,
      );
      const renewedRequest = await waitForBridgeRequest(
        bridge,
        (message) =>
          isApprovalInteraction(message) &&
          message.id !== pathRequest.id &&
          message.id !== escalationRequest.id,
      );
      if (renewedRequest?.id === undefined)
        throw new Error(
          "Expected a fresh permission request after the live change",
        );
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: renewedRequest.id,
          result: { decision: "deny", grantedPermissions: null },
        }),
      );
      await expect(afterChange).resolves.toMatchObject({ behavior: "deny" });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("forwards AskUserQuestion through canUseTool and returns the answer payload", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-ask-user-question";
      const toolUseID = "tool-question-1";
      const questionInput = createBridgeUserQuestionInput();
      const updatedInput = {
        questions: questionInput.questions,
        answers: {
          "Which deployment target should I use?": "Staging",
        },
      };

      await startBridgeThread({ bridge, threadId });
      const { questionRequest, resultPromise } = await forwardAskUserQuestion({
        bridge,
        input: questionInput,
        toolUseID,
      });

      expect(questionRequest.method).toBe(
        BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
      );
      const questionPayload = interactionPayload(questionRequest);
      expect(questionPayload?.kind).toBe("user_question");
      expect(questionPayload?.questions).toMatchObject([
        {
          prompt: "Which deployment target should I use?",
          shortLabel: "Target",
          multiSelect: false,
          options: [{ label: "Staging" }, { label: "Production" }],
        },
      ]);

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: questionRequest.id,
          result: {
            kind: "user_answer",
            answers: {
              [`${toolUseID}:question-1`]: {
                selected: [`${toolUseID}:question-1:option-1`],
              },
            },
          },
        }),
      );

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "allow",
        toolUseID,
        updatedInput,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("forwards ExitPlanMode for user approval in plan mode", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-exit-plan-plan";
      const toolUseID = "tool-exit-plan-1";
      const input = {
        plan: "# Plan\n\nDo the thing.",
        planFilePath: "/tmp/plans/do-the-thing.md",
      };

      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
            claudeCodePermissionMode: "plan",
          },
        },
      });
      await bridge.waitForResponse(1);

      const canUseTool = getLastCanUseTool();
      const resultPromise = canUseTool("ExitPlanMode", input, {
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID,
      });
      const approvalRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (approvalRequest?.id === undefined) {
        throw new Error("Expected ExitPlanMode to request user approval");
      }
      expect(approvalRequest).toMatchObject({
        params: {
          threadId,
          payload: {
            kind: "approval",
            subject: expect.objectContaining({ itemId: toolUseID }),
          },
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: approvalRequest.id,
          result: {
            decision: "deny",
            grantedPermissions: null,
          },
        }),
      );

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        message: expect.stringContaining("The user rejected this plan."),
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it.each([
    { mode: "full", nativeMode: "bypassPermissions" },
    { mode: "auto", nativeMode: "auto" },
    { mode: "accept-edits", nativeMode: "acceptEdits" },
    { mode: "full", nativeMode: "bypassPermissions", samePreset: true },
    { mode: "auto", nativeMode: "auto", samePreset: true },
    { mode: "accept-edits", nativeMode: "acceptEdits", samePreset: true },
    { mode: "accept-edits", nativeMode: "acceptEdits", refuse: true },
  ] as const)(
    "prepares the $mode sandbox before approving a Plan preset ($samePreset, $refuse)",
    async (testCase) => {
      const { mode, nativeMode } = testCase;
      const samePreset = "samePreset" in testCase;
      const refuse = "refuse" in testCase;
      const full = mode === "full";
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        const threadId = `thread-plan-restores-${mode}`;
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            permissionMode: samePreset ? mode : full ? "auto" : "full",
            permissionScope: samePreset
              ? full
                ? "full"
                : "workspace"
              : full
                ? "workspace"
                : "full",
            approvalReviewer: samePreset
              ? full
                ? null
                : mode === "auto"
                  ? "automatic"
                  : "user"
              : full
                ? "automatic"
                : null,
            permissionEscalation: samePreset
              ? full
                ? null
                : "ask"
              : full
                ? "ask"
                : null,
            instructions: "test",
            providerOptions: {
              workflowsEnabled: false,
              claudeCodePermissionMode: "plan",
              sandboxEnabled: true,
              additionalWorkspaceWriteRoots: [sharedWorktreeRoot],
            },
          },
        });
        await bridge.waitForResponse(1);

        const options = {
          ...canonicalOptions(),
          permissionMode: mode,
          permissionScope: full ? "full" : "workspace",
          approvalReviewer: full
            ? null
            : mode === "auto"
              ? "automatic"
              : "user",
          permissionEscalation: full ? null : "ask",
          providerOptions: {
            workflowsEnabled: false,
            sandboxEnabled: true,
            additionalWorkspaceWriteRoots: [sharedWorktreeRoot],
          },
        };
        bridge.sendRequest(10, "turn/start", {
          ...canonicalTurnParams({
            threadId,
            input: [
              {
                type: "text",
                text: "Continue planning with the new permission preset after approval",
              },
            ],
          }),
          options,
        });
        await bridge.flushWork();
        expect(getLatestQueryOptions().permissionMode).toBe("plan");
        if (full) {
          expect(getLatestQueryOptions().allowDangerouslySkipPermissions).toBe(
            true,
          );
          expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");
        } else {
          if (samePreset) {
            expect(getLatestQueryOptions()).toMatchObject({
              sandbox: {
                enabled: true,
                filesystem: { allowWrite: [sharedWorktreeRoot] },
              },
              additionalDirectories: [sharedWorktreeRoot],
            });
          } else
            expect(queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
              sandbox: expect.objectContaining({
                enabled: true,
                filesystem: { allowWrite: [sharedWorktreeRoot] },
              }),
              permissions: { additionalDirectories: [sharedWorktreeRoot] },
            });
          expect(queries[0]?.setPermissionMode).not.toHaveBeenCalled();
        }
        await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(10);

        const canUseTool = getLastCanUseTool();
        const planPromise = canUseTool(
          "ExitPlanMode",
          { plan: "# Plan" },
          {
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID: "tool-plan",
          },
        );
        const approvalRequest = await waitForBridgeRequest(bridge, (message) =>
          isApprovalInteraction(message),
        );
        if (approvalRequest?.id === undefined) {
          throw new Error("Expected ExitPlanMode to request user approval");
        }

        if (refuse)
          queries
            .at(-1)
            ?.setPermissionMode.mockRejectedValueOnce(
              new Error("disabled by settings or configuration"),
            );
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: approvalRequest.id,
            result: { decision: "allow_once", grantedPermissions: null },
          }),
        );
        await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
        await bridge.flushWork();
        if (refuse) {
          expect(assembleCapturedThreadEvents(bridge.messages)).toContainEqual(
            expect.objectContaining({
              type: "provider/error",
              message: expect.stringContaining("Failed to leave Plan mode"),
            }),
          );
          await stopBridgeThread({
            bridge,
            queries: queries.slice(-1),
            threadId,
          });
          return;
        }
        await bridge.flushWork();

        expect(queries.at(-1)?.setPermissionMode).toHaveBeenLastCalledWith(
          nativeMode,
        );
        expect(queries).toHaveLength(full && !samePreset ? 2 : 1);

        if (!full) {
          for (const [id, sandboxEnabled] of [
            [11, false],
            [12, true],
          ] as const) {
            bridge.sendRequest(id, "turn/start", {
              ...canonicalTurnParams({
                threadId,
                input: [
                  { type: "text", text: "Update sandbox after approval" },
                ],
              }),
              options: {
                ...options,
                providerOptions: { ...options.providerOptions, sandboxEnabled },
              },
            });
            await bridge.flushWork();
            expect(queries).toHaveLength(2);
            if (sandboxEnabled) {
              expect(queries[1]?.applyFlagSettings).toHaveBeenLastCalledWith({
                sandbox: expect.objectContaining({
                  enabled: true,
                  filesystem: { allowWrite: [sharedWorktreeRoot] },
                }),
                permissions: { additionalDirectories: [sharedWorktreeRoot] },
              });
            } else {
              expect(queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
                permissions: { additionalDirectories: [sharedWorktreeRoot] },
              });
              expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");
              expect(getLatestQueryOptions().settings).not.toHaveProperty(
                "sandbox",
              );
            }
            await readNextPrompt(getLatestQueryCall());
            await bridge.waitForResponse(id);
          }
        }

        await stopBridgeThread({
          bridge,
          queries: queries.slice(-1),
          threadId,
        });
      } finally {
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  function skillMention(start: number, trigger: "$" | "/", name: string) {
    return {
      start,
      end: start + 1 + name.length,
      resource: {
        kind: "command",
        trigger,
        name,
        source: "skill",
        origin: "user",
        label: name,
        argumentHint: null,
      },
    };
  }

  it.each([
    {
      name: "an embedded dollar skill",
      input: [
        {
          type: "text",
          text: "Use $review but keep $PATH and $review",
          mentions: [skillMention(4, "$", "review")],
        },
      ],
      expected: "/review Use review but keep $PATH and $review",
    },
    {
      name: "an embedded slash skill",
      input: [
        {
          type: "text",
          text: "Please use /review on this",
          mentions: [skillMention(11, "/", "review")],
        },
      ],
      expected: "/review Please use review on this",
    },
    {
      name: "a trailing dollar skill",
      input: [
        {
          type: "text",
          text: "use the $review",
          mentions: [skillMention(8, "$", "review")],
        },
      ],
      expected: "/review use the review",
    },
    {
      name: "a leading dollar skill",
      input: [
        {
          type: "text",
          text: "$review the diff",
          mentions: [skillMention(0, "$", "review")],
        },
      ],
      expected: "/review the diff",
    },
    {
      name: "a skill in a later input fragment",
      input: [
        { type: "text", text: "Inspect this fixture.", mentions: [] },
        {
          type: "text",
          text: "$review",
          mentions: [skillMention(0, "$", "review")],
        },
      ],
      expected: "/review Inspect this fixture.\nreview",
    },
    {
      name: "several selected skills",
      input: [
        {
          type: "text",
          text: "Run $lint then $review",
          mentions: [
            skillMention(4, "$", "lint"),
            skillMention(15, "$", "review"),
          ],
        },
      ],
      expected: "Run /lint then /review",
    },
  ])(
    "sends $name to Claude as a leading command only when it is the only selection",
    async ({ input, expected }) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        const threadId = "thread-selected-skill";
        await startBridgeThread({ bridge, threadId });
        const call = getLatestQueryCall();
        bridge.sendRequest(
          2,
          "turn/start",
          canonicalTurnParams({ threadId, input }),
        );

        expect(await readNextPromptText(call)).toBe(expected);
        await bridge.waitForResponse(2);
        await stopBridgeThread({ bridge, queries, threadId });
      } finally {
        bridge.restore();
      }
    },
  );

  it("switches a live session into Plan mode when a later turn carries /plan", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-plan-mid-conversation";
      await startBridgeThread({ bridge, threadId });
      const query = queries[0];
      const call = getLatestQueryCall();
      if (!query) {
        throw new Error("Expected live Claude query");
      }
      expect(call.options.permissionMode).toBe("acceptEdits");

      const planMention = {
        start: 0,
        end: 5,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          source: "command",
          origin: "builtin",
          label: "plan",
          argumentHint: null,
        },
      };
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [
            {
              type: "text",
              text: "/plan Create hello.txt containing hello world",
              mentions: [planMention],
            },
          ],
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      );
      const prompt = await readNextPromptText(call);
      await bridge.waitForResponse(2);
      expect(query.setPermissionMode).toHaveBeenCalledWith("plan");
      expect(prompt).toBe("Create hello.txt containing hello world");
      expect(queries).toHaveLength(1);
      expect(query.close).not.toHaveBeenCalled();

      const canUseTool = getLastCanUseTool();
      const planPromise = canUseTool(
        "ExitPlanMode",
        { plan: "# Plan" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-plan",
        },
      );
      const approvalRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (approvalRequest?.id === undefined) {
        throw new Error("Expected ExitPlanMode to request user approval");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: approvalRequest.id,
          result: { decision: "allow_once", grantedPermissions: null },
        }),
      );
      await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
      await bridge.flushWork();
      expect(query.setPermissionMode).toHaveBeenLastCalledWith("acceptEdits");

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("enters Plan mode from a /plan steer and only re-requests it after the plan is approved", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-plan-live-steer";
      await startBridgeThread({ bridge, threadId });
      const query = queries[0];
      const call = getLatestQueryCall();
      if (!query) {
        throw new Error("Expected live Claude query");
      }
      expect(call.options.permissionMode).toBe("acceptEdits");

      bridge.sendRequest(
        2,
        "turn/steer",
        canonicalTurnParams({
          threadId,
          expectedTurnId: "turn-1",
          input: planCommandInput("add a README"),
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      );
      expect(await readNextPromptText(call)).toBe("add a README");
      await bridge.waitForResponse(2);
      expect(queries).toHaveLength(1);
      expect(query.close).not.toHaveBeenCalled();
      expect(query.setPermissionMode).toHaveBeenCalledTimes(1);
      expect(query.setPermissionMode).toHaveBeenCalledWith("plan");

      bridge.sendRequest(
        3,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: "keep planning", mentions: [] }],
        }),
      );
      expect(await readNextPromptText(call)).toBe("keep planning");
      await bridge.waitForResponse(3);
      expect(query.setPermissionMode).toHaveBeenCalledTimes(1);

      bridge.sendRequest(
        4,
        "turn/steer",
        canonicalTurnParams({
          threadId,
          expectedTurnId: "turn-2",
          input: planCommandInput("also consider tests"),
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      );
      expect(await readNextPromptText(call)).toBe("also consider tests");
      await bridge.waitForResponse(4);
      expect(query.setPermissionMode).toHaveBeenCalledTimes(1);

      const canUseTool = getLastCanUseTool();
      const planPromise = canUseTool(
        "ExitPlanMode",
        { plan: "# Plan" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-plan",
        },
      );
      const approvalRequest = await waitForBridgeRequest(bridge, (message) =>
        isApprovalInteraction(message),
      );
      if (approvalRequest?.id === undefined) {
        throw new Error("Expected ExitPlanMode to request user approval");
      }
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: approvalRequest.id,
          result: { decision: "allow_once", grantedPermissions: null },
        }),
      );
      await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
      await bridge.flushWork();
      expect(query.setPermissionMode).toHaveBeenLastCalledWith("acceptEdits");

      bridge.sendRequest(
        5,
        "turn/steer",
        canonicalTurnParams({
          threadId,
          expectedTurnId: "turn-3",
          input: planCommandInput("plan the follow-up"),
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      );
      expect(await readNextPromptText(call)).toBe("plan the follow-up");
      await bridge.waitForResponse(5);
      expect(queries).toHaveLength(1);
      expect(query.setPermissionMode).toHaveBeenCalledTimes(3);
      expect(query.setPermissionMode).toHaveBeenLastCalledWith("plan");

      bridge.sendRequest(6, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      query.finish();
      await bridge.waitForResponse(6);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("fails a /plan turn instead of running it in the old mode when the SDK refuses the switch", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      query.setPermissionMode.mockRejectedValue(
        new Error("control request refused"),
      );
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-plan-live-session-refused";
      await startBridgeThread({ bridge, threadId });
      const query = queries[0];
      const call = getLatestQueryCall();
      if (!query) {
        throw new Error("Expected live Claude query");
      }

      const promptRead = readNextPromptText(call).catch(() => undefined);
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: planCommandInput("add a README"),
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      );
      await expect(bridge.waitForResponse(2)).resolves.toMatchObject({
        error: { message: expect.stringContaining("control request refused") },
      });
      expect(query.close).not.toHaveBeenCalled();

      await stopBridgeThread({ bridge, queries, threadId });
      expect(await promptRead).toBeUndefined();
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("denies ExitPlanMode without prompting when the plan is missing", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-exit-plan-invalid";
      await startBridgeThread({ bridge, threadId });

      const canUseTool = getLastCanUseTool();
      const result = await canUseTool(
        "ExitPlanMode",
        { plan: "" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-bad-plan",
        },
      );

      expect(result).toMatchObject({ behavior: "deny" });
      expect(
        bridge.messages.some((message) => isApprovalInteraction(message)),
      ).toBe(false);

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("dispatches an inbound request whose id collides with a pending bb request", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-colliding-request-id";
      await startBridgeThread({ bridge, threadId });
      const { questionRequest, resultPromise } = await forwardAskUserQuestion({
        bridge,
        toolUseID: "tool-question-collision",
      });
      const collidingId = questionRequest.id;
      if (collidingId === undefined) {
        throw new Error("Expected a pending bridge request id");
      }

      let questionSettled = false;
      void resultPromise.then(() => {
        questionSettled = true;
      });

      bridge.sendRequest(collidingId, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "colliding turn", mentions: [] }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      await bridge.flushWork();

      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "colliding turn",
      );
      expect(questionSettled).toBe(false);

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: collidingId,
          result: { kind: "user_question", behavior: "deny" },
        }),
      );
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("answers a schema-invalid request with an error instead of dropping it", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);

    try {
      bridge.sendRequest(11, "turn/start", {
        threadId: "thread-invalid-params",
        providerThreadId: "thread-invalid-params",
        input: [{ type: "text", text: "hi", mentions: [] }],
        clientRequestId: "not-a-client-request-id",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      const invalidParams = await bridge.waitForResponse(11);
      expect(invalidParams.error?.code).toBe(-32602);
      expect(invalidParams.error?.message).toContain("clientRequestId");

      bridge.sendRequest(12, "turn/teleport", { threadId: "thread-unknown" });
      const unknownMethod = await bridge.waitForResponse(12);
      expect(unknownMethod.error).toMatchObject({
        code: -32601,
        message: "Unknown method: turn/teleport",
      });
    } finally {
      bridge.restore();
    }
  });

  it("does not answer a response line that matches no pending request", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);

    try {
      handleLine(JSON.stringify({ jsonrpc: "2.0", id: 4, result: {} }));
      await bridge.flushWork();
      expect(bridge.messages).toEqual([]);
    } finally {
      bridge.restore();
    }
  });

  it("denies invalid AskUserQuestion input before forwarding to bb", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-invalid-ask-user-question-input";
      await startBridgeThread({ bridge, threadId });

      const canUseTool = getLastCanUseTool();
      await expect(
        canUseTool(
          "AskUserQuestion",
          { questions: [] },
          {
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID: "tool-question-invalid-input",
          },
        ),
      ).resolves.toMatchObject({
        behavior: "deny",
        message:
          "The user did not answer: bb could not show the question (the AskUserQuestion input is invalid).",
      });
      expect(
        bridge.messages.some((message) => isUserQuestionInteraction(message)),
      ).toBe(false);

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("denies AskUserQuestion when bb returns an interactive request error", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-ask-user-question-error";
      const toolUseID = "tool-question-error";
      await startBridgeThread({ bridge, threadId });
      const { questionRequest, resultPromise } = await forwardAskUserQuestion({
        bridge,
        toolUseID,
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: questionRequest.id,
          error: {
            code: -32000,
            message: "No interactive request handler is configured",
          },
        }),
      );

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        message:
          "The user did not answer: bb stopped waiting for the answer (No interactive request handler is configured).",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("denies AskUserQuestion when bb returns an invalid response payload", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-ask-user-question-invalid-response";
      const toolUseID = "tool-question-invalid-response";
      await startBridgeThread({ bridge, threadId });
      const { questionRequest, resultPromise } = await forwardAskUserQuestion({
        bridge,
        toolUseID,
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: questionRequest.id,
          result: { kind: "user_answer", answers: {} },
        }),
      );

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        message: expect.stringContaining(
          "The user did not answer: the answer did not fit the question (Missing answer",
        ),
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("denies AskUserQuestion when bb returns a mismatched response kind", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-ask-user-question-kind-mismatch";
      const toolUseID = "tool-question-kind-mismatch";
      await startBridgeThread({ bridge, threadId });
      const { questionRequest, resultPromise } = await forwardAskUserQuestion({
        bridge,
        toolUseID,
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: questionRequest.id,
          result: {
            decision: "deny",
            grantedPermissions: null,
          },
        }),
      );

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        message:
          "The user did not answer: bb could not read the answer it received.",
        toolUseID,
      });

      await stopBridgeThread({ bridge, queries, threadId });
    } finally {
      bridge.restore();
    }
  });

  it("returns the bridge-owned Claude model list from the SDK probe", async () => {
    const { binDir, executablePath } = createTempClaudeExecutable();
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi.fn().mockResolvedValue({
        models: [
          {
            value: "default",
            resolvedModel: "claude-opus-5[1m]",
            displayName: "Default (recommended)",
            description: "Opus 5 with 1M context",
          },
          {
            value: "opus[1m]",
            resolvedModel: "claude-opus-5[1m]",
            displayName: "Opus",
            description: "Opus 5 with 1M context",
          },
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5",
          },
        ],
      }),
      close,
    });

    const { models, selectedOnlyModels } = await listClaudeCodeBridgeModels({
      PATH: binDir,
    });
    expect(models.map((model) => model.model)).toEqual([
      "claude-opus-5[1m]",
      "claude-sonnet-5",
    ]);
    expect(models.filter((model) => model.isDefault)).toEqual([
      expect.objectContaining({
        model: "claude-opus-5[1m]",
        displayName: "Opus 5 (1M)",
      }),
    ]);
    expect(selectedOnlyModels.map((model) => model.model)).toEqual([
      "opus[1m]",
      "sonnet",
    ]);
    expect(queryMock).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        pathToClaudeCodeExecutable: executablePath,
        persistSession: false,
      }),
    });
    const probePrompt: AsyncIterable<SDKUserMessage> | undefined =
      queryMock.mock.calls.at(-1)?.[0]?.prompt;
    if (probePrompt === undefined) {
      throw new Error("Expected the model probe prompt");
    }
    await expect(probePrompt[Symbol.asyncIterator]().next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
    const probeOptions = queryMock.mock.calls.at(-1)?.[0]?.options;
    expect(probeOptions).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(probeOptions).not.toHaveProperty("permissionMode");
    expect(close).toHaveBeenCalledOnce();
  });

  it("treats an empty Claude model report as a discovery failure", async () => {
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi.fn().mockResolvedValue({ models: [] }),
      close,
    });

    await expect(listClaudeCodeBridgeModels(process.env)).rejects.toThrow(
      "Claude Code reported no models.",
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("recovers model discovery when an inherited model conflicts with client data", async () => {
    const failedClose = vi.fn();
    const recoveredClose = vi.fn();
    queryMock
      .mockReturnValueOnce({
        initializationResult: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "Error: --client-data-url: the document covers models matching ^claude-current, and this session runs claude-previous; pass the matching --model.",
            ),
          ),
        close: failedClose,
      })
      .mockReturnValueOnce({
        initializationResult: vi.fn().mockResolvedValue({
          models: [
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5",
              displayName: "Sonnet",
              description: "Sonnet 5",
            },
          ],
        }),
        close: recoveredClose,
      });
    const env = {
      ...process.env,
      ANTHROPIC_MODEL: "claude-previous",
      CLAUDE_CODE_CLIENT_DATA_URL: "https://example.com/client-data",
    };

    await expect(listClaudeCodeBridgeModels(env)).resolves.toMatchObject({
      models: [expect.objectContaining({ model: "claude-sonnet-5" })],
    });
    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[1]?.[0]?.options.env).toEqual({
      ...env,
      ANTHROPIC_MODEL: undefined,
    });
    expect(env.ANTHROPIC_MODEL).toBe("claude-previous");
    expect(failedClose).toHaveBeenCalledOnce();
    expect(recoveredClose).toHaveBeenCalledOnce();
  });

  it("propagates Claude model discovery failures and closes the probe", async () => {
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi
        .fn()
        .mockRejectedValue(new Error("temporary discovery failure")),
      close,
    });

    await expect(listClaudeCodeBridgeModels(process.env)).rejects.toThrow(
      "temporary discovery failure",
    );
    expect(queryMock).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("exposes the host HOME and CLAUDE settings cascade to the Claude SDK on thread/start", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    const originalHome = process.env.HOME;
    process.env.HOME = "/Users/test-bb";
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thread-home-config",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      const queryOptions = getLatestQueryOptions();
      expect(queryOptions.env?.HOME).toBe("/Users/test-bb");
      expect(queryOptions.env?.CLAUDE_CODE_ENTRYPOINT).toBe("cli");
      expect(queryOptions.env?.CLAUDE_AGENT_SDK_CLIENT_APP).toBeUndefined();
      expect(queryOptions.settingSources).toEqual(["user", "project", "local"]);

      bridge.sendRequest(2, "thread/stop", {
        threadId: "thread-home-config",
        providerThreadId: "thread-home-config",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(2);
    } finally {
      if (originalHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = originalHome;
      }
      bridge.restore();
    }
  });

  it("includes captured Claude stderr when the SDK stream fails", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-sdk-stderr-error";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      getLatestQueryOptions().stderr?.(
        "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\n",
      );
      queries[0]?.fail(new Error("Claude Code process exited with code 1"));
      await bridge.flushWork();

      const errorMessages = getBridgeErrorMessages(bridge.messages);
      expect(errorMessages).toHaveLength(1);
      expect(errorMessages[0]).toContain(
        "Claude Code process exited with code 1",
      );
      expect(errorMessages[0]).toContain("Claude Code stderr:");
      expect(errorMessages[0]).toContain(
        "cannot be used with root/sudo privileges",
      );

      bridge.sendRequest(2, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.waitForResponse(2);
    } finally {
      bridge.restore();
    }
  });

  it("passes thread/start max reasoningLevel through to Claude SDK effort and thinking display", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thread-reasoning",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          reasoningLevel: "max",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(queryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            effort: "max",
            thinking: {
              type: "adaptive",
              display: "summarized",
            },
          }),
        }),
      );

      bridge.sendRequest(2, "thread/stop", {
        threadId: "thread-reasoning",
        providerThreadId: "thread-reasoning",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(2);
    } finally {
      bridge.restore();
    }
  });

  it("passes thread/start write roots to the Claude sandbox and only directories to --add-dir", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const rootsDir = mkdtempSync(join(tmpdir(), "bb-claude-roots-"));
    const worktreeGitDir = join(rootsDir, "worktrees", "bb13");
    const objectsDir = join(rootsDir, "objects");
    const packedRefsLock = join(rootsDir, "packed-refs.lock");
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(objectsDir);

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thread-roots",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
            additionalWorkspaceWriteRoots: [
              worktreeGitDir,
              objectsDir,
              packedRefsLock,
            ],
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(queryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            permissionMode: "acceptEdits",
            additionalDirectories: [worktreeGitDir, objectsDir],
            sandbox: expect.objectContaining({
              filesystem: {
                allowWrite: [worktreeGitDir, objectsDir, packedRefsLock],
              },
            }),
          }),
        }),
      );

      bridge.sendRequest(2, "thread/stop", {
        threadId: "thread-roots",
        providerThreadId: "thread-roots",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(2);
    } finally {
      bridge.restore();
      rmSync(rootsDir, { recursive: true, force: true });
    }
  });

  it("passes thread/resume additional workspace-write roots to Claude SDK options", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const rootsDir = mkdtempSync(join(tmpdir(), "bb-claude-roots-"));
    const worktreeGitDir = join(rootsDir, "worktrees", "bb13");
    const objectsDir = join(rootsDir, "objects");
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(objectsDir);

    try {
      bridge.sendRequest(1, "thread/resume", {
        threadId: "thread-resume-roots",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId: "provider-thread-roots",
        options: {
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "deny",
          providerOptions: {
            workflowsEnabled: false,
            additionalWorkspaceWriteRoots: [worktreeGitDir, objectsDir],
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(queryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            permissionMode: "auto",
            additionalDirectories: [worktreeGitDir, objectsDir],
            sandbox: expect.objectContaining({
              filesystem: {
                allowWrite: [worktreeGitDir, objectsDir],
              },
            }),
          }),
        }),
      );

      bridge.sendRequest(2, "thread/stop", {
        threadId: "thread-resume-roots",
        providerThreadId: "thread-resume-roots",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(2);
    } finally {
      bridge.restore();
      rmSync(rootsDir, { recursive: true, force: true });
    }
  });

  it("rebuilds the session before the next turn when a writable folder is removed", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const rootsDir = mkdtempSync(join(tmpdir(), "bb-claude-roots-"));
    const extraFolder = join(rootsDir, "api");
    const threadStorage = join(rootsDir, "storage");
    mkdirSync(extraFolder);
    mkdirSync(threadStorage);
    const threadId = "thread-folder-removed";

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions({
          providerOptions: {
            additionalWorkspaceWriteRoots: [extraFolder, threadStorage],
          },
        }),
      });
      const providerThreadId = getProviderThreadIdFromResult(
        await bridge.waitForResponse(1),
      );
      expect(queries).toHaveLength(1);

      bridge.sendRequest(2, "turn/start", {
        ...canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "Use both writable folders" }],
        }),
        options: canonicalOptions({
          providerOptions: {
            additionalWorkspaceWriteRoots: [extraFolder, threadStorage],
          },
        }),
      });
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
      await bridge.flushWork();

      bridge.sendRequest(10, "turn/start", {
        ...canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "Continue without the api folder" }],
        }),
        options: canonicalOptions({
          providerOptions: { additionalWorkspaceWriteRoots: [threadStorage] },
        }),
      });
      await bridge.flushWork();

      expect(queries).toHaveLength(2);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
        additionalDirectories: [threadStorage],
        sandbox: expect.objectContaining({
          filesystem: { allowWrite: [threadStorage] },
        }),
      });
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(10);

      await stopBridgeThread({ bridge, queries: queries.slice(-1), threadId });
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
      rmSync(rootsDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["a wrapper script", '#!/bin/sh\nexec claude "$@"\n', true],
    ["Claude's own binary", "\u007fELF", false],
  ])(
    "switches the model of a live session started through %s",
    async (_name, content, relaunches) => {
      const { executablePath } = createTempClaudeExecutable();
      writeFileSync(executablePath, content);
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      const threadId = `model-switch-${relaunches}`;
      const options = (model: string) => ({
        ...canonicalOptions(),
        model,
        envVars: { BB_CLAUDE_CODE_EXECUTABLE: executablePath },
      });
      const warnings = () =>
        assembleCapturedThreadEvents(bridge.messages, "claude-code").filter(
          (event) => event.type === "provider/warning",
        );
      try {
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: options("model-a"),
        });
        const providerThreadId = getProviderThreadIdFromResult(
          await bridge.waitForResponse(1),
        );
        const send = async (
          id: number,
          method: "turn/start" | "turn/steer",
          model: string,
        ) => {
          bridge.sendRequest(id, method, {
            ...canonicalTurnParams({
              threadId,
              providerThreadId,
              expectedTurnId: "active-turn",
              input: [{ type: "text", text: `message ${id}` }],
            }),
            options: options(model),
          });
          await bridge.flushWork();
          await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
            `message ${id}`,
          );
          expect(await bridge.waitForResponse(id)).not.toHaveProperty("error");
        };
        await send(2, "turn/start", "model-a");
        queries[0]?.emit(createSystemInitMessage(providerThreadId));

        await send(3, "turn/steer", "model-b");
        expect(queries).toHaveLength(1);
        expect(queries[0]?.close).not.toHaveBeenCalled();
        expect(queries[0]?.setModel.mock.calls).toEqual(
          relaunches ? [] : [["model-b"]],
        );
        expect(warnings()).toHaveLength(relaunches ? 1 : 0);
        queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
        await bridge.flushWork();

        await send(4, "turn/start", "model-c");
        if (relaunches) {
          expect(queries).toHaveLength(2);
          expect(queries[0]?.close).toHaveBeenCalled();
          expect(getLatestQueryOptions()).toMatchObject({
            resume: providerThreadId,
            model: "model-c",
            pathToClaudeCodeExecutable: executablePath,
          });
          expect(queries[1]?.setModel).not.toHaveBeenCalled();
        } else {
          expect(queries).toHaveLength(1);
          expect(queries[0]?.setModel).toHaveBeenLastCalledWith("model-c");
        }
        queries.at(-1)?.emit(createSuccessfulResultMessage(providerThreadId));
        await bridge.flushWork();

        await send(5, "turn/start", "model-c");
        expect(queries).toHaveLength(relaunches ? 2 : 1);
        expect(warnings()).toHaveLength(relaunches ? 1 : 0);
        queries.at(-1)?.emit(createSuccessfulResultMessage(providerThreadId));
        await bridge.flushWork();

        bridge.sendRequest(6, "thread/resume", {
          threadId,
          providerThreadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: options("model-d"),
        });
        expect(await bridge.waitForResponse(6)).not.toHaveProperty("error");
        if (relaunches) {
          expect(queries).toHaveLength(3);
          expect(getLatestQueryOptions()).toMatchObject({
            resume: providerThreadId,
            model: "model-d",
          });
        } else {
          expect(queries).toHaveLength(1);
          expect(queries[0]?.setModel).toHaveBeenLastCalledWith("model-d");
        }
        await stopBridgeThread({
          bridge,
          queries: queries.slice(-1),
          threadId,
        });
      } finally {
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  it("returns an existing live same-provider thread/resume session", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-idempotent";
      const providerThreadId = "provider-thread-idempotent";
      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 1,
        threadId,
      });
      const firstResponse = await bridge.waitForResponse(1);

      expect(getProviderThreadIdFromResult(firstResponse)).toBe(
        providerThreadId,
      );
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
      });

      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 2,
        threadId,
      });
      const duplicateResponse = await bridge.waitForResponse(2);

      expect(getProviderThreadIdFromResult(duplicateResponse)).toBe(
        providerThreadId,
      );
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queries).toHaveLength(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      queries[0]?.finish();
      bridge.restore();
    }
  });

  it("gives Claude Code contributed MCP servers beside bb's tools, and rebuilds the session only when they change", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const threadId = "thread-contributed-mcp";
    const providerThreadId = "provider-thread-contributed-mcp";
    const resume = (requestId: number, token: string): void => {
      bridge.sendRequest(requestId, "thread/resume", {
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions({}),
        providerThreadId,
        threadId,
        dynamicTools: [
          {
            name: "probe_tool",
            description: "Probe tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        mcpServers: [
          {
            type: "http",
            name: "bb",
            url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
            headers: { "x-gateway-token": token },
          },
        ],
      });
    };

    try {
      resume(1, "token-1");
      await bridge.waitForResponse(1);
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(Object.keys(getLatestQueryOptions().mcpServers ?? {})).toEqual([
        "bb",
        "bb-bridge",
      ]);
      expect(getLatestQueryOptions().mcpServers?.bb).toEqual({
        type: "http",
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        headers: { "x-gateway-token": "token-1" },
      });
      expect(getLatestQueryOptions().allowedTools).toEqual([
        "mcp__bb-bridge__probe_tool",
      ]);

      resume(2, "token-1");
      await bridge.waitForResponse(2);
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();

      resume(3, "token-2");
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(3);
      expect(queryMock).toHaveBeenCalledTimes(2);
      expect(queries[0]?.close).toHaveBeenCalled();
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
        mcpServers: {
          bb: { headers: { "x-gateway-token": "token-2" } },
        },
      });
    } finally {
      for (const query of queries) query.finish();
      bridge.restore();
    }
  });

  it("rebuilds for enforcement changes but applies model changes live", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-reconfigure-permissions";
      const providerThreadId = "provider-thread-reconfigure-permissions";
      bridge.sendRequest(1, "thread/resume", {
        threadId,
        providerThreadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(queries).toHaveLength(1);
      expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");

      bridge.sendRequest(2, "thread/resume", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId,
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(2);

      expect(queries).toHaveLength(2);
      expect(queries[0]?.close).toHaveBeenCalledTimes(1);
      expect(getLatestQueryOptions()).toMatchObject({
        permissionMode: "acceptEdits",
        resume: providerThreadId,
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: true,
          allowUnsandboxedCommands: true,
        },
      });

      bridge.sendRequest(3, "thread/resume", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId,
        options: {
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "deny",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(3);

      expect(queries).toHaveLength(3);
      expect(queries[1]?.close).toHaveBeenCalledTimes(1);
      expect(getLatestQueryOptions()).toMatchObject({
        permissionMode: "auto",
        resume: providerThreadId,
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: true,
          allowUnsandboxedCommands: true,
        },
      });

      bridge.sendRequest(4, "thread/resume", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId,
        options: {
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "deny",
          instructions: "test",
          model: "claude-opus-4-1",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(4);

      expect(queries).toHaveLength(3);
      expect(queries[2]?.close).not.toHaveBeenCalled();
      expect(queries[2]?.setModel).toHaveBeenCalledWith("claude-opus-4-1");

      bridge.sendRequest(5, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[2]?.finish();
      await bridge.waitForResponse(5);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("keeps a live Claude session across an escalation-only resume change", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-escalation-only";
      const providerThreadId = "provider-thread-escalation-only";
      sendResumeThread({ bridge, providerThreadId, requestId: 1, threadId });
      await bridge.waitForResponse(1);

      expect(queries).toHaveLength(1);

      sendResumeThread({
        bridge,
        permissionEscalation: "deny",
        providerThreadId,
        requestId: 2,
        threadId,
      });
      await bridge.waitForResponse(2);

      expect(queries).toHaveLength(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("keeps the resumed session id when Claude fails before announcing a session", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const threadId = "thread-failed-startup";
    const savedSessionId = "saved-session";
    try {
      sendResumeThread({
        bridge,
        requestId: 1,
        threadId,
        providerThreadId: savedSessionId,
      });
      await bridge.waitForResponse(1);
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: savedSessionId,
          input: [{ type: "text", text: "first" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0]?.emit({
        type: "result",
        subtype: "error_during_execution",
        duration_ms: 0,
        duration_api_ms: 0,
        is_error: true,
        num_turns: 0,
        stop_reason: null,
        total_cost_usd: 0,
        usage: createResultUsage(),
        modelUsage: {},
        permission_denials: [],
        errors: ["organization settings unavailable"],
        uuid: "00000000-0000-4000-8000-000000000005",
        session_id: "unsaved-session",
      });
      await bridge.flushWork();
      expect(
        bridge.messages.filter(
          (message) => message.method === "thread/identity",
        ),
      ).not.toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            providerThreadId: "unsaved-session",
          }),
        }),
      );
      expect(contextQueryMock).not.toHaveBeenCalled();
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it.each(["chromeEnabled", "disable1MContext", "artifactsEnabled"])(
    "restarts the Claude process before the next turn when %s changes",
    async (setting) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      const threadId = `thread-${setting}`;

      try {
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            permissionMode: "accept-edits",
            permissionScope: "workspace",
            approvalReviewer: "user",
            permissionEscalation: "ask",
            instructions: "test",
            providerOptions: { workflowsEnabled: false, [setting]: true },
          },
        });
        await bridge.waitForResponse(1);
        if (setting === "chromeEnabled") {
          expect(getLatestQueryOptions().extraArgs).toEqual({
            chrome: null,
            "replay-user-messages": null,
          });
        } else if (setting === "artifactsEnabled") {
          expect(getLatestQueryOptions().env?.CLAUDE_CODE_ARTIFACT).toBe("1");
        } else {
          expect(
            getLatestQueryOptions().env?.CLAUDE_CODE_DISABLE_1M_CONTEXT,
          ).toBe("1");
        }

        bridge.sendRequest(
          2,
          "turn/start",
          canonicalTurnParams({
            threadId,
            providerThreadId: threadId,
            input: [{ type: "text", text: "same setting" }],
            providerOptions: { [setting]: true },
          }),
        );
        await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(2);
        expect(queries).toHaveLength(1);
        queries[0]?.emit(createSystemInitMessage(threadId));
        queries[0]?.emit(createSuccessfulResultMessage(threadId));
        await bridge.flushWork();

        bridge.sendRequest(
          3,
          "turn/start",
          canonicalTurnParams({
            threadId,
            providerThreadId: threadId,
            input: [{ type: "text", text: "setting turned off" }],
            providerOptions: { [setting]: false },
          }),
        );
        await bridge.flushWork();
        expect(queries).toHaveLength(2);
        expect(queries[0]?.close).toHaveBeenCalled();
        expect(getLatestQueryOptions()).toMatchObject({ resume: threadId });
        expect(getLatestQueryOptions().extraArgs).toEqual({
          "replay-user-messages": null,
        });
        expect(
          getLatestQueryOptions().env?.CLAUDE_CODE_DISABLE_1M_CONTEXT,
        ).toBe("0");
        expect(getLatestQueryOptions().env).not.toHaveProperty(
          "CLAUDE_CODE_ARTIFACT",
        );
        await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
          "setting turned off",
        );
        await bridge.waitForResponse(3);
        expect(
          bridge.messages.filter(
            (message) => message.method === "session/replaced",
          ),
        ).toContainEqual(
          expect.objectContaining({
            params: expect.objectContaining({
              contextLost: false,
              providerThreadId: threadId,
              threadId,
            }),
          }),
        );
      } finally {
        bridge.sendRequest(4, "thread/stop", {
          threadId,
          providerThreadId: threadId,
          intent: "interrupt",
          activeTurnId: null,
        });
        await bridge.flushWork();
        queries.at(-1)?.finish();
        await bridge.waitForResponse(4);
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  it.each(["turn/start", "turn/steer"])(
    "refreshes permissions before %s and preserves the conversation",
    async (method) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      const threadId = `thread-permissions-${method}`;
      const options = (full: boolean) => ({
        ...canonicalOptions(),
        permissionMode: full ? "full" : "auto",
        permissionScope: full ? "full" : "workspace",
        approvalReviewer: full ? null : "automatic",
        permissionEscalation: full ? null : "ask",
        providerOptions: {
          workflowsEnabled: false,
          sandboxEnabled: true,
          additionalWorkspaceWriteRoots: [sharedWorktreeRoot],
        },
      });

      try {
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: options(false),
        });
        const providerThreadId = getProviderThreadIdFromResult(
          await bridge.waitForResponse(1),
        );
        expect(getLatestQueryOptions().permissionMode).toBe("auto");

        bridge.sendRequest(2, "turn/start", {
          ...canonicalTurnParams({
            threadId,
            providerThreadId,
            input: [{ type: "text", text: "first" }],
          }),
          options: options(false),
        });
        await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(2);
        if (method === "turn/start") {
          queries[0]?.emit(createSystemInitMessage(providerThreadId));
          queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
          await bridge.flushWork();
        }

        bridge.sendRequest(20, method, {
          ...canonicalTurnParams({
            threadId,
            providerThreadId,
            expectedTurnId: "active-turn",
            input: [{ type: "text", text: "update roots before full" }],
          }),
          options: {
            ...options(false),
            providerOptions: {
              workflowsEnabled: false,
              sandboxEnabled: true,
              additionalWorkspaceWriteRoots: [
                sharedWorktreeRoot,
                otherWorktreeRoot,
              ],
            },
          },
        });
        await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(20);
        expect(queries).toHaveLength(1);

        for (const [id, full] of [
          [3, true],
          [4, false],
          [5, true],
        ] as const) {
          bridge.sendRequest(id, method, {
            ...canonicalTurnParams({
              threadId,
              providerThreadId,
              expectedTurnId: "active-turn",
              input: [{ type: "text", text: `permissions ${id}` }],
            }),
            options: options(full),
          });
          await bridge.flushWork();
          const leftSandbox = id === 5 && method === "turn/start";
          expect(queries).toHaveLength(leftSandbox ? 3 : 2);
          expect(queries[0]?.close).toHaveBeenCalledTimes(1);
          expect(queries[1]?.close).toHaveBeenCalledTimes(leftSandbox ? 1 : 0);
          expect(queries[1]?.interrupt).not.toHaveBeenCalled();
          expect(getLatestQueryOptions()).toMatchObject({
            resume: providerThreadId,
            allowDangerouslySkipPermissions: true,
          });
          if (id !== 3) {
            expect(queries[1]?.setPermissionMode).toHaveBeenLastCalledWith(
              full ? "bypassPermissions" : "auto",
            );
            expect(queries[1]?.applyFlagSettings).toHaveBeenLastCalledWith({
              ...(full
                ? {}
                : {
                    sandbox: expect.objectContaining({
                      enabled: true,
                      filesystem: { allowWrite: [sharedWorktreeRoot] },
                    }),
                  }),
              permissions: {
                additionalDirectories: full ? [] : [sharedWorktreeRoot],
              },
            });
          }
          if (id === 3 || leftSandbox) {
            expect(getLatestQueryOptions().permissionMode).toBe(
              "bypassPermissions",
            );
            expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");
            expect(getLatestQueryOptions().settings).toMatchObject({
              permissions: { additionalDirectories: [] },
            });
            expect(getLatestQueryOptions().settings).not.toHaveProperty(
              "sandbox",
            );
          }
          await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
            `permissions ${id}`,
          );
          await bridge.waitForResponse(id);
          if (method === "turn/start") {
            queries
              .at(-1)
              ?.emit(createSuccessfulResultMessage(providerThreadId));
            await bridge.flushWork();
          }
        }
        const live = queries.at(-1);
        live?.setPermissionMode.mockRejectedValueOnce(
          new Error("permission mode refused"),
        );
        bridge.sendRequest(6, method, {
          ...canonicalTurnParams({
            threadId,
            providerThreadId,
            expectedTurnId: "active-turn",
            input: [{ type: "text", text: "refused input" }],
          }),
          options: options(false),
        });
        expect(await bridge.waitForResponse(6)).toMatchObject({
          error: { message: "permission mode refused" },
        });
        bridge.sendRequest(7, method, {
          ...canonicalTurnParams({
            threadId,
            providerThreadId,
            expectedTurnId: "active-turn",
            input: [{ type: "text", text: "retry input" }],
          }),
          options: options(false),
        });
        await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
          "retry input",
        );
        await bridge.waitForResponse(7);
        expect(queries.at(-1)).toBe(live);
        expect(live?.setPermissionMode).toHaveBeenLastCalledWith("auto");
      } finally {
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  it("applies a sandbox turned on live and restarts Claude without it when turned off", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const threadId = "thread-sandbox-setting";

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: { workflowsEnabled: false, sandboxEnabled: false },
        },
      });
      await bridge.waitForResponse(1);
      expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");

      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "same sandbox setting" }],
          providerOptions: { sandboxEnabled: false },
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      expect(queries).toHaveLength(1);
      queries[0]?.emit(createSuccessfulResultMessage(threadId));
      await bridge.flushWork();

      bridge.sendRequest(
        3,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "sandbox turned on" }],
          providerOptions: { sandboxEnabled: true },
        }),
      );
      await bridge.flushWork();
      expect(queries).toHaveLength(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();
      expect(queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
        sandbox: expect.objectContaining({
          enabled: true,
          autoAllowBashIfSandboxed: true,
        }),
        permissions: { additionalDirectories: [] },
      });
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "sandbox turned on",
      );
      await bridge.waitForResponse(3);
      expect(
        bridge.messages.filter(
          (message) => message.method === "session/replaced",
        ),
      ).toHaveLength(0);
      queries[0]?.emit(createSuccessfulResultMessage(threadId));
      await bridge.flushWork();

      bridge.sendRequest(
        4,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "sandbox turned off" }],
          providerOptions: { sandboxEnabled: false },
        }),
      );
      await bridge.flushWork();
      expect(queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
        permissions: { additionalDirectories: [] },
      });
      expect(queries).toHaveLength(2);
      expect(queries[0]?.close).toHaveBeenCalled();
      expect(getLatestQueryOptions()).not.toHaveProperty("sandbox");
      expect(getLatestQueryOptions().settings).not.toHaveProperty("sandbox");
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "sandbox turned off",
      );
      await bridge.waitForResponse(4);
      expect(
        bridge.messages.filter(
          (message) => message.method === "session/replaced",
        ),
      ).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({ contextLost: false }),
        }),
      );
    } finally {
      bridge.sendRequest(5, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries.at(-1)?.finish();
      await bridge.waitForResponse(5);
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("applies turn model, reasoning, memory, and workflow settings live", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-live-settings";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          model: "claude-haiku-4-5",
          reasoningLevel: "low",
          providerOptions: {
            workflowsEnabled: false,
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      await bridge.waitForResponse(1);

      const query = queries[0];
      const call = getLatestQueryCall();
      const hooks = call.options.hooks;
      if (!query || !hooks) {
        throw new Error("Expected live Claude query and hooks");
      }

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "Use the new live settings" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          model: "claude-opus-5[1m]",
          reasoningLevel: "max",
          serviceTier: "fast",
          providerOptions: {
            workflowsEnabled: true,
            memoryEnabled: false,
            providerSubagentsEnabled: true,
          },
        },
      });
      await readNextPrompt(call);
      await bridge.waitForResponse(2);

      expect(queries).toHaveLength(1);
      expect(query.close).not.toHaveBeenCalled();
      expect(query.setModel).toHaveBeenCalledWith("claude-opus-5[1m]");
      expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
        autoMemoryEnabled: false,
        enableWorkflows: true,
        effortLevel: "max",
        ultracode: false,
        fastMode: true,
      });

      const enabledWorkflowOutputs = await invokeBridgeHooks(
        hooks.PreToolUse,
        {
          hook_event_name: "PreToolUse",
          tool_name: "Workflow",
          tool_input: {},
          tool_use_id: "tool-enabled-workflow",
          session_id: "session-1",
          transcript_path: "/tmp/transcript.jsonl",
          cwd: "/tmp/worktree",
        },
        "tool-enabled-workflow",
      );
      expect(enabledWorkflowOutputs).not.toContainEqual(
        expect.objectContaining({
          hookSpecificOutput: expect.objectContaining({
            permissionDecision: "deny",
          }),
        }),
      );

      bridge.sendRequest(3, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "Flip the live feature settings" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          model: "claude-opus-5[1m]",
          reasoningLevel: "xhigh",
          serviceTier: "default",
          providerOptions: {
            workflowsEnabled: false,
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      await readNextPrompt(call);
      await bridge.waitForResponse(3);

      expect(queries).toHaveLength(1);
      expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
        autoMemoryEnabled: true,
        enableWorkflows: false,
        effortLevel: "xhigh",
        ultracode: false,
        fastMode: false,
      });
      const disabledWorkflowOutputs = await invokeBridgeHooks(
        hooks.PreToolUse,
        {
          hook_event_name: "PreToolUse",
          tool_name: "Workflow",
          tool_input: {},
          tool_use_id: "tool-disabled-workflow",
          session_id: "session-1",
          transcript_path: "/tmp/transcript.jsonl",
          cwd: "/tmp/worktree",
        },
        "tool-disabled-workflow",
      );
      expect(disabledWorkflowOutputs).toContainEqual(
        expect.objectContaining({
          hookSpecificOutput: expect.objectContaining({
            permissionDecision: "deny",
          }),
        }),
      );

      bridge.sendRequest(4, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      query.finish();
      await bridge.waitForResponse(4);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it.each([false, true])(
    "updates subagent tools across turns while preserving the conversation (initially enabled: %s)",
    async (initiallyEnabled) => {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      const options = (providerSubagentsEnabled: boolean) => ({
        permissionMode: "accept-edits",
        permissionScope: "workspace",
        approvalReviewer: "user",
        permissionEscalation: "ask",
        instructions: "test",
        providerOptions: { providerSubagentsEnabled },
      });
      const expectedTools = (enabled: boolean) =>
        enabled ? undefined : ["Agent", "Task", "ListAgents"];

      try {
        const threadId = "thread-subagents-disabled";
        const providerThreadId = "claude-subagent-conversation";
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: options(initiallyEnabled),
        });
        await bridge.waitForResponse(1);
        expect(getLatestQueryCall().options.disallowedTools).toEqual(
          expectedTools(initiallyEnabled),
        );

        for (const [index, enabled] of [
          initiallyEnabled,
          !initiallyEnabled,
          initiallyEnabled,
        ].entries()) {
          const requestId = index + 2;
          bridge.sendRequest(requestId, "turn/start", {
            threadId,
            providerThreadId,
            input: [
              {
                type: "text",
                text: "Continue with the current subagent setting",
              },
            ],
            clientRequestId: "creq_abcdefghjk",
            options: options(enabled),
          });
          await vi.waitFor(() => expect(queries).toHaveLength(index + 1));
          await readNextPrompt(getLatestQueryCall());
          await bridge.waitForResponse(requestId);
          expect(getLatestQueryCall().options.disallowedTools).toEqual(
            expectedTools(enabled),
          );
          if (index > 0) {
            expect(queries[index - 1]?.close).toHaveBeenCalled();
            expect(getLatestQueryCall().options.resume).toBe(providerThreadId);
          } else {
            expect(queries[0]?.close).not.toHaveBeenCalled();
          }
          const hookEnabled = index === 0 ? !enabled : enabled;
          if (index === 0) {
            bridge.sendRequest(10, "turn/steer", {
              ...canonicalTurnParams({
                threadId,
                providerThreadId,
                expectedTurnId: "active-turn",
                input: [
                  { type: "text", text: "Change subagents during this turn" },
                ],
              }),
              options: options(hookEnabled),
            });
            await readNextPrompt(getLatestQueryCall());
            await bridge.waitForResponse(10);
            expect(queries).toHaveLength(1);
            expect(queries[0]?.close).not.toHaveBeenCalled();
          }
          const hooks = getLatestQueryCall().options.hooks;
          if (!hooks) throw new Error("Expected tracking hooks");
          for (const toolName of ["Agent", "Task", "ListAgents"]) {
            const outputs = await invokeBridgeHooks(
              hooks.PreToolUse,
              {
                hook_event_name: "PreToolUse",
                tool_name: toolName,
                tool_input: {},
                tool_use_id: "subagent-probe",
                session_id: providerThreadId,
                transcript_path: "/tmp/transcript.jsonl",
                cwd: "/tmp/worktree",
              },
              "subagent-probe",
            );
            const denial = expect.objectContaining({
              hookSpecificOutput: expect.objectContaining({
                permissionDecision: "deny",
              }),
            });
            if (hookEnabled) expect(outputs).not.toContainEqual(denial);
            else expect(outputs).toContainEqual(denial);
          }
          queries[index]?.emit(createSystemInitMessage(providerThreadId));
          queries[index]?.emit(createSuccessfulResultMessage(providerThreadId));
          await bridge.flushWork();
        }
      } finally {
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  it("keeps background subagents on their parent tool escalation when canUseTool omits agent metadata", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-background-escalation";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      const call = getLatestQueryCall();
      const hooks = call.options.hooks;
      if (!hooks) {
        throw new Error("Expected Claude SDK hooks");
      }

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "Start denied background work" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          providerOptions: {},
        },
      });
      const deniedPrompt = await readNextPrompt(call);
      await bridge.waitForResponse(2);
      if (!deniedPrompt.uuid) {
        throw new Error("Expected denied prompt UUID");
      }

      const denyParentToolUseId = "tool-agent-deny";
      queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { prompt: "Start denied background work" },
          toolName: "Agent",
          toolUseId: denyParentToolUseId,
        }),
      );
      await bridge.flushWork();

      bridge.sendRequest(3, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "Start interactive background work" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      const askPrompt = await readNextPrompt(call);
      await bridge.waitForResponse(3);
      if (!askPrompt.uuid) {
        throw new Error("Expected ask prompt UUID");
      }

      const denyToolUseId = "tool-background-deny";
      queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: denyParentToolUseId,
          toolInput: {
            command: "echo hi",
            dangerouslyDisableSandbox: true,
          },
          toolName: "Bash",
          toolUseId: denyToolUseId,
        }),
      );
      await expect(
        getLastCanUseTool()(
          "Bash",
          { command: "echo hi", dangerouslyDisableSandbox: true },
          {
            decisionReason: "dangerouslyDisableSandbox",
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID: denyToolUseId,
          },
        ),
      ).resolves.toMatchObject({ behavior: "deny" });

      const askParentToolUseId = "tool-agent-ask";
      queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { prompt: "Start interactive background work" },
          toolName: "Agent",
          toolUseId: askParentToolUseId,
        }),
      );
      await bridge.flushWork();

      bridge.sendRequest(4, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input: [{ type: "text", text: "Return to denied work" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          providerOptions: {},
        },
      });
      const latestPrompt = await readNextPrompt(call);
      await bridge.waitForResponse(4);
      if (!latestPrompt.uuid) {
        throw new Error("Expected latest prompt UUID");
      }

      const askToolUseId = "tool-background-ask";
      queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: askParentToolUseId,
          toolInput: {
            command: "echo hi",
            dangerouslyDisableSandbox: true,
          },
          toolName: "Bash",
          toolUseId: askToolUseId,
        }),
      );

      const askResultPromise = getLastCanUseTool()(
        "Bash",
        { command: "echo hi", dangerouslyDisableSandbox: true },
        {
          decisionReason: "dangerouslyDisableSandbox",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: askToolUseId,
        },
      );
      const permissionRequest = await waitForBridgeRequest(
        bridge,
        (message) =>
          isApprovalInteraction(message) &&
          isRecord(interactionPayload(message)?.subject) &&
          (interactionPayload(message)?.subject as { itemId?: unknown })
            .itemId === askToolUseId,
      );
      if (permissionRequest?.id === undefined) {
        throw new Error("Expected forwarded background permission request");
      }
      expect(permissionRequest.params).toMatchObject({
        threadId,
        payload: {
          kind: "approval",
          subject: expect.objectContaining({ itemId: askToolUseId }),
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permissionRequest.id,
          result: {
            decision: "deny",
            grantedPermissions: null,
          },
        }),
      );
      await expect(askResultPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID: askToolUseId,
      });

      bridge.sendRequest(5, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(5);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("replaces a live thread/resume session when the provider thread differs", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-different-provider";
      const originalProviderThreadId = "provider-thread-original";
      const replacementProviderThreadId = "provider-thread-replacement";
      sendResumeThread({
        bridge,
        providerThreadId: originalProviderThreadId,
        requestId: 1,
        threadId,
      });
      await bridge.waitForResponse(1);

      sendResumeThread({
        bridge,
        providerThreadId: replacementProviderThreadId,
        requestId: 2,
        threadId,
      });
      const replacementResponse = await bridge.waitForResponse(2);

      expect(getProviderThreadIdFromResult(replacementResponse)).toBe(
        replacementProviderThreadId,
      );
      expect(queries).toHaveLength(2);
      expect(queries[0]?.close).toHaveBeenCalledTimes(1);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: replacementProviderThreadId,
      });

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("refuses a thread/resume with no provider thread id", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    queryMock.mockImplementation(() => createControlledClaudeQuery());

    try {
      sendResumeThread({
        bridge,
        providerThreadId: null,
        requestId: 1,
        threadId: "thread-resume-no-provider",
      });
      await expect(bridge.waitForResponse(1)).resolves.toMatchObject({
        error: {
          code: -32602,
          message: expect.stringContaining("providerThreadId"),
        },
      });
    } finally {
      bridge.restore();
    }
  });

  it("replaces a stream-ended same-provider thread/resume session", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-stream-ended";
      const providerThreadId = "provider-thread-stream-ended";
      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 1,
        threadId,
      });
      await bridge.waitForResponse(1);

      queries[0]?.finish();
      await bridge.flushWork();

      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 2,
        threadId,
      });
      const replacementResponse = await bridge.waitForResponse(2);

      expect(getProviderThreadIdFromResult(replacementResponse)).toBe(
        providerThreadId,
      );
      expect(queries).toHaveLength(2);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
      });

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("waits for a closing same-provider thread/resume session before replacing it", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-resume-closing";
      const providerThreadId = "provider-thread-closing";
      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 1,
        threadId,
      });
      await bridge.waitForResponse(1);

      bridge.sendRequest(2, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 3,
        threadId,
      });
      await bridge.flushWork();

      expect(bridge.hasResponse(3)).toBe(false);
      expect(queries).toHaveLength(1);

      queries[0]?.finish();
      await bridge.waitForResponse(2);
      const resumeResponse = await bridge.waitForResponse(3);

      expect(getProviderThreadIdFromResult(resumeResponse)).toBe(
        providerThreadId,
      );
      expect(queries).toHaveLength(2);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
      });

      bridge.sendRequest(4, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(4);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("resumes a Claude session when follow-up arrives after an SDK stream error", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-sdk-error-follow-up";
      const inputText = "Continue after the provider error";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      const startResponse = await bridge.waitForResponse(1);
      const providerThreadId = getProviderThreadIdFromResult(startResponse);

      bridge.sendRequest(4, "turn/start", {
        ...canonicalTurnParams({
          threadId,
          input: [
            { type: "text", text: "Start the original task", mentions: [] },
          ],
        }),
        providerThreadId,
        clientRequestId: "creq_abcdefghjm",
      });
      await readNextPromptText(getLatestQueryCall());
      await bridge.waitForResponse(4);

      queries[0]?.fail(new Error("Claude SDK exploded"));
      await bridge.flushWork();

      expect(
        bridge.messages.some(
          (message) =>
            message.method === "error" &&
            isRecord(message.params) &&
            message.params.threadId === threadId &&
            message.params.message === "Claude SDK exploded",
        ),
      ).toBe(true);

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId,
        input: [{ type: "text", text: inputText }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      await bridge.flushWork();

      expect(queries).toHaveLength(2);
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
      });
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        inputText,
      );
      await bridge.waitForResponse(2);

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      bridge.restore();
    }
  });

  it("settles a background command when the Claude SDK stream ends under it", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-sdk-ended-background-command";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      const providerThreadId = getProviderThreadIdFromResult(
        await bridge.waitForResponse(1),
      );
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "Watch CI in the background" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0]?.emit({
        type: "system",
        subtype: "task_started",
        task_id: "b55rxfnlv",
        description: "Watch CI, Build & Push and the deploy run in sequence",
        task_type: "local_bash",
        uuid: "00000000-0000-4000-8000-000000000002",
        session_id: providerThreadId,
      });
      queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
      await bridge.flushWork();

      queries[0]?.fail(
        new Error("Claude Code process terminated by signal SIGKILL"),
      );
      await bridge.flushWork();

      expect(
        assembleCapturedThreadEvents(bridge.messages, "claude-code").flatMap(
          (event) => {
            const item =
              event.type === "item/started" ||
              event.type === "item/backgroundTask/completed"
                ? event.item
                : null;
            return item?.type === "backgroundTask"
              ? [
                  {
                    type: event.type,
                    familyId: item.familyId,
                    status: item.status,
                    taskStatus: item.taskStatus,
                  },
                ]
              : [];
          },
        ),
      ).toEqual([
        {
          type: "item/started",
          familyId: "b55rxfnlv",
          status: "pending",
          taskStatus: "running",
        },
        {
          type: "item/backgroundTask/completed",
          familyId: "b55rxfnlv",
          status: "interrupted",
          taskStatus: "stopped",
        },
      ]);

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.waitForResponse(3);
    } finally {
      bridge.restore();
    }
  });

  it("stops one background command through the Claude SDK", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-stop-one-background-command";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions({}),
      });
      const providerThreadId = getProviderThreadIdFromResult(
        await bridge.waitForResponse(1),
      );
      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "Serve the docs in the background" }],
        }),
      );
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);
      queries[0]?.emit({
        type: "system",
        subtype: "task_started",
        task_id: "b2z037fen",
        description: "Serve the docs",
        task_type: "local_bash",
        uuid: "00000000-0000-4000-8000-000000000003",
        session_id: providerThreadId,
      });
      queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
      await bridge.flushWork();

      bridge.sendRequest(3, "thread/backgroundTask/stop", {
        threadId,
        providerThreadId,
        familyId: "b2z037fen",
      });
      expect(await bridge.waitForResponse(3)).toMatchObject({ result: {} });
      expect(queries[0]?.stopTask).toHaveBeenCalledExactlyOnceWith("b2z037fen");
      expect(queries[0]?.close).not.toHaveBeenCalled();

      bridge.sendRequest(4, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(4);
    } finally {
      bridge.restore();
    }
  });

  it("restarts a Claude session before the next turn after an authentication failure", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-authentication-failure";
      const providerThreadId = "provider-thread-authentication-failure";
      sendResumeThread({
        bridge,
        providerThreadId,
        requestId: 1,
        threadId,
      });
      await bridge.waitForResponse(1);

      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "before reauthentication" }],
        }),
      );
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "before reauthentication",
      );
      await bridge.waitForResponse(2);

      queries[0]?.emit(createAuthenticationErrorMessage(providerThreadId));
      queries[0]?.emit({
        type: "result",
        subtype: "error_during_execution",
        duration_ms: 0,
        duration_api_ms: 0,
        is_error: true,
        num_turns: 0,
        stop_reason: null,
        total_cost_usd: 0,
        usage: createResultUsage(),
        modelUsage: {},
        permission_denials: [],
        errors: [
          "Failed to authenticate: OAuth session expired and could not be refreshed",
        ],
        uuid: "00000000-0000-4000-8000-000000000003",
        session_id: providerThreadId,
      });
      await bridge.flushWork();

      expect(getFailedTurns(bridge.messages)).toHaveLength(1);
      expect(queries).toHaveLength(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();
      expect(
        bridge.messages
          .filter((message) => message.method === "provider/recovery")
          .map((message) => message.params),
      ).toEqual([
        {
          threadId,
          kind: "authRequired",
          message: expect.stringContaining("authenticate"),
          retryable: false,
        },
      ]);

      bridge.sendRequest(
        3,
        "turn/start",
        canonicalTurnParams({
          threadId,
          providerThreadId,
          input: [{ type: "text", text: "after reauthentication" }],
        }),
      );
      await bridge.flushWork();

      expect(queries).toHaveLength(2);
      expect(queries[0]?.close).toHaveBeenCalledOnce();
      expect(getLatestQueryOptions()).toMatchObject({
        resume: providerThreadId,
      });
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "after reauthentication",
      );
      await bridge.waitForResponse(3);

      bridge.sendRequest(4, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(4);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("does not resume an ended Claude session for invalid follow-up input", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-sdk-error-invalid-follow-up";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      const startResponse = await bridge.waitForResponse(1);
      const providerThreadId = getProviderThreadIdFromResult(startResponse);

      queries[0]?.fail(new Error("Claude SDK exploded"));
      await bridge.flushWork();

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId,
        input: [{ type: "text", text: "" }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      const response = await bridge.waitForResponse(2);

      expect(response).toMatchObject({
        error: { code: -32602, message: "Missing input text" },
      });
      expect(queries).toHaveLength(1);

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.waitForResponse(3);
    } finally {
      bridge.restore();
    }
  });

  it.each([
    { prompted: false, transcript: false, mode: "sessionId" },
    { prompted: true, transcript: false, mode: "resume" },
    { prompted: false, transcript: true, mode: "resume" },
  ] as const)(
    "cold attachment uses $mode for prompted=$prompted, transcript=$transcript",
    async ({ prompted, transcript, mode }) => {
      const configDir = mkdtempSync(join(tmpdir(), "bb-claude-cold-"));
      tempDirs.push(configDir);
      const providerThreadId = randomUUID();
      if (transcript) {
        const dir = join(configDir, "projects", "-tmp-worktree");
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, `${providerThreadId}.jsonl`),
          JSON.stringify({ type: "user", uuid: randomUUID() }) + "\n",
        );
      }

      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const query = createControlledClaudeQuery();
      queryMock.mockReturnValueOnce(query);
      try {
        bridge.sendRequest(1, "thread/resume", {
          threadId: randomUUID(),
          providerThreadId,
          providerThreadPrompted: prompted,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            ...canonicalOptions(),
            envVars: { CLAUDE_CONFIG_DIR: configDir },
          },
        });
        expect(
          getProviderThreadIdFromResult(await bridge.waitForResponse(1)),
        ).toBe(providerThreadId);
        const options = getLatestQueryOptions();
        expect(options[mode]).toBe(providerThreadId);
        expect(
          options[mode === "resume" ? "sessionId" : "resume"],
        ).toBeUndefined();
      } finally {
        query.finish();
        bridge.restore();
      }
    },
  );

  it("forwards stale Claude resume errors without starting a fresh session", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-stale-resume-error";
      const staleProviderThreadId = "stale-provider-thread";
      const inputText = "Reply READY";
      bridge.sendRequest(1, "thread/resume", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId: staleProviderThreadId,
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      const resumeResponse = await bridge.waitForResponse(1);

      expect(getProviderThreadIdFromResult(resumeResponse)).toBe(
        staleProviderThreadId,
      );
      expect(getLatestQueryOptions()).toMatchObject({
        resume: staleProviderThreadId,
      });

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId: staleProviderThreadId,
        input: [{ type: "text", text: inputText }],
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        inputText,
      );
      await bridge.waitForResponse(2);

      queries[0]?.emit(
        createStaleResumeErrorMessage({
          missingSessionId: staleProviderThreadId,
          sessionId: staleProviderThreadId,
        }),
      );
      await bridge.flushWork();

      expect(queries).toHaveLength(1);
      expect(getFailedTurns(bridge.messages)).toHaveLength(1);
      expect(
        bridge.messages.some((message) => message.method === "error"),
      ).toBe(false);

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId: threadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      bridge.restore();
    }
  });

  it("holds thread stop open until the Claude SDK stream closes", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thread-stop-waits",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(1);

      bridge.sendRequest(2, "thread/stop", {
        threadId: "thread-stop-waits",
        providerThreadId: "thread-stop-waits",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();

      expect(bridge.hasResponse(2)).toBe(false);
      expect(queries).toHaveLength(1);
      expect(queries[0]?.close).not.toHaveBeenCalled();

      queries[0]?.finish();
      await expect(bridge.waitForResponse(2)).resolves.toMatchObject({
        id: 2,
        result: { ok: true },
      });
      expect(queries[0]?.close).not.toHaveBeenCalled();
    } finally {
      bridge.restore();
    }
  });

  it("waits for an in-flight close before replacing the same thread", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      bridge.sendRequest(11, "thread/start", {
        threadId: "thread-overlap",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.waitForResponse(11);

      bridge.sendRequest(12, "thread/stop", {
        threadId: "thread-overlap",
        providerThreadId: "thread-overlap",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      bridge.sendRequest(13, "thread/start", {
        threadId: "thread-overlap",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          instructions: "test",
          providerOptions: {
            workflowsEnabled: false,
          },
        },
      });
      await bridge.flushWork();

      expect(bridge.hasResponse(12)).toBe(false);
      expect(bridge.hasResponse(13)).toBe(false);
      expect(queries).toHaveLength(1);

      queries[0]?.finish();
      await expect(bridge.waitForResponse(12)).resolves.toMatchObject({
        id: 12,
        result: { ok: true },
      });
      await expect(bridge.waitForResponse(13)).resolves.toMatchObject({
        id: 13,
      });
      expect(queries).toHaveLength(2);

      bridge.sendRequest(14, "thread/stop", {
        threadId: "thread-overlap",
        providerThreadId: "thread-overlap",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(14);
    } finally {
      bridge.restore();
    }
  });

  it("leaves no resumable identity when a new Claude launch is refused", async () => {
    const threadId = "thread-launch-refusal";
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const failedLaunch = createControlledClaudeQuery();
    const replacement = createControlledClaudeQuery();
    const refusal = new Error("account admission is missing (exit 78)");
    let rejectInitialization = (_error: Error): void => {};
    const initialization = new Promise<void>((_resolve, reject) => {
      rejectInitialization = reject;
    });
    void initialization.catch(() => {});
    failedLaunch.initializationResult.mockReturnValue(initialization);
    replacement.initializationResult.mockResolvedValue({});
    queryMock
      .mockReturnValueOnce(failedLaunch)
      .mockReturnValueOnce(replacement);
    const threadParams = {
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: canonicalOptions({}),
      threadId,
    };

    try {
      bridge.sendRequest(1, "thread/start", threadParams);
      await bridge.flushWork();
      expect(bridge.hasResponse(1)).toBe(false);
      failedLaunch.fail(refusal);
      rejectInitialization(refusal);
      await expect(bridge.waitForResponse(1)).resolves.toMatchObject({
        error: {
          message: expect.stringContaining("account admission is missing"),
        },
      });
      expect(
        assembleCapturedThreadEvents(bridge.messages, "claude-code").filter(
          (event) =>
            event.type === "thread/identity" ||
            event.type === "turn/input/accepted",
        ),
      ).toEqual([]);

      bridge.sendRequest(2, "thread/start", threadParams);
      const providerThreadId = getProviderThreadIdFromResult(
        await bridge.waitForResponse(2),
      );
      const promptText = "Reply with the original task marker";
      bridge.sendRequest(3, "turn/start", {
        ...canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: promptText, mentions: [] }],
        }),
        providerThreadId,
        clientRequestId: "creq_abcdefghjm",
      });
      expect(getLatestQueryOptions()).toMatchObject({
        sessionId: providerThreadId,
      });
      expect(getLatestQueryOptions().resume).toBeUndefined();
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        promptText,
      );
      await expect(bridge.waitForResponse(3)).resolves.toMatchObject({
        result: { threadId },
      });

      replacement.fail(new Error("Claude exited without producing output"));
      await bridge.flushWork();
      const events = assembleCapturedThreadEvents(
        bridge.messages,
        "claude-code",
      );
      expect(
        events.filter((event) => event.type === "turn/input/accepted"),
      ).toEqual([
        expect.objectContaining({ clientRequestId: "creq_abcdefghjm" }),
      ]);
      expect(getFailedTurns(bridge.messages)).toHaveLength(1);
    } finally {
      rejectInitialization(refusal);
      failedLaunch.finish();
      replacement.finish();
      bridge.restore();
    }
  });

  it.each([
    { method: "turn/start", name: "turn start" },
    { method: "turn/steer", name: "turn steer" },
  ] as const)(
    "opens $name when the SDK consumes input before producing output",
    async (testCase) => {
      const threadId = `thread-${testCase.method.replace("/", "-")}-consumed`;
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        await startBridgeThread({ bridge, threadId });

        bridge.sendRequest(2, testCase.method, {
          threadId,
          providerThreadId: threadId,
          ...(testCase.method === "turn/steer"
            ? { expectedTurnId: "turn-1" }
            : {}),
          input: [{ type: "text", text: "Please account for the restart" }],
          clientRequestId: "creq_abcdefghjk",
          options: {
            permissionMode: "accept-edits",
            permissionScope: "workspace",
            approvalReviewer: "user",
            permissionEscalation: "ask",
            providerOptions: {},
          },
        });
        await bridge.flushWork();

        expect(bridge.hasResponse(2)).toBe(false);
        expect(
          assembleCapturedThreadEvents(bridge.messages, "claude-code").some(
            (event) => event.type === "turn/started",
          ),
        ).toBe(false);
        await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
          "Please account for the restart",
        );
        await expect(bridge.waitForResponse(2)).resolves.toMatchObject({
          result: { threadId },
        });

        const events = assembleCapturedThreadEvents(
          bridge.messages,
          "claude-code",
        );
        const started = events.find((event) => event.type === "turn/started");
        expect(started).toBeDefined();
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "turn/input/accepted",
            clientRequestId: "creq_abcdefghjk",
            scope: started?.scope,
          }),
        );

        if (testCase.method === "turn/start") {
          if (started?.scope.kind !== "turn")
            throw new Error("Missing active turn");
          bridge.sendRequest(3, "turn/steer", {
            threadId,
            providerThreadId: threadId,
            expectedTurnId: started.scope.turnId,
            input: [{ type: "text", text: "Use the corrected approach" }],
            clientRequestId: "creq_abcdefghjm",
            options: {
              permissionMode: "accept-edits",
              permissionScope: "workspace",
              approvalReviewer: "user",
              permissionEscalation: "ask",
              providerOptions: {},
            },
          });
          await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
            "Use the corrected approach",
          );
          await bridge.waitForResponse(3);
          const steered = assembleCapturedThreadEvents(
            bridge.messages,
            "claude-code",
          );
          expect(
            steered.filter((event) => event.type === "turn/started"),
          ).toHaveLength(1);
          expect(steered).toContainEqual(
            expect.objectContaining({
              type: "turn/input/accepted",
              clientRequestId: "creq_abcdefghjm",
              scope: steered.find((event) => event.type === "turn/started")
                ?.scope,
            }),
          );
        }

        await stopBridgeThread({ bridge, queries, threadId });
        const stopped = assembleCapturedThreadEvents(
          bridge.messages,
          "claude-code",
        );
        expect(stopped).toContainEqual(
          expect.objectContaining({
            type: "turn/completed",
            status: "interrupted",
            scope: stopped.find((event) => event.type === "turn/started")
              ?.scope,
          }),
        );
      } finally {
        queries[0]?.finish();
        bridge.restore();
      }
    },
  );

  describe("a steer the SDK has not consumed when its SDK turn ends", () => {
    function replayOf(prompt: SDKUserMessage): SDKMessage {
      if (prompt.uuid === undefined) {
        throw new Error("Expected the bridge to stamp prompt uuids");
      }
      return {
        ...prompt,
        uuid: prompt.uuid,
        session_id: "session-1",
        isReplay: true,
      };
    }

    function assistantText(text: string): SDKMessage {
      return {
        type: "assistant",
        message: {
          id: `message-${text}`,
          type: "message",
          role: "assistant",
          container: null,
          content: [{ type: "text", text, citations: null }],
          context_management: null,
          diagnostics: null,
          model: "claude-sonnet-5",
          stop_details: null,
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: createResultUsage(),
        },
        parent_tool_use_id: null,
        uuid: randomUUID(),
        session_id: "session-1",
      };
    }

    function resultFor(prompts: SDKUserMessage[]): SDKMessage {
      const result = createSuccessfulResultMessage("session-1");
      if (result.type !== "result") {
        throw new Error("Expected a result message");
      }
      return {
        ...result,
        user_message_uuids: prompts.flatMap((prompt) =>
          prompt.uuid === undefined ? [] : [prompt.uuid],
        ),
      };
    }

    async function startTurnAndSteer(threadId: string) {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const query = createControlledClaudeQuery();
      queryMock.mockImplementation(() => query);
      await startBridgeThread({ bridge, threadId });
      const call = getLatestQueryCall();

      bridge.sendRequest(
        2,
        "turn/start",
        canonicalTurnParams({
          threadId,
          input: [{ type: "text", text: "Reply one", mentions: [] }],
        }),
      );
      const first = await readNextPrompt(call);
      await bridge.waitForResponse(2);
      query.emit(replayOf(first));
      query.emit(assistantText("one"));

      bridge.sendRequest(3, "turn/steer", {
        ...canonicalTurnParams({
          threadId,
          expectedTurnId: "turn-1",
          input: [{ type: "text", text: "Reply two", mentions: [] }],
        }),
        clientRequestId: "creq_abcdefghjm",
      });
      const steer = await readNextPrompt(call);
      await bridge.waitForResponse(3);
      return { bridge, first, query, steer };
    }

    function turnEvents(bridge: BridgeJsonRpcTestHarness) {
      const events = assembleCapturedThreadEvents(
        bridge.messages,
        "claude-code",
      );
      return {
        completed: events.filter((event) => event.type === "turn/completed"),
        events,
        started: events.filter((event) => event.type === "turn/started"),
      };
    }

    it("keeps the turn open through the SDK turn that answers the steer", async () => {
      const threadId = "thread-steer-runs-as-next-sdk-turn";
      const { bridge, first, query, steer } = await startTurnAndSteer(threadId);
      try {
        query.emit(resultFor([first]));
        await bridge.flushWork();
        expect(turnEvents(bridge).completed).toEqual([]);

        query.emit(replayOf(steer));
        query.emit(assistantText("two"));
        query.emit(resultFor([steer]));
        await bridge.flushWork();

        const { completed, events, started } = turnEvents(bridge);
        expect(started).toHaveLength(1);
        expect(completed).toEqual([
          expect.objectContaining({
            scope: started[0]?.scope,
            status: "completed",
          }),
        ]);
        expect(
          events.flatMap((event) =>
            event.type === "item/completed" &&
            event.item.type === "agentMessage"
              ? [{ scope: event.scope, text: event.item.text }]
              : [],
          ),
        ).toEqual([
          { scope: started[0]?.scope, text: "one" },
          { scope: started[0]?.scope, text: "two" },
        ]);

        bridge.sendRequest(
          4,
          "turn/start",
          canonicalTurnParams({
            threadId,
            input: [{ type: "text", text: "Reply three", mentions: [] }],
          }),
        );
        const next = await readNextPrompt(getLatestQueryCall());
        await bridge.waitForResponse(4);
        query.emit(replayOf(next));
        query.emit(assistantText("three"));
        query.emit(resultFor([next]));
        await bridge.flushWork();

        const after = turnEvents(bridge);
        expect(after.started).toHaveLength(2);
        expect(after.completed.map((event) => event.scope)).toEqual(
          after.started.map((event) => event.scope),
        );
        expect(after.events).toContainEqual(
          expect.objectContaining({
            type: "item/completed",
            scope: after.started[1]?.scope,
            item: expect.objectContaining({ text: "three" }),
          }),
        );
      } finally {
        await stopBridgeThread({ bridge, queries: [query], threadId });
        bridge.restore();
      }
    });

    it("completes the turn on the first result from a CLI that reports no consumed prompts", async () => {
      const threadId = "thread-steer-without-consumption-reports";
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const query = createControlledClaudeQuery();
      queryMock.mockImplementation(() => query);
      try {
        await startBridgeThread({ bridge, threadId });
        const call = getLatestQueryCall();
        bridge.sendRequest(
          2,
          "turn/start",
          canonicalTurnParams({
            threadId,
            input: [{ type: "text", text: "Reply one", mentions: [] }],
          }),
        );
        await readNextPrompt(call);
        await bridge.waitForResponse(2);
        query.emit(assistantText("one"));
        bridge.sendRequest(3, "turn/steer", {
          ...canonicalTurnParams({
            threadId,
            expectedTurnId: "turn-1",
            input: [{ type: "text", text: "Reply two", mentions: [] }],
          }),
          clientRequestId: "creq_abcdefghjm",
        });
        await readNextPrompt(call);
        await bridge.waitForResponse(3);
        query.emit(assistantText("two"));
        query.emit(createSuccessfulResultMessage("session-1"));
        await bridge.flushWork();

        const { completed, started } = turnEvents(bridge);
        expect(started).toHaveLength(1);
        expect(completed).toEqual([
          expect.objectContaining({
            scope: started[0]?.scope,
            status: "completed",
          }),
        ]);
      } finally {
        await stopBridgeThread({ bridge, queries: [query], threadId });
        bridge.restore();
      }
    });

    it("completes the turn on the one result when the SDK folds the steer into the running turn", async () => {
      const threadId = "thread-steer-folded-into-sdk-turn";
      const { bridge, first, query, steer } = await startTurnAndSteer(threadId);
      try {
        query.emit(replayOf(steer));
        query.emit(assistantText("two"));
        query.emit(resultFor([first, steer]));
        await bridge.flushWork();

        const { completed, started } = turnEvents(bridge);
        expect(started).toHaveLength(1);
        expect(completed).toEqual([
          expect.objectContaining({
            scope: started[0]?.scope,
            status: "completed",
          }),
        ]);
      } finally {
        await stopBridgeThread({ bridge, queries: [query], threadId });
        bridge.restore();
      }
    });

    it("keeps the turn open through a task-notification result that lands before the steer runs", async () => {
      const threadId = "thread-steer-behind-task-notification";
      const { bridge, first, query, steer } = await startTurnAndSteer(threadId);
      try {
        query.emit(resultFor([first]));
        const notificationResult = createSuccessfulResultMessage("session-1");
        if (notificationResult.type !== "result") {
          throw new Error("Expected a result message");
        }
        query.emit(assistantText("background task finished"));
        query.emit({
          ...notificationResult,
          origin: { kind: "task-notification" },
        });
        await bridge.flushWork();
        expect(turnEvents(bridge).completed).toEqual([]);

        query.emit(replayOf(steer));
        query.emit(assistantText("two"));
        query.emit(resultFor([steer]));
        await bridge.flushWork();

        const { completed, events, started } = turnEvents(bridge);
        expect(started).toHaveLength(1);
        expect(completed).toEqual([
          expect.objectContaining({
            scope: started[0]?.scope,
            status: "completed",
          }),
        ]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item/completed",
            scope: started[0]?.scope,
            item: expect.objectContaining({ text: "two" }),
          }),
        );
      } finally {
        await stopBridgeThread({ bridge, queries: [query], threadId });
        bridge.restore();
      }
    });
  });

  it.each([
    { method: "turn/start", name: "turn start" },
    { method: "turn/steer", name: "turn steer" },
  ] as const)(
    "keeps the prior escalation when a rejected $name cannot push input",
    async (testCase) => {
      const threadId = `thread-rejected-${testCase.name.replaceAll(" ", "-")}`;
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });

      try {
        bridge.sendRequest(1, "thread/start", {
          threadId,
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: {
            permissionMode: "auto",
            permissionScope: "workspace",
            approvalReviewer: "automatic",
            permissionEscalation: "deny",
            instructions: "test",
            providerOptions: {
              workflowsEnabled: false,
            },
          },
        });
        await bridge.waitForResponse(1);

        await getLatestQueryCall().prompt[Symbol.asyncIterator]().return?.();

        bridge.sendRequest(2, testCase.method, {
          ...canonicalTurnParams({
            threadId,
            input: [{ type: "text", text: "loosen permissions" }],
          }),
          options: {
            ...canonicalOptions(),
            permissionMode: "auto",
            approvalReviewer: "automatic",
          },
          ...(testCase.method === "turn/steer"
            ? { expectedTurnId: "turn-1" }
            : {}),
        });
        await expect(bridge.waitForResponse(2)).resolves.toMatchObject({
          error: { code: -32000 },
        });

        await expect(
          getLastCanUseTool()(
            "Bash",
            { command: "echo hi", dangerouslyDisableSandbox: true },
            {
              decisionReason: "dangerouslyDisableSandbox",
              requestId: "control-request",
              signal: new AbortController().signal,
              toolUseID: `tool-rejected-${testCase.method}`,
            },
          ),
        ).resolves.toMatchObject({ behavior: "deny" });

        bridge.sendRequest(3, "thread/stop", {
          threadId,
          providerThreadId: threadId,
          intent: "interrupt",
          activeTurnId: null,
        });
        await bridge.flushWork();
        queries[0]?.finish();
        await bridge.waitForResponse(3);
      } finally {
        queries.forEach((query) => query.finish());
        bridge.restore();
      }
    },
  );

  describe("prompt attachment text markers", () => {
    async function sendTurnAndReadPrompt(
      bridge: BridgeJsonRpcTestHarness,
      queries: ControlledClaudeQuery[],
      threadId: string,
      input: JsonValue[],
    ): Promise<string> {
      await startBridgeThread({ bridge, threadId });
      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId: threadId,
        input,
        clientRequestId: "creq_abcdefghjk",
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {},
        },
      });
      const text = await readNextPromptText(getLatestQueryCall());
      await bridge.waitForResponse(2);
      await stopBridgeThread({ bridge, queries, threadId });
      return text;
    }

    function withBridgeHarness(): {
      bridge: BridgeJsonRpcTestHarness;
      queries: ControlledClaudeQuery[];
    } {
      const bridge = createBridgeJsonRpcTestHarness(handleLine);
      const queries: ControlledClaudeQuery[] = [];
      queryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        queries.push(query);
        return query;
      });
      return { bridge, queries };
    }

    it("emits a path-bearing marker for a localImage attachment", async () => {
      const { bridge, queries } = withBridgeHarness();
      try {
        const text = await sendTurnAndReadPrompt(
          bridge,
          queries,
          "thread-marker-local-image",
          [
            { type: "text", text: "Describe this" },
            {
              type: "localImage",
              path: "/staged/runtime-attachments/req-1/000-screenshot.png",
            },
          ],
        );
        expect(text).toBe(
          "Describe this\n[Attached image. It is on disk at /staged/runtime-attachments/req-1/000-screenshot.png — use the Read tool to view it.]",
        );
      } finally {
        bridge.restore();
      }
    });

    it("emits a name+mime+size marker for a localFile with full metadata", async () => {
      const { bridge, queries } = withBridgeHarness();
      try {
        const text = await sendTurnAndReadPrompt(
          bridge,
          queries,
          "thread-marker-local-file-full",
          [
            { type: "text", text: "Summarize this" },
            {
              type: "localFile",
              path: "/staged/runtime-attachments/req-2/000-report.pdf",
              name: "report.pdf",
              mimeType: "application/pdf",
              sizeBytes: 12345,
            },
          ],
        );
        expect(text).toBe(
          'Summarize this\n[Attached file "report.pdf" (application/pdf, 12345 bytes). It is on disk at /staged/runtime-attachments/req-2/000-report.pdf — use the Read tool to view it.]',
        );
      } finally {
        bridge.restore();
      }
    });

    it("omits missing fields from the localFile marker", async () => {
      const { bridge, queries } = withBridgeHarness();
      try {
        const text = await sendTurnAndReadPrompt(
          bridge,
          queries,
          "thread-marker-local-file-minimal",
          [
            {
              type: "localFile",
              path: "/staged/runtime-attachments/req-3/000-data.csv",
            },
          ],
        );
        expect(text).toBe(
          "[Attached file. It is on disk at /staged/runtime-attachments/req-3/000-data.csv — use the Read tool to view it.]",
        );
      } finally {
        bridge.restore();
      }
    });

    it("emits a URL marker for a remote image attachment", async () => {
      const { bridge, queries } = withBridgeHarness();
      try {
        const text = await sendTurnAndReadPrompt(
          bridge,
          queries,
          "thread-marker-image-url",
          [
            { type: "text", text: "Compare to:" },
            { type: "image", url: "https://example.com/cat.png" },
          ],
        );
        expect(text).toBe(
          "Compare to:\n[Attached image: https://example.com/cat.png]",
        );
      } finally {
        bridge.restore();
      }
    });

    it("accepts an attachment-only turn (no text fragments)", async () => {
      const { bridge, queries } = withBridgeHarness();
      try {
        const text = await sendTurnAndReadPrompt(
          bridge,
          queries,
          "thread-marker-attachment-only",
          [
            {
              type: "localImage",
              path: "/staged/runtime-attachments/req-4/000-only.png",
            },
          ],
        );
        expect(text).toBe(
          "[Attached image. It is on disk at /staged/runtime-attachments/req-4/000-only.png — use the Read tool to view it.]",
        );
      } finally {
        bridge.restore();
      }
    });
  });
});

describe("canonical skills/configure", () => {
  const canonicalOptions = {
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
  };

  it("assembles a local plugin per generic skill root and loads them on canonical sessions", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });
    const stagedRoot = mkdtempSync(join(tmpdir(), "bb-claude-skill-roots-"));
    const rootA = join(stagedRoot, "a", "skills");
    const rootB = join(stagedRoot, "b", "skills");
    for (const root of [rootA, rootB]) {
      mkdirSync(join(root, "demo"), { recursive: true });
      writeFileSync(
        join(root, "demo", "SKILL.md"),
        `---\nname: demo\n---\n${root}\n`,
      );
    }

    try {
      bridge.sendRequest(1, "skills/configure", {
        roots: [
          {
            id: "root_a",
            path: rootA,
            skills: [{ name: "demo", description: "" }],
          },
          {
            id: "root_b",
            path: rootB,
            skills: [{ name: "demo", description: "" }],
          },
        ],
      });
      await bridge.waitForResponse(1);

      bridge.sendRequest(2, "thread/start", {
        threadId: "thread-canonical-skills",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: canonicalOptions,
      });
      await bridge.waitForResponse(2);

      const options = getLatestQueryOptions() as {
        plugins?: { type: string; path: string }[];
      };
      expect(options.plugins).toHaveLength(2);
      expect(options).not.toHaveProperty("skills");
      const [pluginA, pluginB] = options.plugins ?? [];
      expect(pluginA?.type).toBe("local");
      expect(pluginB?.type).toBe("local");
      expect(pluginA?.path).not.toBe(pluginB?.path);
      for (const [plugin, root] of [
        [pluginA, rootA],
        [pluginB, rootB],
      ] as const) {
        if (plugin === undefined) throw new Error("expected a plugin");
        expect(
          JSON.parse(
            readFileSync(
              join(plugin.path, ".claude-plugin", "plugin.json"),
              "utf8",
            ),
          ),
        ).toMatchObject({ skills: "./skills" });
        expect(readlinkSync(join(plugin.path, "skills"))).toBe(root);
      }

      bridge.sendRequest(3, "thread/stop", {
        threadId: "thread-canonical-skills",
        providerThreadId: "thread-canonical-skills",
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[0]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      bridge.sendRequest(99, "skills/configure", { roots: [] });
      queries[0]?.finish();
      bridge.restore();
      rmSync(stagedRoot, { recursive: true, force: true });
    }
  });
});

describe("canonical model context-window hint", () => {
  const canonicalOptions = {
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
  };

  it("keeps the first turn fresh when its environment changes", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      const threadId = "thread-env-change";
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...canonicalOptions,
          envVars: { PLUGIN_ACCESS_TOKEN: "first" },
          providerOptions: { disable1MContext: true, artifactsEnabled: true },
        },
      });
      const startResponse = await bridge.waitForResponse(1);
      const providerThreadId = getProviderThreadIdFromResult(startResponse);

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "continue", mentions: [] }],
        options: {
          ...canonicalOptions,
          envVars: { PLUGIN_ACCESS_TOKEN: "second" },
        },
      });
      await bridge.flushWork();

      expect(queries).toHaveLength(2);
      expect(queries[0]?.close).toHaveBeenCalledOnce();
      expect(getLatestQueryOptions()).toMatchObject({
        env: {
          PLUGIN_ACCESS_TOKEN: "second",
          CLAUDE_CODE_DISABLE_1M_CONTEXT: "1",
          CLAUDE_CODE_ARTIFACT: "1",
        },
        sessionId: providerThreadId,
      });
      expect(getLatestQueryOptions().resume).toBeUndefined();
      await expect(readNextPromptText(getLatestQueryCall())).resolves.toBe(
        "continue",
      );
      await bridge.waitForResponse(2);
      expect(
        bridge.messages.filter(
          (message) => message.method === "session/replaced",
        ),
      ).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            contextLost: false,
            providerThreadId,
            reason:
              "Execution settings changed; the Claude session was rebuilt to apply them.",
            showRuntimeNote: true,
            threadId,
          }),
        }),
      );

      bridge.sendRequest(3, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries[1]?.finish();
      await bridge.waitForResponse(3);
    } finally {
      queries.forEach((query) => query.finish());
      bridge.restore();
    }
  });

  it("uses Fable's Claude Code capacity through a custom API endpoint", async () => {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const queries: ControlledClaudeQuery[] = [];
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);
      return query;
    });

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thread-context-hint",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...canonicalOptions,
          model: "claude-fable-5",
          envVars: {
            ANTHROPIC_BASE_URL: "http://127.0.0.1:8317",
          },
        },
      });
      await bridge.waitForResponse(1);

      expect(getLatestQueryOptions().env?.ANTHROPIC_BASE_URL).toBe(
        "http://127.0.0.1:8317",
      );

      bridge.sendRequest(2, "turn/start", {
        threadId: "thread-context-hint",
        providerThreadId: "thread-context-hint",
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: { ...canonicalOptions, model: "claude-fable-5" },
      });
      await readNextPrompt(getLatestQueryCall());
      await bridge.waitForResponse(2);

      queries[0]?.emit({
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        modelUsage: {
          "claude-fable-5": {
            contextWindow: 200_000,
          },
        },
        session_id: "session-1",
      } as unknown as SDKMessage);
      await bridge.flushWork();

      const contextWindowEvents = assembleCapturedThreadEvents(
        bridge.messages,
        "claude-code",
      ).filter(
        (
          event,
        ): event is Extract<
          ThreadEvent,
          { type: "thread/contextWindowUsage/updated" }
        > => event.type === "thread/contextWindowUsage/updated",
      );

      expect(contextWindowEvents.at(-1)?.contextWindowUsage).toMatchObject({
        modelContextWindow: 1_000_000,
      });

      const tokenUsageEvents = assembleCapturedThreadEvents(
        bridge.messages,
        "claude-code",
      ).filter(
        (
          event,
        ): event is Extract<
          ThreadEvent,
          { type: "thread/tokenUsage/updated" }
        > => event.type === "thread/tokenUsage/updated",
      );
      expect(tokenUsageEvents.at(-1)?.tokenUsage).toMatchObject({
        modelContextWindow: 1_000_000,
      });
    } finally {
      queries[0]?.finish();
      bridge.restore();
    }
  });
});
