import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBridgeJsonRpcTestHarness } from "@get-bb/plugin/provider-bridge/testing";
import type { JsonValue } from "@get-bb/plugin/provider-bridge";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_deferred_tools";
const CODEX_THREAD_ID = "codex-thread";
const OPTIONS = { ...FULL_ACCESS_SESSION_OPTIONS, model: "gpt-5.5" };
const LISTED_MODELS = {
  data: [{ id: "gpt-5.5", model: "gpt-5.5", displayName: "GPT-5.5" }],
};
const PRESENTATION = {
  label: { pending: "Starting workflow", completed: "Started workflow" },
  icon: { glyph: "Workflow" },
};
const TOOLS: JsonValue = [
  {
    name: "bb_ask",
    description: "Ask the person",
    inputSchema: { type: "object" },
    alwaysListed: true,
  },
  {
    name: "bb_workflow_run",
    description: "Run a workflow",
    inputSchema: { type: "object" },
    presentation: PRESENTATION,
  },
];
const ASK = {
  type: "function",
  name: "bb_ask",
  description: "Ask the person",
  inputSchema: { type: "object" },
};
const RUN = {
  type: "function",
  name: "bb_workflow_run",
  description: "Run a workflow",
  inputSchema: { type: "object" },
};
const GROUPED = [
  ASK,
  {
    type: "namespace",
    name: "bb_plugins",
    description: "Tools that bb's plugins add: bb_workflow_run.",
    tools: [{ ...RUN, deferLoading: true }],
  },
];

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;
let requestLogPath: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-deferred-tools-"));
  requestLogPath = join(workspaceDir, "requests.jsonl");
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  harness.sendRequest(990_001, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: CODEX_THREAD_ID,
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(990_001).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

function codexIs(script: { version: string; [key: string]: unknown }): void {
  const { version, ...rest } = script;
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({
      requestLogPath,
      initializeResult: { userAgent: `bb/${version} (Linux; x86_64)` },
      modelList: LISTED_MODELS,
      ...rest,
    }),
  );
  stubFakeCodexAppServer(scriptPath);
}

async function construct(
  method: "thread/start" | "thread/resume" | "thread/fork",
): Promise<string> {
  harness.sendRequest(1, method, {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: OPTIONS,
    dynamicTools: TOOLS,
    ...(method === "thread/resume"
      ? { providerThreadId: CODEX_THREAD_ID }
      : {}),
    ...(method === "thread/fork"
      ? { sourceProviderThreadId: CODEX_THREAD_ID }
      : {}),
  });
  const response = await harness.waitForResponse(1);
  expect(response.error).toBeUndefined();
  return (response.result as { providerThreadId: string }).providerThreadId;
}

function sentTools(method: string): unknown {
  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((request) => request.method === method)?.params.dynamicTools;
}

it.each(["openai", "bb-account-pool", null])(
  "starts a thread with deferred tools on model provider %s",
  async (provider) => {
    codexIs({
      version: "0.167.0",
      configRead: { config: { model_provider: provider } },
    });
    await construct("thread/start");
    expect(sentTools("thread/start")).toEqual(GROUPED);
  },
);

it.each([
  ["Codex is too old to announce the group", { version: "0.166.0" }],
  ["Codex would refuse the group", { version: "0.140.0" }],
  [
    "the model provider is the person's own",
    {
      version: "0.180.0",
      configRead: { config: { model_provider: "my-provider" } },
    },
  ],
  [
    "Codex does not list the model",
    { version: "0.180.0", modelList: { data: [] } },
  ],
  [
    "the configuration cannot be read",
    { version: "0.180.0", configReadError: true },
  ],
])("starts a thread with every tool in full when %s", async (_why, script) => {
  codexIs(script);
  await construct("thread/start");
  expect(sentTools("thread/start")).toEqual([ASK, RUN]);
});

it.each(["thread/resume", "thread/fork"] as const)(
  "leaves the tools as they were on %s",
  async (method) => {
    codexIs({ version: "0.180.0" });
    await construct(method);
    expect(sentTools(method)).toEqual([ASK, RUN]);
  },
);

it("carries a call of a deferred tool to bb and back under the tool's own name", async () => {
  const responseLogPath = join(workspaceDir, "responses.jsonl");
  const call = {
    threadId: CODEX_THREAD_ID,
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bb_plugins",
    tool: "bb_workflow_run",
    arguments: { name: "review" },
  };
  const item = {
    type: "dynamicToolCall",
    id: "call-1",
    namespace: "bb_plugins",
    tool: "bb_workflow_run",
    arguments: { name: "review" },
    status: "completed",
    contentItems: [{ type: "inputText", text: "started" }],
    success: true,
    durationMs: 3,
  };
  codexIs({
    version: "0.180.0",
    responseLogPath,
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: CODEX_THREAD_ID,
            turn: { id: "turn-1", status: "inProgress" },
          },
        },
        { kind: "request", method: "item/tool/call", params: call },
        {
          method: "item/completed",
          params: {
            threadId: CODEX_THREAD_ID,
            turnId: "turn-1",
            completedAtMs: 0,
            item,
          },
        },
        {
          method: "turn/completed",
          params: {
            threadId: CODEX_THREAD_ID,
            turn: { id: "turn-1", status: "completed" },
          },
        },
      ],
    ],
  });
  const providerThreadId = await construct("thread/start");
  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    clientRequestId: "creq_a2b3c4d5e6",
    input: [{ type: "text", text: "Review this", mentions: [] }],
    options: OPTIONS,
  });
  const request = await vi.waitFor(() => {
    const found = harness.messages.find(
      (message) => message.method === "item/tool/call",
    );
    expect(found).toBeDefined();
    return found;
  });
  expect(request?.params).toMatchObject({
    threadId: THREAD_ID,
    callId: "call-1",
    tool: "bb_workflow_run",
    arguments: { name: "review" },
  });
  const result = {
    contentItems: [{ type: "inputText", text: "started" }],
    success: true,
  };
  handleLine(JSON.stringify({ jsonrpc: "2.0", id: request?.id, result }));
  expect((await harness.waitForResponse(2)).error).toBeUndefined();
  expect(JSON.parse(readFileSync(responseLogPath, "utf8"))).toMatchObject({
    result,
  });
  await vi.waitFor(() => {
    const deltas = harness.messages
      .filter((message) => message.method === "thread/delta")
      .flatMap((message) => (message.params as { deltas: unknown[] }).deltas);
    expect(deltas).toContainEqual(
      expect.objectContaining({
        kind: "item.close",
        status: "completed",
        item: expect.objectContaining({
          type: "tool",
          server: "bb",
          tool: "bb_workflow_run",
          args: { name: "review" },
          result: "started",
        }),
        presentation: PRESENTATION,
      }),
    );
  });
});
