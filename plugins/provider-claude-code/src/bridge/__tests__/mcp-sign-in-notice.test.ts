import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createBridgeJsonRpcTestHarness } from "@get-bb/plugin/provider-bridge/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

import { handleLine, providerBridge } from "../bridge.js";

const deltaSchema = z.record(z.string(), z.unknown());

interface ControlledQuery {
  applyFlagSettings: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit: (message: SDKMessage) => void;
  getContextUsage: ReturnType<typeof vi.fn>;
  initializationResult: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  mcpServerStatus: ReturnType<typeof vi.fn>;
  setModel: ReturnType<typeof vi.fn>;
  setPermissionMode: ReturnType<typeof vi.fn>;
  stopTask: ReturnType<typeof vi.fn>;
  supportedCommands: ReturnType<typeof vi.fn>;
  [Symbol.asyncIterator]: () => AsyncIterator<SDKMessage>;
}

function createControlledQuery(): ControlledQuery {
  let finishNext: ((result: IteratorResult<SDKMessage>) => void) | undefined;
  const pending: IteratorResult<SDKMessage>[] = [];
  function push(result: IteratorResult<SDKMessage>): void {
    if (finishNext) {
      const resolve = finishNext;
      finishNext = undefined;
      resolve(result);
      return;
    }
    pending.push(result);
  }
  const iterator: AsyncIterator<SDKMessage> = {
    next: () => {
      const next = pending.shift();
      if (next !== undefined) {
        return Promise.resolve(next);
      }
      return new Promise((resolve) => {
        finishNext = resolve;
      });
    },
    return: async () => {
      finishNext = undefined;
      return { value: undefined, done: true };
    },
  };
  return {
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(() => push({ value: undefined, done: true })),
    emit: (message) => push({ value: message, done: false }),
    getContextUsage: vi.fn().mockResolvedValue(null),
    initializationResult: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
    mcpServerStatus: vi.fn().mockResolvedValue([
      { name: "linear", status: "needs-auth", scope: "user" },
      { name: "notion", status: "needs-auth", scope: "project" },
      { name: "claude-web", status: "needs-auth", scope: "claudeai" },
      { name: "broken", status: "failed", scope: "user" },
    ]),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    supportedCommands: vi.fn().mockResolvedValue([]),
    [Symbol.asyncIterator]: () => iterator,
  };
}

let workspaceDir: string;
let dataDir: string;
let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let activeQuery: ControlledQuery;
let nextRequestId: number;
let startedThreadIds: string[];

const fullOptions = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-claude-mcp-sign-in-notice-"));
  dataDir = mkdtempSync(join(tmpdir(), "bb-claude-mcp-sign-in-data-"));
  nextRequestId = 1;
  startedThreadIds = [];
  providerBridge.start?.({
    pluginId: "provider-claude-code",
    dataDir,
    tempDir: workspaceDir,
  });
  queryMock.mockReset();
  contextQueryMock.mockReset();
  contextQueryMock.mockImplementation(() => createControlledQuery());
  activeQuery = createControlledQuery();
  queryMock.mockImplementation((args: { prompt?: AsyncIterable<unknown> }) => {
    const prompt = args.prompt;
    if (prompt !== undefined) {
      void (async () => {
        for await (const _item of prompt) {
          // oxlint-disable-next-line typescript/no-meaningless-void-operator -- marks an intentionally unused binding
          void _item;
        }
      })();
    }
    return activeQuery;
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  for (const threadId of startedThreadIds) {
    await request("thread/stop", {
      threadId,
      providerThreadId: "claude-session-1",
      intent: "release",
      activeTurnId: null,
    }).catch(() => undefined);
  }
  harness.restore();
  rmSync(workspaceDir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

async function request(
  method: string,
  params: Parameters<typeof harness.sendRequest>[2],
) {
  const id = nextRequestId++;
  harness.sendRequest(id, method, params);
  return harness.waitForResponse(id);
}

async function startThread(
  threadId: string,
  mcpServers: { name: string; status: string; source: string }[],
): Promise<string> {
  if (startedThreadIds.length === 0) {
    await request("initialize", {
      protocolVersion: 1,
      client: { name: "test", version: "1.0.0" },
    });
  }
  startedThreadIds.push(threadId);
  activeQuery = createControlledQuery();
  const started = await request("thread/start", {
    threadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: fullOptions,
  });
  const { providerThreadId } = z
    .object({ providerThreadId: z.string() })
    .parse(started.result);
  await request("turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: `creq_23456789a${"bcdefgh"[startedThreadIds.length]}`,
    input: [{ type: "text", text: "hi" }],
    options: fullOptions,
  });
  activeQuery.emit({
    type: "system",
    subtype: "init",
    session_id: providerThreadId,
    mcp_servers: mcpServers,
  } as unknown as SDKMessage);
  return providerThreadId;
}

function deltasSent() {
  return harness.messages.flatMap((message) =>
    message.method === "thread/delta"
      ? z.object({ deltas: z.array(deltaSchema) }).parse(message.params).deltas
      : [],
  );
}

function emitSuccessResult(sessionId: string, uuid: string) {
  activeQuery.emit({
    type: "result",
    subtype: "success",
    session_id: sessionId,
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 10,
    num_turns: 1,
    result: "Done",
    total_cost_usd: 0,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    uuid,
  } as unknown as SDKMessage);
}

function mcpSignInWarnings() {
  return deltasSent().filter(
    (delta) =>
      delta.kind === "provider.warning" && delta.mcpSignIn !== undefined,
  );
}

describe("Claude Code bridge MCP sign-in notice", () => {
  it("warns once per non-claude.ai server that connected in an earlier thread and needs sign-in, including servers still pending at init", async () => {
    await startThread("thr_claude_mcp_signed_in", [
      { name: "linear", status: "connected", source: "user" },
      { name: "notion", status: "connected", source: "project" },
      { name: "claude-web", status: "connected", source: "claudeai" },
    ]);
    const providerThreadId = await startThread("thr_claude_mcp_ended", [
      { name: "linear", status: "needs-auth", source: "user" },
      { name: "notion", status: "pending", source: "project" },
      { name: "claude-web", status: "needs-auth", source: "claudeai" },
      { name: "broken", status: "failed", source: "user" },
    ]);

    await vi.waitFor(() => {
      expect(mcpSignInWarnings()).toEqual([
        expect.objectContaining({
          kind: "provider.warning",
          category: "general",
          summary: 'MCP server "linear" needs you to sign in again',
          details:
            "Run /mcp in Claude Code on the machine running this thread and sign in, then send a message.",
          mcpSignIn: { server: "linear" },
        }),
      ]);
    });

    emitSuccessResult(providerThreadId, "00000000-0000-4000-8000-000000000001");

    await vi.waitFor(() => {
      expect(mcpSignInWarnings().map((delta) => delta.mcpSignIn)).toEqual([
        { server: "linear" },
        { server: "notion" },
      ]);
    });
    expect(activeQuery.mcpServerStatus).toHaveBeenCalledTimes(1);
  });

  it("does not warn about servers nobody signed in to", async () => {
    await startThread("thr_claude_mcp_signed_in", [
      { name: "linear", status: "connected", source: "user" },
      { name: "plugin:design:slack", status: "needs-auth", source: "plugin" },
    ]);
    await startThread("thr_claude_mcp_ended", [
      { name: "plugin:design:slack", status: "needs-auth", source: "plugin" },
      { name: "plugin:design:figma", status: "needs-auth", source: "plugin" },
      { name: "linear", status: "needs-auth", source: "user" },
    ]);

    await vi.waitFor(() => {
      expect(mcpSignInWarnings().map((delta) => delta.mcpSignIn)).toEqual([
        { server: "linear" },
      ]);
    });
  });
});
