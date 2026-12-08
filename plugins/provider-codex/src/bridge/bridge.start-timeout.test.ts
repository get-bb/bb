import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BRIDGE_JSON_RPC_ERRORS } from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  experimental_trackChildProcesses,
  type ExperimentalChildProcessTracker,
} from "@get-bb/plugin-sdk/testing";
import { handleLine } from "./bridge.js";
import { cleanupBridgeProcessTest } from "./bridge-process.test-support.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_codex_start_timeout_1";

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir = "";
let requestLogPath = "";
let children: ExperimentalChildProcessTracker | undefined;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-start-timeout-"));
  requestLogPath = join(workspaceDir, "requests.log");
  const scriptPath = join(workspaceDir, "fake-codex-script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({ requestLogPath, stallThreadStart: true }),
  );
  children = experimental_trackChildProcesses();
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  vi.useRealTimers();
  await cleanupBridgeProcessTest({
    harness,
    cleanupId: 996_001,
    threadId: THREAD_ID,
    providerThreadId: "codex-start-timeout-cleanup",
    children,
    workspaceDir,
    unstubEnvs: vi.unstubAllEnvs,
  });
});

function receivedMethods(): string[] {
  if (!existsSync(requestLogPath)) return [];
  return readFileSync(requestLogPath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { method: string }).method);
}

it("rejects a thread/start Codex never answers with PROVIDER_TIMEOUT", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  await vi.waitFor(
    () => {
      expect(receivedMethods()).toContain("thread/start");
    },
    { timeout: 20_000 },
  );

  await vi.advanceTimersByTimeAsync(60_000);
  const response = await harness.waitForResponse(1);

  expect(response.result).toBeUndefined();
  expect(response.error).toMatchObject({
    code: BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT,
    message: "codex app-server did not answer thread/start within 60000ms",
  });
}, 30_000);
