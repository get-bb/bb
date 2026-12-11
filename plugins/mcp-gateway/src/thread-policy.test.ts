import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import type { JsonValue } from "@get-bb/plugin-sdk";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema, toolApprovalPayloadSchema } from "./cards.js";
import { TOOL_APPROVAL_RENDERER_ID } from "./renderer-ids.js";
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
  const toolCard = async () => {
    const entry = await card(TOOL_APPROVAL_RENDERER_ID);
    return { entry, payload: toolApprovalPayloadSchema.parse(entry.payload) };
  };
  const answer = async (
    decision: "once" | "thread" | "decline",
  ): Promise<void> => {
    const { entry, payload } = await toolCard();
    const value: JsonValue = {
      decision,
      proposalId: payload.proposalId,
      digest: payload.digest,
    };
    behavior.submitInteraction(entry.id, value);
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
    toolCard,
    answer,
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

describe("asking before a tool call", () => {
  it("asks before each call to a tool marked ask-first, and remembers 'in this thread' only for that thread", async () => {
    const server = await listen();
    const { cli, rpc, agentTool, toolCard, answer, cards } = load();
    await cli(["add", server.url, "--name", "Docs"]);
    await rpc("tools.setAskFirst", {
      connection: "docs",
      tool: "echo",
      on: true,
    });

    const first = agentTool("thr_a1", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "one" },
    });
    const { entry, payload } = await toolCard();
    expect(entry.threadId).toBe("thr_a1");
    expect(payload.title).toBe("Let the agent call echo?");
    expect(payload.rows.map((row) => [row.label, row.value])).toEqual([
      ["Tool", "echo"],
      ["Connection", "Docs"],
      ["Arguments", JSON.stringify({ text: "one" }, null, 2)],
    ]);
    expect(payload.note).toBe("You asked bb to ask before every call to echo.");
    expect(server.calls()).toBe(0);
    await answer("once");
    expect(text(await first)).toContain("echo(modern): one");
    expect(server.calls()).toBe(1);

    const second = agentTool("thr_a1", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "two" },
    });
    await answer("thread");
    expect(text(await second)).toContain("echo(modern): two");
    expect(
      text(
        await agentTool("thr_a1", "bb_mcp_call_tool", {
          name: "docs__echo",
          arguments: { text: "three" },
        }),
      ),
    ).toContain("echo(modern): three");
    expect(cards(TOOL_APPROVAL_RENDERER_ID)).toEqual([]);

    const other = agentTool("thr_a2", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "four" },
    });
    await answer("decline");
    expect(text(await other)).toContain(
      "The person declined the call to echo on Docs",
    );
    expect(server.calls()).toBe(3);
  });

  it("asks before every tool of a connection marked ask-first, and never asks a caller with no thread", async () => {
    const server = await listen();
    const { cli, rpc, agentTool, toolCard, answer } = load();
    await cli(["add", server.url, "--name", "Docs"]);
    expect(text(await cli(["ask-first", "docs", "on"]))).toContain(
      "bb asks before every call",
    );
    const call = agentTool("thr_a1", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "hi" },
    });
    const { payload } = await toolCard();
    expect(payload.note).toBe("You asked bb to ask before every call to Docs.");
    await answer("once");
    expect(text(await call)).toContain("echo(modern): hi");
    expect(
      text(await cli(["call", "docs__echo", "--args", '{"text":"terminal"}'])),
    ).toContain("echo(modern): terminal");
    expect(server.calls()).toBe(2);
    expect(text(await cli(["ask-first", "docs", "off"], "thr_a1"))).toContain(
      "Only the person can stop bb asking first",
    );
    expect(
      z
        .object({ connection: z.boolean() })
        .parse(await rpc("tools.askFirst", { connection: "docs" })).connection,
    ).toBe(true);
  });
});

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
  it("forgets a thread's setting and allowances when the thread is archived, and a connection's ask-first when it is removed", async () => {
    const server = await listen();
    const { cli, rpc, agentTool, answer, toolCard, host } = load();
    await cli(["add", server.url, "--name", "Docs"]);
    await rpc("tools.setAskFirst", {
      connection: "docs",
      tool: null,
      on: true,
    });
    const call = agentTool("thr_a1", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "hi" },
    });
    await answer("thread");
    await call;
    await rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "off",
    });
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: "thr_a1" }),
    });
    expect(await management(rpc, "thr_a1")).toBe("ask");
    const again = agentTool("thr_a1", "bb_mcp_call_tool", {
      name: "docs__echo",
      arguments: { text: "again" },
    });
    await toolCard();
    await answer("once");
    await again;

    await cli(["remove", "docs"]);
    await cli(["add", server.url, "--name", "Docs"]);
    expect(await rpc("tools.askFirst", { connection: "docs" })).toEqual({
      connection: false,
      tools: [],
    });
  });
});
