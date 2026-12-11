import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema } from "./cards.js";
import { EXPERIMENT_KEY, setUpGateway } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(): Promise<{ url: string; calls: () => number }> {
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
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls: () =>
      fake.received.filter((entry) => entry.rpcMethod === "tools/call").length,
  };
}

const THREADS: Record<string, string> = {
  thr_a1: "proj_a",
  thr_a2: "proj_a",
};

function load() {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
    agentSkillIds: ["mcp-gateway"],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => [
    { id: "proj_a", name: "Alpha project" },
  ]);
  host.harness.sdk.stub("threads.get", (input: unknown) => {
    const { threadId } = z.object({ threadId: z.string() }).parse(input);
    return {
      id: threadId,
      projectId: THREADS[threadId] ?? "proj_none",
      host: { id: "host_bee", name: "bee" },
      environment: { hostId: "host_bee", path: "/work/alpha" },
    };
  });
  setUpGateway(host.bb, {});
  const { behavior, inspection } = host.harness;
  const agentTool = (threadId: string, name: string, input: unknown) =>
    behavior.callAgentTool(name, input, {
      threadId,
      projectId: THREADS[threadId] ?? "proj_none",
    });
  const cli = (argv: string[], threadId?: string) =>
    behavior.runCli(
      argv,
      threadId === undefined
        ? {}
        : { threadId, projectId: THREADS[threadId] ?? "proj_none" },
    );
  const rpc = (method: string, input: unknown) =>
    behavior.callRpc(method, input);
  const cards = (rendererId: string) =>
    inspection.pendingInteractions.filter(
      (entry) => entry.rendererId === rendererId,
    );
  const card = async (rendererId: string) => {
    await expect.poll(() => cards(rendererId).length).toBe(1);
    const [entry] = cards(rendererId);
    if (entry === undefined) throw new Error(`no ${rendererId} card`);
    return entry;
  };
  const toolNames = async (threadId: string) =>
    (
      await host.harness.resolveAgentConfiguration(
        makePluginAgentConfigurationContext({
          thread: { id: threadId },
          project: { id: THREADS[threadId] ?? "proj_none" },
        }),
      )
    ).tools.map((tool) => tool.name);
  return {
    host,
    agentTool,
    cli,
    rpc,
    cards,
    card,
    toolNames,
  };
}

function text(result: unknown): string {
  return typeof result === "string" ? result : JSON.stringify(result);
}

async function management(
  rpc: ReturnType<typeof load>["rpc"],
  threadId: string,
): Promise<string> {
  return z
    .object({ management: z.string() })
    .parse(await rpc("access.thread", { threadId })).management;
}

describe("the management setting of a thread", () => {
  it("'off' hides the tools that change connections and refuses every change, also from the CLI", async () => {
    const server = await listen();
    const { cli, rpc, agentTool, cards, toolNames } = load();
    expect(await toolNames("thr_a1")).toContain("bb_mcp_add_connection");
    await rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "off",
    });
    expect(await management(rpc, "thr_a1")).toBe("off");
    const names = await toolNames("thr_a1");
    expect(names).not.toContain("bb_mcp_add_connection");
    expect(names).not.toContain("bb_mcp_remove_connection");
    expect(names).toContain("bb_mcp_call_tool");
    expect(await toolNames("thr_a2")).toContain("bb_mcp_add_connection");
    expect(
      text(
        await agentTool("thr_a1", "bb_mcp_add_connection", {
          name: "Docs",
          url: server.url,
          reason: "To read the docs.",
        }),
      ),
    ).toContain("Changing MCP connections is off for this thread");
    expect(
      text(await cli(["add", server.url, "--name", "Docs"], "thr_a1")),
    ).toContain("Changing MCP connections is off for this thread");
    expect(cards("approval")).toEqual([]);
  });

  it("'allow' adds and removes this project's connections without a card, and still asks for one for every project", async () => {
    const server = await listen();
    const { rpc, agentTool, card, cards, host } = load();
    await rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "allow",
    });
    const added = text(
      await agentTool("thr_a1", "bb_mcp_add_connection", {
        name: "Docs",
        url: server.url,
        home: "project",
        reason: "To read the docs.",
      }),
    );
    expect(added).toContain("Done without a card");
    expect(cards("approval")).toEqual([]);
    const removed = text(
      await agentTool("thr_a1", "bb_mcp_remove_connection", {
        connection: "docs",
        reason: "Done with it.",
      }),
    );
    expect(removed).toContain("Done without a card");
    expect(cards("approval")).toEqual([]);

    const everywhere = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url: server.url,
      reason: "To read the docs.",
    });
    const entry = await card("approval");
    expect(approvalPayloadSchema.parse(entry.payload).title).toBe("Add Docs?");
    host.harness.behavior.cancelInteraction(entry.id);
    expect(text(await everywhere)).toContain("declined");
  });

  it("can only be lowered from a thread, and the person sets it from a terminal", async () => {
    const { cli, rpc } = load();
    expect(text(await cli(["manage"], "thr_a1"))).toContain("thr_a1: ask.");
    expect(text(await cli(["manage", "allow"], "thr_a1"))).toContain(
      "From a thread this can only be lowered",
    );
    expect(await management(rpc, "thr_a1")).toBe("ask");
    expect(text(await cli(["manage", "off"], "thr_a1"))).toContain(
      "thr_a1: off.",
    );
    expect(text(await cli(["manage", "ask"], "thr_a1"))).toContain(
      "From a thread this can only be lowered",
    );
    expect(
      text(await cli(["manage", "allow", "--thread", "thr_a1"])),
    ).toContain("thr_a1: allow.");
    expect(text(await cli(["manage", "allow"]))).toContain(
      "Name the thread with --thread",
    );
  });
});

describe("what bb keeps", () => {
  it("forgets a thread's setting when the thread is archived", async () => {
    const { rpc, host } = load();
    await rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "off",
    });
    expect(await management(rpc, "thr_a1")).toBe("off");
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: "thr_a1" }),
    });
    expect(await management(rpc, "thr_a1")).toBe("ask");
  });
});

describe("tool calls", () => {
  it.each(["off", "ask", "allow"] as const)(
    "never ask the person anything in a thread whose setting is '%s'",
    async (setting) => {
      const server = await listen();
      const { cli, rpc, agentTool, host } = load();
      await cli(["add", server.url, "--name", "Docs"]);
      await rpc("access.setManagement", {
        threadId: "thr_a1",
        management: setting,
      });
      const result = await agentTool("thr_a1", "bb_mcp_call_tool", {
        name: "docs__echo",
        arguments: { text: "hi" },
      });
      expect(text(result)).toContain("echo(modern): hi");
      expect(server.calls()).toBe(1);
      expect(host.harness.inspection.pendingInteractions).toEqual([]);
    },
  );
});
