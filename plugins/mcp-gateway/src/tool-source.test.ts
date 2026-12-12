import { testFactory } from "@get-bb/plugin-sdk/next";
import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CatalogTool } from "./engine/gateway.js";
import { NAMESPACE_DESCRIPTION_MAX } from "./projected.js";
import gateway, { EXPERIMENT_KEY } from "./server.js";
const plugin = testFactory(gateway);
import { createFakeServer } from "./testing/fake-server.js";
import { listSourceTools, registerToolSource } from "./tool-source.js";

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
    agentSkillIds: ["mcp-gateway"],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  await plugin(host.bb);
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

function connection(slug: string, name = slug + " server") {
  return { id: "mcpc_" + slug, slug, name };
}

function entry(
  slug: string,
  name: string,
  extra: { enabled?: boolean; description?: string } = {},
): CatalogTool {
  return {
    name: slug + "__" + name,
    connection: connection(slug),
    tool: {
      name,
      description: extra.description ?? "Does " + name + ".",
      inputSchema: { type: "object", properties: {} },
    },
    enabled: extra.enabled ?? true,
  };
}

function source(
  visible: ReturnType<typeof connection>[],
  tools: CatalogTool[] | null,
) {
  return {
    service: { visible: () => visible.map((item) => ({ ...item })) },
    snapshots: { get: () => tools, invalidate: () => {} },
  } as unknown as Parameters<typeof listSourceTools>[0];
}

describe("the connections' tools as a tool source", () => {
  it("offers each connection's tools under its namespace once the tools are known, and calls one through the gateway", async () => {
    const host = await load();
    const resolve = host.harness.behavior.experimental_resolveToolSource;
    await expect
      .poll(async () => (await resolve(serverPlaced)).tools.length)
      .toBeGreaterThan(0);
    const { tools, namespaces } = await resolve(serverPlaced);
    expect(namespaces).toEqual([
      { name: "docs", description: "Tools of the MCP connection Docs." },
    ]);
    expect(tools.find((tool) => tool.name === "docs__echo")).toMatchObject({
      description: "Docs: Echo text back.",
      namespace: "docs",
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
      .poll(async () =>
        (await resolve(onMachine)).tools.map((tool) => tool.name),
      )
      .toContain("docs__echo");
    const listed = await resolve(onMachine);
    expect(listed.namespaces).toEqual([]);
    expect(listed.tools.every((tool) => tool.namespace === null)).toBe(true);
  });

  it("offers nothing when no connection is on for the thread", async () => {
    const host = await load();
    await host.harness.behavior.runCli(["remove", "docs"]);
    expect(
      await host.harness.behavior.experimental_resolveToolSource(serverPlaced),
    ).toEqual({ tools: [], namespaces: [] });
  });

  it("gives the same listing for the same tools in any order", () => {
    const tools = [
      entry("notes", "b"),
      entry("docs", "z"),
      entry("notes", "a"),
      entry("docs", "a"),
    ];
    const visible = [connection("notes"), connection("docs")];
    const one = listSourceTools(source(visible, tools), serverPlaced);
    const other = listSourceTools(
      source([...visible].reverse(), [...tools].reverse()),
      serverPlaced,
    );
    expect(JSON.stringify(other)).toBe(JSON.stringify(one));
    expect(one?.namespaces?.map((namespace) => namespace.name)).toEqual([
      "docs",
      "notes",
    ]);
    expect(one?.tools.map((tool) => tool.name)).toEqual([
      "docs__a",
      "docs__z",
      "notes__a",
      "notes__b",
    ]);
  });

  it("keeps a connection's namespace, with the same words, while its tools change, are all switched off or are not known yet", () => {
    const visible = [connection("docs", "Docs")];
    const namespacesFor = (tools: CatalogTool[] | null) =>
      JSON.stringify(
        listSourceTools(source(visible, tools), serverPlaced)?.namespaces,
      );
    const first = namespacesFor([entry("docs", "a")]);
    expect(first).toBe(
      JSON.stringify([
        { name: "docs", description: "Tools of the MCP connection Docs." },
      ]),
    );
    expect(
      namespacesFor([
        entry("docs", "a", { description: "Now says something else." }),
        entry("docs", "b"),
      ]),
    ).toBe(first);
    expect(namespacesFor([entry("docs", "a", { enabled: false })])).toBe(first);
    expect(namespacesFor(null)).toBe(first);
    expect(namespacesFor([])).toBe(first);
  });

  it("writes the namespace's words itself from the connection's name, in at most 120 characters", () => {
    const long = "A ".repeat(100) + "name";
    const listing = listSourceTools(
      source([connection("docs", long)], [entry("docs", "a")]),
      serverPlaced,
    );
    const description = listing?.namespaces?.[0]?.description ?? "";
    expect(description.startsWith("Tools of the MCP connection A A")).toBe(
      true,
    );
    expect(description.length).toBeLessThanOrEqual(NAMESPACE_DESCRIPTION_MAX);
    expect(description.endsWith("….")).toBe(true);
  });

  it("leaves out whole connections past 128 tools, with their namespaces", () => {
    const many = (slug: string, count: number) =>
      Array.from({ length: count }, (_, index) =>
        entry(slug, "t" + String(index).padStart(3, "0")),
      );
    const listing = listSourceTools(
      source(
        [connection("aa"), connection("bb"), connection("cc")],
        [...many("aa", 100), ...many("bb", 40), ...many("cc", 20)],
      ),
      serverPlaced,
    );
    expect(listing?.namespaces?.map((namespace) => namespace.name)).toEqual([
      "aa",
      "cc",
    ]);
    expect(listing?.tools).toHaveLength(120);
    expect(listing?.tools.some((tool) => tool.name.startsWith("bb__"))).toBe(
      false,
    );
  });

  it("offers tools of a connection no longer on for the thread to nobody", () => {
    const listing = listSourceTools(
      source([connection("docs")], [entry("docs", "a"), entry("gone", "a")]),
      serverPlaced,
    );
    expect(listing?.tools.map((tool) => tool.name)).toEqual(["docs__a"]);
  });

  it("names the connections in the instructions of an agent on a machine, without tool counts, and leaves bb harness to its namespaces", async () => {
    const host = await load();
    await expect
      .poll(
        async () =>
          (
            await host.harness.behavior.experimental_resolveToolSource(
              serverPlaced,
            )
          ).tools.length,
      )
      .toBeGreaterThan(0);
    const machine =
      await host.harness.behavior.resolveAgentConfiguration(onMachine);
    expect(machine.instructions).toContain(
      "bb is connected to these MCP servers: docs (Docs).",
    );
    expect(machine.instructions).not.toMatch(/\d+ tools?\b/u);
    const harness =
      await host.harness.behavior.resolveAgentConfiguration(serverPlaced);
    expect(harness.instructions).toBeNull();
    expect(harness.tools.map((tool) => tool.name)).toContain(
      "bb_mcp_call_tool",
    );
  });

  it("registers nothing on a bb without tool sources", () => {
    expect(
      registerToolSource(
        {},
        {
          service: { visible: () => [] },
          gateway: { callTool: () => Promise.reject(new Error("unused")) },
          snapshots: { get: () => null, invalidate: () => {} },
        },
      ),
    ).toBe(false);
  });
});
