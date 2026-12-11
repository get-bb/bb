import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { registerToolSource } from "./tool-source.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(): Promise<string> {
  const fake = createFakeServer({ mode: "modern", name: "docs" });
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
  const { port } = z.custom<AddressInfo>().parse(server.address());
  return "http://127.0.0.1:" + String(port) + "/mcp";
}

async function load() {
  const url = await listen();
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  plugin(host.bb);
  await host.harness.behavior.runCli(["add", url, "--name", "Docs"]);
  return host;
}

const serverPlaced = makePluginAgentConfigurationContext({
  thread: { id: "thr_t1" },
  project: { id: "proj_t" },
  environment: null,
  host: null,
});
const onMachine = makePluginAgentConfigurationContext({
  thread: { id: "thr_t2" },
  project: { id: "proj_t" },
});

describe("the connections' tools as a tool source", () => {
  it("offers each connection's tools under its namespace once the tools are known, and calls one through the gateway", async () => {
    const host = await load();
    const resolve = host.harness.behavior.experimental_resolveToolSource;
    await expect
      .poll(async () => (await resolve(serverPlaced)).length)
      .toBeGreaterThan(0);
    const tools = await resolve(serverPlaced);
    const echo = tools.find((tool) => tool.name === "docs__echo");
    expect(echo).toMatchObject({
      description: "Docs: Echo text back.",
      namespace: {
        name: "docs",
        description: "Tools of the MCP connection Docs, through bb.",
      },
    });
    expect(
      await host.harness.behavior.callAgentTool(
        "docs__echo",
        { text: "hi" },
        { threadId: "thr_t1", projectId: "proj_t" },
      ),
    ).toMatchObject({
      content: [{ type: "text", text: "echo(modern): hi" }],
    });

    await expect
      .poll(async () => (await resolve(onMachine)).map((tool) => tool.name))
      .toContain("docs__echo");
  });

  it("offers nothing when no connection is on for the thread", async () => {
    const host = await load();
    await host.harness.behavior.runCli(["remove", "docs"]);
    expect(
      await host.harness.behavior.experimental_resolveToolSource(serverPlaced),
    ).toEqual([]);
  });

  it("registers nothing on a bb without tool sources", () => {
    expect(
      registerToolSource(
        { agents: JSON.parse("{}") },
        {
          service: { visible: () => [] },
          gateway: { callTool: () => Promise.reject(new Error("unused")) },
          snapshots: { get: () => null, invalidate: () => {} },
        },
      ),
    ).toBe(false);
  });
});
