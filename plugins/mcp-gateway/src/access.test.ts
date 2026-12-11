import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import Database from "better-sqlite3";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ACCESS_MIGRATIONS, createAccessStore, isOn } from "./access.js";
import { MIGRATIONS } from "./connections.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { TOKEN_HEADER } from "./tokens.js";

const PLUGIN_ID = "bb--mcp-gateway";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(): Promise<string> {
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
  return `http://127.0.0.1:${port}/mcp`;
}

const THREADS: Record<string, string> = {
  thr_a1: "proj_a",
  thr_a2: "proj_a",
  thr_b1: "proj_b",
};

function load() {
  const host = createFakePluginHost({
    pluginId: PLUGIN_ID,
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => [
    { id: "proj_a", name: "Alpha project" },
    { id: "proj_b", name: "Beta project" },
  ]);
  host.harness.sdk.stub("threads.get", (input: unknown) => {
    const { threadId } = z.object({ threadId: z.string() }).parse(input);
    return { id: threadId, projectId: THREADS[threadId] ?? "proj_none" };
  });
  plugin(host.bb);
  const cli = (...argv: string[]) => host.harness.behavior.runCli(argv);
  const rpc = (method: string, input: unknown) =>
    host.harness.behavior.callRpc(method, input);
  const agentTool = (threadId: string, name: string, input: unknown) =>
    host.harness.behavior.callAgentTool(name, input, {
      threadId,
      projectId: THREADS[threadId] ?? "proj_none",
    });
  const nativeClient = async (
    threadId: string,
    onToolsChanged?: () => void,
  ): Promise<Client | null> => {
    const servers = await host.harness.behavior.experimental_resolveMcpServers(
      makePluginAgentConfigurationContext({
        thread: { id: threadId },
        project: { id: THREADS[threadId] ?? "proj_none" },
        provider: { id: "claude-code" },
      }),
    );
    const token = servers[0]?.headers[TOKEN_HEADER];
    if (token === undefined) return null;
    const client = new Client(
      { name: "harness", version: "1" },
      onToolsChanged === undefined
        ? {}
        : { listChanged: { tools: { onChanged: onToolsChanged } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
        fetch: async (resource, init) => {
          const request = new Request(resource, init);
          const headers = new Headers(request.headers);
          headers.set(TOKEN_HEADER, token);
          return host.harness.behavior.fetchHttp(request.method, "/mcp", {
            experimental_caller: { kind: "machine", hostId: "host-test" },
            headers: Object.fromEntries(headers.entries()),
            ...(request.body === null ? {} : { body: await request.text() }),
          });
        },
      }),
    );
    cleanups.push(() => client.close());
    return client;
  };
  return { host, cli, rpc, agentTool, nativeClient };
}

async function toolNames(client: Client | null): Promise<string[]> {
  if (client === null) return [];
  return (await client.listTools()).tools.map((tool) => tool.name).sort();
}

describe("threads a connection is on in", () => {
  it("counts live threads where only the thread's switch turns it on, in RPC and CLI", async () => {
    const { host, cli, rpc } = load();
    const titles: Record<string, string> = {
      thr_a1: "Fix the login",
      thr_a2: "Old work",
      thr_b1: "Write the docs",
    };
    host.harness.sdk.stub("threads.get", (input: unknown) => {
      const { threadId } = z.object({ threadId: z.string() }).parse(input);
      if (threadId === "thr_gone") throw new Error("not found");
      return {
        id: threadId,
        projectId: THREADS[threadId] ?? "proj_none",
        title: titles[threadId] ?? null,
        archivedAt: threadId === "thr_a2" ? 1 : null,
      };
    });
    const url = await listen();
    await cli("add", url, "--slug", "optin", "--off");
    await cli("add", url, "--slug", "onlya", "--home", "proj_a", "--off");
    await cli("add", url, "--slug", "everyone");
    for (const threadId of ["thr_a1", "thr_a2", "thr_b1", "thr_gone"]) {
      await rpc("access.setThread", {
        threadId,
        connection: "optin",
        override: "on",
      });
    }
    await rpc("access.setThread", {
      threadId: "thr_b1",
      connection: "onlya",
      override: "on",
    });
    await rpc("access.setThread", {
      threadId: "thr_a1",
      connection: "everyone",
      override: "on",
    });

    const listing = z
      .object({
        connections: z.array(z.object({ id: z.string(), slug: z.string() })),
        threadsOn: z
          .record(
            z.string(),
            z.array(z.object({ id: z.string(), title: z.string() })),
          )
          .optional(),
      })
      .parse(await rpc("connections.list", null));
    const bySlug = Object.fromEntries(
      listing.connections.map((connection) => [
        connection.slug,
        listing.threadsOn?.[connection.id] ?? [],
      ]),
    );
    expect(bySlug).toEqual({
      optin: [
        { id: "thr_a1", title: "Fix the login" },
        { id: "thr_b1", title: "Write the docs" },
      ],
      onlya: [],
      everyone: [],
    });

    const listed = await cli("list");
    expect(listed.stdout).toMatch(
      /optin {2}off .*on in 2 threads: Fix the login, Write the docs/u,
    );
    expect(listed.stdout).not.toMatch(/everyone .*on in/u);
  });
});

describe("naming the threads a connection is on in", () => {
  it("names a side chat without a title after the thread it came from, as bb does", async () => {
    const { host, cli, rpc } = load();
    const threads: Record<string, Record<string, unknown>> = {
      thr_main: { title: null, titleFallback: "Fix the login" },
      thr_side: {
        title: null,
        titleFallback: null,
        sourceThreadId: "thr_main",
        parentThreadId: "thr_main",
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
      },
      thr_orphan: {
        title: null,
        sourceThreadId: "thr_gone",
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
      },
      thr_named: {
        title: "Check the copy",
        sourceThreadId: "thr_main",
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
      },
      thr_fork: {
        title: null,
        sourceThreadId: "thr_main",
        originKind: "fork",
        originPluginId: null,
        visibility: "visible",
      },
    };
    host.harness.sdk.stub("threads.get", (input: unknown) => {
      const { threadId } = z.object({ threadId: z.string() }).parse(input);
      const thread = threads[threadId];
      if (thread === undefined) throw new Error("not found");
      return {
        id: threadId,
        projectId: "proj_a",
        archivedAt: null,
        ...thread,
      };
    });
    const url = await listen();
    await cli("add", url, "--slug", "optin", "--off");
    for (const threadId of [
      "thr_side",
      "thr_orphan",
      "thr_named",
      "thr_fork",
    ]) {
      await rpc("access.setThread", {
        threadId,
        connection: "optin",
        override: "on",
      });
    }
    const listing = z
      .object({
        threadsOn: z.record(
          z.string(),
          z.array(z.object({ id: z.string(), title: z.string() })),
        ),
      })
      .parse(await rpc("connections.list", null));
    expect(Object.values(listing.threadsOn)[0]).toEqual([
      { id: "thr_fork", title: "Untitled thread" },
      { id: "thr_named", title: "Check the copy" },
      { id: "thr_orphan", title: "Side chat" },
      { id: "thr_side", title: "Side chat in Fix the login" },
    ]);
    expect((await cli("list")).stdout).toContain("Side chat in Fix the login");
  });
});

describe("who can use a connection", () => {
  it("resolves thread over project over the connection's default, inside its home", () => {
    const db = new Database(":memory:");
    for (const statement of [...MIGRATIONS, ...ACCESS_MIGRATIONS])
      db.exec(statement);
    const insert = db.prepare(
      "INSERT INTO connections (id, slug, name, url, era, enabled, header_names, home_project_id, created_at, updated_at) VALUES (?, ?, ?, 'http://x', 'auto', ?, '[]', ?, 0, 0)",
    );
    insert.run("c_on", "on", "On", 1, null);
    insert.run("c_off", "off", "Off", 0, null);
    insert.run("c_home", "home", "Home", 1, "proj_a");
    const access = createAccessStore(db);
    const scope = { threadId: "thr_1", projectId: "proj_a" };
    expect([...access.visible(scope)].sort()).toEqual(["c_home", "c_on"]);
    expect([
      ...access.visible({ threadId: null, projectId: "proj_b" }),
    ]).toEqual(["c_on"]);

    expect(access.set("c_off", { kind: "project", id: "proj_a" }, "on")).toBe(
      true,
    );
    expect(access.set("c_off", { kind: "project", id: "proj_a" }, "on")).toBe(
      false,
    );
    expect(access.visible(scope).has("c_off")).toBe(true);
    access.set("c_off", { kind: "thread", id: "thr_1" }, "off");
    expect(access.visible(scope).has("c_off")).toBe(false);
    expect(access.visible({ ...scope, threadId: "thr_2" }).has("c_off")).toBe(
      true,
    );
    access.set("c_home", { kind: "thread", id: "thr_9" }, "on");
    expect(
      access.visible({ threadId: "thr_9", projectId: "proj_b" }).has("c_home"),
    ).toBe(false);
    access.set("c_off", { kind: "thread", id: "thr_1" }, null);
    expect(access.visible(scope).has("c_off")).toBe(true);
    expect(
      isOn(
        {
          connectionId: "x",
          homeProjectId: null,
          enabled: false,
          project: "off",
          thread: "on",
        },
        scope,
      ),
    ).toBe(true);

    expect(access.setTool("c_on", "echo", false)).toBe(true);
    expect(access.setTool("c_on", "echo", false)).toBe(false);
    expect(access.disabledTools(["c_on", "c_off"])).toEqual(
      new Map([["c_on", new Set(["echo"])]]),
    );
    access.forget("c_on");
    expect(access.disabledTools(["c_on"]).size).toBe(0);
  });

  it("serves each thread only the connections and tools switched on for it, and tells it when that changes", async () => {
    const { cli, rpc, agentTool, nativeClient } = load();
    const url = await listen();
    await cli("add", url, "--slug", "everyone");
    await cli("add", url, "--slug", "optin", "--off");
    await cli("add", url, "--slug", "onlya", "--home", "proj_a");

    let changes = 0;
    const a1 = await nativeClient("thr_a1", () => {
      changes += 1;
    });
    const b1 = await nativeClient("thr_b1");
    expect(await toolNames(a1)).toEqual(
      expect.arrayContaining(["everyone__echo", "onlya__echo"]),
    );
    expect(
      (await toolNames(a1)).some((name) => name.startsWith("optin__")),
    ).toBe(false);
    expect(
      (await toolNames(b1)).some((name) => name.startsWith("onlya__")),
    ).toBe(false);

    await rpc("access.setProject", {
      projectId: "proj_a",
      connection: "optin",
      override: "on",
    });
    await expect.poll(() => changes).toBeGreaterThan(0);
    expect(await toolNames(a1)).toContain("optin__echo");
    expect(await toolNames(b1)).not.toContain("optin__echo");

    await rpc("access.setThread", {
      threadId: "thr_a1",
      connection: "everyone",
      override: "off",
    });
    expect(await toolNames(a1)).not.toContain("everyone__echo");
    await expect(
      (a1 as Client).callTool({
        name: "everyone__echo",
        arguments: { text: "x" },
      }),
    ).rejects.toThrow("Unknown tool: everyone__echo");
    const a2 = await nativeClient("thr_a2");
    expect(await toolNames(a2)).toContain("everyone__echo");

    await rpc("tools.setEnabled", {
      connection: "optin",
      tool: "echo",
      enabled: false,
    });
    expect(await toolNames(a1)).not.toContain("optin__echo");
    expect(await toolNames(a1)).toContain("optin__slow_count");
    expect(
      await agentTool("thr_a1", "bb_mcp_call_tool", {
        name: "optin__echo",
        arguments: { text: "x" },
      }),
    ).toMatchObject({ isError: true });
    expect(
      await agentTool("thr_a2", "bb_mcp_call_tool", {
        name: "everyone__echo",
        arguments: { text: "from a2" },
      }),
    ).toEqual({ content: [{ type: "text", text: "echo(modern): from a2" }] });

    const listed = z
      .array(z.object({ connection: z.string(), on: z.boolean() }))
      .parse(
        JSON.parse(
          String(await agentTool("thr_b1", "bb_mcp_list_connections", {})),
        ),
      );
    expect(
      listed.sort((x, y) => x.connection.localeCompare(y.connection)),
    ).toEqual([
      expect.objectContaining({ connection: "everyone", on: true }),
      expect.objectContaining({ connection: "optin", on: false }),
    ]);

    expect(await rpc("access.thread", { threadId: "thr_a1" })).toMatchObject({
      projectId: "proj_a",
      connections: [
        { connection: "everyone", override: "off", on: false },
        { connection: "onlya", override: null, on: true },
        { connection: "optin", override: null, on: true },
      ],
    });
    expect(await rpc("access.project", { projectId: "proj_b" })).toMatchObject({
      project: { name: "Beta project" },
      connections: [
        { connection: "everyone", on: true },
        { connection: "optin", on: false },
      ],
    });
    await expect(
      rpc("access.project", { projectId: "proj_gone" }),
    ).rejects.toMatchObject({ code: "not_found" });

    expect(await cli("list", "--thread", "thr_a1")).toMatchObject({
      exitCode: 0,
      stdout: [
        "everyone  off  127.0.0.1  (switched off here)",
        "onlya  on   127.0.0.1  (inherited)",
        "optin  on   127.0.0.1  (inherited)",
      ].join("\n"),
    });
    const inB = z
      .object({
        projectId: z.string(),
        connections: z.array(
          z.object({ connection: z.string(), on: z.boolean() }),
        ),
      })
      .parse(
        JSON.parse(
          String(
            (
              (await cli("list", "--project", "proj_b", "--json")) as {
                stdout: string;
              }
            ).stdout,
          ),
        ),
      );
    expect(inB).toMatchObject({
      projectId: "proj_b",
      connections: [
        { connection: "everyone", on: true },
        { connection: "optin", on: false },
      ],
    });
  });

  it("drops a connection's switches with it and gives a thread no server when nothing is on", async () => {
    const { cli, rpc, nativeClient } = load();
    const url = await listen();
    await cli("add", url, "--slug", "solo", "--off");
    expect(await nativeClient("thr_a1")).toBeNull();
    await rpc("access.setThread", {
      threadId: "thr_a1",
      connection: "solo",
      override: "on",
    });
    expect(await toolNames(await nativeClient("thr_a1"))).toContain(
      "solo__echo",
    );
    await cli("tool", "solo", "echo", "off");
    await cli("remove", "solo");
    await cli("add", url, "--slug", "solo", "--off");
    expect(await nativeClient("thr_a1")).toBeNull();
    expect(await rpc("tools.list", { connection: "solo" })).toMatchObject({
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "solo__echo", enabled: true }),
      ]),
    });
  });
});
