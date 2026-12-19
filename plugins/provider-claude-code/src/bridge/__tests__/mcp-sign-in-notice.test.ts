import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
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

import { experimental_providerBridge, handleLine } from "../bridge.js";
import { rememberMcpServerConnected } from "../mcp-sign-in-history.js";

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
const THREAD_ID = "thr_claude_mcp_sign_in_notice";

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-claude-mcp-sign-in-notice-"));
  dataDir = mkdtempSync(join(tmpdir(), "bb-claude-mcp-sign-in-data-"));
  experimental_providerBridge.start?.({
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

const startedThreadIds: string[] = [];

afterEach(async () => {
  for (const [index, threadId] of startedThreadIds.entries()) {
    harness.sendRequest(900 + index, "thread/stop", {
      threadId,
      providerThreadId: "claude-session-1",
      intent: "release",
      activeTurnId: null,
    });
    await harness.waitForResponse(900 + index).catch(() => undefined);
  }
  startedThreadIds.length = 0;
  harness.restore();
  rmSync(workspaceDir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

const fullOptions = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};

async function initialize(): Promise<void> {
  harness.sendRequest(1, "initialize", {
    protocolVersion: 1,
    client: { name: "test", version: "1.0.0" },
  });
  await harness.waitForResponse(1);
}

async function startThreadAndTurn(
  threadId: string,
  firstRequestId: number,
  clientRequestId: string,
): Promise<string> {
  startedThreadIds.push(threadId);
  harness.sendRequest(firstRequestId, "thread/start", {
    threadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: fullOptions,
  });
  const started = await harness.waitForResponse(firstRequestId);
  const { providerThreadId } = z
    .object({ providerThreadId: z.string() })
    .parse(started.result);
  harness.sendRequest(firstRequestId + 1, "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId,
    input: [{ type: "text", text: "hi" }],
    options: fullOptions,
  });
  await harness.waitForResponse(firstRequestId + 1);
  return providerThreadId;
}

function emitInit(
  providerThreadId: string,
  mcpServers: { name: string; status: string; source: string }[],
) {
  activeQuery.emit({
    type: "system",
    subtype: "init",
    session_id: providerThreadId,
    mcp_servers: mcpServers,
  } as unknown as SDKMessage);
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
  it("warns once per non-claude.ai server that was connected before and needs sign-in, including servers still pending at init", async () => {
    rememberMcpServerConnected(dataDir, { name: "linear", source: "user" });
    rememberMcpServerConnected(dataDir, { name: "notion", source: "project" });
    await initialize();
    const providerThreadId = await startThreadAndTurn(
      THREAD_ID,
      2,
      "creq_23456789ab",
    );

    emitInit(providerThreadId, [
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

  it("does not warn in any thread about plugin servers that were never connected", async () => {
    rememberMcpServerConnected(dataDir, { name: "github", source: "user" });
    const servers = [
      { name: "github", status: "needs-auth", source: "user" },
      ...["slack", "figma", "linear", "atlassian", "notion", "intercom"].map(
        (name) => ({
          name: `plugin:design:${name}`,
          status: "needs-auth",
          source: "plugin",
        }),
      ),
    ];
    await initialize();

    const first = await startThreadAndTurn(THREAD_ID, 2, "creq_23456789ab");
    emitInit(first, servers);
    await vi.waitFor(() => {
      expect(mcpSignInWarnings()).toHaveLength(1);
    });

    activeQuery = createControlledQuery();
    const second = await startThreadAndTurn(
      `${THREAD_ID}_2`,
      4,
      "creq_3456789abc",
    );
    emitInit(second, servers);

    await vi.waitFor(() => {
      expect(mcpSignInWarnings().map((delta) => delta.mcpSignIn)).toEqual([
        { server: "github" },
        { server: "github" },
      ]);
    });
  });

  it("warns in a later thread when a server connected in an earlier one needs sign-in", async () => {
    await initialize();

    const first = await startThreadAndTurn(THREAD_ID, 2, "creq_23456789ab");
    emitInit(first, [
      { name: "plugin:design:figma", status: "connected", source: "plugin" },
    ]);

    activeQuery = createControlledQuery();
    const second = await startThreadAndTurn(
      `${THREAD_ID}_2`,
      4,
      "creq_3456789abc",
    );
    emitInit(second, [
      { name: "plugin:design:figma", status: "needs-auth", source: "plugin" },
    ]);

    await vi.waitFor(() => {
      expect(mcpSignInWarnings().map((delta) => delta.mcpSignIn)).toEqual([
        { server: "plugin:design:figma" },
      ]);
    });
  });
});
