import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { z } from "zod";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_mcp_servers_1";

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;
let requestLogPath: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-mcp-servers-ws-"));
  requestLogPath = join(workspaceDir, "requests.jsonl");
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(scriptPath, JSON.stringify({ requestLogPath }));
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  const cleanupId = 992_001;
  harness.sendRequest(cleanupId, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "mcp-servers-cleanup",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(cleanupId).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

function gatewayServer(token: string) {
  return {
    type: "http",
    name: "bb",
    url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
    headers: { "x-gateway-token": token },
  };
}

function constructionConfigs(): { method: string; mcp: unknown }[] {
  const schema = z.object({
    method: z.string(),
    params: z
      .looseObject({
        config: z.record(z.string(), z.unknown()).nullable().optional(),
      })
      .optional(),
  });
  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => schema.parse(JSON.parse(line)))
    .filter((request) =>
      ["thread/start", "thread/resume"].includes(request.method),
    )
    .map((request) => ({
      method: request.method,
      mcp: Object.fromEntries(
        Object.entries(request.params?.config ?? {}).filter(([key]) =>
          key.startsWith("mcp_servers."),
        ),
      ),
    }));
}

function codexServer(token: string) {
  return {
    "mcp_servers.bb": {
      url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
      http_headers: { "x-gateway-token": token },
      tool_timeout_sec: 900,
    },
  };
}

it("configures contributed MCP servers on the Codex thread, keeps them across a rebuild and takes new ones on resume", async () => {
  harness.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: {
      ...FULL_ACCESS_SESSION_OPTIONS,
      envVars: { CODEX_MCP_TEST_VALUE: "one" },
    },
    mcpServers: [gatewayServer("token-1")],
  });
  const started = await harness.waitForResponse(1);
  expect(started.error).toBeUndefined();
  const { providerThreadId } = z
    .object({ providerThreadId: z.string() })
    .parse(started.result);

  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    clientRequestId: "creq_mcpsrvrs22",
    input: [{ type: "text", text: "say hello", mentions: [] }],
    options: {
      ...FULL_ACCESS_SESSION_OPTIONS,
      envVars: { CODEX_MCP_TEST_VALUE: "two" },
    },
  });
  expect((await harness.waitForResponse(2)).error).toBeUndefined();

  harness.sendRequest(3, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
    mcpServers: [gatewayServer("token-2")],
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();

  expect(constructionConfigs()).toEqual([
    { method: "thread/start", mcp: codexServer("token-1") },
    { method: "thread/resume", mcp: codexServer("token-1") },
    { method: "thread/resume", mcp: codexServer("token-2") },
  ]);
}, 30_000);

it("adds no MCP configuration to a thread nothing was contributed to", async () => {
  harness.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();

  expect(constructionConfigs()).toEqual([{ method: "thread/start", mcp: {} }]);
}, 30_000);
