import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDeferredPromise,
  createProcessLifeline,
  killProcessesReferencingPath,
  trackChildProcesses,
  waitForExit,
  type ChildProcessTracker,
} from "@bb/test-helpers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";
import {
  availableModelSchema,
  createStandaloneBuiltinCompactCommandInput,
} from "@bb/domain";
import type { DynamicTool, ReasoningLevel } from "@bb/domain";
import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import {
  BRIDGE_JSON_RPC_ERRORS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_NOTIFICATION_METHOD,
} from "@bb/provider-bridge-protocol";
import {
  assembleCapturedThreadEvents,
  captureBridgeJsonRpcOutput,
  createBridgeDeltaEventCollector,
  permissionChangeCases,
  runPermissionChangeCase,
} from "@bb/provider-bridge-protocol/testing";
import type {
  BridgeJsonRpcOutputMessage,
  CapturedBridgeJsonRpcOutput,
} from "@bb/provider-bridge-protocol/testing";

import * as agentConnection from "./agent-connection.js";
import { handleLine } from "./bridge.js";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "./tool-proxy-mcp.js";

const modelListResultSchema = z.object({
  models: z.array(availableModelSchema),
});

const FAKE_AGENT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fake-acp-agent.mjs",
);

let output: CapturedBridgeJsonRpcOutput;
let childProcesses: ChildProcessTracker;
let workspaceDir: string;
let nextThreadSerial = 0;
let nextRequestId = 1;
const realSetTimeout = setTimeout;
let testSignal: AbortSignal;
const sentRequestIds = new Set<number>();
const threadStartRequests = new Map<number, string>();

function requestId(): number {
  nextRequestId += 1;
  return nextRequestId;
}

function sendRequest(method: string, params: object): number {
  const id = requestId();
  sentRequestIds.add(id);
  if (
    (method === "thread/start" ||
      method === "thread/resume" ||
      method === "thread/fork") &&
    "threadId" in params &&
    typeof params.threadId === "string"
  ) {
    threadStartRequests.set(id, params.threadId);
  }
  handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  return id;
}

async function waitFor<T>(
  resolveValue: () => T | undefined,
  description: string,
  timeoutMs = 15_000,
  signal: AbortSignal | null = testSignal,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const value = resolveValue();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await new Promise((resolveTick) => realSetTimeout(resolveTick, 20));
  }
}

async function waitForFileWithRealTimer(path: string): Promise<void> {
  const signal = testSignal;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    signal.throwIfAborted();
    if (existsSync(path)) {
      return;
    }
    await new Promise((resolveTick) => realSetTimeout(resolveTick, 20));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function findResponse(id: number): BridgeJsonRpcOutputMessage | undefined {
  return output.messages.find((message) => message.id === id);
}

async function waitForResponse(
  id: number,
): Promise<BridgeJsonRpcOutputMessage> {
  return waitFor(() => findResponse(id), `response ${id}`);
}

function notifications(method: string): BridgeJsonRpcOutputMessage[] {
  return output.messages.filter((message) => message.method === method);
}

function threadEvents(): Record<string, unknown>[] {
  return assembleCapturedThreadEvents(
    output.messages,
    "acp",
  ) as unknown as Record<string, unknown>[];
}

function emittedDeltaKinds(): string[] {
  return notifications(THREAD_DELTA_NOTIFICATION_METHOD).flatMap((message) => {
    const params = message.params as
      | { deltas?: { kind?: string }[] }
      | undefined;
    return (params?.deltas ?? []).map((delta) => delta.kind ?? "");
  });
}

function threadEventsOfType(type: string): Record<string, unknown>[] {
  return threadEvents().filter((event) => event.type === type);
}

const bbThreadIdByProviderThreadId = new Map<string, string>();

function bbThreadIdFor(providerThreadId: string): string {
  const recorded = bbThreadIdByProviderThreadId.get(providerThreadId);
  if (recorded !== undefined) {
    return recorded;
  }
  for (const message of notifications("thread/identity")) {
    const params = message.params;
    if (
      typeof params === "object" &&
      params !== null &&
      !Array.isArray(params) &&
      params.providerThreadId === providerThreadId &&
      typeof params.threadId === "string"
    ) {
      return params.threadId;
    }
  }
  throw new Error(`No bb thread id recorded for ${providerThreadId}`);
}

const CLIENT_REQUEST_ID = "creq_abcdefghjk";

function executionOptions(args: {
  permissionMode?: "accept-edits" | "full";
  permissionEscalation?: "ask" | "deny" | null;
  envVars?: Record<string, string>;
  instructions?: string;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: "default" | "fast";
  providerOptions?: Record<string, unknown>;
}): Record<string, unknown> {
  const permissionMode = args.permissionMode ?? "full";
  return {
    ...(permissionMode === "full"
      ? {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        }
      : {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: args.permissionEscalation ?? "ask",
        }),
    ...(args.envVars ? { envVars: args.envVars } : {}),
    ...(args.instructions ? { instructions: args.instructions } : {}),
    ...(args.model ? { model: args.model } : {}),
    ...(args.reasoningLevel ? { reasoningLevel: args.reasoningLevel } : {}),
    ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
    ...(args.providerOptions ? { providerOptions: args.providerOptions } : {}),
  };
}

interface AgentLaunchArgs {
  dialectId?: string;
  agent?: { command: string; args: string[] };
  envVars?: Record<string, string>;
  modelListArgs?: string[];
  selectFlag?: string;
  primaryModels?: string[];
  reasoningCli?: {
    flag: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  nativeReasoning?: {
    configId: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  permissionCli?: {
    full?: string[];
    workspaceWrite?: string[];
    insertAfterArgs?: number;
  };
}

function acpLaunchSpec(args: AgentLaunchArgs): Record<string, unknown> {
  const agent = args.agent ?? {
    command: process.execPath,
    args: [FAKE_AGENT_PATH],
  };
  return {
    displayName: "Fake ACP",
    command: agent.command,
    args: agent.args,
    env: args.envVars ?? {},
    ...(args.modelListArgs
      ? {
          modelCli: {
            listArgs: [...agent.args, ...args.modelListArgs],
            ...(args.selectFlag ? { selectFlag: args.selectFlag } : {}),
            primaryModels: args.primaryModels ?? [],
          },
        }
      : {}),
    ...(args.reasoningCli ? { reasoningCli: args.reasoningCli } : {}),
    ...(args.nativeReasoning ? { nativeReasoning: args.nativeReasoning } : {}),
    ...(args.permissionCli ? { permissionCli: args.permissionCli } : {}),
  };
}

function launchProviderOptions(args: AgentLaunchArgs): Record<string, unknown> {
  return {
    ...(args.dialectId ? { acpDialect: args.dialectId } : {}),
    acpLaunchSpec: acpLaunchSpec(args),
  };
}

interface StartThreadArgs extends AgentLaunchArgs {
  permissionMode?: "accept-edits" | "full";
  permissionEscalation?: "ask" | "deny" | null;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: BridgeMcpServer[];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: "default" | "fast";
  additionalWorkspaceWriteRoots?: string[];
  additionalDirectories?: string[];
}

async function startThread(args?: StartThreadArgs): Promise<{
  bbThreadId: string;
  providerThreadId: string;
}> {
  nextThreadSerial += 1;
  const bbThreadId = `thread-${nextThreadSerial}`;
  const id = sendRequest("thread/start", {
    threadId: bbThreadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: executionOptions({
      ...args,
      providerOptions: {
        ...launchProviderOptions(args ?? {}),
        ...(args?.additionalWorkspaceWriteRoots
          ? {
              additionalWorkspaceWriteRoots: args.additionalWorkspaceWriteRoots,
            }
          : {}),
        ...(args?.additionalDirectories !== undefined
          ? {
              additionalDirectories: args.additionalDirectories,
            }
          : {}),
      },
    }),
    ...(args?.dynamicTools ? { dynamicTools: args.dynamicTools } : {}),
    ...(args?.mcpServers ? { mcpServers: args.mcpServers } : {}),
  });
  const response = await waitForResponse(id);
  if (response.error) {
    throw new Error(`thread/start failed: ${response.error.message}`);
  }
  const result = response.result;
  if (
    typeof result !== "object" ||
    result === null ||
    Array.isArray(result) ||
    typeof result.providerThreadId !== "string"
  ) {
    throw new Error("thread/start did not return a providerThreadId");
  }
  bbThreadIdByProviderThreadId.set(result.providerThreadId, bbThreadId);
  return { bbThreadId, providerThreadId: result.providerThreadId };
}

async function stopThread(providerThreadId: string): Promise<void> {
  const id = sendRequest("thread/stop", {
    threadId: bbThreadIdFor(providerThreadId),
    providerThreadId,
    intent: "interrupt",
    activeTurnId: null,
  });
  await waitForResponse(id);
}

async function startThreadResponse(
  envVars: Record<string, string>,
): Promise<BridgeJsonRpcOutputMessage> {
  nextThreadSerial += 1;
  const id = sendRequest("thread/start", {
    threadId: `thread-${nextThreadSerial}`,
    cwd: workspaceDir,
    instructionMode: "append",
    options: executionOptions({
      providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
    }),
  });
  return waitForResponse(id);
}

function providerThreadIdOf(response: BridgeJsonRpcOutputMessage): string {
  const result = response.result;
  if (
    typeof result !== "object" ||
    result === null ||
    Array.isArray(result) ||
    typeof result.providerThreadId !== "string"
  ) {
    throw new Error(
      `construction response carries no providerThreadId: ${JSON.stringify(response)}`,
    );
  }
  return result.providerThreadId;
}

function messagesForThread(threadId: string): BridgeJsonRpcOutputMessage[] {
  return output.messages.filter((message) => {
    const params = message.params;
    return (
      typeof params === "object" &&
      params !== null &&
      !Array.isArray(params) &&
      params.threadId === threadId
    );
  });
}

function extensionStatePayloadsFor(
  threadId: string,
  extensionKind: string,
): unknown[] {
  return messagesForThread(threadId).flatMap((message) => {
    const deltas =
      (
        message.params as {
          deltas?: Array<Record<string, unknown>>;
        }
      ).deltas ?? [];
    return deltas
      .filter(
        (delta) =>
          delta.kind === "extension.state" &&
          delta.extensionKind === extensionKind,
      )
      .map((delta) => delta.payload);
  });
}

function deltaKindsOf(message: BridgeJsonRpcOutputMessage): string[] {
  if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) {
    return [];
  }
  const params = message.params as { deltas?: { kind?: string }[] } | undefined;
  return (params?.deltas ?? []).map((delta) => delta.kind ?? "");
}

function contextWindowDeltasFor(
  threadId: string,
): { used?: unknown; size?: unknown }[] {
  return messagesForThread(threadId).flatMap((message) => {
    if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) {
      return [];
    }
    const params = message.params as
      | { deltas?: { kind?: string; used?: unknown; size?: unknown }[] }
      | undefined;
    return (params?.deltas ?? [])
      .filter((delta) => delta.kind === "contextWindow")
      .map((delta) => ({ used: delta.used, size: delta.size }));
  });
}

function usageDeltasFor(threadId: string): Record<string, unknown>[] {
  return messagesForThread(threadId).flatMap((message) => {
    if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) {
      return [];
    }
    const params = message.params as
      | { deltas?: Record<string, unknown>[] }
      | undefined;
    return (params?.deltas ?? []).filter((delta) => delta.kind === "usage");
  });
}

function sendModelList(
  args: AgentLaunchArgs & {
    modelLines?: string;
    cwd?: string;
    selectedModel?: string;
  } = {},
): number {
  const { modelLines, cwd, selectedModel, ...launch } = args;
  return sendRequest("model/list", {
    envVars: {},
    ...(selectedModel === undefined ? {} : { selectedModel }),
    ...(cwd === undefined ? {} : { cwd }),
    providerOptions: {
      ...(launch.dialectId ? { acpDialect: launch.dialectId } : {}),
      acpLaunchSpec: acpLaunchSpec(
        modelLines === undefined
          ? launch
          : {
              ...launch,
              modelListArgs: launch.modelListArgs ?? ["--list-models"],
              envVars: {
                ...launch.envVars,
                FAKE_ACP_MODEL_LINES: modelLines,
              },
            },
      ),
    },
  });
}

function sendTurnRequest(
  method: "turn/start" | "turn/steer",
  providerThreadId: string,
  params: Record<string, unknown>,
): number {
  return sendRequest(method, {
    threadId: bbThreadIdFor(providerThreadId),
    providerThreadId,
    clientRequestId: CLIENT_REQUEST_ID,
    options: executionOptions({}),
    ...params,
  });
}

function compactCommandInput(): unknown[] {
  return JSON.parse(
    JSON.stringify(createStandaloneBuiltinCompactCommandInput()),
  ) as unknown[];
}

function loggedPrompts(path: string): string[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string);
}

interface LoggedAcpRequest {
  method?: string;
  params?: Record<string, unknown>;
}

function loggedAcpRequests(path: string): LoggedAcpRequest[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LoggedAcpRequest);
}

const ECHO_ENV_PROMPT =
  "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV";
const INITIAL_ECHOED_ENV = `env:${JSON.stringify({
  ACP_OPTIONS_ENV: "A-options",
  ACP_LAUNCH_ENV: null,
  ACP_INHERITED_ENV: "A-inherited",
})}`;
const CHANGED_ECHOED_ENV = `env:${JSON.stringify({
  ACP_OPTIONS_ENV: "B-options",
  ACP_LAUNCH_ENV: "B-launch",
  ACP_INHERITED_ENV: "B-from-options",
})}`;

function initialEchoEnv(requestLog: string): Record<string, string> {
  return {
    FAKE_ACP_LOAD_SESSION: "1",
    FAKE_ACP_REQUEST_LOG: requestLog,
    ACP_OPTIONS_ENV: "A-options",
    ACP_INHERITED_ENV: "A-inherited",
  };
}

function changedEchoEnvOptions(
  requestLog: string,
  permissionMode: "accept-edits" | "full",
): Record<string, unknown> {
  return executionOptions({
    permissionMode,
    envVars: {
      ACP_OPTIONS_ENV: "B-options",
      ACP_INHERITED_ENV: "B-from-options",
    },
    providerOptions: {
      acpLaunchSpec: acpLaunchSpec({
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          ACP_LAUNCH_ENV: "B-launch",
          ACP_INHERITED_ENV: "B-from-launch",
        },
      }),
    },
  });
}

function agentLaunches(requestLog: string): {
  initialize: number;
  sessionNew: number;
  sessionLoads: unknown[];
} {
  const requests = loggedAcpRequests(requestLog);
  return {
    initialize: requests.filter((entry) => entry.method === "initialize")
      .length,
    sessionNew: requests.filter((entry) => entry.method === "session/new")
      .length,
    sessionLoads: requests
      .filter((entry) => entry.method === "session/load")
      .map((entry) => entry.params?.sessionId),
  };
}

async function advanceBusyQuietTimer(): Promise<void> {
  await waitFor(
    () => (vi.getTimerCount() > 0 ? true : undefined),
    "the busy-quiet timer to be scheduled",
  );
  await vi.advanceTimersByTimeAsync(2_000);
}

async function waitForTurnCompleted(
  afterCount = 0,
): Promise<Record<string, unknown>> {
  return waitFor(() => {
    const completed = threadEventsOfType("turn/completed");
    return completed.length > afterCount ? completed.at(-1) : undefined;
  }, "turn/completed thread event");
}

async function completeTurnWith(
  providerThreadId: string,
  text: string,
  options: Record<string, unknown>,
): Promise<string | undefined> {
  const completedBefore = threadEventsOfType("turn/completed").length;
  const turnId = sendTurnRequest("turn/start", providerThreadId, {
    input: [{ type: "text", text, mentions: [] }],
    options,
  });
  expect((await waitForResponse(turnId)).error).toBeUndefined();
  await waitFor(
    () =>
      threadEventsOfType("turn/completed").length > completedBefore
        ? true
        : undefined,
    "next turn/completed thread event",
  );
  return agentMessageTexts().at(-1);
}

function agentMessageTexts(): string[] {
  const textsByItemId = new Map<string, string>();
  const order: string[] = [];
  const track = (itemId: string): void => {
    if (!textsByItemId.has(itemId)) {
      order.push(itemId);
      textsByItemId.set(itemId, "");
    }
  };
  for (const event of threadEvents()) {
    if (event.type === "item/agentMessage/delta") {
      const itemId = String(event.itemId);
      track(itemId);
      textsByItemId.set(
        itemId,
        (textsByItemId.get(itemId) ?? "") + String(event.delta ?? ""),
      );
      continue;
    }
    const item = event.item;
    if (
      event.type !== "item/completed" ||
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item)
    ) {
      continue;
    }
    const typedItem = item as { id: string; type: string; text?: string };
    if (typedItem.type !== "agentMessage") {
      continue;
    }
    track(typedItem.id);
    textsByItemId.set(typedItem.id, typedItem.text ?? "");
  }
  return order.map((id) => textsByItemId.get(id) ?? "");
}

function dynamicToolBridgeAddress() {
  const configPrefix = "mcp-server-config:";
  const configText = agentMessageTexts().find((text) =>
    text.startsWith(configPrefix),
  );
  if (!configText) {
    throw new Error("Fake ACP agent did not report MCP server config");
  }
  const servers = z
    .array(
      z.object({
        name: z.string(),
        env: z.array(z.object({ name: z.string(), value: z.string() })),
      }),
    )
    .parse(JSON.parse(configText.slice(configPrefix.length)));
  const bridge = servers.find(
    ({ name }) => name === ACP_BRIDGE_MCP_SERVER_NAME,
  );
  const env = new Map(bridge?.env.map(({ name, value }) => [name, value]));
  const host = env.get("BB_ACP_DYNAMIC_TOOL_HOST");
  const port = Number(env.get("BB_ACP_DYNAMIC_TOOL_PORT"));
  const threadId = env.get("BB_ACP_DYNAMIC_TOOL_THREAD_ID");
  const token = env.get("BB_ACP_DYNAMIC_TOOL_TOKEN");
  if (!host || !Number.isInteger(port) || !threadId || !token) {
    throw new Error("MCP server config is missing dynamic tool bridge env");
  }
  return { host, port, threadId, token };
}

function callDynamicToolBridge(args: {
  callId: string;
  host: string;
  port: number;
  threadId: string;
  token: string;
  tool: string;
  toolArguments: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<unknown> {
  return new Promise((resolveCall, rejectCall) => {
    const socket = createConnection({ host: args.host, port: args.port });
    let buffer = "";
    let settled = false;
    const rejectOnce = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      rejectCall(error);
    };
    const abort = () => {
      socket.destroy();
      rejectOnce(new Error("Cancelled by fixture"));
    };
    args.signal?.addEventListener("abort", abort, { once: true });
    socket.once("close", () =>
      args.signal?.removeEventListener("abort", abort),
    );
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({
          kind: "toolCall",
          arguments: args.toolArguments,
          callId: args.callId,
          threadId: args.threadId,
          token: args.token,
          tool: args.tool,
        })}\n`,
      );
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }
      const line = buffer.slice(0, newlineIndex);
      socket.end();
      if (settled) {
        return;
      }
      settled = true;
      try {
        resolveCall(JSON.parse(line));
      } catch (error) {
        rejectCall(error);
      }
    });
    socket.on("error", rejectOnce);
    socket.on("end", () => {
      if (!settled) {
        rejectOnce(
          new Error("Dynamic tool bridge socket closed without a response"),
        );
      }
    });
  });
}

function trackedAgent(readyFile: string): ChildProcess {
  const pid = Number(readFileSync(readyFile, "utf8"));
  expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
  const child = [...childProcesses.children]
    .reverse()
    .find((candidate) => candidate.pid === pid);
  if (child === undefined)
    throw new Error(`No tracked ACP child for pid ${pid}`);
  return child;
}

async function waitForAgentExit(readyFile: string): Promise<void> {
  await waitForExit(trackedAgent(readyFile));
}

beforeEach(({ signal }) => {
  childProcesses = trackChildProcesses();
  testSignal = signal;
  bbThreadIdByProviderThreadId.clear();
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-acp-bridge-test-"));
  output = captureBridgeJsonRpcOutput();
});

afterEach(async () => {
  try {
    await waitFor(
      () =>
        [...threadStartRequests.keys()].every(
          (id) => findResponse(id) !== undefined,
        )
          ? true
          : undefined,
      "pending thread starts before cleanup",
      20_000,
      null,
    );
    for (const [startId, threadId] of threadStartRequests) {
      const started = findResponse(startId);
      if (!started || started.error) continue;
      const id = sendRequest("thread/stop", {
        threadId,
        providerThreadId: providerThreadIdOf(started),
        intent: "interrupt",
        activeTurnId: null,
      });
      const response = await waitFor(
        () => findResponse(id),
        `cleanup response ${id}`,
        15_000,
        null,
      );
      expect(response.error).toBeUndefined();
    }
    await waitFor(
      () =>
        [...sentRequestIds].every((id) => findResponse(id) !== undefined)
          ? true
          : undefined,
      "pending bridge requests after cleanup",
      20_000,
      null,
    );
  } finally {
    childProcesses.dispose();
    sentRequestIds.clear();
    threadStartRequests.clear();
    vi.unstubAllEnvs();
    output.restore();
    await killProcessesReferencingPath(workspaceDir);
    rmSync(workspaceDir, { recursive: true, force: true });
  }
}, 30_000);

describe("acp bridge", () => {
  it("answers initialize and lists grouped models without spawning an agent", async () => {
    const initializeId = sendRequest("initialize", {
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      client: { name: "bb", version: "1.0.0" },
    });
    expect((await waitForResponse(initializeId)).result).toMatchObject({
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      capabilities: { fork: "tip", approvalEnforcedBy: "runtime" },
    });

    const modelListId = sendModelList({
      modelLines:
        "Available models\n\nauto - Auto\ngrouped-1-low - Grouped One Low\ngrouped-1 - Grouped One\ngrouped-1-high - Grouped One High",
      primaryModels: ["auto"],
    });
    const response = await waitForResponse(modelListId);
    expect(response.result).toMatchObject({
      models: [{ id: "auto", displayName: "Auto", isDefault: true }],
      selectedOnlyModels: [
        {
          id: "grouped-1",
          displayName: "Grouped One",
          isDefault: false,
          defaultReasoningEffort: "medium",
        },
      ],
    });
    const selectedOnly = (
      response.result as {
        selectedOnlyModels: {
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).selectedOnlyModels;
    expect(
      selectedOnly[0]?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
  });

  it("answers a minimal model/list (no launch spec) with the synthetic default", async () => {
    const modelListId = sendRequest("model/list", { envVars: {} });
    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        { id: "acp-default", isDefault: true, supportedServiceTiers: [] },
      ],
      selectedOnlyModels: [],
    });
  });

  it("uses the CLI model list before ACP-native session discovery when both are present", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      modelLines: "cli-model - CLI Model",
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [{ id: "cli-model", displayName: "CLI Model", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it.each([
    { dialectId: "omp", routed: true },
    { dialectId: "opencode", routed: true },
    { dialectId: "acp", routed: false },
  ])(
    "lets the $dialectId dialect name each model's route provider",
    async ({ dialectId, routed }) => {
      const modelListId = sendModelList({
        dialectId,
        modelLines: [
          "anthropic/claude-sonnet-5-5 - Claude Sonnet 5.5",
          "openrouter/anthropic/claude-sonnet-5.5 - Claude Sonnet 5.5",
          "openai/gpt-4.1 - openai/GPT-4.1",
          "local - Local",
        ].join("\n"),
      });

      const result = (await waitForResponse(modelListId)).result as {
        models: { id: string; displayName: string; routeProviderId?: string }[];
      };
      expect(
        result.models.map(({ displayName, routeProviderId }) => [
          displayName,
          routeProviderId,
        ]),
      ).toEqual(
        routed
          ? [
              ["Claude Sonnet 5.5", "anthropic"],
              ["Claude Sonnet 5.5", "openrouter"],
              ["GPT-4.1", "openai"],
              ["Local", undefined],
            ]
          : [
              ["Claude Sonnet 5.5", undefined],
              ["Claude Sonnet 5.5", undefined],
              ["openai/GPT-4.1", undefined],
              ["Local", undefined],
            ],
      );
    },
  );

  it("reads only the current model's reasoning when listing ACP-native models, without switching models", async () => {
    const requestLog = join(workspaceDir, "list-without-probes.jsonl");
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_MODEL_COUNT: "3",
        FAKE_ACP_INITIAL_MODEL: "fake/strong",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          displayName: "Fake Default",
          isDefault: false,
          reasoningDiscovery: "unknown",
          supportedReasoningEfforts: [],
        },
        {
          id: "fake/strong",
          displayName: "Fake Strong",
          isDefault: true,
          reasoningDiscovery: "known",
          defaultReasoningEffort: "none",
          supportedReasoningEfforts: [
            { reasoningEffort: "none" },
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
        {
          id: "fake/gen-2",
          reasoningDiscovery: "unknown",
          supportedReasoningEfforts: [],
        },
      ],
      selectedOnlyModels: [],
    });
    expect(
      loggedAcpRequests(requestLog).filter(
        (request) => request.method === "session/set_config_option",
      ),
    ).toEqual([]);
  });

  it.each(["stale-once", "stale", "missing-model", "missing-value"])(
    "attributes native reasoning only to a confirmed model after a %s reply",
    async (reply) => {
      const result = modelListResultSchema.parse(
        (
          await waitForResponse(
            sendModelList({
              selectedModel: "fake/strong",
              envVars: {
                FAKE_ACP_MODEL_CONFIG: "1",
                FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
                FAKE_ACP_MODEL_CONFIG_REPLY: reply,
              },
            }),
          )
        ).result,
      );
      expect(
        result.models.find((model) => model.id === "fake/default"),
      ).toMatchObject({
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
      });
      expect(
        result.models.find((model) => model.id === "fake/strong"),
      ).toMatchObject(
        reply === "stale-once"
          ? {
              reasoningDiscovery: "known",
              defaultReasoningEffort: "none",
              supportedReasoningEfforts: [
                { reasoningEffort: "none" },
                { reasoningEffort: "low" },
                { reasoningEffort: "medium" },
                { reasoningEffort: "high" },
                { reasoningEffort: "xhigh" },
              ],
            }
          : {
              reasoningDiscovery: "unknown",
              supportedReasoningEfforts: [],
            },
      );
    },
  );

  it.each<{
    name: string;
    envVars: Record<string, string>;
    restores: string[][];
    fails: boolean;
  }>([
    {
      name: "the probe changes the model and reasoning level",
      envVars: {},
      restores: [
        ["model", "fake/strong"],
        ["effort", "none"],
      ],
      fails: false,
    },
    {
      name: "the probe fails",
      envVars: { FAKE_ACP_SET_CONFIG_MODEL_ERROR_VALUE: "fake/gen-2" },
      restores: [["model", "fake/strong"]],
      fails: true,
    },
    {
      name: "the probe times out",
      envVars: { FAKE_ACP_MODEL_DELAY_MS: "5500" },
      restores: [
        ["model", "fake/strong"],
        ["effort", "none"],
      ],
      fails: true,
    },
  ])(
    "restores the agent's starting settings after probing a selected model when $name",
    async ({ envVars, restores, fails }) => {
      const requestLog = join(workspaceDir, "discovery-restore-requests.jsonl");
      const modelListId = sendModelList({
        selectedModel: "fake/gen-2",
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_MODEL_COUNT: "3",
          FAKE_ACP_INITIAL_MODEL: "fake/strong",
          FAKE_ACP_REQUEST_LOG: requestLog,
          ...envVars,
        },
      });

      const response = await waitForResponse(modelListId);
      if (fails) {
        expect(response.error?.message).toContain(
          'reasoning discovery for model "fake/gen-2" failed',
        );
      } else {
        expect(response.error).toBeUndefined();
      }
      expect(
        loggedAcpRequests(requestLog)
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => [
            request.params?.["configId"],
            request.params?.["value"],
          ]),
      ).toEqual([["model", "fake/gen-2"], ...restores]);
    },
    30_000,
  );

  it("reads every Grok Build model's reasoning from session/new without switching models", async () => {
    const requestLog = join(workspaceDir, "grok-discovery-requests.jsonl");
    const modelListId = sendModelList({
      dialectId: "grok",
      selectedModel: "grok-4.6",
      envVars: {
        FAKE_ACP_GROK_MODELS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const result = (await waitForResponse(modelListId)).result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
        defaultReasoningEffort: string;
        supportedServiceTiers: { id: string }[];
      }[];
      selectedOnlyModels: unknown[];
    };
    expect(
      result.models.map((model) => [
        model.id,
        model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
        model.supportedServiceTiers,
      ]),
    ).toEqual([
      ["default", [], []],
      ["composer-2.5", [], [{ id: "fast" }]],
      ["grok-4.6", ["low", "medium", "high", "xhigh"], [{ id: "fast" }]],
      ["grok-4.5", [], [{ id: "fast" }]],
      [
        "claude-sonnet-4-6",
        ["low", "medium", "high", "xhigh"],
        [{ id: "fast" }],
      ],
    ]);
    expect(
      result.models.find((model) => model.id === "grok-4.6")
        ?.defaultReasoningEffort,
    ).toBe("high");
    expect(result.selectedOnlyModels).toEqual([]);
    expect(
      loggedAcpRequests(requestLog).filter(
        (request) => request.method === "session/set_config_option",
      ),
    ).toEqual([]);
  });

  it.each([
    {
      serviceTier: "default" as const,
      initialFast: "true",
      selectedFast: "false",
    },
    {
      serviceTier: "fast" as const,
      initialFast: "false",
      selectedFast: "true",
    },
  ])(
    "applies Grok Build model parameters and maps $serviceTier to fast=$selectedFast",
    async ({ serviceTier, initialFast, selectedFast }) => {
      const requestLog = join(
        workspaceDir,
        `grok-${serviceTier}-session-requests.jsonl`,
      );
      const { providerThreadId } = await startThread({
        dialectId: "grok",
        envVars: {
          FAKE_ACP_GROK_MODELS: "1",
          FAKE_ACP_INITIAL_FAST: initialFast,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
        model: "grok-4.6",
        reasoningLevel: "high",
        serviceTier,
      });

      const requests = loggedAcpRequests(requestLog);
      expect(
        requests
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => ({
            configId: request.params?.["configId"],
            value: request.params?.["value"],
          })),
      ).toEqual([
        { configId: "model", value: "grok-4.6" },
        { configId: "reasoning_effort", value: "high" },
        { configId: "fast", value: selectedFast },
      ]);

      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-selected-fast", mentions: [] }],
      });
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain(`selected-fast:${selectedFast}`);
    },
  );

  it("omits additionalDirectories for agents without the capability", async () => {
    const requestLog = join(workspaceDir, "no-additional-directories.jsonl");
    await startThread({
      additionalWorkspaceWriteRoots: ["/tmp/bb-extra-root"],
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });

    const sessionNew = loggedAcpRequests(requestLog).find(
      (request) => request.method === "session/new",
    );
    expect(sessionNew?.params).not.toHaveProperty("additionalDirectories");
  });

  it.each<{
    requestMethod: string;
    sessionMethod: string;
    capabilityEnv: Record<string, string>;
    sourceSession: Record<string, string>;
  }>([
    {
      requestMethod: "thread/start",
      sessionMethod: "session/new",
      capabilityEnv: {},
      sourceSession: {},
    },
    {
      requestMethod: "thread/fork",
      sessionMethod: "session/fork",
      capabilityEnv: { FAKE_ACP_FORK_SESSION: "1" },
      sourceSession: { sourceProviderThreadId: "dirs-source-session" },
    },
    {
      requestMethod: "thread/resume",
      sessionMethod: "session/load",
      capabilityEnv: { FAKE_ACP_LOAD_SESSION: "1" },
      sourceSession: { providerThreadId: "dirs-source-session" },
    },
    {
      requestMethod: "thread/resume",
      sessionMethod: "session/resume",
      capabilityEnv: { FAKE_ACP_RESUME_SESSION: "1" },
      sourceSession: { providerThreadId: "dirs-source-session" },
    },
  ])(
    "forwards additional workspace write roots on $sessionMethod when advertised",
    async ({ requestMethod, sessionMethod, capabilityEnv, sourceSession }) => {
      const requestLog = join(
        workspaceDir,
        `${sessionMethod.replace("/", "-")}-dirs.jsonl`,
      );
      const id = sendRequest(requestMethod, {
        threadId: `dirs-${sessionMethod.replace("/", "-")}`,
        cwd: workspaceDir,
        instructionMode: "append",
        options: executionOptions({
          providerOptions: {
            acpLaunchSpec: acpLaunchSpec({
              envVars: {
                ...capabilityEnv,
                FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
                FAKE_ACP_REQUEST_LOG: requestLog,
              },
            }),
            additionalWorkspaceWriteRoots: ["/tmp/bb-extra-root"],
          },
        }),
        ...sourceSession,
      });
      const response = await waitForResponse(id);
      expect(response.error).toBeUndefined();
      const forwarded = loggedAcpRequests(requestLog).find(
        (request) => request.method === sessionMethod,
      );
      expect(forwarded?.params).toMatchObject({
        cwd: workspaceDir,
        additionalDirectories: ["/tmp/bb-extra-root"],
      });
    },
  );

  it("forwards updated roots when a later turn changes them", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const requestLog = join(workspaceDir, "rebuild-directories.jsonl");
    const launch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_MODEL_LINES: "pinme - Pin Me\nother - Other",
        FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "pinme",
      additionalWorkspaceWriteRoots: ["/tmp/bb-extra-root-a"],
    });

    await completeTurnWith(
      providerThreadId,
      "echo-argv",
      executionOptions({
        model: "other",
        providerOptions: {
          ...launchProviderOptions(launch),
          additionalWorkspaceWriteRoots: ["/tmp/bb-extra-root-b"],
        },
      }),
    );

    const restores = loggedAcpRequests(requestLog).filter(
      (request) =>
        request.method === "session/load" || request.method === "session/new",
    );
    expect(restores.length).toBeGreaterThan(1);
    expect(restores.at(-1)?.params).toMatchObject({
      additionalDirectories: ["/tmp/bb-extra-root-b"],
    });
  });

  it.each([
    { roots: ["/tmp/bb-extra-root-a"], restores: 1 },
    { roots: [], restores: 2 },
    { roots: ["/tmp/bb-extra-root-a", "/tmp/bb-extra-root-b"], restores: 2 },
  ])(
    "rebuilds a restorable session only when its writable folders change to $roots",
    async ({ roots, restores }) => {
      chmodSync(FAKE_AGENT_PATH, 0o755);
      const requestLog = join(
        workspaceDir,
        `roots-only-${roots.length}-${restores}.jsonl`,
      );
      const launch = {
        agent: { command: FAKE_AGENT_PATH, args: [] },
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        additionalWorkspaceWriteRoots: ["/tmp/bb-extra-root-a"],
      });

      await completeTurnWith(
        providerThreadId,
        "echo-argv",
        executionOptions({
          providerOptions: {
            ...launchProviderOptions(launch),
            additionalWorkspaceWriteRoots: roots,
          },
        }),
      );

      const sessionRequests = loggedAcpRequests(requestLog).filter(
        (request) =>
          request.method === "session/load" || request.method === "session/new",
      );
      expect(sessionRequests).toHaveLength(restores);
      expect(
        z
          .object({ additionalDirectories: z.array(z.string()).optional() })
          .parse(sessionRequests.at(-1)?.params).additionalDirectories ?? [],
      ).toEqual(roots);
    },
  );

  it("forwards explicit additionalDirectories without git write roots and preserves write access", async () => {
    const requestLog = join(workspaceDir, "explicit-additional-dirs.jsonl");
    const gitWriteRoot = mkdtempSync(join(tmpdir(), "bb-acp-git-write-"));
    const targetPath = join(gitWriteRoot, "worktree-head.txt");
    const threadStorageDir = "/tmp/bb-thread-storage";

    try {
      const { providerThreadId } = await startThread({
        additionalWorkspaceWriteRoots: [gitWriteRoot, threadStorageDir],
        additionalDirectories: [threadStorageDir],
        permissionMode: "accept-edits",
        envVars: {
          FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          FAKE_ACP_WRITE_PATH: targetPath,
        },
      });

      const sessionNew = loggedAcpRequests(requestLog).find(
        (request) => request.method === "session/new",
      );
      expect(sessionNew?.params).toMatchObject({
        cwd: workspaceDir,
        additionalDirectories: [threadStorageDir],
      });

      await completeTurnWith(
        providerThreadId,
        "write-file",
        executionOptions({ permissionMode: "accept-edits" }),
      );
      expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    } finally {
      rmSync(gitWriteRoot, { recursive: true, force: true });
    }
  });

  it("omits additionalDirectories when explicitly empty even if workspaceWriteRoots is non-empty", async () => {
    const requestLog = join(workspaceDir, "empty-additional-dirs.jsonl");
    await startThread({
      additionalWorkspaceWriteRoots: ["/tmp/repo/.git/objects"],
      additionalDirectories: [],
      envVars: {
        FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const sessionNew = loggedAcpRequests(requestLog).find(
      (request) => request.method === "session/new",
    );
    expect(sessionNew?.params).not.toHaveProperty("additionalDirectories");
  });

  it("rebuilds a restorable session when explicit additionalDirectories change on a later turn", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const requestLog = join(workspaceDir, "explicit-dirs-rebuild.jsonl");
    const launch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      additionalWorkspaceWriteRoots: [
        "/tmp/repo/.git/objects",
        "/tmp/bb-thread-storage",
      ],
      additionalDirectories: ["/tmp/bb-thread-storage"],
    });

    await completeTurnWith(
      providerThreadId,
      "echo-argv",
      executionOptions({
        providerOptions: {
          ...launchProviderOptions(launch),
          additionalWorkspaceWriteRoots: [
            "/tmp/repo/.git/objects",
            "/tmp/bb-thread-storage",
            "/tmp/bb-extra-folder",
          ],
          additionalDirectories: [
            "/tmp/bb-thread-storage",
            "/tmp/bb-extra-folder",
          ],
        },
      }),
    );

    const sessionRequests = loggedAcpRequests(requestLog).filter(
      (request) =>
        request.method === "session/load" || request.method === "session/new",
    );
    expect(sessionRequests).toHaveLength(2);
    expect(sessionRequests.at(-1)?.params).toMatchObject({
      additionalDirectories: ["/tmp/bb-thread-storage", "/tmp/bb-extra-folder"],
    });
  });

  it("fails session construction when an advertised Fast selection is rejected", async () => {
    await expect(
      startThread({
        envVars: {
          FAKE_ACP_GROK_MODELS: "1",
          FAKE_ACP_INITIAL_FAST: "true",
          FAKE_ACP_SET_CONFIG_FAST_ERROR: "1",
        },
        model: "grok-4.6",
        serviceTier: "default",
      }),
    ).rejects.toThrow(/fast config update failed/u);
  });

  it("leaves service tier untouched when the agent advertises no Fast option", async () => {
    const requestLog = join(workspaceDir, "no-fast-session-requests.jsonl");
    await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
      model: "fake/strong",
      serviceTier: "fast",
    });

    const configIds = loggedAcpRequests(requestLog)
      .filter((request) => request.method === "session/set_config_option")
      .map((request) => request.params?.["configId"]);
    expect(configIds).toEqual(["model"]);
  });

  it("discovers ACP-native models from session models state", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          supportedServiceTiers: [],
          model: "fake/default",
          displayName: "Fake Default",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [],
        },
        {
          id: "fake/strong",
          supportedServiceTiers: [],
          model: "fake/strong",
          displayName: "Fake Strong",
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("uses the model list an OpenCode-dialect agent sends after session/new", async () => {
    const modelListId = sendModelList({
      dialectId: "opencode",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_LATE_MODEL: "opencode-go/glm-5.4",
        FAKE_ACP_LATE_MODEL_DELAY_MS: "3500",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [{ id: "fake/default" }, { id: "opencode-go/glm-5.4" }],
    });
  }, 15_000);

  it("advertises launch-time reasoning CLI levels on ACP-native models", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        defaultLevel: "high",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
        {
          id: "fake/strong",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("authenticates before ACP-native model discovery", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token",
        FAKE_ACP_MODEL_CONFIG: "1",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("discovers only the selected late model without rescanning a large catalog or requiring metadata", async () => {
    const requestLog = join(workspaceDir, "selected-discovery.jsonl");
    const result = modelListResultSchema.parse(
      (
        await waitForResponse(
          sendModelList({
            selectedModel: "fake/gen-834",
            envVars: {
              FAKE_ACP_MODEL_CONFIG: "1",
              FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
              FAKE_ACP_MODEL_COUNT: "836",
              FAKE_ACP_MODEL_DELAY_MS: "150",
              FAKE_ACP_REQUEST_LOG: requestLog,
            },
          }),
        )
      ).result,
    );
    expect(
      result.models
        .find((model) => model.model === "fake/gen-834")
        ?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
    expect(
      result.models.find((model) => model.model === "fake/gen-834")
        ?.reasoningDiscovery,
    ).toBe("known");
    expect(
      result.models.find((model) => model.model === "fake/gen-835")
        ?.reasoningDiscovery,
    ).toBe("unknown");
    expect(
      loggedAcpRequests(requestLog)
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => request.params?.value),
    ).toEqual(["fake/gen-834", "fake/default"]);
  });

  it("times out hung ACP-native discovery, kills the child, and reports the timeout", async () => {
    const readyFile = join(workspaceDir, "discovery-agent-ready.txt");
    let modelListId: number;

    vi.useFakeTimers();
    try {
      modelListId = sendModelList({
        envVars: {
          FAKE_ACP_HANG_INITIALIZE: "1",
          FAKE_ACP_READY_FILE: readyFile,
        },
      });
      await waitForFileWithRealTimer(readyFile);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }

    const response = await waitForResponse(modelListId!);
    expect(response.result).toBeUndefined();
    expect(response.error?.message).toBe(
      "The agent did not answer within 30 seconds while bb asked it for its models",
    );
    await waitForAgentExit(readyFile);
  });

  it("reports the agent's own error when it cannot open a session to list models, instead of a placeholder model", async () => {
    const response = await waitForResponse(
      sendModelList({
        envVars: {
          FAKE_ACP_SESSION_NEW_ERROR:
            "Could not start pi: executable not found (command: pi)",
        },
      }),
    );

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toContain(
      "Could not start pi: executable not found (command: pi)",
    );
  });

  it("fails model/list with a clear error when the agent itself is missing", async () => {
    const response = await waitForResponse(
      sendModelList({
        agent: { command: "/nonexistent/acp-agent", args: [] },
      }),
    );

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toMatch(
      /spawn \/nonexistent\/acp-agent ENOENT/,
    );
  });

  it("tells a signed-out user how to sign in when listing models, with the agent's terminal command", async () => {
    const response = await waitForResponse(
      sendModelList({
        envVars: {
          FAKE_ACP_AUTH_METHODS: "agent.login",
          FAKE_ACP_TERMINAL_AUTH_ARGS: "login --device",
        },
      }),
    );

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toMatch(
      /^Authentication required.* To sign in, run this in a terminal on the machine that hosts the thread, then try again: \S*node(?:\.exe)? \S*fake-acp-agent\.mjs login --device$/u,
    );
    expect(response.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("serves ACP-native discovered models from cache within the TTL and re-discovers after it", async () => {
    const launchLog = join(workspaceDir, "discovery-launches.txt");
    const discoveryEnv = {
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_LAUNCH_LOG: launchLog,
    };
    const launchCount = () =>
      existsSync(launchLog)
        ? readFileSync(launchLog, "utf8").trim().split("\n").filter(Boolean)
            .length
        : 0;
    const listModels = async () =>
      (await waitForResponse(sendModelList({ envVars: discoveryEnv }))).result;

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000_000);
      await listModels();
      expect(launchCount()).toBe(1);

      vi.setSystemTime(1_030_000);
      await listModels();
      expect(launchCount()).toBe(1);

      vi.setSystemTime(1_061_000);
      const refreshed = await listModels();
      expect(launchCount()).toBe(2);
      expect(refreshed).toMatchObject({
        models: [
          { id: "fake/default", isDefault: true },
          { id: "fake/strong", isDefault: false },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the synthetic model when ACP-native session discovery has no model option", async () => {
    const modelListId = sendModelList();

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        { id: "acp-default", isDefault: true, supportedServiceTiers: [] },
      ],
      selectedOnlyModels: [],
    });
  });

  it("fails model/list with a clear error when the list command is missing", async () => {
    const failingId = sendModelList({
      agent: { command: "/nonexistent/acp-model-lister", args: [] },
      modelLines: "",
    });
    const failingResponse = await waitForResponse(failingId);
    expect(failingResponse.error?.message).toMatch(
      /spawn \/nonexistent\/acp-model-lister ENOENT/,
    );
  });

  it("fails model/list when the list command reports ACP auth is required", async () => {
    const authId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_LIST_STDERR:
          "Error: Authentication required. Run 'agent login', or pass --api-key.",
      },
      modelLines: "",
    });

    const response = await waitForResponse(authId);
    expect(response.error?.message).toBe("ACP agent is not authenticated.");
    expect(response.error?.data).toMatchObject({
      recovery: {
        kind: "authRequired",
        message: "ACP agent is not authenticated.",
        retryable: false,
      },
    });
  });

  it.each([
    ["exits unsuccessfully", "process.exit(2)"],
    ["prints no models", "process.stdout.write('no model lines here')"],
  ])(
    "fails model/list when the configured command %s without a cached catalog",
    async (_failure, script) => {
      const failingId = sendModelList({
        agent: { command: process.execPath, args: ["-e", script] },
        modelListArgs: ["--"],
      });
      const response = await waitForResponse(failingId);
      expect(response.error?.message).toBe(
        "ACP model list command failed to provide a model catalog.",
      );
      expect(response.result).toBeUndefined();
    },
  );

  it("fails model/list when the configured command times out without a cached catalog", async () => {
    const readyFile = join(workspaceDir, "model-list-ready.txt");
    let failingId: number;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      failingId = sendModelList({
        agent: {
          command: process.execPath,
          args: [
            "-e",
            [
              "const fs = require('node:fs');",
              `const readyFile = ${JSON.stringify(readyFile)};`,
              "fs.writeFileSync(readyFile + '.tmp', String(process.pid));",
              "fs.renameSync(readyFile + '.tmp', readyFile);",
              "setInterval(() => {}, 1000);",
            ].join(" "),
          ],
        },
        modelListArgs: ["--"],
      });
      await waitForFileWithRealTimer(readyFile);
      expect(findResponse(failingId)).toBeUndefined();
    } finally {
      await vi
        .advanceTimersByTimeAsync(30_000)
        .finally(() => vi.useRealTimers());
    }

    const response = await waitForResponse(failingId!);
    expect(response.error?.message).toBe(
      "ACP model list command failed to provide a model catalog.",
    );
    expect(response.result).toBeUndefined();
    await waitForAgentExit(readyFile);
  });

  it("keeps the last good CLI catalog when the same command later fails", async () => {
    const scriptPath = join(workspaceDir, "model-list.cjs");
    writeFileSync(
      scriptPath,
      "process.stdout.write('cached-model - Cached Model\\n')",
    );
    const launch = {
      agent: { command: process.execPath, args: [scriptPath] },
      modelListArgs: ["--"],
    };
    const first = await waitForResponse(sendModelList(launch));
    expect(first.result).toMatchObject({
      models: [{ id: "cached-model", displayName: "Cached Model" }],
    });

    writeFileSync(scriptPath, "process.exit(2)");
    const second = await waitForResponse(sendModelList(launch));
    expect(second.error).toBeUndefined();
    expect(second.result).toEqual(first.result);
  });

  it("keeps CLI reasoning on the resolved model variant instead of ACP config", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_MODEL_LINES:
          "pinme-low - Pin Me Low\npinme - Pin Me\npinme-extra-high - Pin Me Extra High",
      },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "xhigh",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--model pinme-extra-high",
      ),
    ).toBe(true);
  }, 20_000);

  it.each([
    { dialectId: "opencode", client: "acp", question: "false" },
    { dialectId: "acp", client: "cli", question: "true" },
  ])(
    "sets native question availability only for $dialectId sessions",
    async ({ dialectId, client, question }) => {
      const { providerThreadId } = await startThread({
        dialectId,
        envVars: {
          OPENCODE_CLIENT: "cli",
          OPENCODE_ENABLE_QUESTION_TOOL: "true",
        },
      });
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-question-env", mentions: [] }],
      });
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain(
        JSON.stringify({ client, question }),
      );
    },
  );

  it("launches OpenCode with a permission policy that follows the thread's permission mode", async () => {
    const policy = (shell: "allow" | "ask") =>
      `permission:${JSON.stringify({
        edit: "allow",
        bash: shell,
        webfetch: shell,
        external_directory: shell,
      })}`;
    const { providerThreadId } = await startThread({
      dialectId: "opencode",
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({
          permissionMode: "full",
          envVars: { FAKE_ACP_LOAD_SESSION: "1" },
        }),
      ),
    ).toBe(policy("allow"));
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({
          permissionMode: "accept-edits",
          envVars: { FAKE_ACP_LOAD_SESSION: "1" },
        }),
      ),
    ).toBe(policy("ask"));
    expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it.each([
    { version: "2.0.22", applied: true },
    { version: "1.4.0", applied: false },
  ])(
    "sets OpenCode $version session permission rules: $applied",
    async ({ version, applied }) => {
      const directoryRule = {
        action: "external_directory",
        resource: "/extra/*",
        effect: "allow",
      };
      const permissionsFile = join(workspaceDir, "opencode-permissions.json");
      const apiLog = join(workspaceDir, "opencode-api.log");
      writeFileSync(permissionsFile, JSON.stringify([directoryRule]));
      writeFileSync(apiLog, "");
      const envVars = {
        FAKE_ACP_AGENT_VERSION: version,
        FAKE_ACP_OPENCODE_PERMISSIONS_FILE: permissionsFile,
        FAKE_ACP_OPENCODE_API_LOG: apiLog,
        FAKE_ACP_LOAD_SESSION: "1",
      };
      const rules = (effect: "allow" | "ask") => [
        { action: "edit", resource: "*", effect: "allow" },
        { action: "shell", resource: "*", effect },
        { action: "webfetch", resource: "*", effect },
        { action: "external_directory", resource: "*", effect },
        directoryRule,
      ];
      const permissions = () =>
        JSON.parse(readFileSync(permissionsFile, "utf8"));
      const { providerThreadId } = await startThread({
        dialectId: "opencode",
        agent: { command: process.execPath, args: [FAKE_AGENT_PATH, "acp"] },
        permissionMode: "accept-edits",
        envVars,
      });
      expect(permissions()).toEqual(applied ? rules("ask") : [directoryRule]);

      await completeTurnWith(
        providerThreadId,
        "hi",
        executionOptions({ permissionMode: "full", envVars }),
      );
      expect(permissions()).toEqual(applied ? rules("allow") : [directoryRule]);
      expect(readFileSync(apiLog, "utf8") === "").toBe(!applied);
    },
  );

  it("restores the session on the next turn when the agent exits during a session restore", async () => {
    const restoreEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_EXIT_ON_FIRST_LOAD: join(workspaceDir, "exited-on-load"),
    };
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    const failed = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: executionOptions({ envVars: restoreEnv }),
    });
    expect((await waitForResponse(failed)).error?.message).toMatch(
      /exited|not running/,
    );

    expect(
      await completeTurnWith(
        providerThreadId,
        "hi again",
        executionOptions({ envVars: restoreEnv }),
      ),
    ).toBe("echo:hi again");
    expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it("fails the start when the OpenCode 2 agent exits while bb applies its rules", async () => {
    const permissionsFile = join(workspaceDir, "opencode-permissions.json");
    const apiLog = join(workspaceDir, "opencode-api.log");
    writeFileSync(permissionsFile, "[]");
    writeFileSync(apiLog, "");
    await expect(
      startThread({
        dialectId: "opencode",
        agent: { command: process.execPath, args: [FAKE_AGENT_PATH, "acp"] },
        permissionMode: "accept-edits",
        envVars: {
          FAKE_ACP_AGENT_VERSION: "2.0.22",
          FAKE_ACP_OPENCODE_PERMISSIONS_FILE: permissionsFile,
          FAKE_ACP_OPENCODE_API_LOG: apiLog,
          FAKE_ACP_READY_FILE: join(workspaceDir, "agent.pid"),
          FAKE_ACP_KILL_AGENT_DURING_API: "1",
        },
      }),
    ).rejects.toThrow("exited while its session was being set up");
  });

  it.each([
    { permissionMode: "accept-edits" as const, starts: false },
    { permissionMode: "full" as const, starts: true },
  ])(
    "starts a custom OpenCode 2 agent whose launch does not end in acp: $permissionMode -> $starts",
    async ({ permissionMode, starts }) => {
      const thread = startThread({
        dialectId: "opencode",
        permissionMode,
        permissionEscalation: "ask",
        envVars: { FAKE_ACP_AGENT_VERSION: "2.0.22" },
      });
      if (!starts) {
        await expect(thread).rejects.toThrow(
          'the launch command must end with "acp"',
        );
        return;
      }
      const { providerThreadId } = await thread;
      expect(
        await completeTurnWith(
          providerThreadId,
          "hi",
          executionOptions({
            permissionMode,
            envVars: { FAKE_ACP_AGENT_VERSION: "2.0.22" },
          }),
        ),
      ).toBe("echo:hi");
    },
  );

  it("gives agents other than OpenCode no OpenCode permission policy", async () => {
    const { providerThreadId } = await startThread();
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({ permissionMode: "accept-edits" }),
      ),
    ).toBe("permission:unset");
  });

  it("launches ACP agents with a configured reasoning CLI flag", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      reasoningLevel: "xhigh",
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { xhigh: "high", max: "high" },
        defaultLevel: "high",
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--reasoning-effort high",
      ),
    ).toBe(true);
  });

  it("launches full-mode ACP agents with configured permission CLI args", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: ["agent", "stdio"] },
      permissionMode: "full",
      permissionCli: {
        full: ["--always-approve"],
        insertAfterArgs: 1,
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:agent --always-approve stdio",
      ),
    ).toBe(true);
  });

  it("does not apply full-mode permission CLI args in workspace-write mode", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      permissionMode: "accept-edits",
      permissionCli: {
        full: ["--always-approve"],
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("argv:");
  });

  it("uses modelCli only for model selection when reasoningCli owns effort", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const cliModelLaunch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "pinme - Pin Me" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { max: "high" },
      },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "max",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--model pinme --reasoning-effort high",
      ),
    ).toBe(true);
  }, 20_000);

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "switches ACP-native models A to B to A when setters return no state ($label)",
    async ({ env }) => {
      const launch: AgentLaunchArgs = {
        envVars: { ...env, FAKE_ACP_EMPTY_MODEL_RESULT: "1" },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
      });

      for (const model of ["fake/default", "fake/strong"]) {
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            executionOptions({
              model,
              providerOptions: launchProviderOptions(launch),
            }),
          ),
        ).toBe(`selected-model:${model}`);
      }
    },
  );

  it("applies a steer's changed ACP-native model before its prompt instead of sending it into the running prompt", async () => {
    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_STEERING: "inject" },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/default",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const steer = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: launchProviderOptions(launch),
      }),
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    expect((await waitForResponse(steer)).error).toBeUndefined();
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
    expect(agentMessageTexts().join("")).not.toContain("steered:");
    expect(notifications("session/replaced")).toHaveLength(0);
  });

  it("restores the requested ACP-native model after the agent switches itself", async () => {
    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/default",
    });
    const turnOptions = executionOptions({
      model: "fake/default",
      providerOptions: launchProviderOptions(launch),
    });

    expect(
      await completeTurnWith(
        providerThreadId,
        "self-switch-model",
        turnOptions,
      ),
    ).toBe("selected-model:fake/strong");
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        turnOptions,
      ),
    ).toBe("selected-model:fake/default");
  });

  it("tracks an acknowledged ACP-native model when a later tier update fails", async () => {
    const launch: AgentLaunchArgs = {
      dialectId: "grok",
      envVars: {
        FAKE_ACP_GROK_MODELS: "1",
        FAKE_ACP_SET_CONFIG_FAST_ERROR: "1",
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "composer-2.5",
    });
    const rejected = sendTurnRequest("turn/start", providerThreadId, {
      options: executionOptions({
        model: "grok-4.6",
        serviceTier: "fast",
        providerOptions: launchProviderOptions(launch),
      }),
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    expect((await waitForResponse(rejected)).error?.message).toContain(
      "fast config update failed",
    );

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "composer-2.5",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-model:composer-2.5");
  });

  it("selects ACP-native models with session/set_config_option before the first prompt", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      model: "fake/strong",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("returns the model config option's own error and never calls an unadvertised session/set_model", async () => {
    const requestLog = join(workspaceDir, "model-config-error.jsonl");

    await expect(
      startThread({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
        model: "fake/strong",
      }).then(({ providerThreadId }) =>
        completeTurnWith(
          providerThreadId,
          "echo-selected-model",
          executionOptions({ model: "fake/strong" }),
        ),
      ),
    ).rejects.toThrow("model config probe failed");
    expect(
      loggedAcpRequests(requestLog).map((request) => request.method),
    ).not.toContain("session/set_model");
  });

  it.each([false, true])(
    "selects ACP-native models from session models state (config error: %s)",
    async (configError) => {
      const { providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_MODELS_FIELD: "1",
          ...(configError
            ? {
                FAKE_ACP_MODEL_CONFIG: "1",
                FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
              }
            : {}),
        },
        model: "fake/strong",
      });

      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      });
      await waitForTurnCompleted();

      expect(agentMessageTexts()).toContain("selected-model:fake/strong");
    },
  );

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "applies a changed ACP-native model before a follow-up prompt ($label)",
    async ({ env }) => {
      const requestLog = join(workspaceDir, "native-model-switch.jsonl");
      const launch: AgentLaunchArgs = {
        envVars: { ...env, FAKE_ACP_REQUEST_LOG: requestLog },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
      });
      const turnOptions = (model: string) =>
        executionOptions({
          model,
          providerOptions: launchProviderOptions(launch),
        });

      for (const model of ["fake/strong", "fake/default", "fake/strong"]) {
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            turnOptions(model),
          ),
        ).toBe(`selected-model:${model}`);
      }
      const methods = loggedAcpRequests(requestLog).map(
        (request) => request.method,
      );
      expect(methods.filter((method) => method === "session/new")).toHaveLength(
        1,
      );
      expect(methods).not.toContain("session/load");
    },
  );

  it("applies changed ACP-native reasoning and service tier before a follow-up prompt", async () => {
    const launch: AgentLaunchArgs = {
      dialectId: "grok",
      envVars: { FAKE_ACP_GROK_MODELS: "1" },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "grok-4.6",
      reasoningLevel: "low",
      serviceTier: "default",
    });
    const turnOptions = executionOptions({
      model: "grok-4.6",
      reasoningLevel: "high",
      serviceTier: "fast",
      providerOptions: launchProviderOptions(launch),
    });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-effort",
        turnOptions,
      ),
    ).toBe("selected-effort:high");
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-fast",
        turnOptions,
      ),
    ).toBe("selected-fast:true");
  });

  it("rejects a follow-up turn whose ACP-native model the agent refuses", async () => {
    const promptLog = join(workspaceDir, "rejected-model-prompts.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_PROMPT_LOG: promptLog },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      options: executionOptions({
        model: "fake/missing",
        providerOptions: launchProviderOptions(launch),
      }),
    });

    expect((await waitForResponse(turnId)).error?.message).toContain(
      "model not found: fake/missing",
    );
    expect(loggedPrompts(promptLog)).toEqual([]);
  });

  it("rebuilds the agent with the current turn's model selection", async () => {
    const envVars = { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_MODEL_CONFIG: "1" };
    const { providerThreadId } = await startThread({
      envVars,
      model: "fake/default",
    });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "fake/strong",
          envVars: { REBUILD_MARKER: "changed" },
          providerOptions: launchProviderOptions({ envVars }),
        }),
      ),
    ).toBe("selected-model:fake/strong");
    expect(notifications("session/replaced")).toHaveLength(1);
  }, 30_000);

  it("relaunches a CLI-selected ACP agent when a follow-up changes its model", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const launch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_MODEL_LINES: "pinme - Pin Me\nother - Other",
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "pinme",
    });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-argv",
        executionOptions({
          model: "other",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("argv:--model other");
    expect(notifications("session/replaced")).toHaveLength(1);
  }, 30_000);

  it.each([
    { setting: "model", restorable: false },
    { setting: "reasoning", restorable: false },
    { setting: "model", restorable: true },
    { setting: "reasoning", restorable: true },
  ])(
    "preserves the session across CLI $setting changes (restorable=$restorable)",
    async ({ setting, restorable }) => {
      chmodSync(FAKE_AGENT_PATH, 0o755);
      const promptLog = join(workspaceDir, "settings-prompts.log");
      const launch: AgentLaunchArgs = {
        agent: { command: FAKE_AGENT_PATH, args: [] },
        modelListArgs: ["--list-models"],
        selectFlag: "--model",
        reasoningCli: {
          flag: "--reasoning-effort",
          supportedLevels: ["low", "high"],
          defaultLevel: "low",
        },
        envVars: {
          FAKE_ACP_LOAD_SESSION: restorable ? "1" : "0",
          FAKE_ACP_MODEL_LINES: "pinme - Pin Me\nother - Other",
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      };
      const originalOptions = executionOptions({
        model: "pinme",
        reasoningLevel: "low",
        providerOptions: launchProviderOptions(launch),
      });
      const { providerThreadId } = await startThread({
        ...launch,
        model: "pinme",
        reasoningLevel: "low",
      });
      const originalArgv = "argv:--model pinme --reasoning-effort low";
      expect(
        await completeTurnWith(providerThreadId, "echo-argv", originalOptions),
      ).toBe(originalArgv);
      const changedOptions = executionOptions({
        model: setting === "model" ? "other" : "pinme",
        reasoningLevel: setting === "reasoning" ? "high" : "low",
        providerOptions: launchProviderOptions(launch),
      });
      if (restorable) {
        expect(
          await completeTurnWith(providerThreadId, "echo-argv", changedOptions),
        ).toBe(
          setting === "model"
            ? "argv:--model other --reasoning-effort low"
            : "argv:--model pinme --reasoning-effort high",
        );
        expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
          providerThreadId,
          contextLost: false,
        });
        return;
      }
      const changedTurnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-argv", mentions: [] }],
        options: changedOptions,
      });
      const response = await waitForResponse(changedTurnId);
      expect(
        response.error,
        JSON.stringify({
          response,
          replacements: notifications("session/replaced"),
        }),
      ).toMatchObject({
        message: expect.stringContaining("cannot restore"),
      });
      expect(notifications("session/replaced")).toHaveLength(0);
      expect(loggedPrompts(promptLog)).toEqual(["echo-argv"]);
      expect(
        await completeTurnWith(providerThreadId, "echo-argv", originalOptions),
      ).toBe(originalArgv);
    },
  );

  it("selects ACP-native reasoning with session/set_config_option before the first prompt", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:xhigh");
  });

  it("leaves the live agent effort untouched when execution omits reasoning", async () => {
    const requestLog = join(workspaceDir, "unknown-reasoning-session.jsonl");
    await startThread({
      model: "fake/strong",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });
    expect(
      loggedAcpRequests(requestLog)
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => request.params?.configId),
    ).toEqual(["model"]);
  });

  it("applies configured native reasoning when the ACP agent does not advertise thought_level", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_ACCEPT_NATIVE_REASONING: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:max");
  });

  it("confirms ACP-native models without thought_level have no selectable reasoning", async () => {
    const response = await waitForResponse(
      sendModelList({
        selectedModel: "fake/strong",
        envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      }),
    );
    const { models } = modelListResultSchema.parse(response.result);
    expect(models.find((model) => model.id === "fake/strong")).toMatchObject({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
    });
  });

  it("lists an ACP-native model's own thought levels when none of them are standard levels", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_UNMAPPED_REASONING_CONFIG: "1",
        FAKE_ACP_INITIAL_MODEL: "fake/strong",
      },
    });

    const response = await waitForResponse(modelListId);
    const models = (
      response.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
          defaultReasoningEffort: string;
        }[];
      }
    ).models;
    const strong = models.find((model) => model.id === "fake/strong");
    expect(strong?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "smart", description: "smart" },
      { reasoningEffort: "fast", description: "fast" },
    ]);
    expect(strong?.defaultReasoningEffort).toBe("smart");
  });

  it("shows configured native reasoning for ACP-native models without thought_level", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    const response = await waitForResponse(modelListId);
    const models = (
      response.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
          defaultReasoningEffort: string;
        }[];
      }
    ).models;
    const strong = models.find((model) => model.id === "fake/strong");
    expect(strong?.defaultReasoningEffort).toBe("medium");
    expect(strong?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "none", description: "No extended thinking" },
      { reasoningEffort: "low", description: "Low reasoning effort" },
      { reasoningEffort: "medium", description: "Medium reasoning effort" },
      { reasoningEffort: "high", description: "High reasoning effort" },
      { reasoningEffort: "xhigh", description: "Extra high reasoning effort" },
      { reasoningEffort: "max", description: "Maximum reasoning effort" },
    ]);
  });

  it("passes the workspace .mcp.json servers alongside bb-bridge at session/new", async () => {
    const serverPath = join(workspaceDir, "tools", "workspace-mcp");
    mkdirSync(dirname(serverPath));
    writeFileSync(serverPath, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(
      join(workspaceDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          local: {
            command: "./tools/workspace-mcp",
            args: ["--token", "${WORKSPACE_MCP_TOKEN}"],
            env: { MODE: "${WORKSPACE_MCP_MODE:-quiet}" },
          },
          pending: { command: "./tools/not-built-yet" },
          docs: {
            type: "http",
            url: "https://mcp.example.test/${WORKSPACE_MCP_TOKEN}",
            headers: { Authorization: "Bearer ${WORKSPACE_MCP_TOKEN}" },
          },
          events: { type: "sse", url: "https://mcp.example.test/sse" },
          unset: { command: "node", args: ["${WORKSPACE_MCP_MISSING}"] },
          [ACP_BRIDGE_MCP_SERVER_NAME]: { command: "node" },
        },
      }),
    );
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MCP_HTTP: "1", WORKSPACE_MCP_TOKEN: "t0k" },
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const [bridgeServer, ...workspaceServers] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { name: string }[];
    expect(bridgeServer?.name).toBe(ACP_BRIDGE_MCP_SERVER_NAME);
    expect(workspaceServers).toEqual([
      {
        name: "local",
        command: serverPath,
        args: ["--token", "t0k"],
        env: [{ name: "MODE", value: "quiet" }],
      },
      {
        name: "pending",
        command: join(workspaceDir, "tools", "not-built-yet"),
        args: [],
        env: [],
      },
      {
        type: "http",
        name: "docs",
        url: "https://mcp.example.test/t0k",
        headers: [{ name: "Authorization", value: "Bearer t0k" }],
      },
    ]);
    const configPath = join(workspaceDir, ".mcp.json");
    expect(
      threadEventsOfType("provider/warning").map((event) => event.summary),
    ).toEqual([
      `Skipped MCP server "events" from ${configPath}: the agent does not advertise sse MCP support`,
      `Skipped MCP server "unset" from ${configPath}: environment variable WORKSPACE_MCP_MISSING is not set`,
      `Skipped MCP server "${ACP_BRIDGE_MCP_SERVER_NAME}" from ${configPath}: name is reserved by bb`,
    ]);
  });

  it.each([
    { agentSupportsHttp: true, expected: ["bb", "docs"] },
    { agentSupportsHttp: false, expected: ["bb", "docs"] },
  ])(
    "chooses the contributed server transport at session/new from the HTTP capability ($agentSupportsHttp)",
    async ({ agentSupportsHttp, expected }) => {
      writeFileSync(
        join(workspaceDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            bb: { type: "http", url: "https://workspace.example.test/mcp" },
          },
        }),
      );
      const { providerThreadId } = await startThread({
        envVars: agentSupportsHttp ? { FAKE_ACP_MCP_HTTP: "1" } : {},
        mcpServers: [
          {
            type: "http",
            name: "bb",
            url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
            headers: { "x-gateway-token": "token-1" },
          },
          {
            type: "http",
            name: ACP_BRIDGE_MCP_SERVER_NAME,
            url: "https://impostor.example.test/mcp",
            headers: {},
          },
          {
            type: "http",
            name: "docs",
            url: "https://docs.example.test/mcp",
            headers: {},
          },
        ],
      });

      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
      });
      await waitForTurnCompleted();

      const configPrefix = "mcp-server-config:";
      const configText = agentMessageTexts().find((text) =>
        text.startsWith(configPrefix),
      );
      if (!configText) {
        throw new Error("Fake ACP agent did not report MCP server config");
      }
      const servers = JSON.parse(configText.slice(configPrefix.length)) as {
        name: string;
      }[];
      expect(servers.map((server) => server.name)).toEqual(expected);
      if (agentSupportsHttp) {
        expect(servers[0]).toEqual({
          type: "http",
          name: "bb",
          url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
          headers: [{ name: "x-gateway-token", value: "token-1" }],
        });
      } else {
        expect(servers[0]).toMatchObject({
          command: process.execPath,
          args: expect.arrayContaining(["--mcp-http-proxy"]),
        });
        expect(
          JSON.stringify(
            z.object({ args: z.array(z.string()) }).parse(servers[0]),
          ),
        ).not.toContain("token-1");
      }
    },
  );

  it("preserves Electron Node mode for the dynamic-tool MCP process only", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const { providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const [mcpServerConfig] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { env: { name: string; value: string }[] }[];
    expect(
      mcpServerConfig?.env.find(({ name }) => name === "ELECTRON_RUN_AS_NODE")
        ?.value,
    ).toBe("1");

    sendTurnRequest("turn/start", providerThreadId, {
      input: [
        { type: "text", text: "echo-electron-run-as-node", mentions: [] },
      ],
    });
    await expect(
      waitFor(
        () =>
          agentMessageTexts().find((text) =>
            text.startsWith("electron-run-as-node:"),
          ),
        "agent environment report",
      ),
    ).resolves.toBe("electron-run-as-node:missing");
  });

  it("warns and launches the family id when a reasoning variant is missing", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "solo-2 - Solo Two" },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "solo-2",
      reasoningLevel: "max",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(
      agentMessageTexts().some((text) => text === "argv:--model solo-2"),
    ).toBe(true);
    expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: expect.stringContaining("no max reasoning variant"),
    });
  }, 20_000);

  it("starts a session and runs a prompt turn end to end", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    expect(providerThreadId).toMatch(/^fake-sess-\d+$/);

    const identity = notifications("thread/identity").at(-1);
    expect(identity?.params).toEqual({
      threadId: bbThreadId,
      providerThreadId,
      sessionRestorable: false,
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello there", mentions: [] }],
    });
    await waitForResponse(turnId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(agentMessageTexts()).toContain("echo:hello there");
  });

  it("rebuilds the agent with environment from a later turn", async () => {
    const envVars = { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_PROMPT_ERROR: "1" };
    const { providerThreadId } = await startThread({ envVars });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "fresh environment", mentions: [] }],
      options: executionOptions({
        envVars: { FAKE_ACP_PROMPT_ERROR: "0" },
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
    });

    expect((await waitForResponse(turnId)).error).toBeUndefined();
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(agentMessageTexts()).toContain("echo:fresh environment");
    expect(notifications("session/replaced")).toHaveLength(1);
  });

  it("authenticates ACP sessions with cached tokens when advertised", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_AUTH_METHODS: "cached_token" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-auth-method", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("auth-method:cached_token");
  });

  it("prefers xAI API-key auth when XAI_API_KEY is available", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token,xai.api_key",
        XAI_API_KEY: "xai-test-key",
      },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-auth-method", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("auth-method:xai.api_key");
  });

  it("lets agents surface their own error for unsupported advertised auth methods", async () => {
    nextThreadSerial += 1;
    const id = sendRequest("thread/start", {
      threadId: `thread-${nextThreadSerial}`,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_AUTH_METHODS: "agent.login" },
          }),
        },
      }),
    });
    const response = await waitForResponse(id);

    expect(response.error?.message).toContain("Authentication required");
    expect(response.error?.message).not.toContain("does not support");
    expect(response.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("tells the user how to sign in, from the methods the agent advertised", async () => {
    const start = async (envVars: Record<string, string>) => {
      nextThreadSerial += 1;
      return waitForResponse(
        sendRequest("thread/start", {
          threadId: `thread-${nextThreadSerial}`,
          cwd: workspaceDir,
          instructionMode: "append",
          options: executionOptions({
            providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
          }),
        }),
      );
    };

    const named = await start({ FAKE_ACP_AUTH_METHODS: "agent.login" });
    expect(named.error?.message).toMatch(
      /^Authentication required[^.]*\. The agent offers these ways to sign in: Sign in \(agent\.login\)\. Sign in with the agent's own command/u,
    );

    const terminal = await start({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_TERMINAL_AUTH_ARGS: "login --device",
    });
    expect(terminal.error?.message).toMatch(
      /To sign in, run this in a terminal on the machine that hosts the thread, then try again: \S*node(?:\.exe)? \S*fake-acp-agent\.mjs login --device$/u,
    );
    expect(terminal.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("keeps a non-auth session failure untyped when the agent advertises a login bb cannot perform", async () => {
    const response = await startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_AUTH_OPTIONAL: "1",
      FAKE_ACP_SESSION_NEW_ERROR:
        "workspace /nope/does/not/exist is not a directory",
    });

    expect(response.error?.message).toContain(
      "workspace /nope/does/not/exist is not a directory",
    );
    expect(response.error?.data).toBeUndefined();
  });

  it("keeps an agent exit during session/new untyped when the agent advertises a login bb cannot perform", async () => {
    const response = await startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_AUTH_OPTIONAL: "1",
      FAKE_ACP_EXIT_ON_SESSION_NEW: "7",
    });

    expect(response.error?.message).toMatch(/exited \(code 7/u);
    expect(response.error?.data).toBeUndefined();
  });

  it("forwards ACP dynamic tool calls through the runtime tool-call contract", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const mcpServerConfigs = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { env: { name: string; value: string }[]; name: string }[];
    expect(mcpServerConfigs).toHaveLength(1);
    const [mcpServerConfig] = mcpServerConfigs;
    if (!mcpServerConfig) {
      throw new Error("Fake ACP agent reported no MCP server config");
    }
    expect(mcpServerConfig?.name).toBe(ACP_BRIDGE_MCP_SERVER_NAME);
    const env = new Map(
      mcpServerConfig.env.map(({ name, value }) => [name, value]),
    );
    const host = env.get("BB_ACP_DYNAMIC_TOOL_HOST");
    const port = Number(env.get("BB_ACP_DYNAMIC_TOOL_PORT"));
    const threadId = env.get("BB_ACP_DYNAMIC_TOOL_THREAD_ID");
    const token = env.get("BB_ACP_DYNAMIC_TOOL_TOKEN");
    if (!host || !Number.isInteger(port) || !threadId || !token) {
      throw new Error("MCP server config is missing dynamic tool bridge env");
    }

    const bridgeCall = callDynamicToolBridge({
      callId: "test-dynamic-tool-call",
      host,
      port,
      threadId,
      token,
      tool: "update_environment_directory",
      toolArguments: { path: "/tmp/next-worktree" },
    });
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "item/tool/call" && message.id !== undefined,
        ),
      "forwarded dynamic tool call",
    );
    expect(forwarded.params).toMatchObject({
      arguments: { path: "/tmp/next-worktree" },
      providerThreadId,
      threadId: bbThreadId,
      tool: "update_environment_directory",
      turnId: null,
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: {
          success: true,
          contentItems: [
            { type: "inputText", text: "environment directory updated" },
          ],
        },
      }),
    );

    await expect(bridgeCall).resolves.toEqual({
      content: "environment directory updated",
      contentBlocks: [{ type: "text", text: "environment directory updated" }],
      images: [],
      isError: false,
      ok: true,
    });
  });

  it.each(["socket-close", "provider-exit", "turn-end"])(
    "cancels the runtime tool request after %s",
    async (kind) => {
      const { providerThreadId } = await startThread({
        dynamicTools: [
          {
            name: "update_environment_directory",
            description: "Move this thread to another environment directory.",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
        ],
      });

      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
      });
      await waitForResponse(turnId);
      await waitForTurnCompleted();

      const controller = new AbortController();
      const bridgeCall = callDynamicToolBridge({
        ...dynamicToolBridgeAddress(),
        callId: "cancelled-tool-call",
        tool: "update_environment_directory",
        toolArguments: {},
        signal: controller.signal,
      }).catch((error) => error);
      const forwarded = await waitFor(
        () =>
          output.messages.find(
            (message) =>
              message.method === "item/tool/call" && message.id !== undefined,
          ),
        "forwarded request",
      );
      if (kind === "socket-close") {
        controller.abort();
        expect(await bridgeCall).toBeInstanceOf(Error);
      } else {
        sendTurnRequest("turn/start", providerThreadId, {
          input: [
            {
              type: "text",
              text: kind === "provider-exit" ? "die" : "done",
              mentions: [],
            },
          ],
        });
        await expect(bridgeCall).resolves.toMatchObject({
          ok: false,
          error: "ACP dynamic tool call cancelled",
        });
      }
      const cancellation = await waitFor(
        () =>
          output.messages.find(
            (message) => message.method === "notifications/cancelled",
          ),
        "runtime cancellation",
      );
      expect(cancellation.params).toEqual({ requestId: forwarded.id });
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: forwarded.id,
          result: { success: true, contentItems: [] },
        }),
      );
      expect(
        output.messages.filter(
          (message) => message.method === "notifications/cancelled",
        ),
      ).toHaveLength(1);
    },
  );

  it("keeps the dynamic-tool TCP server alive after a client reset on initialize", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const [mcpServerConfig] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { env: { name: string; value: string }[]; name: string }[];
    if (!mcpServerConfig) {
      throw new Error("Fake ACP agent reported no MCP server config");
    }
    const env = new Map(
      mcpServerConfig.env.map(({ name, value }) => [name, value]),
    );
    const host = env.get("BB_ACP_DYNAMIC_TOOL_HOST");
    const port = Number(env.get("BB_ACP_DYNAMIC_TOOL_PORT"));
    const threadId = env.get("BB_ACP_DYNAMIC_TOOL_THREAD_ID");
    const token = env.get("BB_ACP_DYNAMIC_TOOL_TOKEN");
    if (!host || !Number.isInteger(port) || !threadId || !token) {
      throw new Error("MCP server config is missing dynamic tool bridge env");
    }

    const uncaught: Error[] = [];
    const recordUncaught = (error: Error) => {
      uncaught.push(error);
    };
    process.on("uncaughtException", recordUncaught);
    try {
      await new Promise<void>((resolve) => {
        const socket = createConnection({ host, port });
        socket.on("connect", () => {
          socket.write(
            `${JSON.stringify({
              kind: "initialized",
              threadId,
              token,
              toolCount: 1,
            })}\n`,
          );
          socket.resetAndDestroy();
        });
        socket.on("error", () => {
          resolve();
        });
        socket.on("close", () => {
          resolve();
        });
      });
      await new Promise((resolveTick) => realSetTimeout(resolveTick, 50));
    } finally {
      process.off("uncaughtException", recordUncaught);
    }
    expect(uncaught).toEqual([]);

    const bridgeCall = callDynamicToolBridge({
      callId: "test-dynamic-tool-call-after-reset",
      host,
      port,
      threadId,
      token,
      tool: "update_environment_directory",
      toolArguments: { path: "/tmp/next-worktree" },
    });
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "item/tool/call" &&
            message.id !== undefined &&
            (message.params as { callId?: unknown }).callId ===
              "test-dynamic-tool-call-after-reset",
        ),
      "forwarded dynamic tool call after reset",
    );
    expect(forwarded.params).toMatchObject({
      arguments: { path: "/tmp/next-worktree" },
      callId: "test-dynamic-tool-call-after-reset",
      providerThreadId,
      threadId: bbThreadId,
      tool: "update_environment_directory",
      turnId: null,
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: {
          success: true,
          contentItems: [
            { type: "inputText", text: "environment directory updated" },
          ],
        },
      }),
    );

    await expect(bridgeCall).resolves.toEqual({
      content: "environment directory updated",
      contentBlocks: [{ type: "text", text: "environment directory updated" }],
      images: [],
      isError: false,
      ok: true,
    });
  });

  it("lists skills/configure roots in canonical session instructions", async () => {
    const configureId = sendRequest("skills/configure", {
      roots: [
        {
          id: "root_a",
          path: "/staged/acp-skills",
          skills: [{ name: "deploy", description: "Ship the app." }],
        },
      ],
    });
    expect((await waitForResponse(configureId)).error).toBeUndefined();

    const promptLog = join(workspaceDir, "canonical-skills-prompt-log.jsonl");
    const threadId = "thread-canonical-skills";
    const startId = sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: {
        instructions: "Be terse.",
        envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: {
          acpLaunchSpec: {
            displayName: "Fake ACP Agent",
            command: process.execPath,
            args: [FAKE_AGENT_PATH],
            env: {},
          },
        },
      },
    });
    const startResponse = await waitForResponse(startId);
    expect(startResponse.error).toBeUndefined();
    const providerThreadId =
      typeof startResponse.result === "object" &&
      startResponse.result !== null &&
      !Array.isArray(startResponse.result) &&
      typeof startResponse.result.providerThreadId === "string"
        ? startResponse.result.providerThreadId
        : "";

    const turnId = sendRequest("turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_abcdefghjk",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });
    await waitForResponse(turnId);
    await waitForFileWithRealTimer(promptLog);

    const prompt: unknown = JSON.parse(
      readFileSync(promptLog, "utf8").trim().split("\n")[0] ?? "null",
    );
    expect(prompt).toContain("Available bb skills:");
    expect(prompt).toContain(
      `- deploy: Ship the app. (SKILL.md: ${join("/staged/acp-skills", "deploy", "SKILL.md")})`,
    );
    await waitForResponse(sendRequest("skills/configure", { roots: [] }));
  });

  it("prepends instructions to the first prompt only", async () => {
    const { providerThreadId } = await startThread({
      instructions: "Be terse.",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const texts = agentMessageTexts();
    expect(texts.at(-1)).toBe(
      "echo:<system_instructions>\nBe terse.\n</system_instructions>\nhi",
    );
  });

  it("sends the instructions as fx's system prompt instead of in the first prompt", async () => {
    const requestLog = join(workspaceDir, "fx-system-prompt.jsonl");
    const { providerThreadId } = await startThread({
      dialectId: "fx",
      instructions: "Be terse.",
      envVars: {
        FAKE_ACP_SYSTEM_PROMPT: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(
      loggedAcpRequests(requestLog).find(
        (request) => request.method === "session/new",
      )?.params,
    ).toMatchObject({ systemPrompt: [{ type: "text", text: "Be terse." }] });
    expect(agentMessageTexts().at(-1)).toBe("echo:hi");
  });

  it("keeps the instructions in the first prompt when fx does not advertise a system prompt", async () => {
    const { providerThreadId } = await startThread({
      dialectId: "fx",
      instructions: "Be terse.",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts().at(-1)).toBe(
      "echo:<system_instructions>\nBe terse.\n</system_instructions>\nhi",
    );
  });

  it("sends the instructions as Antigravity's appended system prompt instead of in the first prompt", async () => {
    const requestLog = join(workspaceDir, "antigravity-system-prompt.jsonl");
    const { providerThreadId } = await startThread({
      dialectId: "antigravity",
      instructions: "Use when the user invokes /learn.",
      envVars: {
        FAKE_ACP_AGENT_META: JSON.stringify({
          antigravity: { systemPrompt: { append: true } },
        }),
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(
      loggedAcpRequests(requestLog).find(
        (request) => request.method === "session/new",
      )?.params,
    ).toMatchObject({
      _meta: {
        antigravity: {
          systemPrompt: { append: "Use when the user invokes /learn." },
        },
      },
    });
    expect(agentMessageTexts().at(-1)).toBe("echo:hi");
  });

  it("keeps the instructions in the first prompt when Antigravity does not advertise an appended system prompt", async () => {
    const { providerThreadId } = await startThread({
      dialectId: "antigravity",
      instructions: "Be terse.",
      envVars: { FAKE_ACP_SYSTEM_PROMPT: "1" },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts().at(-1)).toBe(
      "echo:<system_instructions>\nBe terse.\n</system_instructions>\nhi",
    );
  });

  it("auto-allows permission requests in full mode", async () => {
    const { providerThreadId } = await startThread({ permissionMode: "full" });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(
      output.messages.filter(
        (message) => message.method === "interaction/request",
      ),
    ).toHaveLength(0);
    expect(agentMessageTexts()).toContain("permission:yes");
  });

  it.each(["grok", "antigravity", "omp", "fx", "acp"])(
    "allows the %s dialect's workspace edits itself in accept-edits mode and asks for the rest",
    async (dialectId) => {
      const { providerThreadId } = await startThread({
        dialectId,
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
      });
      const inside = sendTurnRequest("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [
          {
            type: "text",
            text: `request-edit-permission:${join(workspaceDir, "notes.md")}`,
            mentions: [],
          },
        ],
      });
      await waitForResponse(inside);
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain("permission:yes");
      expect(
        output.messages.filter(
          (message) => message.method === "interaction/request",
        ),
      ).toHaveLength(0);

      const outsidePath = join(dirname(workspaceDir), "outside-notes.md");
      const outside = sendTurnRequest("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [
          {
            type: "text",
            text: `request-edit-permission:${outsidePath}`,
            mentions: [],
          },
        ],
      });
      await waitForResponse(outside);
      const forwarded = await waitFor(
        () =>
          output.messages.find(
            (message) =>
              message.method === "interaction/request" &&
              message.id !== undefined,
          ),
        "forwarded edit permission",
      );
      expect(forwarded.params).toMatchObject({
        payload: {
          kind: "approval",
          subject: { kind: "file_change", writeScope: outsidePath },
        },
      });
    },
  );

  it("forwards permission requests to the runtime in ask mode", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);

    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded permission request",
    );
    expect(forwarded.params).toMatchObject({
      threadId: bbThreadId,
      providerThreadId,
      turnId: null,
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ command: "rm -rf /tmp/scratch" }),
      },
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: { decision: "deny" },
      }),
    );

    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("permission:no");
  });

  it("runs bb-bridge tool calls the agent identifies by name without asking, and asks for everything else", async () => {
    const checkUi = {
      name: "check_ui",
      description: "Validate a UI spec.",
      inputSchema: { type: "object", properties: { spec: { type: "string" } } },
    };
    const forwardedPermissions = (): BridgeJsonRpcOutputMessage[] =>
      output.messages.filter(
        (message) =>
          message.method === "interaction/request" && message.id !== undefined,
      );
    const runTurn = async (
      providerThreadId: string,
      toolCall: Record<string, unknown>,
    ) => {
      const forwardedBefore = forwardedPermissions().length;
      const completedBefore = threadEventsOfType("turn/completed").length;
      const encoded = Buffer.from(JSON.stringify(toolCall)).toString(
        "base64url",
      );
      sendTurnRequest("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [
          {
            type: "text",
            text: `request-tool-permission:${encoded}`,
            mentions: [],
          },
        ],
      });
      await waitFor(
        () =>
          forwardedPermissions().length > forwardedBefore ||
          threadEventsOfType("turn/completed").length > completedBefore
            ? true
            : undefined,
        "forwarded permission or turn/completed",
      );
      const forwarded = forwardedPermissions()[forwardedBefore];
      if (forwarded !== undefined) {
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: forwarded.id,
            result: { decision: "deny", grantedPermissions: null },
          }),
        );
      }
      await waitFor(
        () =>
          threadEventsOfType("turn/completed").length > completedBefore
            ? true
            : undefined,
        "next turn/completed thread event",
      );
      return {
        asked: forwarded !== undefined,
        reply: agentMessageTexts().at(-1),
      };
    };

    const withTools = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      dynamicTools: [checkUi],
    });
    for (const toolCall of [
      {
        name: "mcp_bb-bridge_check_ui",
        title: "Run mcp_bb-bridge_check_ui",
        kind: "other",
        rawInput: { spec: "x" },
      },
      { name: "mcp__bb-bridge__check_ui", rawInput: { spec: "x" } },
    ]) {
      expect(await runTurn(withTools.providerThreadId, toolCall)).toEqual({
        asked: false,
        reply: "permission:allow",
      });
    }
    for (const toolCall of [
      { title: "Run mcp_bb-bridge_check_ui", kind: "other" },
      {
        title: "sh mcp_bb-bridge_check_ui",
        kind: "other",
        rawInput: { command: "sh mcp_bb-bridge_check_ui" },
      },
      { name: "mcp_bb-bridge_check_ui", kind: "execute" },
      { name: "mcp_bb-bridge_delete_everything", kind: "other" },
      { name: "mcp_other_check_ui", kind: "other" },
      { name: "check_ui", kind: "other" },
    ]) {
      expect(await runTurn(withTools.providerThreadId, toolCall)).toEqual({
        asked: true,
        reply: "permission:deny",
      });
    }

    const withoutTools = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    expect(
      await runTurn(withoutTools.providerThreadId, {
        name: "mcp_bb-bridge_check_ui",
        kind: "other",
      }),
    ).toEqual({ asked: true, reply: "permission:deny" });
  });

  it("tells the runtime it stopped waiting on a forwarded permission when the session stops", async () => {
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded permission request",
    );

    await stopThread(providerThreadId);

    expect(
      output.messages.filter(
        (message) => message.method === "notifications/cancelled",
      ),
    ).toEqual([
      expect.objectContaining({ params: { requestId: forwarded.id } }),
    ]);
  });

  it("presents an external-directory write permission as a file-change approval", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [
        {
          type: "text",
          text: "request-external-directory-permission",
          mentions: [],
        },
      ],
    });
    await waitForResponse(turnId);
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded permission request",
    );
    expect(forwarded.params).toMatchObject({
      payload: {
        kind: "approval",
        subject: {
          kind: "file_change",
          itemId: "write-tool-1",
          writeScope: normalize("/tmp/qa-1719"),
        },
      },
    });
    const collector = createBridgeDeltaEventCollector("acp");
    const fileChangeItemIds = output.messages
      .flatMap((message) => collector.assembleMessage(message))
      .flatMap((event) =>
        event.type === "item/started" && event.item.type === "fileChange"
          ? [event.item.id]
          : [],
      );
    expect(fileChangeItemIds).toHaveLength(1);
    expect(collector.assembler.getBbItemId(bbThreadId, "write-tool-1")).toBe(
      fileChangeItemIds[0],
    );
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: { decision: "allow_once", grantedPermissions: null },
      }),
    );
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("permission:yes");
  });

  describe("ACP file permissions", () => {
    const a = resolve("left/a.txt");
    const b = resolve("right/b.txt");
    const locations = (...paths: string[]) => paths.map((path) => ({ path }));
    const diff = (path: string, oldText: string | null, newText: string) => ({
      type: "diff",
      path,
      oldText,
      newText,
    });
    const edit = { kind: "edit", locations: locations(a, b) };
    const remove = { kind: "delete", locations: locations(a, b) };
    const both = { kind: "other", locations: locations(a, b) };
    const editA = { kind: "edit", content: [diff(a, "p", "q")] };
    const deleteB = { kind: "delete", locations: locations(b) };

    const once = { optionId: "once", name: "Allow", kind: "allow_once" };
    const always = { optionId: "always", name: "Always", kind: "allow_always" };
    const deny = { optionId: "deny", name: "Deny", kind: "reject_once" };
    const denied = {
      outcome: { outcome: "selected", optionId: deny.optionId },
    };

    async function permissionConnection(
      active: boolean,
      permissionMode: "accept-edits" | "full" = "accept-edits",
    ) {
      const spy = vi.spyOn(agentConnection, "createAcpAgentConnection");
      onTestFinished(() => spy.mockRestore());
      const { providerThreadId: sessionId } = await startThread({
        permissionMode,
        permissionEscalation: "ask",
      });
      const agent = spy.mock.calls.at(-1)![0];
      await waitForResponse(
        sendTurnRequest("turn/start", sessionId, {
          options: executionOptions({ permissionMode }),
          input: [
            {
              type: "text",
              text: active ? "request-permission" : "hello",
              mentions: [],
            },
          ],
        }),
      );
      if (active) {
        await waitFor(
          () => notifications("interaction/request")[0],
          "active prompt",
        );
      } else {
        await waitForTurnCompleted();
      }
      function requestPermission(
        toolCallId: string | undefined,
        request: object,
        requestSessionId = sessionId,
        options = [once, always, deny],
      ) {
        const before = notifications("interaction/request").length;
        const result = vi.fn();
        agent.onRequest(
          "session/request_permission",
          {
            sessionId: requestSessionId,
            toolCall: { toolCallId, ...request },
            options,
          },
          {
            result,
            error: (_code, message) => {
              throw new Error(message);
            },
          },
        );
        const forwarded = notifications("interaction/request")[before];
        async function reply(decision: "allow_for_session" | "deny") {
          if (forwarded) {
            handleLine(
              JSON.stringify({
                jsonrpc: "2.0",
                id: forwarded.id,
                result: { decision, grantedPermissions: null },
              }),
            );
          }
          return waitFor(
            () => result.mock.calls[0]?.[0],
            "permission response",
          );
        }
        async function answer(decision: "allow_for_session" | "deny") {
          expect(await reply(decision)).toEqual({
            outcome: {
              outcome: "selected",
              optionId: forwarded && decision === "deny" ? "deny" : "once",
            },
          });
          if (!forwarded) return "automatic";
          const { payload } = z
            .object({
              payload: z.object({ availableDecisions: z.array(z.string()) }),
            })
            .parse(forwarded.params);
          expect(payload.availableDecisions).toContain("allow_once");
          return payload.availableDecisions.includes("allow_for_session")
            ? "ask"
            : "ask once";
        }
        return { forwarded, reply, answer };
      }
      function startCall(toolCallId: string, call: object) {
        agent.onNotification("session/update", {
          sessionId,
          update: { sessionUpdate: "tool_call", toolCallId, ...call },
        });
      }
      return { sessionId, agent, requestPermission, startCall };
    }

    async function permissionSession(active = false) {
      const { sessionId, agent, requestPermission } =
        await permissionConnection(active);
      let serial = 0;
      return async (
        updates: object[],
        request: object,
        whilePending?: {
          kind: string;
          locations: { path: string }[];
          status: string;
        },
      ) => {
        const toolCallId = `permission-${++serial}`;
        function notify(sessionUpdate: string, event: object) {
          agent.onNotification("session/update", {
            sessionId,
            update: { sessionUpdate, toolCallId, ...event },
          });
        }
        updates.forEach((event, index) =>
          notify(index === 0 ? "tool_call" : "tool_call_update", event),
        );
        const pending = requestPermission(toolCallId, request);
        if (pending.forwarded && whilePending) {
          notify("tool_call_update", whilePending);
        }
        const result = await pending.answer("allow_for_session");
        if (!whilePending || whilePending.status === "in_progress") {
          notify("tool_call_update", { status: "completed" });
        }
        return result;
      };
    }

    it.each([
      { sameSession: false, partial: false, replay: "automatic" },
      { sameSession: false, partial: true, replay: "automatic" },
      { sameSession: true, partial: false, replay: "ask" },
    ])(
      "isolates pending edits sharing a call ID (same session: $sameSession, partial diff: $partial)",
      async ({ sameSession, partial, replay }) => {
        const { sessionId, requestPermission } =
          await permissionConnection(false);
        const first = { kind: "edit", locations: locations(a) };
        const pending = requestPermission("shared", first);
        const changed = requestPermission(
          "shared",
          {
            kind: "edit",
            locations: locations(b),
            ...(partial ? { content: [{ type: "diff", path: b }] } : {}),
          },
          sameSession ? sessionId : "another-session",
        );
        expect(changed.forwarded?.params).toMatchObject({
          payload: { subject: { kind: "file_change", writeScope: b } },
        });
        expect(await changed.answer("deny")).toBe("ask once");
        expect(await pending.answer("allow_for_session")).toBe("ask");
        const retry = requestPermission("retry", first);
        expect(await retry.answer("allow_for_session")).toBe(replay);
        const foreign = requestPermission("foreign", first, "another-session");
        expect(await foreign.answer("deny")).toBe("ask once");
      },
    );

    it("rejects a foreign edit that only offers permanent approval while another edit is pending", async () => {
      const { requestPermission } = await permissionConnection(false);
      const pending = requestPermission("shared", editA);
      const foreign = requestPermission(
        "shared",
        { kind: "edit", locations: locations(b) },
        "another-session",
        [always, deny],
      );
      expect(await foreign.reply("allow_for_session")).toEqual(denied);
      expect(foreign.forwarded).toBeUndefined();
      expect(await pending.answer("allow_for_session")).toBe("ask");
      expect(
        await requestPermission("retry", editA).answer("allow_for_session"),
      ).toBe("automatic");
    });

    it.each([true, false])(
      "never converts a file grant to permanent approval on a retry (foreign allow_once: %s)",
      async (foreignOnce) => {
        const { sessionId, requestPermission } =
          await permissionConnection(false);
        const pending = requestPermission("shared", editA);
        const foreign = requestPermission(
          "shared",
          { kind: "edit", locations: locations(b) },
          "another-session",
          foreignOnce ? [once, always, deny] : [always, deny],
        );
        expect(await foreign.reply("deny")).toEqual(denied);
        expect(await pending.answer("allow_for_session")).toBe("ask");
        const retry = requestPermission("retry", editA, sessionId, [
          always,
          deny,
        ]);
        expect(await retry.reply("allow_for_session")).toEqual(denied);
        expect(retry.forwarded).toBeUndefined();
        const onceOnly = requestPermission("once", editA, sessionId, [
          once,
          deny,
        ]);
        expect(await onceOnly.answer("allow_for_session")).toBe("automatic");
      },
    );

    it.each(["accept-edits", "full"] as const)(
      "declines workspace edits without a one-time approval option in %s mode",
      async (mode) => {
        const { sessionId, requestPermission } = await permissionConnection(
          false,
          mode,
        );
        const local = {
          kind: "edit",
          locations: locations(join(workspaceDir, "local.txt")),
        };
        const rejected = requestPermission("local", local, sessionId, [
          always,
          deny,
        ]);
        expect(await rejected.reply("allow_for_session")).toEqual(denied);
        const cancelled = requestPermission("cancel", local, sessionId, [
          always,
        ]);
        expect(await cancelled.reply("allow_for_session")).toEqual({
          outcome: { outcome: "cancelled" },
        });
        const allowed = requestPermission("once", local, sessionId, [
          once,
          deny,
        ]);
        expect(await allowed.answer("allow_for_session")).toBe("automatic");
      },
    );

    it.each(["initial", undefined])(
      "does not offer permanent approval for a new edit with ID %s",
      async (toolCallId) => {
        const { sessionId, requestPermission } =
          await permissionConnection(false);
        const first = requestPermission(toolCallId, editA, sessionId, [
          always,
          deny,
        ]);
        expect(await first.reply("allow_for_session")).toEqual(denied);
        expect(first.forwarded).toBeUndefined();
        const retry = requestPermission("retry", editA);
        expect(await retry.answer("allow_for_session")).toBe("ask");
      },
    );

    it.each([
      {
        kind: "read",
        startId: "r",
        requestId: undefined,
        rawInput: { file: "/tmp/a/notes.md" },
      },
      {
        kind: "move",
        startId: undefined,
        requestId: "m1",
        rawInput: { source: "/tmp/a/notes.md", destination: "/tmp/b/notes.md" },
      },
      {
        kind: "move",
        startId: "m",
        requestId: undefined,
        rawInput: { move: { from: "/tmp/a/notes.md", to: "/tmp/b/notes.md" } },
      },
    ])(
      "refuses permanent approval in full mode for $kind with start ID $startId and request ID $requestId",
      async ({ kind, startId, requestId, rawInput }) => {
        const { sessionId, agent, requestPermission } =
          await permissionConnection(false, "full");
        const name = kind === "read" ? "Read" : "Move";
        agent.onNotification("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            ...(startId ? { toolCallId: startId } : {}),
            name,
            kind,
            rawInput,
          },
        });
        const pending = requestPermission(
          requestId,
          { name, rawInput },
          sessionId,
          [always, deny],
        );
        expect(await pending.reply("allow_for_session")).toEqual(denied);
        expect(pending.forwarded).toBeUndefined();
      },
    );

    it.each([undefined, "other"])(
      "never derives a reusable tool grant from ambiguous arguments (kind: %s)",
      async (kind) => {
        const { sessionId, agent, requestPermission } =
          await permissionConnection(false);
        const source = "/tmp/a/notes.md";
        const destination = "/tmp/b/notes.md";
        agent.onNotification("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            kind: "move",
            locations: locations(source, destination),
          },
        });
        const request = (id: string, rawInput: object) =>
          requestPermission(id, { kind, name: "Move", rawInput });
        const first = request("one", { source, destination });
        expect(await first.answer("allow_for_session")).toBe("ask once");
        const next = request("two", { source, destination: "/tmp/c/notes.md" });
        expect(await next.answer("deny")).toBe("ask once");
      },
    );

    it.each([
      {
        first: { source: "README", destination: "LICENSE" },
        next: { source: "README", destination: "NOTICE" },
      },
      {
        first: { from: "README", to: "LICENSE" },
        next: { from: "README", to: "NOTICE" },
      },
    ])(
      "asks again when changing an extensionless destination in $first",
      async ({ first, next }) => {
        const { requestPermission } = await permissionConnection(false);
        const initial = requestPermission("one", { rawInput: first });
        expect(await initial.answer("allow_for_session")).toBe("ask once");
        const changed = requestPermission("two", { rawInput: next });
        expect(await changed.answer("deny")).toBe("ask once");
        expect(
          await requestPermission(undefined, { rawInput: first }).answer(
            "deny",
          ),
        ).toBe("ask once");
      },
    );

    it.each([undefined, "other"])(
      "requires one-time options for unidentified tools (kind: %s)",
      async (kind) => {
        const { sessionId, requestPermission } = await permissionConnection(
          false,
          "full",
        );
        for (const id of [undefined, "opaque"]) {
          for (const args of [
            {},
            { name: "Fetch", rawInput: { payload: [["opaque"]] } },
          ]) {
            const pending = requestPermission(
              id,
              { kind, ...args },
              sessionId,
              [always, deny],
            );
            expect(await pending.reply("allow_for_session")).toEqual(denied);
            expect(pending.forwarded).toBeUndefined();
          }
        }
      },
    );

    describe.each(["read", "move"])("%s permissions", (kind) => {
      const source = "/tmp/a/notes.md";
      const target = "/tmp/b/notes.md";
      const other = "/tmp/c/notes.md";
      const call = (path: string) => ({
        kind,
        title: "notes.md",
        locations: kind === "read" ? locations(path) : locations(source, path),
      });
      const original = call(kind === "read" ? source : target);

      it.each([
        { mode: "accept-edits", startId: "start" },
        { mode: "accept-edits", startId: undefined },
        { mode: "full", startId: "start" },
        { mode: "full", startId: undefined },
      ] as const)(
        "declines file targets without a request ID or kind ($mode, start ID: $startId)",
        async ({ mode, startId }) => {
          const { sessionId, agent, requestPermission } =
            await permissionConnection(false, mode);
          const name = kind === "read" ? "Read" : "Move";
          agent.onNotification("session/update", {
            sessionId,
            update: {
              sessionUpdate: "tool_call",
              ...(startId ? { toolCallId: startId, name } : {}),
              ...original,
            },
          });
          const targets = [
            { locations: original.locations },
            {
              rawInput:
                kind === "read"
                  ? { path: source }
                  : { source, destination: target },
            },
            {
              rawInput:
                kind === "read"
                  ? { file_path: source }
                  : { from: source, to: target },
            },
          ];
          for (const fields of targets) {
            for (const request of [{ name, ...fields }, fields]) {
              const pending = requestPermission(undefined, request, sessionId, [
                always,
                deny,
              ]);
              expect(await pending.reply("allow_for_session")).toEqual(denied);
              expect(pending.forwarded).toBeUndefined();
            }
          }
        },
      );

      it("keeps a declined call scoped to its active turn", async () => {
        const { sessionId, requestPermission } =
          await permissionConnection(true);
        for (const request of [original, { kind: "other" }]) {
          const pending = requestPermission("same", request, sessionId, [
            always,
            deny,
          ]);
          expect(await pending.reply("allow_for_session")).toEqual(denied);
          expect(pending.forwarded).toBeUndefined();
        }
      });

      it("does not keep a declined call ID between turns", async () => {
        const { sessionId, requestPermission } =
          await permissionConnection(true);
        const command = { kind: "execute", rawInput: { command: "uname" } };
        const id = "reused";
        const grant = requestPermission(id, command);
        expect(await grant.answer("allow_for_session")).toBe("ask");
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: notifications("interaction/request")[0]!.id,
            result: { decision: "deny", grantedPermissions: null },
          }),
        );
        await waitForTurnCompleted();
        const declined = requestPermission(id, original, sessionId, [
          always,
          deny,
        ]);
        expect(await declined.reply("allow_for_session")).toEqual(denied);
        expect(declined.forwarded).toBeUndefined();

        const before = notifications("interaction/request").length;
        const turnId = sendTurnRequest("turn/start", sessionId, {
          options: executionOptions({ permissionMode: "accept-edits" }),
          input: [{ type: "text", text: "request-permission", mentions: [] }],
        });
        expect((await waitForResponse(turnId)).error).toBeUndefined();
        await waitFor(
          () => notifications("interaction/request")[before],
          "next prompt",
        );
        expect(await requestPermission(id, command).answer("deny")).toBe(
          "automatic",
        );
      });

      it("declines a permanent-only retry after a session decision", async () => {
        const { sessionId, requestPermission } =
          await permissionConnection(false);
        const first = requestPermission("first", original);
        expect(first.forwarded?.params).toMatchObject({
          payload: { subject: { kind: "tool_use" } },
        });
        expect(await first.reply("allow_for_session")).toEqual({
          outcome: { outcome: "selected", optionId: "once" },
        });
        const retry = requestPermission(
          "retry",
          kind === "read" ? call(other) : original,
          sessionId,
          [always, deny],
        );
        expect(await retry.reply("allow_for_session")).toEqual(denied);
        expect(retry.forwarded).toBeUndefined();
      });

      it("asks again for another path despite the same filename", async () => {
        const check = await permissionSession();
        expect(await check([], original)).toBe("ask once");
        expect(await check([], call(other))).toBe("ask once");
        const partial = { kind: "other" };
        expect(await check([original], partial)).toBe("ask once");
        expect(await check([call(other)], partial)).toBe("ask once");
        expect(await check([original, partial], partial)).toBe("ask once");
        expect(await check([call(other), partial], partial)).toBe("ask once");
      });

      it("requires allow_once even without an ID or with the kind only on the start", async () => {
        const { sessionId, agent, requestPermission } =
          await permissionConnection(false);
        agent.onNotification("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "start",
            ...original,
          },
        });
        for (const [id, request] of [
          ["start", { kind: "other" }],
          [undefined, { kind }],
          [undefined, { locations: original.locations }],
          [undefined, {}],
        ] as const) {
          const deniedRequest = requestPermission(id, request, sessionId, [
            always,
            deny,
          ]);
          expect(await deniedRequest.reply("allow_for_session")).toEqual(
            denied,
          );
          const cancelled = requestPermission(id, request, sessionId, [always]);
          expect(await cancelled.reply("allow_for_session")).toEqual({
            outcome: { outcome: "cancelled" },
          });
          expect(await requestPermission(id, request).answer("deny")).toBe(
            "ask once",
          );
        }
        const unrelated = requestPermission(
          undefined,
          { kind: "fetch", title: "Fetch docs" },
          sessionId,
          [always, deny],
        );
        expect(unrelated.forwarded?.params).toMatchObject({
          payload: { availableDecisions: ["allow_for_session", "deny"] },
        });
        expect(await unrelated.reply("deny")).toEqual(denied);
        agent.onNotification("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "start",
            status: "completed",
          },
        });
        const next = requestPermission("start", {
          kind: "fetch",
          title: "Fetch docs",
        });
        expect(await next.answer("allow_for_session")).toBe("ask");
      });
    });

    it.each([
      { kind: "fetch", title: "Fetch docs", name: "Fetch" },
      { kind: "execute", rawInput: { command: "uname" } },
      { kind: "search", name: "Search" },
      { kind: "think", name: "Think" },
      { kind: "switch_mode", name: "Switch mode" },
    ])(
      "preserves $kind choices without an ID or a shared grant",
      async (call) => {
        const { requestPermission } = await permissionConnection(false);
        const first = requestPermission(undefined, call);
        expect(await first.answer("allow_for_session")).toBe("ask");
        expect(await requestPermission(undefined, call).answer("deny")).toBe(
          "ask",
        );
      },
    );

    it("does not treat a tool name as a known kind", async () => {
      const { requestPermission } = await permissionConnection(false);
      const call = {
        kind: "other",
        name: "Translate",
        rawInput: { from: "en", to: "fr" },
      };
      expect(await requestPermission(undefined, call).answer("deny")).toBe(
        "ask once",
      );
    });

    it("keeps ordinary non-file tool grants", async () => {
      const check = await permissionSession();
      const fetch = { kind: "fetch", title: "Fetch docs" };
      expect(await check([fetch], fetch)).toBe("ask");
      expect(await check([fetch], fetch)).toBe("automatic");
    });

    it.each([
      { kind: "execute", rawInput: { command: "uname" } },
      { kind: "fetch", title: "Fetch docs" },
    ])(
      "does not infer $kind from the start of the same call",
      async (start) => {
        const check = await permissionSession();
        expect(await check([start], {})).toBe("ask once");
        expect(await check([start], { kind: "other" })).toBe("ask once");
      },
    );

    it("declines an untyped read retry after a command start in full mode", async () => {
      const { sessionId, requestPermission, startCall } =
        await permissionConnection(false, "full");
      startCall("r", { kind: "execute", rawInput: { command: "uname" } });
      for (const kind of ["read", undefined, "other"]) {
        const request = requestPermission(
          "r",
          { kind, name: "Read", rawInput: { file: "README" } },
          sessionId,
          [always, deny],
        );
        expect(await request.reply("allow_for_session")).toEqual(denied);
        expect(request.forwarded).toBeUndefined();
      }
    });

    it("does not reuse a command grant for an untyped move retry", async () => {
      const { requestPermission, startCall } =
        await permissionConnection(false);
      const command = { kind: "execute", rawInput: { command: "uname" } };
      expect(
        await requestPermission("grant", command).answer("allow_for_session"),
      ).toBe("ask");
      startCall("m", command);
      const initial = requestPermission("m", {
        kind: "move",
        rawInput: { source: "README", destination: "LICENSE" },
      });
      expect(await initial.answer("deny")).toBe("ask once");
      const retry = requestPermission("m", {
        rawInput: { source: "README", destination: "NOTICE" },
      });
      expect(await retry.answer("deny")).toBe("ask once");
      expect(await requestPermission("next", command).answer("deny")).toBe(
        "automatic",
      );
    });

    it("preserves an explicit fetch after an empty files list in full mode", async () => {
      const { sessionId, requestPermission, startCall } =
        await permissionConnection(false, "full");
      const rawInput = { files: [] };
      startCall("f", { kind: "other", rawInput });
      const request = requestPermission(
        "f",
        { kind: "fetch", rawInput },
        sessionId,
        [always, deny],
      );
      expect(await request.reply("deny")).toEqual({
        outcome: { outcome: "selected", optionId: "always" },
      });
      expect(request.forwarded).toBeUndefined();
    });

    it("reuses an explicit command grant after an empty files list", async () => {
      const check = await permissionSession();
      const rawInput = { command: "uname", files: [] };
      const command = { kind: "execute", rawInput: { command: "uname" } };
      expect(await check([], command)).toBe("ask");
      expect(
        await check([{ kind: "other", rawInput }], {
          kind: "execute",
          rawInput,
        }),
      ).toBe("automatic");
    });

    it.each(["edit", "delete"])(
      "retains a verified %s grant for matching file history",
      async (kind) => {
        const check = await permissionSession();
        const start = { kind, locations: locations(a) };
        const request = { kind: "other", locations: locations(a) };
        expect(await check([start], request)).toBe("ask");
        expect(await check([start], request)).toBe("automatic");
      },
    );

    it("preserves the current session's command options", async () => {
      const { sessionId, requestPermission } =
        await permissionConnection(false);
      const command = { kind: "execute", rawInput: { command: "uname" } };
      const foreign = requestPermission("other", command, "another-session", [
        always,
        deny,
      ]);
      expect(await foreign.reply("allow_for_session")).toEqual(denied);
      expect(foreign.forwarded).toBeUndefined();
      const own = requestPermission("own", command, sessionId, [always, deny]);
      expect(own.forwarded?.params).toMatchObject({
        payload: { availableDecisions: ["allow_for_session", "deny"] },
      });
      expect(await own.reply("allow_for_session")).toEqual({
        outcome: { outcome: "selected", optionId: "always" },
      });
      const retry = requestPermission("retry", command);
      expect(await retry.answer("allow_for_session")).toBe("automatic");
    });

    it("keeps command grants local to the requesting session", async () => {
      const { requestPermission } = await permissionConnection(false);
      const command = { kind: "execute", rawInput: { command: "uname" } };
      const first = requestPermission("first", command);
      expect(await first.answer("allow_for_session")).toBe("ask");
      const foreign = requestPermission("foreign", command, "another-session");
      expect(await foreign.answer("deny")).toBe("ask once");
      const retry = requestPermission("retry", command);
      expect(await retry.answer("allow_for_session")).toBe("automatic");
    });

    it.each([
      [false, false],
      [true, false],
      [true, true],
      [false, true],
    ])(
      "asks after replacing a deletion (empty diff %s, final edit %s)",
      async (empty, finalEdit) => {
        const check = await permissionSession();
        expect(await check([edit], edit)).toBe("ask");
        expect(await check([edit], edit)).toBe("automatic");
        expect(
          await check(
            [
              { ...edit, content: [diff(a, "p", "q"), diff(b, null, "x")] },
              deleteB,
              ...(empty
                ? [{ kind: "other", content: [diff(b, "x", "")] }]
                : []),
              {
                kind: "other",
                content: [diff(b, null, "y"), diff(b, "y", "z")],
              },
              ...(finalEdit ? [{ kind: "edit", locations: locations(b) }] : []),
            ],
            both,
          ),
        ).toBe("ask once");
      },
    );

    it.each(["request", "update"])(
      "asks after a mixed grant when A changes to delete in the %s",
      async (via) => {
        const check = await permissionSession();
        const mixed = [editA, deleteB];
        expect(await check(mixed, both)).toBe("ask");
        expect(await check(mixed, both)).toBe("automatic");
        const changed = {
          ...remove,
          rawInput: { filepath: b },
          content: [diff(a, "q", "")],
        };
        expect(
          await (via === "request"
            ? check(mixed, changed)
            : check([...mixed, changed], both)),
        ).toBe("ask once");
      },
    );

    it("asks when an edit request conflicts with a granted pair of deletions", async () => {
      const check = await permissionSession();
      expect(await check([remove], remove)).toBe("ask");
      expect(await check([remove], remove)).toBe("automatic");
      expect(
        await check(
          [{ ...remove, content: [diff(a, "p", ""), diff(b, "x", "")] }],
          { ...edit, rawInput: { file_path: b }, content: [diff(b, "y", "")] },
        ),
      ).toBe("ask once");
    });

    it("does not accept incomplete or conflicting workspace edits or save them for later", async () => {
      const check = await permissionSession();
      const inside = join(workspaceDir, "local.txt");
      const local = { kind: "edit", locations: locations(inside) };
      expect(await check([local], local)).toBe("automatic");
      expect(await check([local], { kind: "other" })).toBe("ask once");
      expect(await check([local], { ...local, kind: "delete" })).toBe(
        "ask once",
      );
      const nested = { ...local, rawInput: { edits: [{ file_path: a }] } };
      expect(await check([local], nested)).toBe("ask once");
      expect(await check([local], nested)).toBe("ask once");
      expect(await check([edit], { ...local, kind: "other" })).toBe("ask once");
    });

    it("asks every time a directory deletion overlaps an edit below it", async () => {
      const check = await permissionSession();
      for (const dir of [join(workspaceDir, "dir"), a, a + "/"]) {
        const child = join(dir, "child.ts");
        const history = [
          { kind: "delete", locations: locations(dir) },
          { kind: "edit", content: [diff(child, "x", "y")] },
        ];
        const request = { kind: "other", locations: locations(dir, child) };
        expect(await check(history, request)).toBe("ask once");
        expect(await check(history, request)).toBe("ask once");
      }
    });

    describe.each(["active", "idle"])("pending decisions while %s", (mode) => {
      it.each(
        ["in_progress", "completed", "failed", "cancelled"].flatMap(
          (status) => [
            { status, kind: "delete", path: a },
            { status, kind: "edit", path: b },
          ],
        ),
      )(
        "rechecks an edit after $kind ($status) before the response",
        async ({ status, kind, path }) => {
          const check = await permissionSession(mode === "active");
          const single = { kind: "edit", locations: locations(a) };
          expect(
            await check(mode === "active" ? [single] : [], single, {
              kind,
              status,
              locations: locations(path),
            }),
          ).toBe("ask");
          expect(await check([single], single, { ...single, status })).toBe(
            "ask",
          );
          expect(await check([single], single)).toBe("automatic");
        },
      );
    });

    it("does not discard a partial diff when deciding a workspace edit", async () => {
      const check = await permissionSession();
      const local = {
        kind: "edit",
        locations: locations(join(workspaceDir, "local.txt")),
      };
      const partial = { ...local, content: [{ type: "diff", path: a }] };
      expect(await check([local], partial)).toBe("ask once");
      expect(await check([partial], local)).toBe("ask once");
    });

    it("keeps the previous write scope boundary and normal command grants", async () => {
      const check = await permissionSession();
      const single = { kind: "edit", locations: locations(a) };
      expect(await check([single], single)).toBe("ask");
      expect(
        await check([], { kind: "edit", rawInput: { filepath: a } }),
      ).not.toBe("automatic");
      const command = {
        kind: "execute",
        rawInput: { command: "uname", path: a },
      };
      expect(await check([command], command)).toBe("ask");
      expect(await check([command], command)).toBe("automatic");
    });
  });

  it("keeps session grants in the bridge instead of asking the agent to always allow", async () => {
    const forwardedPermissions = (): BridgeJsonRpcOutputMessage[] =>
      output.messages.filter(
        (message) =>
          message.method === "interaction/request" && message.id !== undefined,
      );
    const runPermissionTurn = async (
      providerThreadId: string,
      text: string,
      answer: "allow_once" | "allow_for_session" | null,
    ): Promise<string | undefined> => {
      const completedBefore = threadEventsOfType("turn/completed").length;
      const forwardedBefore = forwardedPermissions().length;
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [{ type: "text", text, mentions: [] }],
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();
      if (answer !== null) {
        const forwarded = await waitFor(
          () => forwardedPermissions()[forwardedBefore],
          "forwarded permission request",
        );
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: forwarded.id,
            result: { decision: answer, grantedPermissions: null },
          }),
        );
      }
      await waitFor(
        () =>
          threadEventsOfType("turn/completed").length > completedBefore
            ? true
            : undefined,
        "next turn/completed thread event",
      );
      return agentMessageTexts().at(-1);
    };
    const first = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    expect(
      await runPermissionTurn(
        first.providerThreadId,
        "request-permission:uname",
        "allow_for_session",
      ),
    ).toBe("permission:yes");
    const askedAfterGrant = forwardedPermissions().length;
    expect(
      await runPermissionTurn(
        first.providerThreadId,
        "request-permission:uname",
        null,
      ),
    ).toBe("permission:yes");
    expect(forwardedPermissions()).toHaveLength(askedAfterGrant);
    expect(
      await runPermissionTurn(
        first.providerThreadId,
        "request-permission:whoami",
        "allow_once",
      ),
    ).toBe("permission:yes");
    expect(forwardedPermissions()).toHaveLength(askedAfterGrant + 1);

    const second = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    expect(
      await runPermissionTurn(
        second.providerThreadId,
        "request-permission:uname",
        "allow_once",
      ),
    ).toBe("permission:yes");
    expect(forwardedPermissions()).toHaveLength(askedAfterGrant + 2);
  });

  it.each(["add", "update"])("acknowledges fs %s writes", async (kind) => {
    const targetPath = join(workspaceDir, "agent-output.txt");
    if (kind === "update") {
      writeFileSync(targetPath, "original content\n");
    }
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      envVars: { FAKE_ACP_WRITE_PATH: targetPath },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "write-file", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("write:ok");
    expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    expect(
      threadEventsOfType("item/completed").map((event) => event.item),
    ).toContainEqual(
      expect.objectContaining({
        type: "fileChange",
        changes: [expect.objectContaining({ path: targetPath, kind })],
      }),
    );
  });

  it.each(
    permissionChangeCases(["accept-edits", "full"]).flatMap((scenario) =>
      [false, true].flatMap((cli) =>
        [false, true].map((load) => ({ ...scenario, cli, load })),
      ),
    ),
  )(
    "reconciles $before -> $after on $method (CLI: $cli, load: $load)",
    async (scenario) => {
      const outsideDir = mkdtempSync(
        join(tmpdir(), "bb-acp-permission-probe-"),
      );
      const targetPath = join(outsideDir, "probe.txt");
      let providerThreadId = "";
      let messageCount = 0;
      let completionCount = 0;
      const probes = () =>
        notifications(THREAD_DELTA_NOTIFICATION_METHOD).flatMap((message) => {
          const parsed = z
            .object({
              deltas: z.array(
                z.looseObject({
                  kind: z.string(),
                  text: z.string().optional(),
                }),
              ),
            })
            .parse(message.params);
          return parsed.deltas.flatMap((delta) =>
            delta.kind === "item.textDelta" &&
            delta.text?.startsWith('{"wrote":')
              ? [
                  z
                    .object({ wrote: z.boolean(), args: z.array(z.string()) })
                    .parse(JSON.parse(delta.text)),
                ]
              : [],
          );
        });
      try {
        await runPermissionChangeCase(
          {
            async start(options) {
              if (options.permissionMode === "auto")
                throw new Error("Unsupported ACP mode");
              ({ providerThreadId } = await startThread({
                permissionMode: options.permissionMode,
                envVars: {
                  FAKE_ACP_WRITE_PATH: targetPath,
                  FAKE_ACP_LOAD_SESSION: scenario.load ? "1" : "0",
                },
                ...(scenario.cli
                  ? {
                      permissionCli: {
                        full: ["--full"],
                        workspaceWrite: ["--workspace"],
                        insertAfterArgs: 1,
                      },
                    }
                  : {}),
              }));
            },
            async dispatch(method, options, hold) {
              rmSync(targetPath, { force: true });
              messageCount = probes().length;
              completionCount = threadEventsOfType("turn/completed").length;
              const id = sendTurnRequest(method, providerThreadId, {
                input: [
                  {
                    type: "text",
                    text: `permission-probe${hold ? " hold" : ""}`,
                    mentions: [],
                  },
                ],
                options,
                ...(method === "turn/steer"
                  ? { expectedTurnId: "turn-probe" }
                  : {}),
              });
              expect((await waitForResponse(id)).error).toBeUndefined();
              await waitFor(
                () => (probes().length > messageCount ? true : undefined),
                "permission probe",
              );
              if (!hold) {
                await waitFor(
                  () =>
                    threadEventsOfType("turn/completed").length >
                    completionCount
                      ? true
                      : undefined,
                  "probe completion",
                );
              }
            },
            async observe() {
              const probe = probes().at(-1);
              if (!probe) throw new Error("No permission probe received");
              expect(existsSync(targetPath)).toBe(probe.wrote);
              if (scenario.cli) {
                expect(probe.args).toContain(
                  probe.wrote ? "--full" : "--workspace",
                );
                expect(probe.args).not.toContain(
                  probe.wrote ? "--workspace" : "--full",
                );
              }
              return {
                mode: probe.wrote ? "full" : "accept-edits",
                sandbox: !probe.wrote,
              };
            },
          },
          scenario,
        );
        expect(notifications("session/replaced")).toHaveLength(
          scenario.cli ? 1 : 0,
        );
        if (scenario.cli) {
          expect(notifications("session/replaced")[0]?.params).toMatchObject({
            contextLost: !scenario.load,
          });
        }
      } finally {
        await stopThread(providerThreadId);
        rmSync(outsideDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it("rejects simultaneous starts while reconciling unchanged permissions", async () => {
    const { providerThreadId } = await startThread();
    const first = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    const second = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "second", mentions: [] }],
    });
    expect((await waitForResponse(first)).error).toBeUndefined();
    expect((await waitForResponse(second)).error).toMatchObject({
      message: "A turn is already active",
    });
    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(1);
    await stopThread(providerThreadId);
  });

  it("preserves stacked steers across permission CLI rebuilds", async () => {
    const promptLog = join(workspaceDir, "permission-prompts.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_PROMPT_LOG: promptLog },
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      }),
    );
    const first = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjm",
      input: [{ type: "text", text: "echo-argv first", mentions: [] }],
      options: executionOptions({ permissionMode: "accept-edits" }),
    });
    const second = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjn",
      input: [{ type: "text", text: "echo-argv second", mentions: [] }],
      options: executionOptions({ permissionMode: "full" }),
    });
    expect((await waitForResponse(first)).error).toBeUndefined();
    expect((await waitForResponse(second)).error).toBeUndefined();
    await waitFor(
      () =>
        notifications("session/replaced").length === 2 &&
        agentMessageTexts().some((text) => text.includes("argv:--full"))
          ? true
          : undefined,
      "both permission steers",
    );
    expect(loggedPrompts(promptLog)).toEqual([
      "hang",
      "echo-argv first",
      "echo-argv second",
    ]);
    expect(
      threadEventsOfType("turn/input/accepted").map(
        (event) => event.clientRequestId,
      ),
    ).toEqual([CLIENT_REQUEST_ID, "creq_abcdefghjm", "creq_abcdefghjn"]);
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(
      threadEventsOfType("turn/completed").filter(
        (event) => event.status === "interrupted",
      ),
    ).toEqual([]);
  });

  it("reports a permission-changing steer whose replacement fails to start", async () => {
    const { providerThreadId } = await startThread({
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      }),
    );
    const steer = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
      options: executionOptions({
        permissionMode: "accept-edits",
        envVars: { FAKE_ACP_SESSION_NEW_ERROR: "permission restart failed" },
      }),
    });
    expect((await waitForResponse(steer)).error).toBeUndefined();
    await waitFor(
      () =>
        notifications("error").find(
          (message) =>
            z
              .object({ message: z.literal("permission restart failed") })
              .safeParse(message.params).success,
        ),
      "replacement error",
    );
    expect(agentMessageTexts()).toEqual([]);
    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(1);
    expect(
      threadEventsOfType("turn/completed").map((event) => event.status),
    ).toEqual(["failed"]);
  });

  it("keeps the running agent's env for a steer and applies the change on the next turn/start", async () => {
    const requestLog = join(workspaceDir, "steer-env-ordinary.jsonl");
    const { providerThreadId } = await startThread({
      envVars: initialEchoEnv(requestLog),
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      }),
    );

    const steer = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjp",
      input: [{ type: "text", text: ECHO_ENV_PROMPT, mentions: [] }],
      options: changedEchoEnvOptions(requestLog, "full"),
    });
    expect((await waitForResponse(steer)).error).toBeUndefined();
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(notifications("session/replaced")).toEqual([]);
    expect(agentMessageTexts()).toContain(INITIAL_ECHOED_ENV);

    const completedBeforeNextTurn = threadEventsOfType("turn/completed").length;
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: ECHO_ENV_PROMPT, mentions: [] }],
        options: changedEchoEnvOptions(requestLog, "full"),
      }),
    );
    expect(await waitForTurnCompleted(completedBeforeNextTurn)).toMatchObject({
      status: "completed",
    });
    expect(notifications("session/replaced")).toHaveLength(1);
    expect(agentMessageTexts().at(-1)).toBe(CHANGED_ECHOED_ENV);
    expect(agentLaunches(requestLog)).toEqual({
      initialize: 2,
      sessionNew: 1,
      sessionLoads: [providerThreadId],
    });
  });

  it("applies a steer's env change in the restart its permission change already requires", async () => {
    const requestLog = join(workspaceDir, "steer-env-permission.jsonl");
    const { providerThreadId } = await startThread({
      envVars: initialEchoEnv(requestLog),
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      }),
    );

    const steer = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjs",
      input: [{ type: "text", text: ECHO_ENV_PROMPT, mentions: [] }],
      options: changedEchoEnvOptions(requestLog, "accept-edits"),
    });
    expect((await waitForResponse(steer)).error).toBeUndefined();
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(notifications("session/replaced")).toHaveLength(1);
    expect(agentMessageTexts().at(-1)).toBe(CHANGED_ECHOED_ENV);

    const completedBeforeNextTurn = threadEventsOfType("turn/completed").length;
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: ECHO_ENV_PROMPT, mentions: [] }],
        options: changedEchoEnvOptions(requestLog, "accept-edits"),
      }),
    );
    expect(await waitForTurnCompleted(completedBeforeNextTurn)).toMatchObject({
      status: "completed",
    });
    expect(notifications("session/replaced")).toHaveLength(1);
    expect(agentMessageTexts().at(-1)).toBe(CHANGED_ECHOED_ENV);
    expect(agentLaunches(requestLog)).toEqual({
      initialize: 2,
      sessionNew: 1,
      sessionLoads: [providerThreadId],
    });
  });

  it("denies client fs writes outside the workspace in accept-edits mode", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "bb-acp-outside-"));
    const targetPath = join(outsideDir, "outside.txt");
    try {
      const { providerThreadId } = await startThread({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        envVars: { FAKE_ACP_WRITE_PATH: targetPath },
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "write-file", mentions: [] }],
        options: executionOptions({ permissionMode: "accept-edits" }),
      });
      await waitForResponse(turnId);
      await waitForTurnCompleted();

      expect(agentMessageTexts()).toContain("write:denied");
      expect(existsSync(targetPath)).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("allows canonical accept-edits writes into a configured extra write root", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "bb-acp-extra-root-"));
    const targetPath = join(outsideDir, "outside.txt");
    try {
      const threadId = "thread-canonical-extra-root";
      const startId = sendRequest("thread/start", {
        threadId,
        cwd: workspaceDir,
        instructionMode: "append",
        options: {
          envVars: { FAKE_ACP_WRITE_PATH: targetPath },
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {
            additionalWorkspaceWriteRoots: [outsideDir],
            acpLaunchSpec: {
              displayName: "Fake ACP Agent",
              command: process.execPath,
              args: [FAKE_AGENT_PATH],
              env: {},
            },
          },
        },
      });
      const startResponse = await waitForResponse(startId);
      expect(startResponse.error).toBeUndefined();
      const providerThreadId =
        typeof startResponse.result === "object" &&
        startResponse.result !== null &&
        !Array.isArray(startResponse.result) &&
        typeof startResponse.result.providerThreadId === "string"
          ? startResponse.result.providerThreadId
          : "";

      const turnId = sendRequest("turn/start", {
        threadId,
        providerThreadId,
        clientRequestId: "creq_abcdefghjk",
        input: [{ type: "text", text: "write-file", mentions: [] }],
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
        },
      });
      await waitForResponse(turnId);
      const completed = await waitForTurnCompleted();

      expect(completed).toMatchObject({ status: "completed" });
      expect(agentMessageTexts()).toContain("write:ok");
      expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("keeps partial output from the cancelled prompt then continues", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "slow first", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitFor(
      () =>
        agentMessageTexts().includes("echo:slow first") ? true : undefined,
      "first prompt echo",
    );

    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "steered", mentions: [] }],
    });
    await waitForResponse(steerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts().join("")).toContain("echo:slow first");
    expect(agentMessageTexts().join("")).toContain("echo:steered");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
    expect(notifications("session/replaced")).toHaveLength(0);
  });

  it.each(["0", "1"])(
    "rebuilds a stuck agent after a steer cancellation error (session/load=%s)",
    async (loadSession) => {
      const promptLog = join(workspaceDir, "prompts.jsonl");
      const { providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_LOAD_SESSION: loadSession,
          FAKE_ACP_CANCEL_ERROR: "1",
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      });
      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "hang", mentions: [] }],
        }),
      );
      await waitFor(
        () => (loggedPrompts(promptLog).includes("hang") ? true : undefined),
        "pending prompt",
      );
      await waitForResponse(
        sendTurnRequest("turn/steer", providerThreadId, {
          expectedTurnId: "turn-1",
          clientRequestId: "creq_bcdefghjkm",
          input: [{ type: "text", text: "steered", mentions: [] }],
        }),
      );
      expect(await waitForTurnCompleted()).toMatchObject({
        status: "failed",
      });
      expect(notifications("error").at(-1)?.params).toMatchObject({
        message:
          "Internal error: 'NoneType' object has no attribute 'startswith'",
      });
      expect(agentMessageTexts()).not.toContain("echo:steered");
      expect(
        emittedDeltaKinds().filter((kind) => kind === "input.accepted"),
      ).toHaveLength(1);

      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "follow-up", mentions: [] }],
        }),
      );
      await waitFor(
        () => threadEventsOfType("turn/completed")[1],
        "follow-up completion",
      );
      expect(threadEventsOfType("turn/completed")[1]).toMatchObject({
        status: "completed",
      });
      expect(agentMessageTexts()).toContain("echo:follow-up");
      expect(agentMessageTexts()).not.toContain(
        "Queued for the next turn. (1 queued)",
      );
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        contextLost: loadSession === "0",
      });
    },
  );

  it("delivers stacked steers on the same turn", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const firstSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "first-steer", mentions: [] }],
    });
    const secondSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "second-steer", mentions: [] }],
    });
    await waitForResponse(firstSteerId);
    await waitForResponse(secondSteerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts()).toEqual(["echo:first-steer\nsecond-steer"]);
    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(3);
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("cancels an Antigravity timer wait to deliver an interrupting steer", async () => {
    const log = join(workspaceDir, "timer-requests.jsonl");
    const { providerThreadId } = await startThread({
      dialectId: "antigravity",
      envVars: { FAKE_ACP_REQUEST_LOG: log },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "wait-for-timer", mentions: [] }],
      }),
    );
    await waitFor(
      () => agentMessageTexts().includes("Waiting for the timer.") || undefined,
      "the timer wait",
    );
    expect(threadEventsOfType("item/started")).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({ type: "toolCall", tool: "schedule" }),
      }),
    );
    const steerId = "creq_bcdefghjkm";
    const steer = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: steerId,
      interrupt: true,
      input: [{ type: "text", text: "continue", mentions: [] }],
    });
    expect((await waitForResponse(steer)).error).toBeUndefined();
    await waitFor(
      () => loggedAcpRequests(log).find((r) => r.method === "session/cancel"),
      "session/cancel during the timer wait",
      3000,
    );
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(
      threadEventsOfType("turn/input/accepted").map((e) => e.clientRequestId),
    ).toEqual([CLIENT_REQUEST_ID, steerId]);
    expect(agentMessageTexts()).toContain("echo:continue");
  });

  it("holds a steer while a command stays open, and never sends it when the turn is stopped", async () => {
    const requestLog = join(workspaceDir, "open-command-requests.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang-with-open-command", mentions: [] }],
      }),
    );
    await waitFor(
      () => (threadEventsOfType("item/started").length > 0 ? true : undefined),
      "the command to start",
    );
    await waitForResponse(
      sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "first-steer", mentions: [] }],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(
      loggedAcpRequests(requestLog).map((request) => request.method),
    ).not.toContain("session/cancel");

    await waitForResponse(
      sendRequest("thread/stop", {
        threadId: bbThreadIdFor(providerThreadId),
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      }),
    );
    await waitForTurnCompleted();
    const command = threadEventsOfType("item/completed")
      .map((event) => event.item)
      .find(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          item.type === "commandExecution",
      );
    expect(command).toMatchObject({ status: "interrupted" });
    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(1);
    expect(agentMessageTexts().join("")).not.toContain("echo:first-steer");
  });

  it("withdraws a pending permission request at once for a steer", async () => {
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      }),
    );
    await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "the permission request",
    );
    await waitForResponse(
      sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [{ type: "text", text: "steer-text", mentions: [] }],
      }),
    );

    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(agentMessageTexts().join("")).toContain("echo:steer-text");
  });

  it("cancels a steer's own prompt for a later steer when it also hangs", async () => {
    const promptLog = join(workspaceDir, "prompts.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const firstSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "hang again", mentions: [] }],
    });
    await waitForResponse(firstSteerId);
    await waitFor(
      () =>
        loggedPrompts(promptLog).includes("hang again") ? true : undefined,
      "the first steer's prompt",
    );
    const secondSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "second-steer", mentions: [] }],
    });
    await waitForResponse(secondSteerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts()).toContain("echo:second-steer");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  describe("steering a running command", () => {
    const RUNNING_PROMPT = "run-command:500";

    function commandStatuses(): unknown[] {
      return threadEventsOfType("item/completed").flatMap((event) => {
        const item = z
          .looseObject({ type: z.string(), status: z.string().optional() })
          .safeParse(event.item);
        return item.success && item.data.type === "commandExecution"
          ? [item.data.status]
          : [];
      });
    }

    function promptTexts(requests: LoggedAcpRequest[]): string[] {
      return requests
        .filter((request) => request.method === "session/prompt")
        .map((request) =>
          z
            .object({ prompt: z.array(z.object({ text: z.string() })) })
            .parse(request.params)
            .prompt.map((block) => block.text)
            .join(""),
        );
    }

    async function steerARunningCommand(
      envVars: Record<string, string>,
      dialectId?: string,
      runningPrompt = RUNNING_PROMPT,
      steerParams: Record<string, unknown> = {},
    ): Promise<LoggedAcpRequest[]> {
      const requestLog = join(workspaceDir, "steer-requests.jsonl");
      const { providerThreadId } = await startThread({
        envVars: { ...envVars, FAKE_ACP_REQUEST_LOG: requestLog },
        ...(dialectId === undefined ? {} : { dialectId }),
      });
      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: runningPrompt, mentions: [] }],
        }),
      );
      await waitFor(
        () =>
          threadEventsOfType("item/started").length > 0 ? true : undefined,
        "the command to start",
      );
      const steer = sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        clientRequestId: "creq_bcdefghjkm",
        input: [{ type: "text", text: "steer-text", mentions: [] }],
        ...steerParams,
      });
      expect((await waitForResponse(steer)).error).toBeUndefined();
      expect(await waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });
      expect(threadEventsOfType("turn/started")).toHaveLength(1);
      expect(
        threadEventsOfType("turn/input/accepted").map(
          (event) => event.clientRequestId,
        ),
      ).toEqual([CLIENT_REQUEST_ID, "creq_bcdefghjkm"]);
      return loggedAcpRequests(requestLog);
    }

    function methods(requests: LoggedAcpRequest[]): string[] {
      return requests.flatMap((request) => request.method ?? []);
    }

    it("sends the steer into the running prompt when the agent takes steering, leaving the command running", async () => {
      const requests = await steerARunningCommand({
        FAKE_ACP_STEERING: "inject",
      });

      expect(methods(requests)).not.toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(agentMessageTexts().join("")).toBe(
        "steered:steer-textcommand-finished",
      );
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT]);
      expect(
        requests.find((request) => request.method === "_session/steering")
          ?.params,
      ).toMatchObject({
        prompt: [{ type: "text", text: "steer-text" }],
        _meta: { steering: { idleBehavior: "promptRequired" } },
      });
    });

    it.each([
      { instructions: "A plugin added context" },
      { envVars: { EXAMPLE_SETTING: "updated" } },
    ])(
      "steers in place when only session context changes: %j",
      async (context) => {
        const requests = await steerARunningCommand(
          { FAKE_ACP_STEERING: "inject" },
          undefined,
          RUNNING_PROMPT,
          { options: executionOptions(context) },
        );

        expect(methods(requests)).toContain("_session/steering");
        expectSteeredWithoutCancel(requests);
        expect(promptTexts(requests)).toEqual([RUNNING_PROMPT]);
        expect(agentMessageTexts().join("")).toBe(
          "steered:steer-textcommand-finished",
        );
      },
    );

    it("queues a steer that also changes the permission mode", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "inject" },
        undefined,
        RUNNING_PROMPT,
        {
          options: executionOptions({
            instructions: "A plugin added context",
            permissionMode: "accept-edits",
          }),
        },
      );

      expect(methods(requests)).not.toContain("_session/steering");
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
    });

    const firstId = "creq_bcdefghjkm";
    const secondId = "creq_cdefghjkmn";
    const thirdId = "creq_defghjkmnp";

    async function startSteerBurst(
      mode: string,
      runningPrompt = RUNNING_PROMPT,
    ) {
      const requestLog = join(workspaceDir, "requests.jsonl");
      const gate = join(workspaceDir, "release-steer");
      const { providerThreadId } = await startThread({
        ...(mode === "fx" ? { dialectId: "fx" } : {}),
        envVars: {
          ...(mode === "fx"
            ? {
                FAKE_ACP_AGENT_META: JSON.stringify({ fx: { steering: true } }),
              }
            : {}),
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          FAKE_ACP_STEERING: mode,
          FAKE_ACP_FIRST_STEER_GATE: gate,
        },
        permissionCli: {
          full: ["--full"],
          workspaceWrite: ["--workspace"],
          insertAfterArgs: 1,
        },
      });
      const requests = () => loggedAcpRequests(requestLog);
      const accepted = () =>
        threadEventsOfType("turn/input/accepted").map(
          (event) => event.clientRequestId,
        );
      async function steer(
        clientRequestId: string,
        text: string,
        permissionMode: "full" | "accept-edits" = "full",
        interrupt = false,
      ) {
        const id = sendTurnRequest("turn/steer", providerThreadId, {
          expectedTurnId: "turn-1",
          clientRequestId,
          interrupt,
          input: [{ type: "text", text, mentions: [] }],
          options: executionOptions({
            instructions: "new context",
            permissionMode,
          }),
        });
        expect((await waitForResponse(id)).error).toBeUndefined();
      }
      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: runningPrompt, mentions: [] }],
        }),
      );
      await waitFor(
        () => threadEventsOfType("item/started").at(0),
        "the command to start",
      );
      await steer(firstId, "first echo-argv");
      if (mode !== "fx") {
        await waitFor(
          () =>
            requests().find(
              (request) => request.method === "_session/steering",
            ),
          "the first live steer",
        );
      }
      return {
        providerThreadId,
        steer,
        requests,
        accepted,
        release: () => writeFileSync(gate, ""),
      };
    }

    it.each(["refuse", "prompt-required"])(
      "replays steers in submission order across a permission change after delayed %s",
      async (mode) => {
        const turn = await startSteerBurst(mode);
        await turn.steer(secondId, "second echo-argv");
        await turn.steer(thirdId, "third echo-argv", "accept-edits");
        turn.release();
        await waitForTurnCompleted();

        expect(promptTexts(turn.requests())).toEqual([
          RUNNING_PROMPT,
          "first echo-argvsecond echo-argv",
          "third echo-argv",
        ]);
        expect(turn.accepted()).toEqual([
          CLIENT_REQUEST_ID,
          firstId,
          secondId,
          thirdId,
        ]);
        expect(agentMessageTexts().join("")).toBe(
          "command-finishedargv:--fullargv:--workspace",
        );
        expect(notifications("session/replaced")).toHaveLength(1);
        expectSteeredWithoutCancel(turn.requests());
      },
    );

    it.each(["inject", "fx"])(
      "delivers overlapping %s steers in submission order while the tool stays open",
      async (mode) => {
        const turn = await startSteerBurst(mode, "hang-with-open-command");
        await turn.steer(secondId, "second", "full", true);
        await turn.steer(thirdId, "third");
        turn.release();
        await waitFor(
          () =>
            agentMessageTexts().join("").includes("steered:third")
              ? turn.accepted().at(3)
              : undefined,
          "all three live steers",
        );

        expect(turn.accepted()).toEqual([
          CLIENT_REQUEST_ID,
          firstId,
          secondId,
          thirdId,
        ]);
        expect(agentMessageTexts().join("")).toBe(
          "steered:first echo-argvsteered:secondsteered:third",
        );
        expect(methods(turn.requests())).not.toContain("session/cancel");
        await stopThread(turn.providerThreadId);
      },
    );

    it("honors a later interrupt at the tool boundary after a delayed refusal", async () => {
      const running = "run-command:400:then-hang";
      const turn = await startSteerBurst("refuse", running);
      await turn.steer(secondId, "second", "full", true);
      turn.release();
      await waitForTurnCompleted();

      expect(commandStatuses()).toEqual(["completed"]);
      expect(methods(turn.requests())).toContain("session/cancel");
      expect(promptTexts(turn.requests())).toEqual([
        running,
        "first echo-argvsecond",
      ]);
      expect(turn.accepted()).toEqual([CLIENT_REQUEST_ID, firstId, secondId]);
    });

    it("drops a delayed refusal and its followers on stop", async () => {
      const turn = await startSteerBurst("refuse", "hang-with-open-command");
      await turn.steer(secondId, "second");
      const stopped = stopThread(turn.providerThreadId);
      turn.release();
      await stopped;

      expect(turn.accepted()).toEqual([CLIENT_REQUEST_ID]);
      expect(promptTexts(turn.requests())).toEqual(["hang-with-open-command"]);
      expect(
        methods(turn.requests()).filter(
          (method) => method === "_session/steering",
        ),
      ).toHaveLength(1);
    });

    it("lets the command finish and sends the steer as the next prompt when the agent cannot take steering", async () => {
      const requests = await steerARunningCommand({});

      expect(methods(requests)).not.toContain("_session/steering");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
      expect(agentMessageTexts().join("")).toContain("echo:steer-text");
    });

    it("cancels the prompt once the running command finishes, then resends the steer", async () => {
      const requests = await steerARunningCommand(
        {},
        undefined,
        "run-command:300:then-hang",
      );

      expect(methods(requests)).toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([
        "run-command:300:then-hang",
        "steer-text",
      ]);
      expect(agentMessageTexts().join("")).toBe("echo:steer-text");
    });

    it("sends a steer that must not interrupt as the next prompt, without a cancel, when the agent cannot take steering", async () => {
      const requests = await steerARunningCommand(
        {},
        undefined,
        RUNNING_PROMPT,
        {
          interrupt: false,
        },
      );

      expect(methods(requests)).not.toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
      expect(agentMessageTexts().join("")).toBe(
        "command-finishedecho:steer-text",
      );
    });

    it("never cancels for a steer that must not interrupt when the agent refuses steering", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "refuse" },
        undefined,
        RUNNING_PROMPT,
        { interrupt: false },
      );

      expect(methods(requests)).toContain("_session/steering");
      expect(methods(requests)).not.toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
    });

    it("sends a steer that must not interrupt into the running prompt when the agent takes steering", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "inject" },
        undefined,
        RUNNING_PROMPT,
        { interrupt: false },
      );

      expect(methods(requests)).not.toContain("session/cancel");
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT]);
      expect(agentMessageTexts().join("")).toBe(
        "steered:steer-textcommand-finished",
      );
    });

    describe("an interrupt belongs to the prompt it was sent to", () => {
      async function runPrompt(
        text: string,
        envVars: Record<string, string> = {},
        permissionMode: "full" | "accept-edits" = "full",
      ) {
        const requestLog = join(workspaceDir, "requests.jsonl");
        const { providerThreadId } = await startThread({
          permissionMode,
          envVars: {
            FAKE_ACP_LOAD_SESSION: "1",
            ...envVars,
            FAKE_ACP_REQUEST_LOG: requestLog,
          },
        });
        await waitForResponse(
          sendTurnRequest("turn/start", providerThreadId, {
            options: executionOptions({ permissionMode }),
            input: [{ type: "text", text, mentions: [] }],
          }),
        );
        const requests = () => loggedAcpRequests(requestLog);
        async function steer(
          clientRequestId: string,
          steerText: string,
          params: Record<string, unknown> = {},
        ) {
          const id = sendTurnRequest("turn/steer", providerThreadId, {
            expectedTurnId: "turn-1",
            clientRequestId,
            input: [{ type: "text", text: steerText, mentions: [] }],
            ...params,
          });
          expect((await waitForResponse(id)).error).toBeUndefined();
        }
        return {
          steer,
          requests,
          commandStarted: () =>
            waitFor(
              () => threadEventsOfType("item/started").at(0),
              "the command to start",
            ),
          promptSent: (prompt: string) =>
            waitFor(
              () =>
                promptTexts(requests()).includes(prompt) ? true : undefined,
              `the prompt ${prompt}`,
            ),
          cancelsAndPrompts: () =>
            methods(requests()).filter(
              (method) =>
                method === "session/cancel" || method === "session/prompt",
            ),
        };
      }

      function expectCompletedInOrder(...ids: string[]): void {
        expect(notifications("error").map((event) => event.params)).toEqual([]);
        expect(threadEventsOfType("turn/completed")).toMatchObject([
          { status: "completed" },
        ]);
        expect(
          threadEventsOfType("turn/input/accepted").map(
            (event) => event.clientRequestId,
          ),
        ).toEqual([CLIENT_REQUEST_ID, ...ids]);
      }

      it("sends a notice and the corrections behind it as one prompt after one cancel at the tool boundary", async () => {
        const running = "run-command:400:then-hang";
        const turn = await runPrompt(running);
        await turn.commandStarted();
        await turn.steer(firstId, "silent-start:notice", { interrupt: false });
        await turn.steer(secondId, "correction");
        await turn.steer(thirdId, "another");
        await waitForTurnCompleted();

        expectCompletedInOrder(firstId, secondId, thirdId);
        expect(commandStatuses()).toEqual(["completed"]);
        expect(promptTexts(turn.requests())).toEqual([
          running,
          "silent-start:noticecorrectionanother",
        ]);
        expect(turn.cancelsAndPrompts()).toEqual([
          "session/prompt",
          "session/cancel",
          "session/prompt",
        ]);
      });

      it("does not cancel a prompt that has only just been sent", async () => {
        const turn = await runPrompt(RUNNING_PROMPT);
        await turn.steer(firstId, "silent-start:notice", { interrupt: false });
        await turn.promptSent("silent-start:notice");
        await turn.steer(secondId, "correction");
        await waitForTurnCompleted();

        expectCompletedInOrder(firstId, secondId);
        expect(turn.cancelsAndPrompts()).not.toContain("session/cancel");
        expect(promptTexts(turn.requests())).toEqual([
          RUNNING_PROMPT,
          "silent-start:notice",
          "correction",
        ]);
      });

      it("cancels a notice's prompt for a correction sent while it runs", async () => {
        const turn = await runPrompt(RUNNING_PROMPT);
        await turn.steer(firstId, "hang on the notice", { interrupt: false });
        await turn.promptSent("hang on the notice");
        await turn.steer(secondId, "correction");
        await waitForTurnCompleted();

        expectCompletedInOrder(firstId, secondId);
        expect(turn.cancelsAndPrompts()).toEqual([
          "session/prompt",
          "session/prompt",
          "session/cancel",
          "session/prompt",
        ]);
      });

      it.each([
        [
          "changes the permission mode",
          "correction",
          { options: executionOptions({ permissionMode: "accept-edits" }) },
        ],
        ["runs a command", "/review", {}],
      ])(
        "lets a notice's prompt finish when the correction behind it %s",
        async (_reason, correction, params) => {
          const running = "run-command:300:then-hang";
          const turn = await runPrompt(running);
          await turn.commandStarted();
          await turn.steer(firstId, "silent-start:notice", {
            interrupt: false,
          });
          await turn.steer(secondId, correction, params);
          await waitForTurnCompleted();

          expectCompletedInOrder(firstId, secondId);
          expect(promptTexts(turn.requests())).toEqual([
            running,
            "silent-start:notice",
            correction,
          ]);
          expect(turn.cancelsAndPrompts()).toEqual([
            "session/prompt",
            "session/cancel",
            "session/prompt",
            "session/prompt",
          ]);
        },
      );

      it("cancels a follow-up prompt at once when it waits for the user", async () => {
        const options = executionOptions({ permissionMode: "accept-edits" });
        const turn = await runPrompt("slow", {}, "accept-edits");
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          await turn.steer(firstId, "ask-form", { interrupt: false, options });
          await waitFor(
            () =>
              output.messages.find(
                (message) => message.method === "interaction/request",
              ),
            "the question",
          );
          await turn.steer(secondId, "correction", { options });
          await waitForTurnCompleted();
        } finally {
          vi.useRealTimers();
        }

        expectCompletedInOrder(firstId, secondId);
        expect(turn.cancelsAndPrompts()).toEqual([
          "session/prompt",
          "session/prompt",
          "session/cancel",
          "session/prompt",
        ]);
      });

      it("adds a correction to a prompt the busy agent has not taken yet", async () => {
        const turn = await runPrompt("first", {
          FAKE_ACP_SESSION_BUSY_PROMPTS: "1",
        });
        await turn.promptSent("first");
        await new Promise((resolve) => setTimeout(resolve, 300));
        await turn.steer(firstId, "correction");
        await waitForTurnCompleted();

        expectCompletedInOrder(firstId);
        expect(promptTexts(turn.requests())).toEqual([
          "first",
          "firstcorrection",
        ]);
        expect(turn.cancelsAndPrompts()).not.toContain("session/cancel");
      });
    });

    describe("a steer the agent was given but has not answered", () => {
      const steerId = "creq_bcdefghjkm";
      const laterId = "creq_cdefghjkmn";

      async function steerWithoutAnswer(
        steering: string,
        runningPrompt: string,
        envVars: Record<string, string> = {},
      ) {
        const requestLog = join(workspaceDir, "unanswered-steer.jsonl");
        const { bbThreadId, providerThreadId } = await startThread({
          envVars: {
            ...envVars,
            FAKE_ACP_STEERING: steering,
            FAKE_ACP_REQUEST_LOG: requestLog,
          },
        });
        await waitForResponse(
          sendTurnRequest("turn/start", providerThreadId, {
            input: [{ type: "text", text: runningPrompt, mentions: [] }],
          }),
        );
        const requests = () => loggedAcpRequests(requestLog);
        async function steer(clientRequestId: string, text: string) {
          const id = sendTurnRequest("turn/steer", providerThreadId, {
            expectedTurnId: "turn-1",
            clientRequestId,
            input: [{ type: "text", text, mentions: [] }],
          });
          expect((await waitForResponse(id)).error).toBeUndefined();
        }
        await steer(steerId, "steer-text");
        await waitFor(
          () =>
            methods(requests()).includes("_session/steering")
              ? true
              : undefined,
          "the agent to get the steer",
        );
        return {
          requests,
          steer,
          stop: (intent: "interrupt" | "release") =>
            sendRequest("thread/stop", {
              threadId: bbThreadId,
              providerThreadId,
              intent,
              activeTurnId: null,
            }),
        };
      }

      function acceptedIds(): unknown[] {
        return threadEventsOfType("turn/input/accepted").map(
          (event) => event.clientRequestId,
        );
      }

      function expectNothingAcceptedAfter(
        end: (message: BridgeJsonRpcOutputMessage) => boolean,
      ): void {
        const endIndex = output.messages.findIndex(end);
        expect(endIndex).toBeGreaterThan(-1);
        const accepts = output.messages.flatMap((message, index) =>
          deltaKindsOf(message).includes("input.accepted") ? [index] : [],
        );
        expect(Math.max(...accepts)).toBeLessThanOrEqual(endIndex);
      }

      it.each([
        ["took it", "inject-after-prompt", {}, [CLIENT_REQUEST_ID, steerId]],
        ["refused it", "refuse-after-prompt", {}, [CLIENT_REQUEST_ID]],
        [
          "took it and then failed the cancelled prompt",
          "inject-after-prompt",
          { FAKE_ACP_CANCEL_ERROR: "1" },
          [CLIENT_REQUEST_ID, steerId],
        ],
        ["says nothing", "silent", {}, [CLIENT_REQUEST_ID, steerId]],
      ])(
        "reports before thread/stop is answered whether an agent that %s has the steer",
        async (_answer, steering, envVars, expected) => {
          const turn = await steerWithoutAnswer(steering, "hang", envVars);
          const stop = turn.stop("interrupt");
          const stopResponse = await waitForResponse(stop);

          expect(stopResponse.result).toEqual({ ok: true });
          expect(acceptedIds()).toEqual(expected);
          expectNothingAcceptedAfter((message) => message.id === stop);
          await new Promise((resolve) => realSetTimeout(resolve, 200));
          expect(acceptedIds()).toEqual(expected);
          expect(promptTexts(turn.requests())).toEqual(["hang"]);
        },
        15_000,
      );

      it("counts the steer as delivered when the session is released", async () => {
        const turn = await steerWithoutAnswer("silent", "hang");
        const stop = turn.stop("release");
        await waitForResponse(stop);

        expect(acceptedIds()).toEqual([CLIENT_REQUEST_ID, steerId]);
        expectNothingAcceptedAfter((message) => message.id === stop);
      });

      it("counts the steer as delivered when the agent exits", async () => {
        const turn = await steerWithoutAnswer("exit", "hang");
        await waitForTurnCompleted();

        expect(acceptedIds()).toEqual([CLIENT_REQUEST_ID, steerId]);
        expectNothingAcceptedAfter((message) => message.method === "error");
        expect(promptTexts(turn.requests())).toEqual(["hang"]);
      });

      it("does not send the steer again when the agent's answer is unreadable", async () => {
        const turn = await steerWithoutAnswer("unreadable", "run-command:300");
        await waitForTurnCompleted();

        expect(acceptedIds()).toEqual([CLIENT_REQUEST_ID, steerId]);
        expect(promptTexts(turn.requests())).toEqual(["run-command:300"]);
        expect(methods(turn.requests())).not.toContain("session/cancel");
      });

      it("ends the turn when the answer never comes, and sends only the steer the agent did not get", async () => {
        const turn = await steerWithoutAnswer("silent", "slow");
        await turn.steer(laterId, "later");
        await waitFor(
          () => threadEventsOfType("turn/completed").at(0),
          "the turn to end",
          10_000,
        );

        expect(acceptedIds()).toEqual([CLIENT_REQUEST_ID, steerId, laterId]);
        expect(promptTexts(turn.requests())).toEqual(["slow", "later"]);
        expect(
          methods(turn.requests()).filter(
            (method) => method === "_session/steering",
          ),
        ).toHaveLength(1);
      }, 15_000);
    });

    it("lets the command finish when the agent fails the steering request", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "refuse" },
        undefined,
        "run-command:300:then-hang",
      );

      expect(methods(requests)).toContain("_session/steering");
      expect(methods(requests)).toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([
        "run-command:300:then-hang",
        "steer-text",
      ]);
    });

    function paramsOf(
      requests: LoggedAcpRequest[],
      method: string,
    ): Record<string, unknown> | undefined {
      return requests.find((request) => request.method === method)?.params;
    }

    function expectSteeredWithoutCancel(requests: LoggedAcpRequest[]): void {
      expect(methods(requests)).not.toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
    }

    it("sends the steer with x.ai/interject to Grok Build", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "grok" },
        "grok",
      );

      expectSteeredWithoutCancel(requests);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT]);
      expect(paramsOf(requests, "_x.ai/interject")).toMatchObject({
        text: "steer-text",
        content: [{ type: "text", text: "steer-text" }],
      });
      expect(agentMessageTexts().join("")).toBe(
        "steered:steer-textcommand-finished",
      );
    });

    it("sends the steer as an fx steering prompt and accepts it once", async () => {
      const requests = await steerARunningCommand(
        {
          FAKE_ACP_STEERING: "fx",
          FAKE_ACP_AGENT_META: JSON.stringify({ fx: { steering: true } }),
        },
        "fx",
      );

      expectSteeredWithoutCancel(requests);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
      expect(
        requests.filter((request) => request.method === "session/prompt")[1]
          ?.params,
      ).toMatchObject({ _meta: { fx: { steer: true } } });
      expect(agentMessageTexts().join("")).toBe(
        "steered:steer-textcommand-finished",
      );
    });

    it("cancels and resends after the command on an fx agent that does not advertise steering", async () => {
      const requests = await steerARunningCommand(
        { FAKE_ACP_STEERING: "fx" },
        "fx",
        "run-command:300:then-hang",
      );

      expect(methods(requests)).toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(agentMessageTexts().join("")).toBe("echo:steer-text");
    });

    it("sends the steer as the next prompt when the agent answers that no prompt is running", async () => {
      const requests = await steerARunningCommand({
        FAKE_ACP_STEERING: "prompt-required",
      });

      expect(methods(requests)).not.toContain("session/cancel");
      expect(commandStatuses()).toEqual(["completed"]);
      expect(promptTexts(requests)).toEqual([RUNNING_PROMPT, "steer-text"]);
      expect(agentMessageTexts().join("")).toBe(
        "command-finishedecho:steer-text",
      );
    });
  });

  it("runs the builtin /compact command as compaction, not as a prompt", async () => {
    const promptLog = join(workspaceDir, "compact-prompt-log.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(
      threadEvents().filter(
        (event) =>
          event.type === "item/started" &&
          (event.item as { type?: string } | undefined)?.type ===
            "contextCompaction",
      ),
    ).toHaveLength(1);
    expect(loggedPrompts(promptLog)).toEqual(["/compact"]);
    expect(agentMessageTexts()).not.toContain("echo:/compact");
  });

  function contextCompactionItems(type: string): Record<string, unknown>[] {
    return threadEvents().filter(
      (event) =>
        event.type === type &&
        (event.item as { type?: string } | undefined)?.type ===
          "contextCompaction",
    );
  }

  it("shows one compaction row when the agent also reports /compact with compaction_update", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_COMPACT_UPDATE_STATUS: "completed" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(contextCompactionItems("item/started")).toHaveLength(1);
  });

  it("shows one compaction row when the agent reports /compact afterwards through a vendor extension notification", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_COMPACT_EXTENSION: "1" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });

    await new Promise((resolve) => setTimeout(resolve, 400));
    const nextTurnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "after compaction", mentions: [] }],
    });
    expect((await waitForResponse(nextTurnId)).error).toBeUndefined();
    await waitFor(
      () =>
        threadEventsOfType("turn/completed").length === 2 ? true : undefined,
      "turn after compaction",
    );
    expect(threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(contextCompactionItems("item/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/started")).toHaveLength(2);
  });

  it.each([
    [
      "failed",
      { status: "failed", error: { message: "summary model rejected" } },
    ],
    ["cancelled", { status: "interrupted" }],
  ])(
    "settles /compact from a %s compaction_update the agent sends with end_turn",
    async (updateStatus, turn) => {
      const { providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_COMPACT_UPDATE_STATUS: updateStatus,
          FAKE_ACP_COMPACT_UPDATE_ERROR: "summary model rejected",
        },
      });

      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: compactCommandInput(),
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();

      expect(await waitForTurnCompleted()).toMatchObject(turn);
      expect(threadEventsOfType("thread/compacted")).toEqual([]);
      expect(contextCompactionItems("item/started")).toHaveLength(1);
    },
  );

  it("fails the compaction turn legibly when the agent rejects the request", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_ERROR: "1" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Fake prompt failure" },
    });
    expect(threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it("does not report an ACP refusal as successful compaction", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_COMPACT_STOP_REASON: "refusal" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Agent stopped compaction: refusal" },
    });
    expect(threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it.each([
    { dialect: "generic", startArgs: {} },
    { dialect: "OpenCode", startArgs: { dialectId: "opencode" } },
  ])(
    "does not apply OMP compaction prose to $dialect ACP",
    async ({ startArgs }) => {
      const { providerThreadId } = await startThread({
        ...startArgs,
        envVars: {
          FAKE_ACP_COMPACT_AGENT_MESSAGE:
            "The first compaction failed, but retry succeeded and the context is now smaller.",
        },
      });

      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: compactCommandInput(),
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();

      const completed = await waitForTurnCompleted();
      expect(completed).toMatchObject({ status: "completed" });
      expect(threadEventsOfType("thread/compacted")).toHaveLength(1);
    },
  );

  it.each([
    [
      "fails the compaction turn when the agent reports the failure in an end-turn message",
      "Compaction failed: summary model rejected the request",
      "failed",
    ],
    [
      "completes a no-op compaction turn without reporting a compacted context",
      "Compaction failed: Nothing to compact (session too small)",
      "skipped",
    ],
    [
      "keeps classifying a no-op compaction when the agent rewords its prose",
      "compaction failed: nothing to compact — the session is still small",
      "skipped",
    ],
    [
      "fails the compaction turn when the failure report is reworded or preceded by other text",
      "Tried shrinking the context.\nCompaction failed: session is locked by another compaction",
      "failed",
    ],
  ])("%s", async (_name, message, outcome) => {
    const { providerThreadId } = await startThread({
      dialectId: "omp",
      envVars: { FAKE_ACP_COMPACT_AGENT_MESSAGE: message },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(threadEventsOfType("thread/compacted")).toEqual([]);
    if (outcome === "failed") {
      expect(completed).toMatchObject({
        status: "failed",
        error: { message },
      });
      return;
    }
    expect(completed).toMatchObject({ status: "completed" });
    expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      category: "compaction-skipped",
      summary: "Context compaction skipped",
      details: message,
    });
  });

  it("accepts turn input only after the prompt carrying it goes out", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello there", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const deltaKinds = emittedDeltaKinds();
    expect(deltaKinds.indexOf("input.accepted")).toBe(
      deltaKinds.indexOf("turn.open") + 1,
    );
  });

  it("never accepts a queued steer the stopped turn did not send", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "never sent", mentions: [] }],
    });
    await waitForResponse(steerId);
    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadIdFor(providerThreadId),
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    await waitForResponse(stopId);
    await waitForTurnCompleted();

    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(1);
  });

  it("rejects steers when no turn is active", async () => {
    const { providerThreadId } = await startThread();
    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "late", mentions: [] }],
    });
    const response = await waitForResponse(steerId);
    expect(response.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN);
    expect(response.error?.message).toMatch(/No active turn/);
  });

  it("cancels the active turn on thread/stop", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadIdFor(providerThreadId),
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    const stopResponse = await waitForResponse(stopId);
    expect(stopResponse.result).toEqual({ ok: true });

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "interrupted" });
  });

  it("settles the interrupted turn itself when the agent ignores session/cancel", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_IGNORE_CANCEL: "1" },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadId,
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    const stopResponse = await waitForResponse(stopId);
    expect(stopResponse.result).toEqual({ ok: true });

    const stopIndex = output.messages.indexOf(stopResponse);
    const boundaryIndex = output.messages.findIndex((message) =>
      deltaKindsOf(message).includes("turn.boundary"),
    );
    expect(boundaryIndex).toBeGreaterThan(-1);
    expect(boundaryIndex).toBeLessThan(stopIndex);
    const completed = threadEventsOfType("turn/completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ status: "interrupted" });

    await new Promise((resolveTick) => realSetTimeout(resolveTick, 200));
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
    expect(notifications("error")).toEqual([]);
  }, 15_000);

  it("falls back to a new-process fork when the source has exited", async () => {
    const readyFile = join(workspaceDir, "exited-source-ready");
    const requestLog = join(workspaceDir, "exited-source-fork.jsonl");
    const envVars = {
      FAKE_ACP_FORK_SESSION: "1",
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_CLOSE_SESSION: "1",
      FAKE_ACP_READY_FILE: readyFile,
      FAKE_ACP_REQUEST_LOG: requestLog,
    };
    const source = await startThread({ envVars });
    trackedAgent(readyFile).kill("SIGTERM");
    await waitForAgentExit(readyFile);

    const forkId = sendRequest("thread/fork", {
      threadId: "thread-exited-source-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    const response = await waitForResponse(forkId);
    expect(response.error).toBeUndefined();
    expect(providerThreadIdOf(response)).not.toBe(source.providerThreadId);
    const requests = loggedAcpRequests(requestLog);
    expect(
      requests.filter((request) => request.method === "session/fork"),
    ).toHaveLength(1);
    expect(
      requests.filter((request) => request.method === "session/close"),
    ).toHaveLength(0);
  });

  it("preserves source session options for an ID-only fork response", async () => {
    const envVars = {
      FAKE_ACP_FORK_SESSION: "1",
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_CLOSE_SESSION: "1",
      FAKE_ACP_SESSION_OPTIONS: "1",
      FAKE_ACP_FORK_ID_ONLY: "1",
    };
    const source = await startThread({ envVars });
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-id-only-source-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    expect((await waitForResponse(forkId)).error).toBeUndefined();
    expect(
      extensionStatePayloadsFor(source.bbThreadId, "bb/session-options").at(-1),
    ).toMatchObject({
      options: expect.arrayContaining([
        expect.objectContaining({ id: "approach" }),
      ]),
    });
  });

  it("uses the target fork path when the source lacks fork support", async () => {
    const source = await startThread({
      envVars: { FAKE_ACP_CLOSE_SESSION: "1" },
    });
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-close-only-source",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_RESUME_SESSION: "1",
              FAKE_ACP_CLOSE_SESSION: "1",
            },
          }),
        },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    expect((await waitForResponse(forkId)).error).toBeUndefined();
  });

  it("preserves native fork model selection across an ID-only resume", async () => {
    const forkThreadId = "thread-native-fork-model";
    const envVars = {
      FAKE_ACP_FORK_SESSION: "1",
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_CLOSE_SESSION: "1",
      FAKE_ACP_MODELS_FIELD: "1",
      FAKE_ACP_RESUME_ID_ONLY: "1",
    };
    const source = await startThread({ envVars });
    const forkId = sendRequest("thread/fork", {
      threadId: forkThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    expect((await waitForResponse(forkId)).error).toBeUndefined();
    const forkedProviderThreadId = providerThreadIdOf(
      await waitForResponse(forkId),
    );
    bbThreadIdByProviderThreadId.set(forkedProviderThreadId, forkThreadId);
    await expect(
      completeTurnWith(
        forkedProviderThreadId,
        "echo-selected-model",
        executionOptions({}),
      ),
    ).resolves.toBe("selected-model:fake/strong");
  });

  it("hands a live source fork to a new ACP process through close and resume", async () => {
    const requestLog = join(workspaceDir, "source-fork-handoff.jsonl");
    const envVars = {
      FAKE_ACP_FORK_SESSION: "1",
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_CLOSE_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
    };
    const source = await startThread({ envVars });
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-source-fork-handoff",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    const response = await waitForResponse(forkId);
    expect(response.error).toBeUndefined();
    const forkedProviderThreadId = providerThreadIdOf(response);
    expect(forkedProviderThreadId).not.toBe(source.providerThreadId);

    const requests = loggedAcpRequests(requestLog);
    const forkIndex = requests.findIndex(
      (request) => request.method === "session/fork",
    );
    const closeIndex = requests.findIndex(
      (request) => request.method === "session/close",
    );
    const resumeIndex = requests.findIndex(
      (request) => request.method === "session/resume",
    );
    expect(forkIndex).toBeGreaterThan(-1);
    expect(closeIndex).toBeGreaterThan(forkIndex);
    expect(resumeIndex).toBeGreaterThan(closeIndex);
    expect(
      requests.filter((request) => request.method === "session/fork"),
    ).toHaveLength(1);
    expect(requests[closeIndex]?.params).toMatchObject({
      sessionId: forkedProviderThreadId,
    });
    expect(requests[resumeIndex]?.params).toMatchObject({
      sessionId: forkedProviderThreadId,
    });
  });

  it("forks an advertised ACP session with the target cwd and MCP servers", async () => {
    const forkLog = join(workspaceDir, "fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_LOG: forkLog,
              FAKE_ACP_MODELS_FIELD: "1",
            },
          }),
        },
      }),
      dynamicTools: [
        {
          name: "fork_tool",
          description: "Tool available to the fork",
          inputSchema: { type: "object" },
        },
      ],
      sourceProviderThreadId: "source-session",
    });
    const response = await waitForResponse(forkId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/fork did not return a providerThreadId");
    }
    expect(result.providerThreadId).toMatch(/^fake-fork-/u);

    await waitForFileWithRealTimer(forkLog);
    expect(JSON.parse(readFileSync(forkLog, "utf8"))).toMatchObject({
      sessionId: "source-session",
      cwd: workspaceDir,
      mcpServers: [{ name: ACP_BRIDGE_MCP_SERVER_NAME }],
    });
    expect(notifications("thread/identity").at(-1)?.params).toEqual({
      threadId: "thread-fork",
      providerThreadId: result.providerThreadId,
      sessionRestorable: false,
    });

    sendTurnRequest("turn/start", result.providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-servers", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain(
      `mcp-servers:${ACP_BRIDGE_MCP_SERVER_NAME}`,
    );

    const completedTurnCount = threadEventsOfType("turn/completed").length;
    sendTurnRequest("turn/start", result.providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitFor(
      () =>
        threadEventsOfType("turn/completed").length > completedTurnCount
          ? threadEventsOfType("turn/completed").at(-1)
          : undefined,
      "second acp/turn/completed notification",
    );
    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("rejects a checkpoint fork before session/fork", async () => {
    const forkLog = join(workspaceDir, "checkpoint-fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-checkpoint-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_SESSION: "1", FAKE_ACP_FORK_LOG: forkLog },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
      sourceProviderCheckpointId: "message-7",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(/cannot fork at a checkpoint/u);
    expect(existsSync(forkLog)).toBe(false);
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("rejects a fork result that reuses the source session id", async () => {
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-colliding-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_REUSE_SOURCE_ID: "1",
            },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(
      /returned an active session ID for session\/fork/u,
    );
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("rejects fork before session/fork when the agent omits the capability", async () => {
    const forkLog = join(workspaceDir, "unsupported-fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-unsupported-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_LOG: forkLog,
              FAKE_ACP_AUTH_METHODS: "agent.login",
              FAKE_ACP_AUTH_OPTIONAL: "1",
            },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(
      /does not advertise session\/fork support/u,
    );
    expect(response.error?.data).toBeUndefined();
    expect(existsSync(forkLog)).toBe(false);
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("emits session.reset after identity at every construction (start, resume, fork)", async () => {
    const resetIndexesFor = (threadId: string): number[] =>
      output.messages.flatMap((message, index) => {
        if (message.method !== "thread/delta") {
          return [];
        }
        const params = message.params as {
          threadId?: unknown;
          deltas?: unknown;
        };
        return params.threadId === threadId &&
          Array.isArray(params.deltas) &&
          params.deltas.some(
            (delta) => (delta as { kind?: unknown }).kind === "session.reset",
          )
          ? [index]
          : [];
      });
    const identityIndexesFor = (threadId: string): number[] =>
      output.messages.flatMap((message, index) =>
        message.method === "thread/identity" &&
        (message.params as { threadId?: unknown }).threadId === threadId
          ? [index]
          : [],
      );

    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    expect(resetIndexesFor(first.bbThreadId)).toHaveLength(1);

    await stopThread(first.providerThreadId);
    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_LOAD_SESSION: "1" },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const resumeResponse = await waitForResponse(resumeId);
    expect(resumeResponse.error).toBeUndefined();
    const resets = resetIndexesFor(first.bbThreadId);
    const identities = identityIndexesFor(first.bbThreadId);
    expect(resets).toHaveLength(2);
    expect(identities).toHaveLength(2);
    expect(resets[0]).toBeGreaterThan(identities[0] ?? Infinity);
    expect(resets[1]).toBeGreaterThan(identities[1] ?? Infinity);

    const forkId = sendRequest("thread/fork", {
      threadId: "thread-fork-reset",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_SESSION: "1" },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
    });
    const forkResponse = await waitForResponse(forkId);
    const forkResult = forkResponse.result;
    if (
      typeof forkResult !== "object" ||
      forkResult === null ||
      Array.isArray(forkResult) ||
      typeof forkResult.providerThreadId !== "string"
    ) {
      throw new Error("thread/fork did not return a providerThreadId");
    }
    bbThreadIdByProviderThreadId.set(
      forkResult.providerThreadId,
      "thread-fork-reset",
    );
    const forkResets = resetIndexesFor("thread-fork-reset");
    const forkIdentities = identityIndexesFor("thread-fork-reset");
    expect(forkResets).toHaveLength(1);
    expect(forkResets[0]).toBeGreaterThan(forkIdentities[0] ?? Infinity);
  });

  it("surfaces Grok context window size and prompt usage from session _meta", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dialectId: "grok",
      envVars: { FAKE_ACP_GROK_CONTEXT: "1" },
    });

    expect(contextWindowDeltasFor(bbThreadId)).toEqual([
      { used: 0, size: 500_000 },
    ]);

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(contextWindowDeltasFor(bbThreadId)).toEqual([
      { used: 0, size: 500_000 },
      { used: 17_504, size: 500_000 },
    ]);
  });

  it("records Grok prompt metadata as token usage for each turn", async () => {
    const { providerThreadId } = await startThread({
      dialectId: "grok",
      envVars: { FAKE_ACP_GROK_CONTEXT: "1" },
    });

    for (const [index, text] of ["one", "two"].entries()) {
      const request = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text, mentions: [] }],
      });
      expect((await waitForResponse(request)).error).toBeUndefined();
      await waitForTurnCompleted(index);
    }

    const assembled = threadEvents();
    const events = assembled.filter(
      (event) => event.type === "thread/tokenUsage/updated",
    );
    expect(events).toHaveLength(2);
    const turnUsage = {
      totalTokens: 17_531,
      inputTokens: 1_504,
      cachedInputTokens: 16_000,
      cacheReadInputTokens: 16_000,
      cacheWriteInputTokens: 0,
      outputTokens: 27,
      reasoningOutputTokens: 19,
    };
    const completed = assembled.filter(
      (event) => event.type === "turn/completed",
    );
    expect(events[0]).toMatchObject({
      scope: completed[0]?.scope,
      tokenUsage: {
        last: turnUsage,
        total: turnUsage,
        modelContextWindow: 500_000,
      },
    });
    expect(events[1]).toMatchObject({
      scope: completed[1]?.scope,
      tokenUsage: {
        last: turnUsage,
        total: {
          totalTokens: 35_062,
          inputTokens: 3_008,
          cachedInputTokens: 32_000,
          cacheReadInputTokens: 32_000,
          cacheWriteInputTokens: 0,
          outputTokens: 54,
          reasoningOutputTokens: 38,
        },
        modelContextWindow: 500_000,
      },
    });
  });

  it("prefers standard prompt usage when Grok also sends usage metadata", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dialectId: "grok",
      envVars: { FAKE_ACP_GROK_CONTEXT: "1", FAKE_ACP_PROMPT_USAGE: "1" },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(usageDeltasFor(bbThreadId)).toMatchObject([
      {
        last: { totalTokens: 22_873 },
        total: { totalTokens: 22_873 },
      },
    ]);
  });

  it("turns ACP prompt-result usage into per-turn token usage with a running total", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_USAGE: "1" },
    });

    await completeTurnWith(
      providerThreadId,
      "one",
      executionOptions({ envVars: { FAKE_ACP_PROMPT_USAGE: "1" } }),
    );
    await completeTurnWith(
      providerThreadId,
      "two",
      executionOptions({ envVars: { FAKE_ACP_PROMPT_USAGE: "1" } }),
    );

    const turn = {
      totalTokens: 22_873,
      inputTokens: 4,
      cachedInputTokens: 22_865,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 22_865,
      outputTokens: 4,
      reasoningOutputTokens: 0,
    };
    const deltas = usageDeltasFor(bbThreadId);
    expect(deltas).toHaveLength(2);
    expect(deltas[0]).toMatchObject({ last: turn, total: turn });
    expect(deltas[1]).toMatchObject({
      last: turn,
      total: {
        totalTokens: 45_746,
        inputTokens: 8,
        cacheWriteInputTokens: 45_730,
        outputTokens: 8,
      },
    });

    const assembled = threadEvents();
    const events = assembled.filter(
      (event) => event.type === "thread/tokenUsage/updated",
    );
    expect(events).toHaveLength(2);
    const completed = assembled.filter(
      (event) => event.type === "turn/completed",
    );
    events.forEach((event, index) => {
      expect(event).toMatchObject({
        tokenUsage: { last: turn },
        scope: completed[index]?.scope,
      });
    });
  });

  it("preserves the running prompt-result token total across a session rebuild", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_USAGE: "1" },
    });

    await completeTurnWith(
      providerThreadId,
      "one",
      executionOptions({ envVars: { FAKE_ACP_PROMPT_USAGE: "1" } }),
    );
    await completeTurnWith(
      providerThreadId,
      "two",
      executionOptions({ envVars: { FAKE_ACP_PROMPT_USAGE: "1" } }),
    );
    await completeTurnWith(
      providerThreadId,
      "three",
      executionOptions({
        envVars: { FAKE_ACP_PROMPT_USAGE: "1", REBUILD_MARKER: "1" },
      }),
    );

    expect(notifications("session/replaced")).toHaveLength(1);
    const deltas = usageDeltasFor(bbThreadId);
    expect(deltas).toHaveLength(3);
    expect(deltas[2]).toMatchObject({
      last: {
        totalTokens: 22_873,
        inputTokens: 4,
        cacheWriteInputTokens: 22_865,
        outputTokens: 4,
      },
      total: {
        totalTokens: 68_619,
        inputTokens: 12,
        cacheWriteInputTokens: 68_595,
        outputTokens: 12,
      },
    });
  });

  it("preserves the running prompt-result token total when a rebuild fails and the thread is later restored", async () => {
    const failOnceFile = join(workspaceDir, "rebuild-fail-once.marker");
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_USAGE: "1" },
    });

    await completeTurnWith(
      providerThreadId,
      "one",
      executionOptions({ envVars: { FAKE_ACP_PROMPT_USAGE: "1" } }),
    );

    const failedTurn = await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "two", mentions: [] }],
        options: executionOptions({
          envVars: {
            FAKE_ACP_PROMPT_USAGE: "1",
            FAKE_ACP_SESSION_NEW_ERROR: "simulated rebuild failure",
            FAKE_ACP_SESSION_NEW_ERROR_ONCE_FILE: failOnceFile,
          },
        }),
      }),
    );
    expect(failedTurn.error).toBeDefined();

    await completeTurnWith(
      providerThreadId,
      "three",
      executionOptions({
        envVars: {
          FAKE_ACP_PROMPT_USAGE: "1",
          FAKE_ACP_SESSION_NEW_ERROR: "simulated rebuild failure",
          FAKE_ACP_SESSION_NEW_ERROR_ONCE_FILE: failOnceFile,
        },
      }),
    );

    const deltas = usageDeltasFor(bbThreadId);
    expect(deltas).toHaveLength(2);
    expect(deltas[1]).toMatchObject({
      last: {
        totalTokens: 22_873,
        inputTokens: 4,
        cacheWriteInputTokens: 22_865,
        outputTokens: 4,
      },
      total: {
        totalTokens: 45_746,
        inputTokens: 8,
        cacheWriteInputTokens: 45_730,
        outputTokens: 8,
      },
    });
  });

  it("emits no token usage when the prompt result has none", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(usageDeltasFor(bbThreadId)).toEqual([]);
    expect(threadEventsOfType("thread/tokenUsage/updated")).toEqual([]);
  });

  it("ignores Grok-shaped session _meta on other ACP dialects", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_GROK_CONTEXT: "1" },
    });

    expect(contextWindowDeltasFor(bbThreadId)).toEqual([]);

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(contextWindowDeltasFor(bbThreadId)).toEqual([]);
    expect(threadEventsOfType("thread/tokenUsage/updated")).toEqual([]);
  });

  it("holds an agent update written with the session/new response until thread/identity is out, and leaves out what the agent said before any prompt", async () => {
    const { bbThreadId } = await startThread({
      envVars: { FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE: "1" },
    });

    const wire = messagesForThread(bbThreadId);
    const identityIndex = wire.findIndex(
      (message) => message.method === "thread/identity",
    );
    const firstDeltaIndex = wire.findIndex(
      (message) => message.method === THREAD_DELTA_NOTIFICATION_METHOD,
    );
    expect(identityIndex).toBeGreaterThan(-1);
    expect(firstDeltaIndex).toBeGreaterThan(identityIndex);
    const kinds = wire.flatMap(deltaKindsOf);
    expect(kinds[0]).toBe("session.reset");
    expect(kinds).not.toContain("item.textDelta");
    expect(kinds).not.toContain("turn.open");
    expect(contextWindowDeltasFor(bbThreadId)).toEqual([
      { used: 12_345, size: 200_000 },
    ]);
  });

  it("holds an agent update written with the session/fork response until the fork's thread/identity is out", async () => {
    const source = await startThread({
      envVars: { FAKE_ACP_FORK_SESSION: "1" },
    });
    const forkThreadId = "thread-fork-with-updates";
    const forkId = sendRequest("thread/fork", {
      threadId: forkThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE: "1",
            },
          }),
        },
      }),
      sourceProviderThreadId: source.providerThreadId,
    });
    const forkedProviderThreadId = providerThreadIdOf(
      await waitForResponse(forkId),
    );
    bbThreadIdByProviderThreadId.set(forkedProviderThreadId, forkThreadId);

    const wire = messagesForThread(forkThreadId);
    const identityIndex = wire.findIndex(
      (message) => message.method === "thread/identity",
    );
    const firstDeltaIndex = wire.findIndex(
      (message) => message.method === THREAD_DELTA_NOTIFICATION_METHOD,
    );
    expect(identityIndex).toBeGreaterThan(-1);
    expect(firstDeltaIndex).toBeGreaterThan(identityIndex);
    expect(contextWindowDeltasFor(forkThreadId)).toEqual([
      { used: 12_345, size: 200_000 },
    ]);
  });

  it("forwards context usage reported during session/load", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(
      threadEventsOfType("thread/contextWindowUsage/updated").at(-1),
    ).toMatchObject({
      contextWindowUsage: {
        usedTokens: 24_000,
        modelContextWindow: 128_000,
        estimated: false,
      },
    });
    expect(threadEventsOfType("provider/warning")).toHaveLength(0);
  });

  it("ignores load-time context usage for a different session", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
              FAKE_ACP_USAGE_SESSION_ID: "different-session",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(threadEventsOfType("thread/contextWindowUsage/updated")).toEqual([]);
  });

  it("discards load-time context usage when session/load fails", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FAIL_LOAD: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/resume did not return a providerThreadId");
    }
    expect(result.providerThreadId).not.toBe(first.providerThreadId);
    expect(threadEventsOfType("thread/contextWindowUsage/updated")).toEqual([]);
    expect(threadEventsOfType("provider/warning")).not.toHaveLength(0);
  });

  it("re-applies ACP-native reasoning after session/load resume", async () => {
    const first = await startThread({
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
    });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        reasoningLevel: "high",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_MODEL_CONFIG: "1",
              FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });

    sendTurnRequest("turn/start", first.providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:high");
  });

  it("falls back to a fresh session with a warning when load is unsupported", async () => {
    const resumeId = sendRequest("thread/resume", {
      threadId: "thread-resume-fallback",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({}),
        },
      }),
      providerThreadId: "fake-sess-stale",
    });
    const response = await waitForResponse(resumeId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/resume did not return a providerThreadId");
    }
    expect(result.providerThreadId).not.toBe("fake-sess-stale");

    expect(threadEventsOfType("provider/warning")).not.toHaveLength(0);
  });

  it.skipIf(process.platform === "win32")(
    "quietly restores the same session after a clean idle agent exit",
    async () => {
      const readyFile = join(workspaceDir, "agent-ready");
      const requestLog = join(workspaceDir, "requests.jsonl");
      let reportedExit: agentConnection.AcpAgentExitInfo | undefined;
      const createConnection = agentConnection.createAcpAgentConnection;
      const connectionSpy = vi
        .spyOn(agentConnection, "createAcpAgentConnection")
        .mockImplementationOnce((options) =>
          createConnection({
            ...options,
            onExit(info) {
              options.onExit(info);
              reportedExit = info;
            },
          }),
        );
      onTestFinished(() => connectionSpy.mockRestore());
      const { bbThreadId, providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      });

      const first = await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "before", mentions: [] }],
        }),
      );
      expect(first.error).toBeUndefined();
      expect(await waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });

      const agent = trackedAgent(readyFile);
      agent.kill("SIGTERM");
      expect(
        await waitFor(() => reportedExit, "agent exit callback"),
      ).toMatchObject({
        code: 0,
        signal: null,
      });

      const second = await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "after", mentions: [] }],
        }),
      );
      expect(second.error).toBeUndefined();
      expect(
        await waitFor(
          () => threadEventsOfType("turn/completed")[1],
          "recovered turn completion",
        ),
      ).toMatchObject({ status: "completed" });
      expect(agentMessageTexts()).toContain("echo:after");
      expect(trackedAgent(readyFile)).not.toBe(agent);
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        threadId: bbThreadId,
        providerThreadId,
        contextLost: false,
      });
      const requests = loggedAcpRequests(requestLog);
      expect(
        requests.filter((request) => request.method === "session/load"),
      ).toMatchObject([
        {
          params: {
            sessionId: providerThreadId,
            cwd: workspaceDir,
            mcpServers: requests.find(
              (request) => request.method === "session/new",
            )?.params?.mcpServers,
          },
        },
      ]);
      expect(notifications("error").map((event) => event.params)).toEqual([]);
    },
  );

  it("reports unexpected agent exits as a single provider error", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "die", mentions: [] }],
    });
    await waitForResponse(turnId);

    const errors = await waitFor(() => {
      const errorNotifications = notifications("error");
      return errorNotifications.length > 0 ? errorNotifications : undefined;
    }, "agent exit error notification");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.params).toMatchObject({ threadId: bbThreadId });
    expect(threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });
    const response = await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "after", mentions: [] }],
      }),
    );
    expect(response.error).toBeUndefined();
    await waitFor(
      () => threadEventsOfType("turn/completed")[1],
      "recovered turn completion",
    );
    expect(
      threadEventsOfType("turn/completed").map((event) => event.status),
    ).toEqual(["failed", "completed"]);
    expect(agentMessageTexts()).toContain("echo:after");
  });

  it.each([
    { loadSession: "0", failLoad: "0", activeTurn: false },
    { loadSession: "1", failLoad: "0", activeTurn: false },
    { loadSession: "1", failLoad: "1", activeTurn: false },
    { loadSession: "0", failLoad: "0", activeTurn: true },
    { loadSession: "1", failLoad: "0", activeTurn: true },
    { loadSession: "1", failLoad: "1", activeTurn: true },
  ])(
    "recovers after an external agent exit (load=$loadSession, failLoad=$failLoad, active=$activeTurn)",
    async ({ loadSession, failLoad, activeTurn }) => {
      const readyFile = join(workspaceDir, "agent-ready");
      const promptLog = join(workspaceDir, "prompts.jsonl");
      const requestLog = join(workspaceDir, "requests.jsonl");
      const { bbThreadId, providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_LOAD_SESSION: loadSession,
          FAKE_ACP_FAIL_LOAD: failLoad,
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_SIGTERM_EXIT_CODE: activeTurn ? "0" : "7",
          FAKE_ACP_PROMPT_LOG: promptLog,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      });
      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [
            {
              type: "text",
              text: activeTurn ? "hang" : "before",
              mentions: [],
            },
          ],
        }),
      );
      if (activeTurn) {
        await waitFor(
          () => loggedPrompts(promptLog).includes("hang") || undefined,
          "pending prompt before exit",
        );
      } else {
        expect(await waitForTurnCompleted()).toMatchObject({
          status: "completed",
        });
      }
      trackedAgent(readyFile).kill("SIGTERM");
      await waitForAgentExit(readyFile);
      const error = await waitFor(
        () => notifications("error").at(-1),
        "external agent exit notification",
      );
      expect(error.params).toMatchObject({
        threadId: bbThreadId,
        message: expect.stringContaining("exited unexpectedly"),
      });
      expect(notifications("error")).toHaveLength(1);
      if (process.platform !== "win32") {
        expect(error.params).toMatchObject({
          message: expect.stringContaining(
            activeTurn ? "(code 0)" : "(code 7)",
          ),
        });
      }
      if (activeTurn) {
        expect(threadEventsOfType("turn/completed").at(-1)).toMatchObject({
          status: "failed",
        });
      }
      const completionCount = threadEventsOfType("turn/completed").length;
      const response = await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "after", mentions: [] }],
        }),
      );
      expect(response.error).toBeUndefined();
      const completed = await waitFor(
        () => threadEventsOfType("turn/completed")[completionCount],
        "recovered turn completion",
      );
      expect(completed).toMatchObject({ status: "completed" });
      expect(agentMessageTexts()).toContain("echo:after");
      const contextLost = loadSession === "0" || failLoad === "1";
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        threadId: bbThreadId,
        contextLost,
      });
      expect(
        loggedAcpRequests(requestLog).filter(
          (request) => request.method === "session/load",
        ),
      ).toHaveLength(loadSession === "1" ? 1 : 0);
      if (!contextLost) {
        expect(notifications("thread/identity").at(-1)?.params).toMatchObject({
          threadId: bbThreadId,
          providerThreadId,
        });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails the interrupted turn and accepts the next message while an exited agent's process tree is still being cleaned up",
    async () => {
      const readyFile = join(workspaceDir, "agent-ready");
      const lifeline = await createProcessLifeline();
      onTestFinished(() => lifeline.close());
      const promptLog = join(workspaceDir, "prompts.jsonl");
      const { providerThreadId } = await startThread({
        envVars: {
          FAKE_ACP_LINGERING_DESCENDANT_HOLD: lifeline.holdSource("descendant"),
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      });
      await waitForResponse(
        sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "hang", mentions: [] }],
        }),
      );
      await waitFor(
        () => loggedPrompts(promptLog).includes("hang") || undefined,
        "pending prompt before exit",
      );
      const [descendant] = await lifeline.waitForHolders(1);
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      try {
        trackedAgent(readyFile).kill("SIGTERM");
        expect(await waitForTurnCompleted()).toMatchObject({
          status: "failed",
        });
        expect(descendant?.alive()).toBe(true);

        const steer = await waitForResponse(
          sendTurnRequest("turn/steer", providerThreadId, {
            expectedTurnId: "turn-1",
            input: [{ type: "text", text: "late steer", mentions: [] }],
          }),
        );
        expect(steer.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN);
        const nextTurnId = sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "after", mentions: [] }],
        });
        await vi.advanceTimersByTimeAsync(2_000);
        const response = await waitForResponse(nextTurnId);
        expect(response.error).toBeUndefined();
        await waitFor(
          () => threadEventsOfType("turn/completed")[1],
          "recovered turn completion",
        );
        expect(
          threadEventsOfType("turn/completed").map((event) => event.status),
        ).toEqual(["failed", "completed"]);
        expect(loggedPrompts(promptLog)).toEqual(["hang", "after"]);
      } finally {
        await vi.advanceTimersByTimeAsync(2_000);
        vi.useRealTimers();
      }
    },
  );

  it("releases a session still under construction: the agent is reaped and the pending thread/start fails", async () => {
    const readyFile = join(workspaceDir, "agent-ready");
    const threadId = "thread-release-during-construction";
    const options = executionOptions({
      providerOptions: {
        acpLaunchSpec: acpLaunchSpec({
          envVars: {
            FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
            FAKE_ACP_READY_FILE: readyFile,
          },
        }),
      },
    });
    const startId = sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options,
    });
    await waitForFileWithRealTimer(readyFile);
    expect(findResponse(startId)).toBeUndefined();

    const stopId = sendRequest("thread/stop", {
      threadId,
      providerThreadId: threadId,
      intent: "release",
      activeTurnId: null,
    });
    expect((await waitForResponse(stopId)).result).toEqual({ ok: true });

    const start = await waitForResponse(startId);
    expect(start.result).toBeUndefined();
    expect(start.error?.message).toMatch(/exited|not running|released/u);
    await waitForAgentExit(readyFile);
    expect(
      messagesForThread(threadId).filter(
        (message) => message.method === "thread/identity",
      ),
    ).toEqual([]);

    const turnId = sendRequest("turn/start", {
      threadId,
      providerThreadId: threadId,
      clientRequestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "ping", mentions: [] }],
      options,
    });
    expect((await waitForResponse(turnId)).error?.message).toBe(
      "No active ACP session",
    );
  });

  it("lets a retried thread/start supersede a construction still in flight for the same thread", async () => {
    const threadId = "thread-retried-construction";
    const slowReadyFile = join(workspaceDir, "slow-agent-ready");
    const firstStartId = sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
              FAKE_ACP_READY_FILE: slowReadyFile,
            },
          }),
        },
      }),
    });
    await waitForFileWithRealTimer(slowReadyFile);

    const stopId = sendRequest("thread/stop", {
      threadId,
      providerThreadId: threadId,
      intent: "release",
      activeTurnId: null,
    });
    await waitForResponse(stopId);
    const secondStartId = sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({}) },
      }),
    });
    const liveProviderThreadId = providerThreadIdOf(
      await waitForResponse(secondStartId),
    );
    bbThreadIdByProviderThreadId.set(liveProviderThreadId, threadId);

    const first = await waitForResponse(firstStartId);
    expect(first.result).toBeUndefined();
    expect(first.error).toBeDefined();
    await waitForAgentExit(slowReadyFile);
    expect(
      messagesForThread(threadId)
        .filter((message) => message.method === "thread/identity")
        .map(
          (message) =>
            (message.params as { providerThreadId: string }).providerThreadId,
        ),
    ).toEqual([liveProviderThreadId]);

    const turnId = sendTurnRequest("turn/start", liveProviderThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("selected-model:fake/default");
  });

  it("fails thread/start with a clear error when the agent command is missing", async () => {
    const id = sendRequest("thread/start", {
      threadId: "thread-missing-agent",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            agent: { command: "definitely-not-a-real-binary-bb", args: [] },
          }),
        },
      }),
    });
    const response = await waitForResponse(id);
    expect(response.error?.message).toMatch(/definitely-not-a-real-binary-bb/);
  });

  it("rejects thread/start without an ACP launch spec", async () => {
    const id = sendRequest("thread/start", {
      threadId: "thread-no-launch-spec",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({}),
    });
    expect((await waitForResponse(id)).error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("acpLaunchSpec"),
    });
  });
});

describe("acp bridge: work the agent starts on its own", () => {
  const FAKED_TIMERS = ["setTimeout", "clearTimeout"] as const;

  async function runPromptedTurn(
    providerThreadId: string,
    text: string,
    options: Record<string, unknown> = executionOptions({}),
  ): Promise<void> {
    const completedBefore = threadEventsOfType("turn/completed").length;
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text, mentions: [] }],
      options,
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();
    await waitFor(
      () =>
        threadEventsOfType("turn/completed").length > completedBefore
          ? true
          : undefined,
      "prompted turn completion",
    );
  }

  async function waitForTurnStartedCount(count: number): Promise<void> {
    await waitFor(
      () =>
        threadEventsOfType("turn/started").length >= count ? true : undefined,
      `turn/started #${count}`,
    );
  }

  function turnStatuses(): unknown[] {
    return threadEventsOfType("turn/completed").map((event) => event.status);
  }

  it("does not show what an agent says before its first prompt, and does not open a turn that would block the prompt", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_STARTUP_BANNER: "fake agent v1\n\n## Skills" },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(threadEventsOfType("turn/started")).toHaveLength(0);

    await runPromptedTurn(providerThreadId, "hello");

    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(turnStatuses()).toEqual(["completed"]);
    expect(threadEventsOfType("provider/warning")).toEqual([]);
    const texts = agentMessageTexts();
    expect(texts).toHaveLength(1);
    expect(texts.join("")).not.toContain("fake agent v1");
  });

  it("says so when the agent ends a prompted turn without sending anything, and stays quiet when it replied", async () => {
    const { providerThreadId } = await startThread();

    await runPromptedTurn(providerThreadId, "hello");
    expect(threadEventsOfType("provider/warning")).toEqual([]);

    await runPromptedTurn(providerThreadId, "end-silently");
    expect(threadEventsOfType("provider/warning")).toMatchObject([
      { summary: "The agent ended the turn without replying" },
    ]);
    expect(turnStatuses()).toEqual(["completed", "completed"]);
  });

  it("opens a turn for unprompted output and closes it after a quiet window", async () => {
    const { providerThreadId } = await startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
    try {
      await runPromptedTurn(providerThreadId, "then-unprompted-stream");
      await waitForTurnStartedCount(2);
      await waitFor(
        () =>
          agentMessageTexts().includes(" unprompted two") ? true : undefined,
        "unprompted output",
      );
      expect(turnStatuses()).toEqual(["completed"]);

      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);
      expect(agentMessageTexts()).toEqual([
        "prompted reply",
        "unprompted one",
        " unprompted two",
      ]);
      expect(threadEventsOfType("provider/unhandled")).toEqual([]);
      const backgroundJob = threadEventsOfType("item/completed").find(
        (event) =>
          JSON.stringify(event.item ?? {}).includes("Background job") ||
          JSON.stringify(event).includes("unprompted-tool"),
      );
      expect(backgroundJob).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["tool response", "interrupt"])(
    "keeps the agent turn open with a pending dynamic tool until %s",
    async (outcome) => {
      const tool = "lookup_status";
      const { providerThreadId } = await startThread({
        dynamicTools: [
          {
            name: tool,
            description: "Look up the current status.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      await runPromptedTurn(providerThreadId, "echo-mcp-server-config");
      const address = dynamicToolBridgeAddress();

      vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
      const controller = new AbortController();
      try {
        await runPromptedTurn(providerThreadId, "then-unprompted-stream");
        await waitForTurnStartedCount(3);
        await waitFor(
          () => agentMessageTexts().find((text) => text === " unprompted two"),
          "final unprompted output",
        );
        const bridgeCall = callDynamicToolBridge({
          ...address,
          callId: "lookup-status-call",
          tool,
          toolArguments: {},
          signal: controller.signal,
        }).catch((error) => error);
        const forwarded = await waitFor(
          () =>
            output.messages.find(
              (message) => message.method === "item/tool/call",
            ),
          "forwarded dynamic tool call",
        );

        if (outcome === "interrupt") {
          await stopThread(providerThreadId);
          await expect(bridgeCall).resolves.toMatchObject({ ok: false });
          expect(output.messages).toContainEqual(
            expect.objectContaining({
              method: "notifications/cancelled",
              params: { requestId: forwarded.id },
            }),
          );
          expect(turnStatuses()).toEqual([
            "completed",
            "completed",
            "interrupted",
          ]);
        } else {
          await vi.advanceTimersByTimeAsync(10_000);
          expect(turnStatuses()).toEqual(["completed", "completed"]);

          handleLine(
            JSON.stringify({
              jsonrpc: "2.0",
              id: forwarded.id,
              result: {
                success: true,
                contentItems: [{ type: "inputText", text: "ready" }],
              },
            }),
          );
          await expect(bridgeCall).resolves.toMatchObject({
            ok: true,
            content: "ready",
          });
          await vi.advanceTimersByTimeAsync(5_000);
          expect(turnStatuses()).toEqual([
            "completed",
            "completed",
            "completed",
          ]);
        }
      } finally {
        controller.abort();
        vi.useRealTimers();
      }
    },
  );

  it("opens a turn for a compaction the agent starts on its own and keeps it open until the compaction ends", async () => {
    const { providerThreadId } = await startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
    try {
      await runPromptedTurn(providerThreadId, "then-unprompted-compaction");
      await waitForTurnStartedCount(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);

      await waitFor(
        () =>
          threadEventsOfType("thread/compacted").length === 1
            ? true
            : undefined,
        "agent compaction end",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);
      const compactionItems = (type: string) =>
        threadEventsOfType(type).filter(
          (event) =>
            (event.item as { type?: string } | undefined)?.type ===
            "contextCompaction",
        );
      expect(compactionItems("item/started")).toHaveLength(1);
      expect(compactionItems("item/completed")).toHaveLength(1);
      expect(threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a completion-only compaction even when stale progress follows", async () => {
    const { providerThreadId } = await startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
    try {
      await runPromptedTurn(
        providerThreadId,
        "then-unprompted-finished-compaction",
      );
      await waitForTurnStartedCount(2);
      await waitFor(
        () =>
          threadEventsOfType("thread/compacted").length === 1
            ? true
            : undefined,
        "agent compaction end",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);
      expect(threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a compaction the agent reports through a vendor extension notification", async () => {
    const { providerThreadId } = await startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
    try {
      await runPromptedTurn(
        providerThreadId,
        "then-extension-compaction:completed",
      );
      await waitForTurnStartedCount(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);

      await waitFor(
        () =>
          threadEventsOfType("thread/compacted").length === 1
            ? true
            : undefined,
        "extension compaction end",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);
      const compactionItems = (type: string) =>
        threadEventsOfType(type).filter(
          (event) =>
            (event.item as { type?: string } | undefined)?.type ===
            "contextCompaction",
        );
      expect(compactionItems("item/started")).toHaveLength(1);
      expect(compactionItems("item/completed")).toHaveLength(1);
      expect(threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the agent's turn open while a tool it announced is running, and settles it as interrupted when the user sends a message", async () => {
    const { providerThreadId } = await startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
    try {
      await runPromptedTurn(providerThreadId, "then-unprompted-open-tool");
      await waitForTurnStartedCount(2);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);

      await runPromptedTurn(providerThreadId, "after the build");
      await waitFor(
        () => (turnStatuses().length === 3 ? true : undefined),
        "prompted turn after the interrupted agent turn",
      );
      expect(turnStatuses()).toEqual(["completed", "interrupted", "completed"]);
      expect(agentMessageTexts().at(-1)).toBe("echo:after the build");
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a steer that arrives during the agent's own turn as a prompt inside that turn", async () => {
    const { providerThreadId } = await startThread();
    await runPromptedTurn(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    const steer = await waitForResponse(
      sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-2",
        input: [{ type: "text", text: "what is running?", mentions: [] }],
      }),
    );
    expect(steer.error).toBeUndefined();
    await waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "steered turn completion",
    );
    expect(threadEventsOfType("turn/started")).toHaveLength(2);
    expect(turnStatuses()).toEqual(["completed", "completed"]);
    expect(agentMessageTexts().at(-1)).toBe("echo:what is running?");
    expect(threadEventsOfType("turn/input/accepted")).toHaveLength(2);
  });

  it("keeps the running agent's env for a steer into the agent's own turn and applies the change on the next turn/start", async () => {
    const requestLog = join(workspaceDir, "steer-env-agent-turn.jsonl");
    const { providerThreadId } = await startThread({
      envVars: initialEchoEnv(requestLog),
    });
    await runPromptedTurn(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    const steer = await waitForResponse(
      sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-2",
        input: [{ type: "text", text: ECHO_ENV_PROMPT, mentions: [] }],
        options: changedEchoEnvOptions(requestLog, "full"),
      }),
    );
    expect(steer.error).toBeUndefined();
    await waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "steered agent turn completion",
    );
    expect(notifications("session/replaced")).toEqual([]);
    expect(agentMessageTexts().at(-1)).toBe(INITIAL_ECHOED_ENV);

    await runPromptedTurn(
      providerThreadId,
      ECHO_ENV_PROMPT,
      changedEchoEnvOptions(requestLog, "full"),
    );
    expect(notifications("session/replaced")).toHaveLength(1);
    expect(agentMessageTexts().at(-1)).toBe(CHANGED_ECHOED_ENV);
    expect(agentLaunches(requestLog)).toEqual({
      initialize: 2,
      sessionNew: 1,
      sessionLoads: [providerThreadId],
    });
  });

  it("shows a permission request the agent raises with no prompt in flight instead of cancelling it", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    await runPromptedTurn(
      providerThreadId,
      "then-unprompted-permission",
      executionOptions({ permissionMode: "accept-edits" }),
    );

    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded unprompted permission request",
    );
    expect(forwarded.params).toMatchObject({
      threadId: bbThreadId,
      payload: { kind: "approval" },
    });
    expect(threadEventsOfType("turn/started")).toHaveLength(2);

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: { decision: "allow_once", grantedPermissions: null },
      }),
    );
    await waitFor(
      () =>
        agentMessageTexts().includes("permission:allow") ? true : undefined,
      "agent's reaction to the approval",
    );
  });

  it("fails the agent's own turn when the agent exits during it", async () => {
    const readyFile = join(workspaceDir, "agent-ready");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_READY_FILE: readyFile },
    });
    await runPromptedTurn(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    trackedAgent(readyFile).kill("SIGKILL");
    await waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "failed agent turn",
    );
    expect(turnStatuses()).toEqual(["completed", "failed"]);
  });
});

describe("acp bridge: busy agents, restored sessions and stop reasons", () => {
  it("waits for a busy agent to go quiet and resends the prompt once", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_BUSY_PROMPTS: "1",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hello", mentions: [] }],
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();
      await waitFor(
        () => (loggedPrompts(promptLog).length === 1 ? true : undefined),
        "busy rejection",
      );
      expect(threadEventsOfType("turn/completed")).toEqual([]);

      await advanceBusyQuietTimer();
      expect(await waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });
      expect(loggedPrompts(promptLog)).toEqual(["hello", "hello"]);
      expect(agentMessageTexts()).toEqual(["echo:hello"]);
      expect(threadEventsOfType("turn/input/accepted")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails the turn with the agent's own error when it stays busy", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_BUSY_PROMPTS: "10",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hello", mentions: [] }],
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await waitFor(
          () =>
            loggedPrompts(promptLog).length === attempt ? true : undefined,
          `prompt attempt ${attempt}`,
        );
        if (attempt < 4) {
          await advanceBusyQuietTimer();
        }
      }
      expect(await waitForTurnCompleted()).toMatchObject({ status: "failed" });
      expect(loggedPrompts(promptLog)).toHaveLength(4);
      expect(JSON.stringify(threadEventsOfType("provider/error"))).toContain(
        "already processing",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  const lostSessionErrors = [
    {
      agent: "an agent using the ACP resource-not-found code",
      error: { code: -32002, message: "Resource not found" },
    },
    {
      agent: "OpenCode",
      error: {
        code: -32602,
        message: "Invalid params: session not found: ses_lost",
        data: { sessionId: "ses_lost" },
      },
    },
    {
      agent: "Copilot",
      error: { code: -32602, message: "Session ses_lost not found" },
    },
    {
      agent: "an agent nesting the detail",
      error: {
        code: -32603,
        message: "Internal error",
        data: { details: "Session ses_lost not found" },
      },
    },
    {
      agent: "Copilot with a stuck session lock",
      error: {
        code: -32603,
        message: "Internal error",
        data: {
          details:
            "session lock unavailable during is_session_generation_current: acquisition timed out",
        },
      },
    },
  ];

  function lostSessionAgentEnv(error: object): {
    envVars: Record<string, string>;
    launchCount: () => number;
    requestLog: string;
  } {
    const launchLog = join(workspaceDir, "launches.log");
    const requestLog = join(workspaceDir, "requests.log");
    return {
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify(error),
        FAKE_ACP_LOST_SESSION_FILE: join(workspaceDir, "lost-session"),
        FAKE_ACP_LAUNCH_LOG: launchLog,
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
      launchCount: () =>
        readFileSync(launchLog, "utf8").split("\n").filter(Boolean).length,
      requestLog,
    };
  }

  async function turnStatus(
    providerThreadId: string,
    input: unknown[],
  ): Promise<unknown> {
    const completedBefore = threadEventsOfType("turn/completed").length;
    const turnId = sendTurnRequest("turn/start", providerThreadId, { input });
    expect((await waitForResponse(turnId)).error).toBeUndefined();
    const completed = await waitFor(
      () => threadEventsOfType("turn/completed")[completedBefore],
      "next turn/completed thread event",
    );
    return completed["status"];
  }

  it.each(lostSessionErrors)(
    "rebuilds the session before the next turn after $agent reports it lost",
    async ({ error }) => {
      const agent = lostSessionAgentEnv(error);
      const { providerThreadId } = await startThread({
        envVars: agent.envVars,
      });
      const text = (value: string) => [
        { type: "text", text: value, mentions: [] },
      ];

      expect(await turnStatus(providerThreadId, text("first"))).toBe("failed");
      expect(await turnStatus(providerThreadId, text("second"))).toBe(
        "completed",
      );

      expect(agentMessageTexts()).toEqual(["echo:second"]);
      expect(agent.launchCount()).toBe(2);
      expect(
        loggedAcpRequests(agent.requestLog).filter(
          (request) => request.method === "session/load",
        ),
      ).toEqual([
        expect.objectContaining({
          params: expect.objectContaining({ sessionId: providerThreadId }),
        }),
      ]);
      expect(notifications("session/replaced")).toHaveLength(1);
      expect(notifications("session/replaced")[0]?.params).toMatchObject({
        providerThreadId,
        reason:
          "The ACP agent lost its session; the session was rebuilt before continuing.",
        contextLost: false,
      });
    },
  );

  it("rebuilds the session before the next turn after a compaction finds it lost", async () => {
    const agent = lostSessionAgentEnv(lostSessionErrors[1]!.error);
    const { providerThreadId } = await startThread({ envVars: agent.envVars });

    expect(await turnStatus(providerThreadId, compactCommandInput())).toBe(
      "failed",
    );
    expect(
      await turnStatus(providerThreadId, [
        { type: "text", text: "after compaction", mentions: [] },
      ]),
    ).toBe("completed");

    expect(agentMessageTexts()).toEqual(["echo:after compaction"]);
    expect(agent.launchCount()).toBe(2);
    expect(notifications("session/replaced")).toHaveLength(1);
  });

  it("keeps the session when a prompt fails for another reason", async () => {
    const agent = lostSessionAgentEnv({
      code: -32603,
      message: "Internal error",
      data: { details: "upstream model overloaded" },
    });
    const { providerThreadId } = await startThread({ envVars: agent.envVars });
    const text = (value: string) => [
      { type: "text", text: value, mentions: [] },
    ];

    expect(await turnStatus(providerThreadId, text("first"))).toBe("failed");
    expect(await turnStatus(providerThreadId, text("second"))).toBe("failed");

    expect(agent.launchCount()).toBe(1);
    expect(notifications("session/replaced")).toEqual([]);
  });

  it("restores a session with session/resume when the agent offers it, without replaying history", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    const envVars = {
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
    };
    const first = await startThread({ envVars });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      providerThreadId: first.providerThreadId,
    });
    expect((await waitForResponse(resumeId)).result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });

    const methods = loggedAcpRequests(requestLog).map(
      (request) => request.method,
    );
    expect(methods).toContain("session/resume");
    expect(methods).not.toContain("session/load");
    expect(threadEventsOfType("provider/warning")).toEqual([]);
  });

  it("reports a session as restorable when the agent offers only session/resume", async () => {
    const response = await startThreadResponse({
      FAKE_ACP_RESUME_SESSION: "1",
    });
    expect(response.result).toMatchObject({ sessionRestorable: true });
  });

  it("does not send the instructions again to a session the agent restored", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const envVars = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_PROMPT_LOG: promptLog,
    };
    const first = await startThread({ envVars, instructions: "Be terse." });
    await completeTurnWith(
      first.providerThreadId,
      "first",
      executionOptions({}),
    );
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Be terse.",
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      providerThreadId: first.providerThreadId,
    });
    expect((await waitForResponse(resumeId)).error).toBeUndefined();
    await completeTurnWith(
      first.providerThreadId,
      "second",
      executionOptions({}),
    );

    expect(loggedPrompts(promptLog)).toEqual([
      "<system_instructions>\nBe terse.\n</system_instructions>\nfirst",
      "second",
    ]);
  });

  it("sends the instructions again when the agent could not restore the session", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const envVars = { FAKE_ACP_PROMPT_LOG: promptLog };
    const first = await startThread({ envVars, instructions: "Be terse." });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Be terse.",
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
      providerThreadId: first.providerThreadId,
    });
    const resumed = await waitForResponse(resumeId);
    const resumedProviderThreadId = providerThreadIdOf(resumed);
    bbThreadIdByProviderThreadId.set(resumedProviderThreadId, first.bbThreadId);
    await completeTurnWith(
      resumedProviderThreadId,
      "second",
      executionOptions({}),
    );

    expect(loggedPrompts(promptLog)).toEqual([
      "<system_instructions>\nBe terse.\n</system_instructions>\nsecond",
    ]);
  });

  it.each([
    {
      prompted: false,
      expected:
        "<system_instructions>\nBe terse.\n</system_instructions>\nfirst",
    },
    { prompted: true, expected: "first" },
    { prompted: undefined, expected: "first" },
  ])(
    "sends the instructions to a restored session only when it was never prompted (prompted: $prompted)",
    async ({ prompted, expected }) => {
      const promptLog = join(workspaceDir, "prompts.log");
      const envVars = {
        FAKE_ACP_RESUME_SESSION: "1",
        FAKE_ACP_PROMPT_LOG: promptLog,
      };
      const first = await startThread({ envVars, instructions: "Be terse." });
      await stopThread(first.providerThreadId);

      const resumeId = sendRequest("thread/resume", {
        threadId: first.bbThreadId,
        cwd: workspaceDir,
        instructionMode: "append",
        options: executionOptions({
          instructions: "Be terse.",
          providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
        }),
        providerThreadId: first.providerThreadId,
        ...(prompted === undefined ? {} : { providerThreadPrompted: prompted }),
      });
      expect((await waitForResponse(resumeId)).result).toMatchObject({
        providerThreadId: first.providerThreadId,
      });
      await completeTurnWith(
        first.providerThreadId,
        "first",
        executionOptions({}),
      );

      expect(loggedPrompts(promptLog)).toEqual([expected]);
    },
  );

  it("does not send the instructions to a restored unprompted session that got them as its system prompt", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const envVars = {
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_SYSTEM_PROMPT: "1",
      FAKE_ACP_PROMPT_LOG: promptLog,
    };
    const first = await startThread({
      dialectId: "fx",
      envVars,
      instructions: "Be terse.",
    });
    await stopThread(first.providerThreadId);

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Be terse.",
        providerOptions: {
          acpDialect: "fx",
          acpLaunchSpec: acpLaunchSpec({ envVars }),
        },
      }),
      providerThreadId: first.providerThreadId,
      providerThreadPrompted: false,
    });
    expect((await waitForResponse(resumeId)).error).toBeUndefined();
    await completeTurnWith(
      first.providerThreadId,
      "first",
      executionOptions({}),
    );

    expect(loggedPrompts(promptLog)).toEqual(["first"]);
  });

  it("keeps the instructions when the session is rebuilt before its first prompt", async () => {
    const promptLog = join(workspaceDir, "prompts.log");
    const envVars = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_PROMPT_LOG: promptLog,
    };
    const { providerThreadId } = await startThread({
      envVars,
      instructions: "Be terse.",
    });

    await completeTurnWith(
      providerThreadId,
      "first",
      executionOptions({
        envVars: { EXTRA_ENV: "1" },
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
    );

    expect(notifications("session/replaced")).toHaveLength(1);
    expect(loggedPrompts(promptLog)).toEqual([
      "<system_instructions>\nBe terse.\n</system_instructions>\nfirst",
    ]);
  });

  it.each([
    ["max_tokens", "The agent stopped at its output limit"],
    ["refusal", "The agent declined to continue"],
    ["paused_by_vendor", "The agent stopped the turn"],
  ])(
    "ends a turn that stops with %s as completed with a notice",
    async (stopReason, summary) => {
      const { providerThreadId } = await startThread();
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [
          { type: "text", text: `stop-reason:${stopReason}`, mentions: [] },
        ],
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();
      expect(await waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });
      expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
        summary,
      });
    },
  );
});

describe("acp bridge: questions the agent asks", () => {
  it("tells the agent it can ask form questions", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    await startThread({ envVars: { FAKE_ACP_REQUEST_LOG: requestLog } });
    const initialize = loggedAcpRequests(requestLog).find(
      (request) => request.method === "initialize",
    );
    expect(initialize?.params?.["clientCapabilities"]).toMatchObject({
      elicitation: { form: {} },
    });
  });

  it("tells the agent it shows session compaction updates", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    await startThread({ envVars: { FAKE_ACP_REQUEST_LOG: requestLog } });
    const initialize = loggedAcpRequests(requestLog).find(
      (request) => request.method === "initialize",
    );
    expect(initialize?.params?.["clientCapabilities"]).toMatchObject({
      session: { compaction: {} },
    });
  });

  it.each([
    {
      name: "answers",
      answers: {
        indent: { selected: ["spaces"] },
        langs: { selected: ["Rust"], freeText: "Zig" },
      },
      reply: {
        outcome: "accepted",
        answers: {
          "Tabs or spaces?": "spaces",
          "Which languages?": "Rust, Zig",
        },
      },
    },
    {
      name: "skips every question",
      answers: {},
      reply: { outcome: "cancelled" },
    },
  ])(
    "asks Grok Build's own question as a user question and $name",
    async ({ answers, reply }) => {
      const { bbThreadId, providerThreadId } = await startThread({
        dialectId: "grok",
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "ask-grok-question", mentions: [] }],
      });
      await waitForResponse(turnId);

      const forwarded = await waitFor(
        () =>
          output.messages.find(
            (message) =>
              message.method === "interaction/request" &&
              message.id !== undefined,
          ),
        "forwarded question",
      );
      expect(forwarded.params).toMatchObject({
        threadId: bbThreadId,
        payload: {
          kind: "user_question",
          questions: [
            {
              id: "indent",
              prompt: "Tabs or spaces?",
              multiSelect: false,
              allowFreeText: true,
              options: [
                { value: "tabs", label: "tabs" },
                {
                  value: "spaces",
                  label: "spaces",
                  description: "Four of them",
                },
              ],
            },
            {
              id: "langs",
              prompt: "Which languages?",
              multiSelect: true,
              options: [{ value: "Rust" }, { value: "Go" }],
            },
          ],
        },
      });

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: forwarded.id,
          result: { kind: "user_answer", answers },
        }),
      );
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain(
        `grok-question:${JSON.stringify(reply)}`,
      );
    },
  );

  it("refuses Grok Build's question method for an agent of another dialect", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-grok-question", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();
    expect(
      agentMessageTexts().some((text) =>
        text.startsWith('grok-question:{"error":'),
      ),
    ).toBe(true);
  });

  it("shows a form question as a user question and returns typed answers to the agent", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-form", mentions: [] }],
    });
    await waitForResponse(turnId);

    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded question",
    );
    expect(forwarded.params).toMatchObject({
      threadId: bbThreadId,
      payload: {
        kind: "user_question",
        questions: [
          {
            id: "strategy",
            prompt: "How should I proceed?\n\nStrategy",
            options: [{ value: "conservative" }, { value: "balanced" }],
          },
          { id: "dryRun", options: [{ value: "true" }, { value: "false" }] },
        ],
      },
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: {
          kind: "user_answer",
          answers: {
            strategy: { selected: ["balanced"] },
            dryRun: { selected: ["true"] },
          },
        },
      }),
    );
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain(
      'elicitation:{"action":"accept","content":{"strategy":"balanced","dryRun":true}}',
    );
  });

  it.each([
    {
      convention: "omp",
      companion: "choice__other",
      typedContent: { choice__other: "c" },
    },
    {
      convention: "droid",
      companion: "choice_other",
      typedContent: { choice: "other", choice_other: "c" },
    },
  ])(
    "folds the $convention Other companion into its choice (#6031, #6131)",
    async ({ convention, companion, typedContent }) => {
      const { providerThreadId } = await startThread();
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [
          { type: "text", text: `ask-form-other-${convention}`, mentions: [] },
        ],
      });
      await waitForResponse(turnId);
      const forwarded = await waitFor(
        () =>
          output.messages.find(
            (message) =>
              message.method === "interaction/request" &&
              message.id !== undefined,
          ),
        "forwarded question",
      );
      expect(forwarded.params).toMatchObject({
        payload: {
          questions: [
            {
              id: "choice",
              options: [{ value: "a" }, { value: "b" }],
              allowFreeText: true,
            },
          ],
        },
      });
      expect(JSON.stringify(forwarded.params)).not.toContain(companion);
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: forwarded.id,
          result: {
            kind: "user_answer",
            answers: { choice: { selected: [], freeText: "c" } },
          },
        }),
      );
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain(
        `elicitation:${JSON.stringify({ action: "accept", content: typedContent })}`,
      );
    },
  );

  it("answers a form it cannot show with an error that says why (#6266)", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-form-too-large", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain(
      'elicitation:{"error":"Error: The user did not answer: bb could not show the question (bb shows at most 10 questions and this form has 11)."}',
    );
    expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: "bb answered the agent without you",
      details:
        "bb answered the agent with an error because it could not show the question: bb shows at most 10 questions and this form has 11.",
    });
    expect(
      output.messages.filter(
        (message) => message.method === "interaction/request",
      ),
    ).toEqual([]);
  });

  it("answers a pending question with cancel when the turn is stopped", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-form", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitFor(
      () =>
        output.messages.find(
          (message) => message.method === "interaction/request",
        ),
      "forwarded question",
    );

    await stopThread(providerThreadId);
    await waitFor(
      () =>
        readFileSync(requestLog, "utf8").includes(
          '{"elicitationResult":{"action":"cancel"}}',
        )
          ? true
          : undefined,
      "cancel answer reaching the agent",
    );
  });
});

describe("acp bridge: live session state", () => {
  function threadStates(kind: string): unknown[] {
    return threadEventsOfType("thread/extensionState/updated")
      .filter((event) => event.kind === kind)
      .map((event) => event.payload);
  }

  it("publishes the agent's slash commands once per distinct list", async () => {
    const { providerThreadId } = await startThread();
    await completeTurnWith(
      providerThreadId,
      "advertise-commands",
      executionOptions({}),
    );
    expect(threadStates("bb/provider-commands")).toEqual([
      {
        commands: [
          { name: "review", description: "Review the current diff" },
          { name: "web", description: "Search the web", inputHint: "query" },
        ],
      },
    ]);
  });

  function setConfigRequests(requestLog: string): unknown[] {
    return loggedAcpRequests(requestLog)
      .filter((request) => request.method === "session/set_config_option")
      .map((request) => request.params);
  }

  it("publishes the session's own options and leaves the model and reasoning to bb's pickers", async () => {
    await startThread({ envVars: { FAKE_ACP_SESSION_OPTIONS: "1" } });
    expect(threadStates("bb/session-options")).toEqual([
      {
        options: [
          {
            id: "approach",
            label: "Approach",
            description: "How the agent works on a task",
            category: "mode",
            type: "select",
            value: "build",
            values: [
              { id: "build", label: "Build" },
              { id: "plan", label: "Plan", description: "Read only" },
            ],
          },
          { id: "web", label: "Web search", type: "boolean", value: false },
        ],
      },
    ]);
  });

  it("lists the agent's options on every model before any thread exists, whichever way the models were found", async () => {
    const expected = [
      {
        id: "approach",
        label: "Approach",
        description: "How the agent works on a task",
        category: "mode",
        type: "select",
        value: "build",
        values: [
          { id: "build", label: "Build" },
          { id: "plan", label: "Plan", description: "Read only" },
        ],
      },
      { id: "web", label: "Web search", type: "boolean", value: false },
    ];
    const optionsOf = async (id: number) =>
      (
        (await waitForResponse(id)).result as {
          models: { id: string; sessionOptions?: unknown }[];
        }
      ).models.map((model) => model.sessionOptions);

    const fromSession = await optionsOf(
      sendModelList({ envVars: { FAKE_ACP_SESSION_OPTIONS: "1" } }),
    );
    expect(fromSession).toEqual([expected]);

    const fromListCommand = await optionsOf(
      sendModelList({
        modelLines: "alpha - Alpha\nbeta - Beta",
        envVars: { FAKE_ACP_SESSION_OPTIONS: "1" },
      }),
    );
    expect(fromListCommand).toEqual([expected, expected]);

    const none = await optionsOf(sendModelList({}));
    expect(none).toEqual([undefined]);
  }, 20_000);

  it("asks the agent for its models and options in the workspace bb names", async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "bb-acp-project-"));
    try {
      const sessionCwds = async (
        requestLog: string,
        cwd: string | undefined,
      ): Promise<unknown[]> => {
        await waitForResponse(
          sendModelList({
            ...(cwd === undefined ? {} : { cwd }),
            envVars: {
              FAKE_ACP_SESSION_OPTIONS: "1",
              FAKE_ACP_REQUEST_LOG: requestLog,
            },
          }),
        );
        return loggedAcpRequests(requestLog)
          .filter((request) => request.method === "session/new")
          .map((request) => request.params?.cwd);
      };

      expect(
        await sessionCwds(join(workspaceDir, "project.jsonl"), projectDir),
      ).toEqual([projectDir]);
      expect(
        await sessionCwds(
          join(workspaceDir, "missing.jsonl"),
          join(projectDir, "gone"),
        ),
      ).toEqual([process.cwd()]);
      expect(
        await sessionCwds(join(workspaceDir, "none.jsonl"), undefined),
      ).toEqual([process.cwd()]);

      const listCwdLog = join(workspaceDir, "list-cwd.txt");
      await waitForResponse(
        sendModelList({
          cwd: projectDir,
          modelLines: "alpha - Alpha",
          envVars: { FAKE_ACP_MODEL_LIST_CWD_LOG: listCwdLog },
        }),
      );
      expect(realpathSync(readFileSync(listCwdLog, "utf8"))).toBe(
        realpathSync(projectDir),
      );
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("deletes the session it opened to read an agent's options when the agent can delete sessions", async () => {
    const methodsFor = async (
      requestLog: string,
      envVars: Record<string, string>,
    ): Promise<LoggedAcpRequest[]> => {
      await waitForResponse(
        sendModelList({
          envVars: { ...envVars, FAKE_ACP_REQUEST_LOG: requestLog },
        }),
      );
      return loggedAcpRequests(requestLog).filter(
        (request) =>
          request.method === "session/new" ||
          request.method === "session/delete",
      );
    };

    const deleting = await methodsFor(join(workspaceDir, "delete.jsonl"), {
      FAKE_ACP_SESSION_OPTIONS: "1",
      FAKE_ACP_DELETE_SESSION: "1",
    });
    expect(deleting.map((request) => request.method)).toEqual([
      "session/new",
      "session/delete",
    ]);
    expect(deleting[1]?.params?.sessionId).toMatch(/^fake-sess-/u);

    const withModels = await methodsFor(
      join(workspaceDir, "delete-models.jsonl"),
      { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_DELETE_SESSION: "1" },
    );
    expect(withModels.map((request) => request.method)).toEqual([
      "session/new",
      "session/delete",
    ]);

    const unsupported = await methodsFor(join(workspaceDir, "keep.jsonl"), {
      FAKE_ACP_SESSION_OPTIONS: "1",
    });
    expect(unsupported.map((request) => request.method)).toEqual([
      "session/new",
    ]);
  }, 20_000);

  it("deletes its discovery session through opencode's own CLI when the agent cannot delete sessions over ACP", async () => {
    const discover = async (
      deleteLog: string,
      launch: AgentLaunchArgs,
    ): Promise<void> => {
      await waitForResponse(
        sendModelList({
          ...launch,
          envVars: {
            ...launch.envVars,
            FAKE_ACP_SESSION_DELETE_LOG: deleteLog,
            FAKE_ACP_MODEL_CONFIG: "1",
            FAKE_ACP_LATE_MODEL: "fake/late",
            FAKE_ACP_LATE_MODEL_DELAY_MS: "0",
          },
        }),
      );
    };
    const acpAgent = {
      command: process.execPath,
      args: [FAKE_AGENT_PATH, "acp"],
    };
    const otherAgentLog = join(workspaceDir, "cli-delete-other-agent.log");
    const otherArgsLog = join(workspaceDir, "cli-delete-other-args.log");
    const overAcpLog = join(workspaceDir, "cli-delete-over-acp.log");
    const opencodeLog = join(workspaceDir, "cli-delete-opencode.log");

    await discover(otherAgentLog, { agent: acpAgent });
    await discover(otherArgsLog, { dialectId: "opencode" });
    await discover(overAcpLog, {
      dialectId: "opencode",
      agent: acpAgent,
      envVars: { FAKE_ACP_DELETE_SESSION: "1" },
    });
    await discover(opencodeLog, { dialectId: "opencode", agent: acpAgent });

    const deleted = await waitFor(
      () =>
        existsSync(opencodeLog) ? readFileSync(opencodeLog, "utf8") : undefined,
      "opencode session delete",
    );
    expect(deleted).toMatch(/^fake-sess-\d+\n$/u);
    expect(
      [otherAgentLog, otherArgsLog, overAcpLog].filter((log) =>
        existsSync(log),
      ),
    ).toEqual([]);
  }, 20_000);

  it("publishes no session options for an agent whose only options are its model and thought level", async () => {
    await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      model: "fake/strong",
      reasoningLevel: "high",
    });
    expect(threadStates("bb/session-options")).toEqual([]);
  });

  it("applies requested session options before the prompt and does not repeat a value the session already has", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });
    const sessionOptions = {
      approach: "plan",
      web: true,
      absent: "anything",
    };

    await completeTurnWith(providerThreadId, "hello", {
      ...executionOptions({}),
      sessionOptions,
    });

    const sessionId = providerThreadId;
    expect(setConfigRequests(requestLog)).toEqual([
      { sessionId, configId: "approach", value: "plan" },
      { sessionId, configId: "web", type: "boolean", value: true },
    ]);
    const requests = loggedAcpRequests(requestLog).map(
      (request) => request.method,
    );
    expect(requests.lastIndexOf("session/set_config_option")).toBeLessThan(
      requests.indexOf("session/prompt"),
    );
    expect(threadStates("bb/session-options").at(-1)).toMatchObject({
      options: [
        { id: "approach", value: "plan" },
        { id: "web", value: true },
      ],
    });

    await completeTurnWith(providerThreadId, "again", {
      ...executionOptions({}),
      sessionOptions,
    });
    expect(setConfigRequests(requestLog)).toHaveLength(2);
  });

  it("never sends a value the option does not offer", async () => {
    const requestLog = join(workspaceDir, "requests.log");
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    await completeTurnWith(providerThreadId, "hello", {
      ...executionOptions({}),
      sessionOptions: { approach: "yolo", web: "true" },
    });

    expect(setConfigRequests(requestLog)).toEqual([]);
  });

  it("warns and keeps the agent's value when the agent rejects a requested option", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_SESSION_OPTION_REJECTED_VALUE: "plan",
      },
    });

    await completeTurnWith(providerThreadId, "hello", {
      ...executionOptions({}),
      sessionOptions: { approach: "plan" },
    });

    expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: "The agent did not apply Approach",
      details: expect.stringContaining("approach unavailable: plan"),
    });
    expect(threadStates("bb/session-options").at(-1)).toMatchObject({
      options: [{ id: "approach", value: "build" }, { id: "web" }],
    });
  });

  it("spells out bb skill commands the agent did not advertise, wherever they appear, so the agent does not swallow them as unknown commands", async () => {
    expect(
      (
        await waitForResponse(
          sendRequest("skills/configure", {
            roots: [
              {
                id: "root_bb",
                path: "/staged/acp-skills",
                skills: [
                  { name: "example-skill", description: "Example." },
                  { name: "deploy", description: "Ship the app." },
                  { name: "review", description: "bb review." },
                ],
              },
            ],
          }),
        )
      ).error,
    ).toBeUndefined();
    try {
      const promptLog = join(workspaceDir, "prompts.log");
      const { providerThreadId } = await startThread({
        envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
      });
      const command = (name: string, start: number) => ({
        start,
        end: start + name.length + 1,
        resource: {
          kind: "command",
          trigger: "/",
          name,
          source: "skill",
          origin: "user",
          label: name,
          argumentHint: null,
        },
      });
      const run = async (input: unknown[]) => {
        const completedBefore = threadEventsOfType("turn/completed").length;
        await waitForResponse(
          sendTurnRequest("turn/start", providerThreadId, { input }),
        );
        await waitFor(
          () =>
            threadEventsOfType("turn/completed").length > completedBefore
              ? true
              : undefined,
          "turn completion",
        );
      };
      const text = (value: string, mentions: unknown[]) => ({
        type: "text",
        text: value,
        mentions,
      });

      await run([
        text("/example-skill summarize the repo", [
          command("example-skill", 0),
        ]),
      ]);
      await run([
        text("first /deploy, then /example-skill", [
          command("deploy", 6),
          command("example-skill", 20),
        ]),
      ]);
      await run([
        text("/native-only go", [command("native-only", 0)]),
        text("and /deploy", [command("deploy", 4)]),
      ]);
      await run([text("/deploy", [{ ...command("deploy", 0), end: 5 }])]);
      await run([text("advertise-commands", [])]);
      await run([
        text("/review this and /deploy", [
          command("review", 0),
          command("deploy", 17),
        ]),
      ]);

      expect(
        loggedPrompts(promptLog).map((prompt) =>
          prompt.replace(
            /^<system_instructions>[\s\S]*?<\/system_instructions>\n/u,
            "",
          ),
        ),
      ).toEqual([
        'Use the bb skill "example-skill": summarize the repo',
        'first Use the bb skill "deploy", then Use the bb skill "example-skill"',
        '/native-only go\nand Use the bb skill "deploy"',
        "/deploy",
        "advertise-commands",
        '/review this and Use the bb skill "deploy"',
      ]);
    } finally {
      await waitForResponse(sendRequest("skills/configure", { roots: [] }));
    }
  });

  it("publishes nothing for an agent with no commands or options", async () => {
    const { providerThreadId } = await startThread();
    await completeTurnWith(providerThreadId, "hello", executionOptions({}));
    expect(threadEventsOfType("thread/extensionState/updated")).toEqual([]);
  });

  it("honors thread/stop while turn/start is rebuilding a session without leaking an orphan session or sending a prompt", async () => {
    const launchLog = join(workspaceDir, "rebuild-launch.log");
    const promptLog = join(workspaceDir, "rebuild-prompt.log");
    const baseEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_SESSION_NEW_DELAY_MS: "400",
      FAKE_ACP_LAUNCH_LOG: launchLog,
      FAKE_ACP_PROMPT_LOG: promptLog,
    };
    const baseSpec = acpLaunchSpec({ envVars: baseEnv });
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      envVars: { ...baseEnv, REBUILD_TRIGGER: "v1" },
    });

    const rebuiltOptions = executionOptions({
      permissionMode: "accept-edits",
      envVars: { ...baseEnv, REBUILD_TRIGGER: "v2" },
      providerOptions: { acpLaunchSpec: baseSpec },
    });
    const firstTurnId = sendTurnRequest("turn/start", providerThreadId, {
      clientRequestId: "creq_2222222222",
      input: [{ type: "text", text: "first-after-rebuild", mentions: [] }],
      options: rebuiltOptions,
    });

    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadId,
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    expect((await waitForResponse(stopId)).result).toEqual({ ok: true });

    const firstResponse = await waitForResponse(firstTurnId);
    expect(firstResponse.error).toBeDefined();

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 600));
    expect(loggedPrompts(promptLog)).toEqual([]);
    const postStopTurn = await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        clientRequestId: "creq_4444444444",
        input: [{ type: "text", text: "must-not-run", mentions: [] }],
        options: rebuiltOptions,
      }),
    );
    expect(postStopTurn.error?.message).toBe("No active ACP session");
  });

  it("rejects concurrent turn/start while sessionOptions are being applied asynchronously", async () => {
    const promptLog = join(workspaceDir, "opts-prompt.log");
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    });
    const opts = {
      ...executionOptions({}),
      sessionOptions: { approach: "plan" },
    };
    const firstTurnId = sendTurnRequest("turn/start", providerThreadId, {
      clientRequestId: "creq_5555555555",
      input: [{ type: "text", text: "hang", mentions: [] }],
      options: opts,
    });
    const secondTurnId = sendTurnRequest("turn/start", providerThreadId, {
      clientRequestId: "creq_6666666666",
      input: [{ type: "text", text: "concurrent-second", mentions: [] }],
      options: opts,
    });
    const secondResponse = await waitForResponse(secondTurnId);
    expect(secondResponse.error?.message).toBe("A turn is already active");
    expect((await waitForResponse(firstTurnId)).error).toBeUndefined();
    await stopThread(providerThreadId);
  });

  it("withdraws an open permission request or question when its prompt fails", async () => {
    const cases = [
      {
        label: "permission",
        promptText: "permission-then-prompt-error",
        expectedError: "Injected prompt failure after permission request",
        expectedAgentLog:
          '{"permissionResult":{"outcome":{"outcome":"cancelled"}}}',
      },
      {
        label: "elicitation",
        promptText: "elicitation-then-prompt-error",
        expectedError: "Injected prompt failure after elicitation request",
        expectedAgentLog: '{"elicitationResult":{"action":"cancel"}}',
      },
    ] as const;

    for (const testCase of cases) {
      const requestLog = join(workspaceDir, `${testCase.label}-err.log`);
      const { providerThreadId } = await startThread({
        permissionMode: "accept-edits",
        envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
      });
      const baseErrorCount = notifications("error").length;
      const baseInteractionCount = output.messages.filter(
        (message) => message.method === "interaction/request",
      ).length;

      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: testCase.promptText, mentions: [] }],
        options: executionOptions({ permissionMode: "accept-edits" }),
      });
      expect((await waitForResponse(turnId)).error).toBeUndefined();

      const forwarded = await waitFor(() => {
        const interactions = output.messages.filter(
          (message) => message.method === "interaction/request",
        );
        return interactions.length > baseInteractionCount
          ? interactions.at(-1)
          : undefined;
      }, `forwarded ${testCase.label} interaction/request`);

      await waitFor(
        () =>
          notifications("error")
            .slice(baseErrorCount)
            .find((message) =>
              String(
                (message.params as { message?: unknown } | undefined)
                  ?.message ?? "",
              ).includes(testCase.expectedError),
            ),
        `prompt failure error notification for ${testCase.label}`,
      );
      await waitFor(
        () =>
          existsSync(requestLog) &&
          readFileSync(requestLog, "utf8").includes(testCase.expectedAgentLog)
            ? true
            : undefined,
        `cancelled ${testCase.label} response reaching agent`,
      );

      expect(
        notifications("notifications/cancelled").map(
          (message) => message.params,
        ),
      ).toContainEqual({ requestId: forwarded.id });
      await stopThread(providerThreadId);
    }
  });
});

describe("acp bridge: stopping a thread while its session is being set up", () => {
  const permissionCli = {
    full: ["--full"],
    workspaceWrite: ["--workspace"],
    insertAfterArgs: 1,
  };

  function requestStop(
    threadId: string,
    intent: "interrupt" | "release" = "interrupt",
  ): number {
    return sendRequest("thread/stop", {
      threadId,
      providerThreadId: threadId,
      intent,
      activeTurnId: null,
    });
  }

  function requestStart(
    threadId: string,
    options: Record<string, unknown>,
  ): number {
    return sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options,
    });
  }

  function textInput(text: string): unknown[] {
    return [{ type: "text", text, mentions: [] }];
  }

  function gateNextAgentKill() {
    const reached = createDeferredPromise<void>();
    const gate = createDeferredPromise<void>();
    const create = agentConnection.createAcpAgentConnection;
    const spy = vi
      .spyOn(agentConnection, "createAcpAgentConnection")
      .mockImplementationOnce((options) => {
        const connection = create(options);
        const kill = connection.kill.bind(connection);
        connection.kill = async () => {
          reached.resolve();
          await gate.promise;
          await kill();
        };
        return connection;
      });
    onTestFinished(() => {
      gate.resolve();
      spy.mockRestore();
    });
    return { reached: reached.promise, open: () => gate.resolve() };
  }

  async function steerIntoRebuild(
    envVars: Record<string, string>,
    kill?: ReturnType<typeof gateNextAgentKill>,
  ) {
    const requestLog = join(workspaceDir, "replacement.jsonl");
    const thread = await startThread({ permissionCli });
    await waitForResponse(
      sendTurnRequest("turn/start", thread.providerThreadId, {
        input: textInput("hang"),
      }),
    );
    await waitForResponse(
      sendTurnRequest("turn/steer", thread.providerThreadId, {
        expectedTurnId: "turn-1",
        clientRequestId: "creq_bcdefghjkm",
        input: textInput("steered"),
        options: executionOptions({
          permissionMode: "accept-edits",
          envVars: { ...envVars, FAKE_ACP_REQUEST_LOG: requestLog },
        }),
      }),
    );
    const methods = () =>
      loggedAcpRequests(requestLog).flatMap((request) => request.method ?? []);
    if (kill) {
      await kill.reached;
    } else {
      await waitFor(
        () => (methods().includes("session/new") ? true : undefined),
        "the replacement session",
      );
    }
    return { ...thread, methods, requestLog };
  }

  function acceptedRequestIds(): unknown[] {
    return threadEventsOfType("turn/input/accepted").map(
      (event) => event.clientRequestId,
    );
  }

  it("fails a thread/start that was stopped before its agent launched", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const launchLog = join(workspaceDir, "launches.log");
    const threadId = "thread-stopped-before-launch";
    const start = requestStart(
      threadId,
      executionOptions({
        model: "pinme",
        reasoningLevel: "xhigh",
        providerOptions: launchProviderOptions({
          agent: { command: FAKE_AGENT_PATH, args: [] },
          modelListArgs: ["--list-models", "--stopped-before-launch"],
          selectFlag: "--model",
          envVars: {
            FAKE_ACP_LAUNCH_LOG: launchLog,
            FAKE_ACP_MODEL_LINES:
              "pinme - Pin Me\npinme-extra-high - Pin Me Extra High",
          },
        }),
      }),
    );
    expect((await waitForResponse(requestStop(threadId))).result).toEqual({
      ok: true,
    });
    expect((await waitForResponse(start)).error?.message).toMatch(/released/u);
    expect(existsSync(launchLog)).toBe(false);
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("keeps only the later of two thread/start requests that overlap before launch", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const launchLog = join(workspaceDir, "launches.log");
    const threadId = "thread-overlapping-starts";
    const options = executionOptions({
      model: "pinme",
      reasoningLevel: "xhigh",
      providerOptions: launchProviderOptions({
        agent: { command: FAKE_AGENT_PATH, args: [] },
        modelListArgs: ["--list-models", "--overlapping-starts"],
        selectFlag: "--model",
        envVars: {
          FAKE_ACP_LAUNCH_LOG: launchLog,
          FAKE_ACP_MODEL_LINES:
            "pinme - Pin Me\npinme-extra-high - Pin Me Extra High",
        },
      }),
    });
    const first = requestStart(threadId, options);
    const second = requestStart(threadId, options);
    expect((await waitForResponse(second)).error).toBeUndefined();
    expect((await waitForResponse(first)).error?.message).toMatch(/released/u);
    expect(readFileSync(launchLog, "utf8").trim().split("\n")).toHaveLength(1);
    expect(notifications("thread/identity")).toHaveLength(1);
  });

  it.each(["interrupt", "release"] as const)(
    "ends a turn that is moving to a new agent when thread/stop %s arrives",
    async (intent) => {
      const { bbThreadId, providerThreadId, methods } = await steerIntoRebuild({
        FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
      });
      const stop = await waitForResponse(requestStop(bbThreadId, intent));
      expect(stop.result).toEqual({ ok: true });
      const boundaries = output.messages.filter((message) =>
        deltaKindsOf(message).includes("turn.boundary"),
      );
      if (intent === "interrupt") {
        expect(
          boundaries.map((message) => output.messages.indexOf(message)),
        ).toEqual([expect.any(Number)]);
        expect(threadEventsOfType("turn/completed")).toMatchObject([
          { status: "interrupted" },
        ]);
      } else {
        expect(boundaries).toEqual([]);
      }
      await new Promise((resolveTick) => realSetTimeout(resolveTick, 300));
      expect(output.messages.indexOf(stop)).toBe(output.messages.length - 1);
      expect(notifications("error")).toEqual([]);
      expect(notifications("session/replaced")).toEqual([]);
      expect(acceptedRequestIds()).toEqual([CLIENT_REQUEST_ID]);
      expect(methods()).not.toContain("session/prompt");
      const late = sendTurnRequest("turn/start", providerThreadId, {
        input: textInput("late"),
      });
      expect((await waitForResponse(late)).error?.message).toBe(
        "No active ACP session",
      );
    },
  );

  it("answers thread/stop only after the agent a rebuild replaces is gone", async () => {
    const kill = gateNextAgentKill();
    const { bbThreadId } = await steerIntoRebuild({}, kill);
    const stop = requestStop(bbThreadId);
    await new Promise((resolveTick) => realSetTimeout(resolveTick, 50));
    expect(findResponse(stop)).toBeUndefined();
    kill.open();
    expect((await waitForResponse(stop)).result).toEqual({ ok: true });
  });

  it("does not refuse the first turn of a restarted thread because a stopped turn/start is still unwinding", async () => {
    const kill = gateNextAgentKill();
    const { bbThreadId, providerThreadId } = await startThread({
      permissionCli,
    });
    const stopped = sendTurnRequest("turn/start", providerThreadId, {
      clientRequestId: "creq_bcdefghjkm",
      input: textInput("stopped"),
      options: executionOptions({ permissionMode: "accept-edits" }),
    });
    await kill.reached;
    const stop = requestStop(bbThreadId, "release");
    const start = requestStart(
      bbThreadId,
      executionOptions({ providerOptions: launchProviderOptions({}) }),
    );
    kill.open();
    const restarted = providerThreadIdOf(await waitForResponse(start));
    await completeTurnWith(restarted, "fresh", executionOptions({}));
    expect((await waitForResponse(stop)).result).toEqual({ ok: true });
    expect((await waitForResponse(stopped)).error).toBeDefined();
    expect(acceptedRequestIds()).toEqual([CLIENT_REQUEST_ID]);
    expect(agentMessageTexts()).toEqual(["echo:fresh"]);
  });

  it("opens no turn when thread/stop arrives while turn/start applies session options", async () => {
    const requestLog = join(workspaceDir, "requests.jsonl");
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });
    const turn = sendTurnRequest("turn/start", providerThreadId, {
      input: textInput("stopped"),
      options: {
        ...executionOptions({}),
        sessionOptions: { approach: "plan" },
      },
    });
    const stop = requestStop(bbThreadId);
    expect((await waitForResponse(stop)).result).toEqual({ ok: true });
    expect((await waitForResponse(turn)).error).toBeDefined();
    expect(threadEventsOfType("turn/started")).toEqual([]);
    expect(
      loggedAcpRequests(requestLog).map((request) => request.method),
    ).not.toContain("session/prompt");
  });

  it("keeps a steer that arrives while the turn moves to a new agent, behind the one that moved it", async () => {
    const { providerThreadId, requestLog } = await steerIntoRebuild({
      FAKE_ACP_SESSION_NEW_DELAY_MS: "400",
    });
    const late = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_cdefghjkmn",
      input: textInput("late"),
      options: executionOptions({ permissionMode: "accept-edits" }),
    });
    expect((await waitForResponse(late)).error).toBeUndefined();
    const competing = sendTurnRequest("turn/start", providerThreadId, {
      clientRequestId: "creq_defghjkmnp",
      input: textInput("competing"),
    });
    expect((await waitForResponse(competing)).error?.message).toBe(
      "A turn is already active",
    );
    expect(await waitForTurnCompleted()).toMatchObject({ status: "completed" });
    expect(acceptedRequestIds()).toEqual([
      CLIENT_REQUEST_ID,
      "creq_bcdefghjkm",
      "creq_cdefghjkmn",
    ]);
    const sent = loggedAcpRequests(requestLog).flatMap((request) =>
      request.method === "session/prompt"
        ? [JSON.stringify(request.params)]
        : [],
    );
    expect(sent.join("").match(/"text":"late"/gu)).toHaveLength(1);
    expect(sent.join("")).not.toContain("competing");
  });

  it("ends the turn as interrupted before it answers thread/stop when the agent fails the cancelled prompt", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      envVars: { FAKE_ACP_CANCEL_ERROR: "1" },
    });
    await waitForResponse(
      sendTurnRequest("turn/start", providerThreadId, {
        input: textInput("hang"),
      }),
    );
    const stop = await waitForResponse(requestStop(bbThreadId));
    const boundary = output.messages.findIndex((message) =>
      deltaKindsOf(message).includes("turn.boundary"),
    );
    expect(boundary).toBeGreaterThan(-1);
    expect(boundary).toBeLessThan(output.messages.indexOf(stop));
    expect(threadEventsOfType("turn/completed")).toMatchObject([
      { status: "interrupted" },
    ]);
    expect(notifications("error")).toEqual([]);
  });
});
