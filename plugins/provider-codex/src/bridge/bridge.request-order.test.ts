import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BRIDGE_NOTIFICATION_METHODS } from "@get-bb/plugin/provider-bridge";
import { createBridgeJsonRpcTestHarness } from "@get-bb/plugin/provider-bridge/testing";
import type {
  BridgeJsonRpcOutputMessage,
  BridgeJsonRpcTestHarness,
} from "@get-bb/plugin/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_request_order";
const TURN_ID = "turn-1";
const ANSWER = {
  contentItems: [{ type: "inputText", text: "done" }],
  success: true,
};

let harness: BridgeJsonRpcTestHarness;
let workspaceDir: string;
let providerThreadId: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-request-order-"));
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  await stop("release");
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

const turnStarted = {
  method: "turn/started",
  params: { threadId: "x", turn: { id: TURN_ID, status: "inProgress" } },
};
const usageLimitError = {
  method: "error",
  params: {
    threadId: "x",
    turnId: TURN_ID,
    willRetry: false,
    error: {
      message: "Usage limit",
      codexErrorInfo: "usageLimitExceeded",
      additionalDetails: null,
    },
  },
};
const turnCompleted = {
  method: "turn/completed",
  params: { threadId: "x", turn: { id: TURN_ID, status: "completed" } },
};

function toolRow(id: string) {
  return {
    method: "item/started",
    params: {
      threadId: "x",
      turnId: TURN_ID,
      item: {
        type: "dynamicToolCall",
        id,
        tool: "bb_echo",
        arguments: {},
        status: "inProgress",
        contentItems: null,
        success: null,
        durationMs: null,
      },
    },
  };
}

function toolCall(callId: string) {
  return {
    kind: "request",
    method: "item/tool/call",
    params: {
      threadId: "x",
      turnId: TURN_ID,
      callId,
      tool: "bb_echo",
      arguments: {},
    },
  };
}

async function startTurn(
  turn: object[],
  script: Record<string, unknown> = {},
): Promise<void> {
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({
      responseLogPath: join(workspaceDir, "responses.jsonl"),
      turns: [turn],
      ...script,
    }),
  );
  stubFakeCodexAppServer(scriptPath);
  harness.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: FULL_ACCESS_SESSION_OPTIONS,
    dynamicTools: [
      {
        name: "bb_echo",
        description: "Echo",
        inputSchema: { type: "object" },
      },
    ],
  });
  const started = await harness.waitForResponse(1);
  providerThreadId = (started.result as { providerThreadId: string })
    .providerThreadId;
  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    clientRequestId: "creq_a2b3c4d5e6",
    input: [{ type: "text", text: "Echo", mentions: [] }],
    options: FULL_ACCESS_SESSION_OPTIONS,
  });
}

let stopRequestId = 100;

async function stop(intent: "interrupt" | "release"): Promise<number> {
  stopRequestId += 1;
  const startedAt = performance.now();
  harness.sendRequest(stopRequestId, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId,
    intent,
    activeTurnId: intent === "interrupt" ? TURN_ID : null,
  });
  await harness.waitForResponse(stopRequestId);
  return performance.now() - startedAt;
}

function rowIndex(providerItemId: string): number {
  return harness.messages.findIndex(
    (message) =>
      message.method === "thread/delta" &&
      (
        message.params as {
          deltas: { key?: { providerItemId?: string } }[];
        }
      ).deltas.some((delta) => delta.key?.providerItemId === providerItemId),
  );
}

function requests(method: string): BridgeJsonRpcOutputMessage[] {
  return harness.messages.filter((message) => message.method === method);
}

function forwarded(method: string, count = 1) {
  return vi.waitFor(() => {
    const found = requests(method);
    expect(found).toHaveLength(count);
    return found;
  });
}

function answer(request: BridgeJsonRpcOutputMessage | undefined): void {
  handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: request?.id, result: ANSWER }),
  );
}

function answersCodexGot(): unknown[] {
  return readFileSync(join(workspaceDir, "responses.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { result: unknown }).result);
}

function turnSettled(status: "completed" | "failed" | "interrupted") {
  return vi.waitFor(() =>
    expect(JSON.stringify(harness.messages)).toContain(
      `"kind":"turn.boundary","providerTurnId":"${TURN_ID}","status":"${status}"`,
    ),
  );
}

it("announces each row before the tool call it belongs to", async () => {
  await startTurn([
    turnStarted,
    toolRow("call-1"),
    { ...toolCall("call-1"), continueBeforeAnswer: true },
    toolRow("call-2"),
    toolCall("call-2"),
    turnCompleted,
  ]);
  const calls = await forwarded("item/tool/call", 2);
  for (const [index, callId] of ["call-1", "call-2"].entries()) {
    expect(calls[index]?.params).toMatchObject({ callId });
    expect(rowIndex(callId)).toBeGreaterThan(-1);
    expect(rowIndex(callId)).toBeLessThan(
      harness.messages.indexOf(calls[index]!),
    );
  }
  answer(calls[1]);
  await turnSettled("completed");
  answer(calls[0]);
  await vi.waitFor(() => expect(answersCodexGot()).toEqual([ANSWER, ANSWER]));
});

it("announces a command's row before its approval request while an earlier message is still being handled", async () => {
  const command = "touch approved";
  await startTurn(
    [
      turnStarted,
      usageLimitError,
      {
        method: "item/started",
        params: {
          threadId: "x",
          turnId: TURN_ID,
          item: {
            type: "commandExecution",
            id: "command-1",
            command,
            cwd: "/tmp",
            processId: null,
            source: "agent",
            status: "inProgress",
            commandActions: [],
            aggregatedOutput: null,
            exitCode: null,
            durationMs: null,
          },
        },
      },
      {
        kind: "request",
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "x",
          turnId: TURN_ID,
          itemId: "command-1",
          command,
          cwd: "/tmp",
          availableDecisions: ["accept", "decline"],
        },
      },
    ],
    { rateLimitRead: { delayMs: 50, result: { rateLimits: {} } } },
  );
  const [request] = await forwarded("interaction/request");
  expect(rowIndex("command-1")).toBeGreaterThan(-1);
  expect(rowIndex("command-1")).toBeLessThan(
    harness.messages.indexOf(request!),
  );
});

it("runs a tool call whose row comes only after the answer", async () => {
  await startTurn([
    turnStarted,
    toolCall("call-1"),
    toolRow("call-1"),
    turnCompleted,
  ]);
  const [call] = await forwarded("item/tool/call");
  expect(call?.params).toMatchObject({ callId: "call-1" });
  expect(rowIndex("call-1")).toBe(-1);
  answer(call);
  await turnSettled("completed");
  expect(answersCodexGot()).toEqual([ANSWER]);
  expect(rowIndex("call-1")).toBeGreaterThan(-1);
});

it("interrupts a turn whose tool call bb has not answered", async () => {
  await startTurn([turnStarted, toolRow("call-1"), toolCall("call-1")]);
  await forwarded("item/tool/call");
  expect(await stop("interrupt")).toBeLessThan(4_000);
  await turnSettled("interrupted");
});

it("withdraws a tool call when Codex dies before bb answers", async () => {
  await startTurn([
    turnStarted,
    toolRow("call-1"),
    { ...toolCall("call-1"), continueBeforeAnswer: true },
    { kind: "exit", afterMs: 20 },
  ]);
  const [call] = await forwarded("item/tool/call");
  await turnSettled("failed");
  expect(harness.messages).toContainEqual(
    expect.objectContaining({
      method: BRIDGE_NOTIFICATION_METHODS.requestCancelled,
      params: { requestId: call?.id },
    }),
  );
});

it("stops at once, and drops the tool call, while an earlier message is still being handled", async () => {
  await startTurn([turnStarted, usageLimitError, toolCall("call-1")], {
    rateLimitRead: { hang: true },
    requestLogPath: join(workspaceDir, "requests.jsonl"),
  });
  await vi.waitFor(() =>
    expect(
      readFileSync(join(workspaceDir, "requests.jsonl"), "utf8"),
    ).toContain("account/rateLimits/read"),
  );
  expect(await stop("release")).toBeLessThan(4_000);
  await harness.flushWork();
  expect(requests("item/tool/call")).toEqual([]);
});
