import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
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

import { CLAUDE_MCP_SIGN_IN_WAIT_MS, handleLine } from "../bridge.js";

const deltaSchema = z.record(z.string(), z.unknown());

interface ControlledQuery {
  applyFlagSettings: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit: (message: SDKMessage) => void;
  getContextUsage: ReturnType<typeof vi.fn>;
  initializationResult: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  mcpServerStatus: ReturnType<typeof vi.fn>;
  mcpAuthenticate?: ReturnType<typeof vi.fn>;
  mcpSubmitOAuthCallbackUrl?: ReturnType<typeof vi.fn>;
  reconnectMcpServer: ReturnType<typeof vi.fn>;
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
    initializationResult: vi
      .fn()
      .mockResolvedValue({ claude_code_version: CURRENT_CLAUDE_CODE }),
    interrupt: vi.fn().mockResolvedValue(undefined),
    mcpServerStatus: vi.fn().mockResolvedValue([
      { name: "linear", status: "needs-auth", scope: "user" },
      { name: "notion", status: "needs-auth", scope: "project" },
      { name: "claude-web", status: "needs-auth", scope: "claudeai" },
      { name: "broken", status: "failed", scope: "user" },
    ]),
    mcpAuthenticate: vi.fn(),
    mcpSubmitOAuthCallbackUrl: vi.fn().mockResolvedValue({}),
    reconnectMcpServer: vi.fn().mockResolvedValue(undefined),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    supportedCommands: vi.fn().mockResolvedValue([]),
    [Symbol.asyncIterator]: () => iterator,
  };
}

const CURRENT_CLAUDE_CODE = "2.1.335";
const OLDER_CLAUDE_CODE = "2.1.62";

let workspaceDir: string;
let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let activeQuery: ControlledQuery;
const THREAD_ID = "thr_claude_mcp_sign_in_notice";

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-claude-mcp-sign-in-notice-"));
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
  harness.sendRequest(999, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "claude-session-1",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(999).catch(() => undefined);
  harness.restore();
  rmSync(workspaceDir, { recursive: true, force: true });
});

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
  it("warns once per non-claude.ai server that needs sign-in, including servers still pending at init", async () => {
    harness.sendRequest(1, "initialize", {
      protocolVersion: 1,
      client: { name: "test", version: "1.0.0" },
    });
    await harness.waitForResponse(1);

    harness.sendRequest(2, "thread/start", {
      threadId: THREAD_ID,
      cwd: workspaceDir,
      instructionMode: "append",
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });
    const started = await harness.waitForResponse(2);
    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(started.result);

    harness.sendRequest(3, "turn/start", {
      threadId: THREAD_ID,
      providerThreadId,
      clientRequestId: "creq_23456789ab",
      input: [{ type: "text", text: "hi" }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });
    await harness.waitForResponse(3);

    activeQuery.emit({
      type: "system",
      subtype: "init",
      session_id: providerThreadId,
      claude_code_version: CURRENT_CLAUDE_CODE,
      mcp_servers: [
        { name: "linear", status: "needs-auth", source: "user" },
        { name: "notion", status: "pending", source: "project" },
        { name: "claude-web", status: "needs-auth", source: "claudeai" },
        { name: "broken", status: "failed", source: "user" },
      ],
    } as unknown as SDKMessage);

    await vi.waitFor(() => {
      expect(mcpSignInWarnings()).toEqual([
        expect.objectContaining({
          kind: "provider.warning",
          category: "general",
          summary: 'MCP server "linear" needs you to sign in again',
          details:
            "If Sign in doesn't work, run /mcp in Claude Code on the machine running this thread and sign in, then send a message.",
          mcpSignIn: { server: "linear", bbSignIn: true },
        }),
      ]);
    });

    emitSuccessResult(providerThreadId, "00000000-0000-4000-8000-000000000001");

    await vi.waitFor(() => {
      expect(mcpSignInWarnings().map((delta) => delta.mcpSignIn)).toEqual([
        { server: "linear", bbSignIn: true },
        { server: "notion", bbSignIn: true },
      ]);
    });
    expect(activeQuery.mcpServerStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "the SDK can't sign in",
      version: CURRENT_CLAUDE_CODE,
      setUp: () => {
        delete activeQuery.mcpAuthenticate;
      },
    },
    {
      label: "the current SDK runs a Claude Code CLI older than 2.1.63",
      version: OLDER_CLAUDE_CODE,
      setUp: () => {},
    },
  ])(
    "keeps the /mcp notice without a Sign in offer when $label",
    async ({ version, setUp }) => {
      setUp();
      const providerThreadId = await startThread();

      activeQuery.emit({
        type: "system",
        subtype: "init",
        session_id: providerThreadId,
        claude_code_version: version,
        mcp_servers: [{ name: "linear", status: "needs-auth", source: "user" }],
      } as unknown as SDKMessage);

      await vi.waitFor(() => {
        expect(mcpSignInWarnings()).toEqual([
          expect.objectContaining({
            summary: 'MCP server "linear" needs you to sign in again',
            details:
              "Run /mcp in Claude Code on the machine running this thread and sign in, then send a message.",
            mcpSignIn: { server: "linear" },
          }),
        ]);
      });
    },
  );
});

const AUTH_URL =
  "https://auth.example/authorize?client_id=c&redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fcallback&state=state-1";
const CALLBACK_URL = "http://localhost:53682/callback?code=abc&state=state-1";

async function startThread(): Promise<string> {
  harness.sendRequest(1, "initialize", {
    protocolVersion: 1,
    client: { name: "test", version: "1.0.0" },
  });
  await harness.waitForResponse(1);
  harness.sendRequest(2, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    },
  });
  const started = await harness.waitForResponse(2);
  return z.object({ providerThreadId: z.string() }).parse(started.result)
    .providerThreadId;
}

async function request(
  id: number,
  method: "thread/mcpSignIn/start" | "thread/mcpSignIn/complete",
  params: Record<string, unknown>,
  providerThreadId: string,
) {
  harness.sendRequest(id, method, {
    threadId: THREAD_ID,
    providerThreadId,
    ...params,
  });
  return harness.waitForResponse(id);
}

describe("Claude Code bridge MCP sign-in", () => {
  it("starts the CLI's sign-in, refuses a foreign address, then finishes and reconnects", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    activeQuery.mcpAuthenticate?.mockResolvedValue({
      authUrl: AUTH_URL,
      requiresUserAction: true,
      callbackExpected: true,
    });
    const providerThreadId = await startThread();

    const started = await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );
    expect(started.result).toEqual({ authorizationUrl: AUTH_URL });
    expect(activeQuery.mcpAuthenticate).toHaveBeenCalledWith("exa");

    const foreign = await request(
      11,
      "thread/mcpSignIn/complete",
      {
        server: "exa",
        callbackUrl: "http://localhost:53682/callback?code=abc&state=other",
      },
      providerThreadId,
    );
    expect(foreign.error).toMatchObject({
      code: -32602,
      message:
        "That address isn't from this sign-in. Paste the address your browser went to after you approved.",
    });
    expect(activeQuery.mcpSubmitOAuthCallbackUrl).not.toHaveBeenCalled();

    const finished = await request(
      12,
      "thread/mcpSignIn/complete",
      { server: "exa", callbackUrl: CALLBACK_URL },
      providerThreadId,
    );
    expect(finished.result).toEqual({ signedIn: true });
    expect(activeQuery.mcpSubmitOAuthCallbackUrl).toHaveBeenCalledWith(
      "exa",
      CALLBACK_URL,
    );
    expect(activeQuery.reconnectMcpServer).toHaveBeenCalledWith("exa");
  });

  it("reports a sign-in that finished in a browser on the thread's machine", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    activeQuery.mcpAuthenticate?.mockResolvedValue({
      authUrl: AUTH_URL,
      requiresUserAction: true,
    });
    const providerThreadId = await startThread();
    await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );

    const waiting = await request(
      11,
      "thread/mcpSignIn/complete",
      { server: "exa" },
      providerThreadId,
    );
    expect(waiting.result).toEqual({ signedIn: false });

    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "connected", scope: "user" },
    ]);
    const done = await request(
      12,
      "thread/mcpSignIn/complete",
      { server: "exa" },
      providerThreadId,
    );
    expect(done.result).toEqual({ signedIn: true });
    expect(activeQuery.mcpSubmitOAuthCallbackUrl).not.toHaveBeenCalled();
  });

  it("stops waiting for a browser that never finishes and asks for a restart", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    activeQuery.mcpAuthenticate?.mockResolvedValue({
      authUrl: AUTH_URL,
      requiresUserAction: true,
    });
    const providerThreadId = await startThread();
    await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );
    const startedAt = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(startedAt + CLAUDE_MCP_SIGN_IN_WAIT_MS + 1);
    onTestFinished(() => clock.mockRestore());

    const expired = await request(
      11,
      "thread/mcpSignIn/complete",
      { server: "exa" },
      providerThreadId,
    );

    expect(expired.error?.message).toBe(
      "The sign-in to exa didn't finish. Restart sign-in to try again.",
    );
    const late = await request(
      12,
      "thread/mcpSignIn/complete",
      { server: "exa", callbackUrl: CALLBACK_URL },
      providerThreadId,
    );
    expect(late.error?.message).toBe("Start the sign-in to exa again.");
  });

  it("reports a sign-in that finished while nobody checked, even past the wait", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    activeQuery.mcpAuthenticate?.mockResolvedValue({
      authUrl: AUTH_URL,
      requiresUserAction: true,
    });
    const providerThreadId = await startThread();
    await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );
    const startedAt = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(startedAt + CLAUDE_MCP_SIGN_IN_WAIT_MS + 1);
    onTestFinished(() => clock.mockRestore());
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "connected", scope: "user" },
    ]);

    const resumed = await request(
      11,
      "thread/mcpSignIn/complete",
      { server: "exa" },
      providerThreadId,
    );

    expect(resumed.result).toEqual({ signedIn: true });
  });

  it("refuses a scoped registration it can't target", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    const providerThreadId = await startThread();

    const started = await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa", scope: "env-a" },
      providerThreadId,
    );

    expect(started.error?.message).toContain(
      'bb can\'t sign in to a scoped "exa"',
    );
    expect(activeQuery.mcpAuthenticate).not.toHaveBeenCalled();
  });

  it("returns no page when the server is already signed in", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "connected", scope: "user" },
    ]);
    const providerThreadId = await startThread();

    const started = await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );

    expect(started.result).toEqual({ authorizationUrl: null });
    expect(activeQuery.mcpAuthenticate).not.toHaveBeenCalled();
  });

  it("asks for a message first when the Claude Code CLI hasn't reported its version", async () => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    activeQuery.initializationResult.mockResolvedValue({});
    const providerThreadId = await startThread();

    const early = await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );
    expect(early.error?.message).toBe(
      "bb can't tell this Claude Code version yet. Send a message, then sign in again.",
    );
    expect(activeQuery.mcpAuthenticate).not.toHaveBeenCalled();

    activeQuery.mcpAuthenticate?.mockResolvedValue({
      authUrl: AUTH_URL,
      requiresUserAction: true,
    });
    activeQuery.emit({
      type: "system",
      subtype: "init",
      session_id: providerThreadId,
      claude_code_version: "2.1.63",
      mcp_servers: [{ name: "exa", status: "needs-auth", source: "user" }],
    } as unknown as SDKMessage);
    await vi.waitFor(() => {
      expect(mcpSignInWarnings()).toHaveLength(1);
    });

    const started = await request(
      11,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );
    expect(started.result).toEqual({ authorizationUrl: AUTH_URL });
  });

  it.each([
    {
      label: "an SDK without the sign-in calls",
      setUp: () => {
        delete activeQuery.mcpAuthenticate;
      },
    },
    {
      label: "a Claude Code CLI older than 2.1.63 under the current SDK",
      setUp: () => {
        activeQuery.initializationResult.mockResolvedValue({
          claude_code_version: OLDER_CLAUDE_CODE,
        });
      },
    },
    {
      label: "a Claude CLI that rejects the control request",
      setUp: () => {
        activeQuery.mcpAuthenticate?.mockRejectedValue(
          new Error("Unsupported control request subtype: mcp_authenticate"),
        );
      },
    },
  ])("falls back to the /mcp instructions with $label", async ({ setUp }) => {
    activeQuery.mcpServerStatus.mockResolvedValue([
      { name: "exa", status: "needs-auth", scope: "user" },
    ]);
    setUp();
    const providerThreadId = await startThread();

    const started = await request(
      10,
      "thread/mcpSignIn/start",
      { server: "exa" },
      providerThreadId,
    );

    expect(started.error?.message).toBe(
      "This Claude Code version can't sign in from bb. Update Claude Code to 2.1.63 or later, or run /mcp in Claude Code on the machine running this thread and sign in, then send a message.",
    );
  });
});
