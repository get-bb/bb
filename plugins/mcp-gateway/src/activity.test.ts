import { serve } from "@hono/node-server";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ACTIVITY_MIGRATIONS,
  CALLS_KEPT,
  CALLS_MAX_AGE_MS,
  LOGS_KEPT,
  createActivity,
} from "./activity.js";
import { agoLabel, durationLabel, isActivityFor } from "./activity-text.js";
import type { ToolCallRecord } from "./engine/activity.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function store(now = () => 1_000_000) {
  const db = new Database(":memory:");
  for (const statement of ACTIVITY_MIGRATIONS) db.exec(statement);
  const published: string[] = [];
  const activity = createActivity(db, {
    publish: (connectionId) => published.push(connectionId),
    now,
    publishAfterMs: 0,
  });
  return { activity, published };
}

function call(overrides: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    connectionId: "c1",
    tool: "create_issue",
    threadId: "thr_1",
    outcome: "ok",
    durationMs: 8400,
    at: 1_000_000,
    requestBytes: 0,
    resultBytes: 0,
    ...overrides,
  };
}

describe("the activity store", () => {
  it("lists a connection's calls newest first and keeps only the last ones", () => {
    const { activity } = store();
    for (let index = 0; index < CALLS_KEPT + 5; index += 1) {
      activity.recordCall(call({ tool: "tool_" + index }));
    }
    activity.recordCall(call({ connectionId: "c2", outcome: "timed_out" }));
    const all = activity.calls("c1", CALLS_KEPT * 2);
    expect(all).toHaveLength(CALLS_KEPT);
    expect(all[0]).toMatchObject({
      tool: "tool_" + (CALLS_KEPT + 4),
      threadId: "thr_1",
      outcome: "ok",
      durationMs: 8400,
      at: 1_000_000,
    });
    expect(all.at(-1)?.tool).toBe("tool_5");
    expect(activity.calls("c1")).toHaveLength(100);
    expect(activity.calls("c2")).toMatchObject([{ outcome: "timed_out" }]);
  });

  it("drops calls older than the retention and clips long names", () => {
    let now = 1_000_000;
    const { activity } = store(() => now);
    activity.recordCall(call({ at: now }));
    now += CALLS_MAX_AGE_MS + 1;
    activity.recordCall(call({ at: now, tool: "x".repeat(500) }));
    const kept = activity.calls("c1");
    expect(kept).toHaveLength(1);
    expect(kept[0]?.tool).toHaveLength(200);
  });

  it("keeps the last log messages per connection in memory, newest first", () => {
    const { activity } = store();
    for (let index = 0; index < LOGS_KEPT + 3; index += 1) {
      activity.recordLog({
        connectionId: "c1",
        level: "info",
        logger: null,
        text: "line " + index,
        at: index,
      });
    }
    const logs = activity.logs("c1");
    expect(logs).toHaveLength(LOGS_KEPT);
    expect(logs[0]?.text).toBe("line " + (LOGS_KEPT + 2));
    expect(logs.at(-1)?.text).toBe("line 3");
    expect(activity.logs("c2")).toEqual([]);
  });

  it("forgets a removed connection and tells the page once per change", async () => {
    const { activity, published } = store();
    activity.recordCall(call());
    activity.recordCall(call());
    activity.recordLog({
      connectionId: "c1",
      level: "error",
      logger: "x",
      text: "bad",
      at: 1,
    });
    await expect.poll(() => published).toEqual(["c1"]);
    activity.forget("c1");
    expect(activity.calls("c1")).toEqual([]);
    expect(activity.logs("c1")).toEqual([]);
    await expect.poll(() => published).toEqual(["c1", "c1"]);
  });

  it("publishes nothing once closed, and stops when publishing fails", async () => {
    const db = new Database(":memory:");
    for (const statement of ACTIVITY_MIGRATIONS) db.exec(statement);
    let calls = 0;
    const failing = createActivity(db, {
      publish: () => {
        calls += 1;
        throw new Error("stale");
      },
      publishAfterMs: 0,
    });
    failing.recordCall(call());
    await expect.poll(() => calls).toBe(1);
    failing.recordCall(call({ connectionId: "c2" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    const { activity, published } = store();
    activity.recordCall(call());
    activity.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(published).toEqual([]);
    expect(activity.calls("c1")).toHaveLength(1);
  });
});

describe("activity words", () => {
  it("says how long a call took and how long ago", () => {
    expect(durationLabel(8400)).toBe("8.4 s");
    expect(durationLabel(30)).toBe("<0.1 s");
    expect(durationLabel(260)).toBe("0.3 s");
    expect(durationLabel(59_990)).toBe("1 min");
    expect(durationLabel(125_000)).toBe("2 min 5 s");
    expect(durationLabel(2 * 3_600_000 + 60_000)).toBe("2 h 1 min");
    expect(agoLabel(0, 10_000)).toBe("just now");
    expect(agoLabel(0, 120_000)).toBe("2 min ago");
    expect(agoLabel(0, 3 * 3_600_000)).toBe("3 h ago");
    expect(agoLabel(0, 26 * 3_600_000)).toBe("1 day ago");
    expect(isActivityFor({ connectionId: "c1" }, "c1")).toBe(true);
    expect(isActivityFor({ connectionId: "c2" }, "c1")).toBe(false);
    expect(isActivityFor(null, "c1")).toBe(false);
  });
});

async function listen(): Promise<string> {
  const fake = createFakeServer({ mode: "legacy", logging: true });
  const server = serve({
    fetch: (request) => fake.fetch(request),
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    await fake.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return "http://127.0.0.1:" + port + "/mcp";
}

const callsSchema = z.object({
  calls: z.array(
    z.object({
      tool: z.string(),
      threadId: z.string().nullable(),
      outcome: z.string(),
    }),
  ),
});
const logsSchema = z.object({
  messages: z.array(z.object({ level: z.string(), text: z.string() })),
});

describe("the connection page's activity", () => {
  it("shows calls and log messages from agents, updates live and goes with the connection", async () => {
    const host = createFakePluginHost({
      pluginId: "bb--mcp-gateway",
      loopbackBaseUrl: "http://127.0.0.1:4000",
      experiments: [EXPERIMENT_KEY],
    });
    cleanups.push(() => host.harness.lifecycle.dispose());
    host.harness.sdk.stub("projects.list", () => [
      { id: "proj_a", name: "Alpha" },
    ]);
    host.harness.sdk.stub("threads.get", (input: unknown) => ({
      id: z.object({ threadId: z.string() }).parse(input).threadId,
      projectId: "proj_a",
    }));
    plugin(host.bb);
    const { behavior, inspection } = host.harness;
    const url = await listen();
    await behavior.runCli(["add", url, "--slug", "linear"]);
    await behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "linear__echo", arguments: { text: "argument-value-77" } },
      { threadId: "thr_a1", projectId: "proj_a" },
    );
    await behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "linear__log_steps", arguments: {} },
      { threadId: "thr_a1", projectId: "proj_a" },
    );

    const listed = await behavior.callRpc("activity.calls", {
      connection: "linear",
    });
    expect(callsSchema.parse(listed).calls).toMatchObject([
      { tool: "log_steps", threadId: "thr_a1", outcome: "ok" },
      { tool: "echo", threadId: "thr_a1", outcome: "ok" },
    ]);
    expect(JSON.stringify(listed)).not.toContain("argument-value-77");
    const logs = logsSchema.parse(
      await behavior.callRpc("activity.logs", { connection: "linear" }),
    );
    expect(logs.messages.map((message) => message.text)).toEqual([
      "step at warning",
      "step at info",
      "step at debug",
    ]);
    await expect
      .poll(
        () =>
          inspection.realtimeSignals.filter(
            (signal) => signal.channel === "activity",
          ).length,
      )
      .toBeGreaterThan(0);

    await behavior.callRpc("connections.remove", { connection: "linear" });
    await expect(
      behavior.callRpc("activity.calls", { connection: "linear" }),
    ).rejects.toThrow(/no connection/u);
  });
});
