import { afterEach, describe, expect, it } from "vitest";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import {
  HIDDEN,
  MAX_LOG_TEXT,
  failureOutcome,
  logText,
  redact,
  secretsOf,
} from "./activity.js";
import type { ServerLogRecord, ToolCallRecord } from "./activity.js";
import { ThreadStoppedError } from "./interact.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const THREAD: Principal = {
  tokenId: "thread:thr_1",
  threadId: "thr_1",
  projectId: null,
  hostId: null,
};
const ERAS = ["modern", "legacy"] as const;

function recording(): {
  calls: ToolCallRecord[];
  logs: ServerLogRecord[];
  options: {
    onToolCall(call: ToolCallRecord): void;
    onServerLog(message: ServerLogRecord): void;
  };
} {
  const calls: ToolCallRecord[] = [];
  const logs: ServerLogRecord[] = [];
  return {
    calls,
    logs,
    options: {
      onToolCall: (call) => calls.push(call),
      onServerLog: (message) => logs.push(message),
    },
  };
}

describe("the call record", () => {
  it.each(ERAS)(
    "keeps the tool, the thread, the outcome and the time of a call to a %s server, never its arguments or result",
    async (era) => {
      const seen = recording();
      rig = createTestRig({ servers: { fake: era }, gateway: seen.options });
      const result = await rig.gateway.callTool({
        name: "fake__echo",
        arguments: { text: "argument-value-77" },
        principal: THREAD,
        signal: new AbortController().signal,
      });
      expect(firstText(result)).toContain("argument-value-77");
      expect(seen.calls).toEqual([
        {
          connectionId: "mcpc_fake",
          tool: "echo",
          threadId: "thr_1",
          outcome: "ok",
          durationMs: expect.any(Number),
          at: expect.any(Number),
          requestBytes: JSON.stringify({ text: "argument-value-77" }).length,
          resultBytes: expect.any(Number),
        },
      ]);
      expect(seen.calls[0]?.resultBytes).toBeGreaterThan(0);
      expect(JSON.stringify(seen.calls)).not.toContain("argument-value-77");
    },
  );

  it.each(ERAS)(
    "keeps calls from a %s client over the gateway endpoint, with no thread for an outside token",
    async (era) => {
      const seen = recording();
      rig = createTestRig({
        servers: { fake: "modern" },
        gateway: seen.options,
      });
      const client = await rig.connect({ era, view: { kind: "aggregate" } });
      await client.callTool({ name: "fake__echo", arguments: { text: "a" } });
      const one = await rig.connect({
        era,
        view: { kind: "connection", slug: "fake" },
        principal: THREAD,
      });
      await one.callTool({ name: "echo", arguments: { text: "b" } });
      expect(
        seen.calls.map(({ tool, threadId, outcome }) => ({
          tool,
          threadId,
          outcome,
        })),
      ).toEqual([
        { tool: "echo", threadId: ANONYMOUS.threadId, outcome: "ok" },
        { tool: "echo", threadId: "thr_1", outcome: "ok" },
      ]);
    },
  );

  it("says a call timed out, and how long it ran", async () => {
    const seen = recording();
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: { ...seen.options, callTimeoutMs: 60 },
    });
    const result = await rig.gateway.callTool({
      name: "fake__slow_count",
      arguments: { steps: 20, delayMs: 50 },
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(seen.calls).toMatchObject([
      { tool: "slow_count", outcome: "timed_out" },
    ]);
    expect(seen.calls[0]?.durationMs).toBeGreaterThanOrEqual(50);
  });

  it("says a call was stopped when its thread stopped", async () => {
    const seen = recording();
    rig = createTestRig({ servers: { fake: "legacy" }, gateway: seen.options });
    const running = rig.gateway.callTool({
      name: "fake__slow_count",
      arguments: { steps: 40, delayMs: 50 },
      principal: THREAD,
      signal: new AbortController().signal,
    });
    await expect.poll(() => rig?.gateway.stopThread("thr_1")).toBe(1);
    await running;
    expect(seen.calls).toMatchObject([
      { tool: "slow_count", threadId: "thr_1", outcome: "stopped" },
    ]);
  });

  it("keeps no record of a tool it could not find", async () => {
    const seen = recording();
    rig = createTestRig({ servers: { fake: "modern" }, gateway: seen.options });
    const result = await rig.gateway.callTool({
      name: "fake__missing",
      arguments: {},
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(seen.calls).toEqual([]);
  });

  it("goes on with the call when keeping the record fails", async () => {
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: {
        onToolCall: () => {
          throw new Error("disk full");
        },
      },
    });
    const result = await rig.gateway.callTool({
      name: "fake__echo",
      arguments: { text: "still" },
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(firstText(result)).toBe("echo(modern): still");
    expect(rig.events.map((entry) => entry.event)).toContain(
      "tool-call-not-kept",
    );
  });
});

describe("the server's log messages", () => {
  it.each(ERAS)(
    "keeps what a %s server sends during a call the client asked logs for, with header values hidden",
    async (era) => {
      const seen = recording();
      rig = createTestRig({
        servers: { fake: era },
        logging: ["fake"],
        headers: { fake: { Authorization: "Bearer sekrit-token-42" } },
        gateway: seen.options,
      });
      const client = await rig.connect({
        era: "legacy",
        view: { kind: "aggregate" },
      });
      await client.setLoggingLevel("debug");
      await client.callTool({
        name: "fake__log_steps",
        arguments: {
          extra: { note: "sent sekrit-token-42", password: "hunter22" },
        },
      });
      await expect.poll(() => seen.logs.length).toBe(4);
      expect(
        seen.logs.map(({ level, logger, text }) => ({ level, logger, text })),
      ).toEqual([
        { level: "debug", logger: "steps", text: "step at debug" },
        { level: "info", logger: "steps", text: "step at info" },
        { level: "warning", logger: "steps", text: "step at warning" },
        {
          level: "error",
          logger: "extra",
          text: `{"note":"sent ${HIDDEN}","password":"${HIDDEN}"}`,
        },
      ]);
      expect(seen.logs[0]?.connectionId).toBe("mcpc_fake");
      expect(JSON.stringify(seen.logs)).not.toContain("sekrit");
      expect(JSON.stringify(seen.logs)).not.toContain("hunter22");
    },
  );

  it("keeps a legacy server's messages during a call whose modern client asked for none", async () => {
    const seen = recording();
    rig = createTestRig({
      servers: { fake: "legacy" },
      logging: ["fake"],
      gateway: seen.options,
    });
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: ANONYMOUS,
      method: "tools/call",
      params: { name: "fake__log_steps", arguments: {} },
    });
    expect(reply.error).toBeUndefined();
    expect(reply.messages).toEqual([]);
    expect(seen.logs.map((message) => message.text)).toEqual([
      "step at debug",
      "step at info",
      "step at warning",
    ]);
  });
});

describe("hiding secrets", () => {
  it("hides header values, the token of an auth scheme and secret-looking fields", () => {
    const secrets = secretsOf({
      Authorization: "Bearer abc-123-xyz",
      "X-Api-Key": "key-9876",
      Short: "ab",
    });
    expect(secrets).toEqual([
      "Bearer abc-123-xyz",
      "abc-123-xyz",
      "key-9876",
      "ab",
    ]);
    expect(redact("token abc-123-xyz and key-9876 ab", secrets)).toBe(
      `token ${HIDDEN} and ${HIDDEN} ab`,
    );
    expect(redact("auth: Bearer other.token.value", [])).toBe(
      `auth: Bearer ${HIDDEN}`,
    );
    expect(redact("api_key=zzz&x=1 password: p4ss", [])).toBe(
      `api_key=${HIDDEN}&x=1 password: ${HIDDEN}`,
    );
  });

  it("turns any data into one bounded line of text", () => {
    expect(logText("plain", [])).toBe("plain");
    expect(logText({ a: 1 }, [])).toBe('{"a":1}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(logText(cyclic, [])).toBe("[object Object]");
    const long = logText("x".repeat(MAX_LOG_TEXT * 2), []);
    expect(long).toHaveLength(MAX_LOG_TEXT);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names how a failed call ended", () => {
    const live = new AbortController().signal;
    expect(failureOutcome(new ThreadStoppedError(), live)).toBe("stopped");
    expect(failureOutcome(new Error("boom"), live)).toBe("failed");
    expect(failureOutcome(new Error("boom"), AbortSignal.abort())).toBe(
      "stopped",
    );
  });
});
