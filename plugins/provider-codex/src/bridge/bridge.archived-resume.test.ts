import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BRIDGE_JSON_RPC_ERRORS } from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_archived_resume_1";
const ARCHIVED_PROVIDER_THREAD_ID = "archived-prov-1";
const ARCHIVED_ERROR_TEXT = `session ${ARCHIVED_PROVIDER_THREAD_ID} is archived; unarchive it and retry`;

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;
let processLogPath: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-archived-ws-"));
  processLogPath = join(workspaceDir, "app-server-processes.log");
  const scriptPath = join(workspaceDir, "fake-codex-script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({ processLogPath, sigtermDelayMs: 250 }),
  );
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  const cleanupId = 992_001;
  harness.sendRequest(cleanupId, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "archived-cleanup",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(cleanupId).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

it("preserves the archived-session error text verbatim on a rejected resume", async () => {
  harness.sendRequest(1, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: ARCHIVED_PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  const response = await harness.waitForResponse(1);

  expect(response.result).toBeUndefined();
  expect(response.error?.code).toBe(
    BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
  );
  expect(response.error?.message).toBe(ARCHIVED_ERROR_TEXT);
  expect(response.error?.data).toEqual({
    recovery: {
      kind: "sessionArchived",
      message: ARCHIVED_ERROR_TEXT,
      retryable: true,
    },
  });
  expect(readFileSync(processLogPath, "utf8")).toContain("exit:");
}, 30_000);

it("rejects a resume as not restorable when Codex no longer has the rollout", async () => {
  harness.sendRequest(3, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: "missing-prov-1",
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  const response = await harness.waitForResponse(3);

  expect(response.error).toEqual({
    code: BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
    message:
      "Codex no longer has this thread's session (no rollout found for thread id missing-prov-1).",
  });
}, 30_000);

it("attaches the sessionArchived hint to a fork whose source is archived", async () => {
  harness.sendRequest(2, "thread/fork", {
    threadId: THREAD_ID,
    sourceProviderThreadId: ARCHIVED_PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  const response = await harness.waitForResponse(2);

  expect(response.result).toBeUndefined();
  expect(response.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR);
  expect(response.error?.data).toMatchObject({
    recovery: { kind: "sessionArchived", retryable: true },
  });
}, 30_000);
