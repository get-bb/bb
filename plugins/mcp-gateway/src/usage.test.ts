import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ToolCallRecord } from "./engine/activity.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { TOKEN_HEADER } from "./tokens.js";
import {
  AUTO_ON_DEMAND_ABOVE,
  THREAD_DAYS_KEPT,
  THREAD_TOOLS_KEPT,
  USAGE_DAYS_KEPT,
  USAGE_MIGRATIONS,
  bucketOf,
  createUsage,
  percentile,
} from "./usage.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const DAY = 24 * 60 * 60_000;
const START = 1_800_000_000_000;

function store(clock: { now: number } = { now: START }) {
  const db = new Database(":memory:");
  for (const statement of USAGE_MIGRATIONS) db.exec(statement);
  const usage = createUsage(db, {
    now: () => clock.now,
    flushAfterMs: 60_000,
  });
  cleanups.push(() => usage.close());
  const rows = (table: string): number =>
    z
      .object({ n: z.number() })
      .parse(db.prepare("SELECT COUNT(*) AS n FROM " + table).get()).n;
  const dump = (): string =>
    JSON.stringify(
      [
        "usage_days",
        "usage_sign_in_failures",
        "usage_lists",
        "connection_exposure",
        "thread_connections",
      ].map((table) => db.prepare("SELECT * FROM " + table).all()),
    );
  return { db, usage, rows, dump, clock };
}

function call(overrides: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    connectionId: "c1",
    tool: "create_issue",
    threadId: "thr_1",
    outcome: "ok",
    durationMs: 80,
    at: START,
    requestBytes: 40,
    resultBytes: 400,
    ...overrides,
  };
}

describe("the usage store", () => {
  it("adds up calls, outcomes, latency, sizes and the tools used over 30 days", () => {
    const { usage } = store();
    for (let index = 0; index < 18; index += 1) {
      usage.recordCall(call({ durationMs: 80 }));
    }
    usage.recordCall(call({ outcome: "error", durationMs: 2_000 }));
    usage.recordCall(call({ outcome: "timed_out", durationMs: 60_000 }));
    usage.recordCall(call({ tool: "list_projects", outcome: "failed" }));
    usage.recordCall(call({ tool: "list_projects", outcome: "stopped" }));
    usage.recordCall(call({ connectionId: "c2", outcome: "failed" }));
    usage.recordCall(
      call({ at: START - 31 * DAY, tool: "old_tool", outcome: "failed" }),
    );
    const summary = usage.summary("c1");
    expect(summary).toMatchObject({
      days: 30,
      calls: 22,
      outcomes: {
        ok: 18,
        error: 1,
        failed: 1,
        timed_out: 1,
        stopped: 1,
        task: 0,
      },
      p50Ms: 100,
      p95Ms: 2_500,
      requestBytes: 22 * 40,
      resultBytes: 22 * 400,
      toolsUsed: 2,
    });
    expect(usage.summaries()).toEqual([
      { connectionId: "c1", calls: 22, errors: 3 },
      { connectionId: "c2", calls: 1, errors: 1 },
    ]);
  });

  it("rounds latency up to fixed buckets", () => {
    expect(bucketOf(0)).toBe(0);
    expect(bucketOf(10)).toBe(0);
    expect(bucketOf(11)).toBe(1);
    expect(bucketOf(10 * 60 * 60_000)).toBe(15);
    expect(percentile(new Array(16).fill(0), 0.5)).toBeNull();
    const latency = new Array<number>(16).fill(0);
    latency[3] = 95;
    latency[9] = 5;
    expect(percentile(latency, 0.5)).toBe(100);
    expect(percentile(latency, 0.95)).toBe(100);
    expect(percentile(latency, 0.96)).toBe(10_000);
  });

  it("writes in batches: after a minute, after 100 calls, or before it is read", () => {
    const { usage, rows } = store();
    usage.recordCall(call());
    expect(rows("usage_days")).toBe(0);
    for (let index = 0; index < 99; index += 1) {
      usage.recordCall(call({ tool: "t" + String(index % 3) }));
    }
    expect(rows("usage_days")).toBe(4);
    usage.recordCall(call({ tool: "later" }));
    expect(rows("usage_days")).toBe(4);
    expect(usage.summary("c1").calls).toBe(101);
    expect(rows("usage_days")).toBe(5);
  });

  it("keeps no arguments or results, only names, counts and sizes", () => {
    const { usage, dump } = store();
    usage.recordCall(call({ tool: "create_issue" }));
    usage.recordList("c1", "tools", 3, 1_200);
    usage.recordSignInFailure("c1", "exchange_failed");
    usage.flush();
    const text = dump();
    expect(text).toContain("create_issue");
    expect(text).not.toMatch(/argument|result-text|secret/u);
  });

  it("drops days older than 90, threads unused for 30, and forgets a connection or a thread", () => {
    const { usage, rows, clock } = store();
    usage.recordCall(call({ at: START }));
    usage.recordCall(call({ connectionId: "c2", threadId: "thr_2" }));
    usage.exposureFor("thr_3", [{ id: "c1", tools: 3 }]);
    usage.flush();
    expect(rows("usage_days")).toBe(2);
    expect(rows("thread_connections")).toBe(3);
    clock.now = START + (THREAD_DAYS_KEPT + 1) * DAY;
    usage.recordCall(call({ at: clock.now, threadId: null }));
    usage.flush();
    expect(rows("thread_connections")).toBe(0);
    expect(rows("usage_days")).toBe(3);
    clock.now = START + USAGE_DAYS_KEPT * DAY;
    usage.recordCall(call({ at: clock.now, threadId: null }));
    usage.flush();
    expect(rows("usage_days")).toBe(2);

    usage.recordCall(call({ at: clock.now, threadId: "thr_9" }));
    usage.recordSignInFailure("c1", "refused");
    usage.recordList("c1", "tools", 1, 10);
    usage.setExposureMode("c1", "on_demand");
    usage.forgetThread("thr_9");
    expect(rows("thread_connections")).toBe(0);
    usage.forget("c1");
    for (const table of [
      "usage_sign_in_failures",
      "usage_lists",
      "connection_exposure",
    ]) {
      expect(rows(table)).toBe(0);
    }
    expect(usage.summaries()).toEqual([]);
  });

  it("counts sign-in failures by kind and keeps the last list sizes", () => {
    const { usage } = store();
    usage.recordSignInFailure("c1", "refresh_failed");
    usage.recordSignInFailure("c1", "refresh_failed");
    usage.recordSignInFailure("c1", "denied");
    usage.recordList("c1", "tools", 47, 31_000);
    usage.recordList("c1", "tools", 48, 32_000);
    usage.recordList("c1", "prompts", 2, 300);
    expect(usage.summary("c1")).toMatchObject({
      signInFailures: [
        { kind: "denied", count: 1 },
        { kind: "refresh_failed", count: 2 },
      ],
      lists: {
        tools: { count: 48, bytes: 32_000 },
        resources: null,
        prompts: { count: 2, bytes: 300 },
      },
    });
  });

  it("fixes a thread's exposure the first time it lists, and a change reaches only new threads", () => {
    const { usage } = store();
    const many = AUTO_ON_DEMAND_ABOVE + 1;
    const conns = [
      { id: "small", tools: 3 },
      { id: "big", tools: many },
    ];
    const first = usage.exposureFor("thr_a", conns);
    expect(Object.fromEntries(first)).toEqual({
      small: "listed",
      big: "on_demand",
    });
    usage.setExposureMode("small", "on_demand");
    usage.setExposureMode("big", "listed");
    expect(usage.exposureMode("small")).toBe("on_demand");
    for (let index = 0; index < 200; index += 1) {
      usage.recordCall(call({ connectionId: "big", threadId: "thr_a" }));
    }
    expect(usage.exposureFor("thr_a", conns)).toEqual(first);
    expect(
      Object.fromEntries(
        usage.exposureFor("thr_a", [...conns, { id: "late", tools: 2 }]),
      ),
    ).toEqual({ small: "listed", big: "on_demand", late: "listed" });
    expect(Object.fromEntries(usage.exposureFor("thr_b", conns))).toEqual({
      small: "on_demand",
      big: "listed",
    });
    expect(Object.fromEntries(usage.exposureFor(null, conns))).toEqual({
      small: "on_demand",
      big: "listed",
    });
    expect(usage.summary("big").threads).toEqual({
      listed: 1,
      onDemand: 1,
      called: 1,
      onDemandCalled: 1,
    });
  });

  it("keeps at most 64 tool names per thread and connection", () => {
    const { usage, db } = store();
    for (let index = 0; index < THREAD_TOOLS_KEPT + 10; index += 1) {
      usage.recordCall(call({ tool: "tool_" + String(index) }));
    }
    usage.flush();
    const row = z
      .object({ used: z.string() })
      .parse(db.prepare("SELECT used FROM thread_connections").get());
    expect(z.array(z.string()).parse(JSON.parse(row.used))).toHaveLength(
      THREAD_TOOLS_KEPT,
    );
  });
});

const replySchema = z.looseObject({
  result: z.looseObject({}).optional(),
  error: z.looseObject({ code: z.number() }).optional(),
});

async function start() {
  const fake = createFakeServer({ mode: "modern" });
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
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  plugin(host.bb);
  await host.harness.behavior.runCli([
    "add",
    "http://127.0.0.1:" + String(port) + "/mcp",
    "--slug",
    "fake",
  ]);
  const tokenOf = async (threadId: string): Promise<string> => {
    const servers = await host.harness.behavior.experimental_resolveMcpServers(
      makePluginAgentConfigurationContext({
        thread: { id: threadId },
        host: { id: "host-test" },
      }),
    );
    return z.string().parse(servers[0]?.headers[TOKEN_HEADER]);
  };
  const native = async (
    token: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ text: string; reply: z.infer<typeof replySchema> }> => {
    const named = params.name;
    const response = await host.harness.behavior.fetchHttp("POST", "/mcp", {
      experimental_caller: { kind: "machine", hostId: "host-test" },
      headers: {
        [TOKEN_HEADER]: token,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(typeof named === "string" ? { "mcp-name": named } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "agent",
              version: "1",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    const body = await response.text();
    const data =
      body
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter((line) => line !== "")
        .at(-1) ?? body;
    const reply = replySchema.parse(JSON.parse(data));
    return { text: JSON.stringify(reply.result ?? reply.error), reply };
  };
  return { host, tokenOf, native };
}

const toolNamesSchema = z.object({
  tools: z.array(z.object({ name: z.string() })),
});

describe("usage and exposure through the plugin", () => {
  it("keeps a running thread's tool list and instructions byte for byte while calls are counted and the exposure changes; a new thread gets the new exposure", async () => {
    const { host, tokenOf, native } = await start();
    const THREAD = { threadId: "thr_running", projectId: "proj_x" };
    const instructions = (): string =>
      host.harness.registrations.instructionProvider?.(THREAD) ?? "";
    const running = await tokenOf(THREAD.threadId);
    const before = await native(running, "tools/list", {});
    expect(before.text).toContain("fake__echo");
    await expect
      .poll(instructions)
      .toMatch(/fake \(127\.0\.0\.1, \d+ tools\)/u);
    const said = instructions();

    for (let index = 0; index < 30; index += 1) {
      const called = await native(running, "tools/call", {
        name: "fake__echo",
        arguments: { text: "argument-value-" + String(index) },
      });
      expect(called.text).toContain("echo(modern)");
    }
    await host.harness.behavior.callRpc("usage.setExposure", {
      connection: "fake",
      exposure: "on_demand",
    });
    const after = await native(running, "tools/list", {});
    expect(after.text).toBe(before.text);
    expect(instructions()).toBe(said);

    const fresh = await tokenOf("thr_new");
    const listed = toolNamesSchema.parse(
      (await native(fresh, "tools/list", {})).reply.result,
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain("fake__echo");

    const found = await host.harness.behavior.callAgentTool(
      "bb_mcp_search_tools",
      { query: "echo" },
      { threadId: "thr_new", projectId: "proj_x" },
    );
    expect(JSON.stringify(found)).toContain("fake__echo");
    const viaTool = await host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "fake__echo", arguments: { text: "found it" } },
      { threadId: "thr_new", projectId: "proj_x" },
    );
    expect(JSON.stringify(viaTool)).toContain("echo(modern): found it");
    const byName = await native(fresh, "tools/call", {
      name: "fake__echo",
      arguments: { text: "by name" },
    });
    expect(byName.text).toContain("echo(modern): by name");

    const got = await host.harness.behavior.callRpc("usage.get", {
      connection: "fake",
    });
    expect(got).toMatchObject({
      exposure: "on_demand",
      usage: {
        calls: 32,
        outcomes: { ok: 32 },
        toolsUsed: 1,
        threads: { listed: 1, onDemand: 1, called: 2, onDemandCalled: 1 },
      },
    });
    expect(JSON.stringify(got)).not.toContain("argument-value");
    const lines = await host.harness.behavior.callRpc("usage.list", {});
    expect(lines).toMatchObject({
      connections: [{ calls: 32, errors: 0 }],
    });

    await host.harness.behavior.runCli(["remove", "fake"]);
    expect(await host.harness.behavior.callRpc("usage.list", {})).toEqual({
      connections: [],
    });
  });

  it("suggests listing an on-demand connection most threads call; dismissing hides it; applying it leaves running threads as they were", async () => {
    const { host, tokenOf, native } = await start();
    await host.harness.behavior.callRpc("usage.setExposure", {
      connection: "fake",
      exposure: "on_demand",
    });
    const tokens: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const token = await tokenOf("thr_" + String(index));
      tokens.push(token);
      await native(token, "tools/list", {});
      if (index < 3) {
        await native(token, "tools/call", {
          name: "fake__echo",
          arguments: { text: "x" },
        });
      }
    }
    const [first] = tokens;
    if (first === undefined) throw new Error("no thread");
    const before = await native(first, "tools/list", {});
    const got = await host.harness.behavior.callRpc("usage.get", {
      connection: "fake",
    });
    expect(got).toMatchObject({
      suggestion: { kind: "listed", called: 3, threads: 5 },
    });
    await host.harness.behavior.callRpc("usage.dismiss", {
      connection: "fake",
      kind: "listed",
    });
    expect(
      await host.harness.behavior.callRpc("usage.get", { connection: "fake" }),
    ).toMatchObject({ suggestion: null });

    await host.harness.behavior.callRpc("usage.setExposure", {
      connection: "fake",
      exposure: "listed",
    });
    expect((await native(first, "tools/list", {})).text).toBe(before.text);
    expect(before.text).not.toContain("fake__echo");
    const fresh = await tokenOf("thr_after");
    expect((await native(fresh, "tools/list", {})).text).toContain(
      "fake__echo",
    );
  });
});
