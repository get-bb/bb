import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BRIDGE_NOTIFICATION_METHODS } from "@get-bb/plugin-sdk/provider-bridge";
import {
  experimental_assembleCapturedThreadEvents as assembleCapturedThreadEvents,
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import type { BridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_codex_reconnect_watchdog";
const PROVIDER_THREAD_ID = "codex-reconnect-watchdog-session";
const WATCHDOG_ADVANCE_MS = 95_000;

let harness: BridgeJsonRpcTestHarness;
let workspaceDir: string;

function stubFakeAppServer(script: Record<string, unknown>): void {
  const scriptPath = join(workspaceDir, "fake-codex-script.json");
  writeFileSync(scriptPath, JSON.stringify(script), "utf8");
  stubFakeCodexAppServer(scriptPath);
}

function assembledEvents() {
  return assembleCapturedThreadEvents(harness.messages, "codex");
}

function requests(requestLogPath: string): Array<{ method: string }> {
  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => z.object({ method: z.string() }).parse(JSON.parse(line)));
}

function notifications(method: string): unknown[] {
  return harness.messages
    .filter((message) => message.method === method)
    .map((message) => message.params);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-watchdog-"));
});

afterEach(async () => {
  harness.sendRequest(994_001, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(994_001).catch(() => undefined);
  harness.restore();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

it("fails a stalled willRetry reconnect turn cleanly, interrupts it, and rebuilds on the next turn", async () => {
  const requestLogPath = join(workspaceDir, "requests.jsonl");
  stubFakeAppServer({
    requestLogPath,
    turnCursorPath: join(workspaceDir, "turn-cursor"),
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "x",
            turn: { id: "turn-stalled-502", status: "inProgress" },
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-stalled-502",
            error: {
              message: "Reconnecting... 1/5",
              additionalDetails: "Account Pooler could not reach ChatGPT.",
              codexErrorInfo: "httpConnectionFailed",
            },
            willRetry: true,
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-stalled-502",
            error: {
              message: "Reconnecting... 2/5",
              additionalDetails: "Account Pooler could not reach ChatGPT.",
              codexErrorInfo: "httpConnectionFailed",
            },
            willRetry: true,
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-stalled-502",
            error: {
              message: "Reconnecting... 3/5",
              additionalDetails: "Account Pooler could not reach ChatGPT.",
              codexErrorInfo: "httpConnectionFailed",
            },
            willRetry: true,
          },
        },
      ],
      [
        {
          method: "turn/started",
          params: {
            threadId: "x",
            turn: { id: "turn-after-stall", status: "inProgress" },
          },
        },
        {
          method: "item/completed",
          params: {
            threadId: "x",
            turnId: "turn-after-stall",
            item: { type: "agentMessage", id: "item-ok", text: "recovered" },
          },
        },
        {
          method: "turn/completed",
          params: {
            threadId: "x",
            turn: { id: "turn-after-stall", status: "completed" },
          },
        },
      ],
    ],
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);

  harness.sendRequest(1, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();

  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    clientRequestId: "creq_wd22aaaaaa",
    input: [{ type: "text", text: "first", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(2)).error).toBeUndefined();

  await vi.waitFor(() =>
    expect(
      assembledEvents().filter((event) => event.type === "provider/error"),
    ).toHaveLength(3),
  );
  expect(
    assembledEvents().some((event) => event.type === "turn/completed"),
  ).toBe(false);

  await vi.advanceTimersByTimeAsync(WATCHDOG_ADVANCE_MS);

  await vi.waitFor(() =>
    expect(
      assembledEvents().some((event) => event.type === "turn/completed"),
    ).toBe(true),
  );

  const events = assembledEvents();
  const terminalErrors = events.filter(
    (event) => event.type === "provider/error" && event.willRetry === false,
  );
  expect(terminalErrors).toHaveLength(1);
  expect(terminalErrors[0]).toMatchObject({
    type: "provider/error",
    willRetry: false,
    detail: expect.stringContaining("Account Pooler could not reach ChatGPT."),
  });
  expect(events.find((event) => event.type === "turn/completed")).toMatchObject(
    {
      type: "turn/completed",
      status: "failed",
    },
  );
  await vi.waitFor(() =>
    expect(
      requests(requestLogPath).some(
        (entry) => entry.method === "turn/interrupt",
      ),
    ).toBe(true),
  );

  harness.sendRequest(3, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    clientRequestId: "creq_wd22bbbbbb",
    input: [{ type: "text", text: "second", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();
  expect(notifications(BRIDGE_NOTIFICATION_METHODS.sessionReplaced)).toEqual([
    expect.objectContaining({
      threadId: THREAD_ID,
      providerThreadId: PROVIDER_THREAD_ID,
      reason: expect.stringContaining("stalled reconnect"),
    }),
  ]);
  await vi.waitFor(() =>
    expect(
      assembledEvents().filter((event) => event.type === "turn/completed"),
    ).toHaveLength(2),
  );
});

it("resets the reconnect watchdog on subsequent willRetry attempts", async () => {
  stubFakeAppServer({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "x",
            turn: { id: "turn-progressing-retry", status: "inProgress" },
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-progressing-retry",
            error: { message: "Reconnecting... 1/5" },
            willRetry: true,
          },
        },
        {
          delayMs: 500,
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-progressing-retry",
            error: { message: "Reconnecting... 2/5" },
            willRetry: true,
          },
        },
        {
          delayMs: 500,
          method: "item/completed",
          params: {
            threadId: "x",
            turnId: "turn-progressing-retry",
            item: { type: "agentMessage", id: "item-ok", text: "recovered" },
          },
        },
        {
          method: "turn/completed",
          params: {
            threadId: "x",
            turn: { id: "turn-progressing-retry", status: "completed" },
          },
        },
      ],
    ],
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);

  harness.sendRequest(1, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();

  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    clientRequestId: "creq_wd22cccccc",
    input: [{ type: "text", text: "retry", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  await vi.waitFor(
    () =>
      expect(
        assembledEvents().filter((event) => event.type === "provider/error"),
      ).toHaveLength(1),
    { interval: 10 },
  );
  await vi.advanceTimersByTimeAsync(60_000);

  await vi.waitFor(
    () =>
      expect(
        assembledEvents().filter((event) => event.type === "provider/error"),
      ).toHaveLength(2),
    { interval: 10 },
  );
  await vi.advanceTimersByTimeAsync(60_000);

  expect((await harness.waitForResponse(2)).error).toBeUndefined();
  await vi.waitFor(() =>
    expect(
      assembledEvents().some((event) => event.type === "turn/completed"),
    ).toBe(true),
  );
  const completed = assembledEvents().filter(
    (event) => event.type === "turn/completed",
  );
  expect(completed).toHaveLength(1);
  expect(completed[0]).toMatchObject({ status: "completed" });
});

it("clears the reconnect watchdog when turn progress resumes", async () => {
  stubFakeAppServer({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "x",
            turn: { id: "turn-progress-clears", status: "inProgress" },
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-progress-clears",
            error: { message: "Reconnecting... 1/5" },
            willRetry: true,
          },
        },
        {
          delayMs: 400,
          method: "item/agentMessage/delta",
          params: {
            threadId: "x",
            turnId: "turn-progress-clears",
            itemId: "item-1",
            delta: "working...",
          },
        },
        {
          delayMs: 500,
          method: "turn/completed",
          params: {
            threadId: "x",
            turn: { id: "turn-progress-clears", status: "completed" },
          },
        },
      ],
    ],
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);

  harness.sendRequest(1, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();

  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    clientRequestId: "creq_wd22dddddd",
    input: [{ type: "text", text: "progress", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  await vi.waitFor(
    () =>
      expect(
        harness.messages.some(
          (message) =>
            message.method === "thread/delta" &&
            JSON.stringify(message.params).includes("item.textDelta"),
        ),
      ).toBe(true),
    { interval: 10 },
  );
  await vi.advanceTimersByTimeAsync(WATCHDOG_ADVANCE_MS);

  expect((await harness.waitForResponse(2)).error).toBeUndefined();
  await vi.waitFor(() =>
    expect(
      assembledEvents().some((event) => event.type === "turn/completed"),
    ).toBe(true),
  );
  expect(
    assembledEvents().some(
      (event) => event.type === "provider/error" && event.willRetry === false,
    ),
  ).toBe(false);
  expect(
    assembledEvents().find((event) => event.type === "turn/completed"),
  ).toMatchObject({ status: "completed" });
});

it("clears the reconnect watchdog on thread/stop", async () => {
  stubFakeAppServer({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "x",
            turn: { id: "turn-stop-clears", status: "inProgress" },
          },
        },
        {
          method: "error",
          params: {
            threadId: "x",
            turnId: "turn-stop-clears",
            error: { message: "Reconnecting... 1/5" },
            willRetry: true,
          },
        },
      ],
    ],
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);

  harness.sendRequest(1, "thread/resume", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();

  harness.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    clientRequestId: "creq_wd22eeeeee",
    input: [{ type: "text", text: "stop", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(2)).error).toBeUndefined();

  await vi.waitFor(() =>
    expect(
      assembledEvents().some(
        (event) => event.type === "provider/error" && event.willRetry === true,
      ),
    ).toBe(true),
  );

  harness.sendRequest(3, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    intent: "interrupt",
    activeTurnId: "turn-stop-clears",
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();

  await vi.advanceTimersByTimeAsync(WATCHDOG_ADVANCE_MS);

  expect(
    assembledEvents().some(
      (event) => event.type === "provider/error" && event.willRetry === false,
    ),
  ).toBe(false);
  expect(
    assembledEvents().filter((event) => event.type === "turn/completed"),
  ).toHaveLength(1);
});
