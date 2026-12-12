import { testFactory } from "@get-bb/plugin-sdk/next";
import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import entry, { EXPERIMENT_KEY } from "./server.js";
const plugin = testFactory(entry);
import { createFakeServer } from "./testing/fake-server.js";
import type { FakeServer } from "./testing/fake-server.js";
import { TASKS_EXTENSION_ID } from "./testing/fake-tasks.js";
import { firstText } from "./testing/harness.js";
import { TOKEN_HEADER } from "./tokens.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const machine = { kind: "machine", hostId: "host-test" } as const;

async function start(): Promise<{
  host: ReturnType<typeof createFakePluginHost>;
  fake: FakeServer;
}> {
  const fake = createFakeServer({ mode: "modern", tasks: true });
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
  await plugin(host.bb);
  await host.harness.behavior.runCli([
    "add",
    "http://127.0.0.1:" + port + "/mcp",
    "--slug",
    "fake",
  ]);
  return { host, fake };
}

async function card(host: ReturnType<typeof createFakePluginHost>) {
  await expect
    .poll(() => host.harness.inspection.pendingInteractions.length)
    .toBe(1);
  const [entry] = host.harness.inspection.pendingInteractions;
  if (entry === undefined) throw new Error("no card");
  return entry;
}

const replySchema = z.looseObject({
  result: z.looseObject({}).optional(),
  error: z.looseObject({ code: z.number() }).optional(),
});

async function native(
  host: ReturnType<typeof createFakePluginHost>,
  token: string,
  method: string,
  params: Record<string, unknown>,
) {
  const named = params.name ?? params.taskId;
  const response = await host.harness.behavior.fetchHttp("POST", "/mcp", {
    experimental_caller: machine,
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
          "io.modelcontextprotocol/clientInfo": { name: "agent", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {
            extensions: { [TASKS_EXTENSION_ID]: {} },
          },
        },
      },
    }),
  });
  const body = await response.text();
  const data = body
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line !== "")
    .at(-1);
  return replySchema.parse(JSON.parse(data ?? body));
}

describe("tasks from a thread", () => {
  it("bb_mcp_call_tool waits for the task and asks the task's question with bb's card", async () => {
    const { host, fake } = await start();
    const pending = host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "fake__task_question", arguments: {} },
      { threadId: "thr_1", projectId: "project-test" },
    );
    const entry = await card(host);
    expect(entry).toMatchObject({
      threadId: "thr_1",
      rendererId: "elicitation",
    });
    host.harness.behavior.submitInteraction(entry.id, {
      action: "accept",
      content: { color: "amber" },
    });
    const result = await pending;
    expect(result).toMatchObject({
      content: [{ type: "text", text: "colour(task): amber" }],
    });
    expect(fake.tasks.updates).toHaveLength(1);
  });

  it("a stopped thread cancels the task it was waiting for", async () => {
    const { host, fake } = await start();
    const stop = new AbortController();
    const pending = host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "fake__long_job", arguments: { delayMs: 30_000 } },
      { threadId: "thr_1", projectId: "project-test", signal: stop.signal },
    );
    await expect
      .poll(() => fake.tasks.gets.length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    expect(fake.tasks.tasks.size).toBe(1);
    stop.abort(new Error("stopped"));
    expect(await pending).toMatchObject({ isError: true });
    await expect
      .poll(() => fake.tasks.cancels.length, { timeout: 10_000 })
      .toBe(1);
  }, 30_000);

  it("an agent's own client gets the task, its question comes up as bb's card, and archiving the thread cancels what is left", async () => {
    const { host, fake } = await start();
    const servers = await host.harness.behavior.experimental_resolveMcpServers(
      makePluginAgentConfigurationContext({
        thread: { id: "thr_native" },
        host: { id: "host-test" },
      }),
    );
    const token = z.string().parse(servers[0]?.headers[TOKEN_HEADER]);
    const created = await native(host, token, "tools/call", {
      name: "fake__task_question",
      arguments: {},
    });
    expect(created.result).toMatchObject({ resultType: "task" });
    const taskId = z.string().parse(created.result?.taskId);
    const waiting = await native(host, token, "tasks/get", { taskId });
    expect(waiting.result).toMatchObject({
      status: "working",
      statusMessage: "Waiting for the person to answer in bb",
    });
    const entry = await card(host);
    expect(entry.threadId).toBe("thr_native");
    host.harness.behavior.submitInteraction(entry.id, {
      action: "accept",
      content: { color: "olive" },
    });
    await expect
      .poll(
        async () =>
          (await native(host, token, "tasks/get", { taskId })).result?.status,
      )
      .toBe("completed");
    const done = await native(host, token, "tasks/get", { taskId });
    expect(
      firstText(
        z
          .object({
            content: z.array(
              z.looseObject({ type: z.string(), text: z.string().optional() }),
            ),
          })
          .parse(done.result?.result),
      ),
    ).toBe("colour(task): olive");

    const long = await native(host, token, "tools/call", {
      name: "fake__long_job",
      arguments: { delayMs: 30_000 },
    });
    expect(long.result).toMatchObject({ resultType: "task" });
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: "thr_native" }),
    });
    await expect.poll(() => fake.tasks.cancels.length).toBe(1);
  });
});
