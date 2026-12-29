import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import entry, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { firstText } from "./testing/harness.js";
import { TOKEN_HEADER } from "./tokens.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(
  mode: "modern" | "legacy",
  requireKey?: string,
): Promise<string> {
  const fake = createFakeServer({
    mode,
    ...(requireKey === undefined
      ? {}
      : {
          requireHeader: {
            name: "authorization",
            value: `Bearer ${requireKey}`,
          },
        }),
  });
  const server = serve({
    fetch: (request) => fake.fetch(request),
    port: 0,
    hostname: "127.0.0.1",
  });
  if ("closeIdleConnections" in server) {
    server.on("request", (_request, response) => {
      response.once("finish", () => {
        if (!server.listening) server.closeIdleConnections();
      });
    });
  }
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    await fake.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

async function load(experiments: readonly string[] = [EXPERIMENT_KEY]) {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments,
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  await startPlugin(entry, { bb: host.bb });
  const cli = async (...argv: string[]) => {
    const result = await host.harness.behavior.runCli(argv);
    return {
      ...result,
      json: () => JSON.parse(result.stdout ?? "") as unknown,
    };
  };
  return { host, cli };
}

const tokenOutput = z.object({
  url: z.string(),
  header: z.string(),
  token: z.string(),
});

describe("the gateway plugin", () => {
  it("registers nothing while the experiment is off", async () => {
    const { host } = await load([]);
    expect(host.harness.registrations.httpRoutes).toEqual([]);
    expect(host.harness.registrations.cli).toBeNull();
  });

  it("adds a server, lists its tools and calls one from the CLI", async () => {
    const url = await listen("legacy", "s3cret");
    const { cli } = await load();
    expect((await cli("list")).stdout).toContain("No connections yet");

    const refused = await cli("add", url, "--name", "Docs");
    expect(refused.stdout).toContain("Could not reach the server");
    await cli("remove", "docs");

    const added = await cli("add", url, "--name", "Docs", "--bearer", "s3cret");
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain('Added "Docs" as docs.');
    expect(added.stdout).toContain("protocol 2025-11-25, 6 tools");

    const listed = await cli("list", "--json");
    expect(listed.stdout).not.toContain("s3cret");
    expect(listed.json()).toMatchObject({
      connections: [
        { slug: "docs", enabled: true, headerNames: ["Authorization"] },
      ],
    });

    expect((await cli("tools")).stdout).toContain(
      "docs__echo  Echo text back.",
    );
    const called = await cli("call", "docs__echo", "--args", '{"text":"hi"}');
    expect(called).toMatchObject({ exitCode: 0, stdout: "echo(legacy): hi" });
    expect(
      (await cli("call", "docs__echo", "--args", "nope")).exitCode,
    ).not.toBe(0);

    const resources = (await cli("resources")).stdout;
    expect(resources).toContain("docs+fixture://greeting  A fixed greeting.");
    expect(resources).toContain("docs+fixture://notes/{id}  A note by id.");
    expect(resources).toContain("prompt docs__greet  Greets someone.");
    expect(await cli("read", "docs+fixture://notes/beta")).toMatchObject({
      exitCode: 0,
      stdout: "note beta from fake",
    });
    expect((await cli("read", "fixture://notes/beta")).exitCode).not.toBe(0);
    expect(
      await cli("prompt", "docs__greet", "--args", '{"who":"Ada"}'),
    ).toMatchObject({ exitCode: 0, stdout: "user: Say hello to Ada." });

    await cli("disable", "docs");
    expect((await cli("tools")).stdout).toBe("No tools.");
    expect((await cli("call", "docs__echo")).stdout).toBe(
      "Unknown tool: docs__echo",
    );
    await cli("enable", "docs");
    expect((await cli("test", "docs")).exitCode).toBe(0);
    await cli("update", "docs", "--clear-headers");
    expect((await cli("test", "docs")).exitCode).toBe(1);
    expect((await cli("remove", "nope")).exitCode).not.toBe(0);
  });

  it("serves MCP clients that present a token, in both eras, and nobody else", async () => {
    const url = await listen("modern");
    const { host, cli } = await load();
    await cli("add", url, "--slug", "fake");
    expect(
      host.harness.registrations.httpRoutes.map((route) => [
        route.method,
        route.path,
        route.auth,
      ]),
    ).toEqual([
      ["GET", "/oauth/callback", "local"],
      ["GET", "/oauth/client.json", "none"],
      ["POST", "/mcp", "local"],
      ["GET", "/mcp", "local"],
      ["DELETE", "/mcp", "local"],
    ]);

    const minted = tokenOutput.parse(
      (await cli("token", "--ttl", "5m", "--json")).json(),
    );
    expect(minted.url).toBe(
      "http://127.0.0.1:4000/api/v1/plugins/bb--mcp-gateway/http/mcp",
    );
    expect(minted.header).toBe(TOKEN_HEADER);

    const route =
      (headers: Record<string, string>): typeof fetch =>
      async (resource, init) => {
        const request = new Request(resource, init);
        const target = new URL(request.url);
        const merged = new Headers(request.headers);
        for (const [name, value] of Object.entries(headers))
          merged.set(name, value);
        return host.harness.behavior.fetchHttp(
          request.method,
          `${target.pathname}${target.search}`,
          {
            headers: Object.fromEntries(merged.entries()),
            ...(request.method === "POST"
              ? { body: await request.text() }
              : {}),
          },
        );
      };
    const connect = async (
      era: "modern" | "legacy",
      path: string,
      headers: Record<string, string>,
    ) => {
      const client = new Client(
        { name: "test", version: "1" },
        {
          versionNegotiation: {
            mode: era === "modern" ? { pin: "2026-07-28" } : "legacy",
          },
        },
      );
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://gateway.test${path}`),
          { fetch: route(headers) },
        ),
      );
      cleanups.push(() => client.close());
      return client;
    };

    await expect(connect("modern", "/mcp", {})).rejects.toThrow();
    await expect(
      connect("legacy", "/mcp", { [TOKEN_HEADER]: "bbgw_s_forged.sig" }),
    ).rejects.toThrow();

    for (const era of ["modern", "legacy"] as const) {
      const aggregate = await connect(era, "/mcp", {
        [TOKEN_HEADER]: minted.token,
      });
      const result = await aggregate.callTool({
        name: "fake__echo",
        arguments: { text: era },
      });
      expect(firstText(result)).toBe(`echo(modern): ${era}`);
      const single = await connect(era, "/mcp?connection=fake", {
        [TOKEN_HEADER]: minted.token,
      });
      expect(
        (await single.listTools()).tools.map((tool) => tool.name),
      ).toContain("echo");
    }
  });

  it("lists, names and revokes the tokens the CLI prints, and ends a revoked token's sessions", async () => {
    const url = await listen("modern");
    const { host, cli } = await load();
    await cli("add", url, "--slug", "fake");
    const mintedSchema = z.object({
      token: z.string(),
      id: z.string(),
      name: z.string().nullable(),
      expiresAt: z.string(),
    });
    const cursor = mintedSchema.parse(
      (await cli("token", "--name", "Cursor", "--json")).json(),
    );
    const plain = mintedSchema.parse((await cli("token", "--json")).json());
    expect(cursor.name).toBe("Cursor");
    expect(plain.name).toBeNull();
    const text = await cli("token");
    expect(text.stdout).toMatch(/bb mcp-gateway revoke-token \S+/u);

    const connect = async (token: string) => {
      const client = new Client(
        { name: "outside", version: "1" },
        { versionNegotiation: { mode: "legacy" } },
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
          fetch: async (resource, init) => {
            const request = new Request(resource, init);
            const headers = new Headers(request.headers);
            headers.set(TOKEN_HEADER, token);
            return host.harness.behavior.fetchHttp(request.method, "/mcp", {
              headers: Object.fromEntries(headers.entries()),
              ...(request.method === "POST"
                ? { body: await request.text() }
                : {}),
            });
          },
        }),
      );
      cleanups.push(() => client.close());
      return client;
    };
    const revoked = await connect(cursor.token);
    const kept = await connect(plain.token);
    expect(
      firstText(
        await revoked.callTool({
          name: "fake__echo",
          arguments: { text: "a" },
        }),
      ),
    ).toBe("echo(modern): a");

    const listedSchema = z.object({
      tokens: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          scope: z.object({
            threadId: z.string().nullable(),
            projectId: z.string().nullable(),
          }),
          createdAt: z.string(),
          expiresAt: z.string(),
          lastUsedAt: z.string().nullable(),
          revokedAt: z.string().nullable(),
        }),
      ),
    });
    const listed = listedSchema.parse((await cli("tokens", "--json")).json());
    expect(listed.tokens.map((token) => [token.id, token.name])).toEqual([
      [cursor.id, "Cursor"],
      [plain.id, "CLI"],
      [expect.any(String), "CLI"],
    ]);
    expect(listed.tokens[0]).toMatchObject({
      scope: { threadId: null, projectId: null },
      expiresAt: cursor.expiresAt,
      lastUsedAt: expect.any(String),
      revokedAt: null,
    });
    const listedText = (await cli("tokens")).stdout ?? "";
    expect(listedText).toContain(`${cursor.id}  Cursor  global connections`);
    for (const secret of [cursor.token, plain.token]) {
      expect(listedText).not.toContain(secret);
      expect(JSON.stringify(listed)).not.toContain(secret);
    }

    const fromThread = await host.harness.behavior.runCli(
      ["revoke-token", cursor.id],
      { threadId: "thr_agent", projectId: "proj_1" },
    );
    expect(fromThread.exitCode).not.toBe(0);
    expect(
      firstText(
        await revoked.callTool({
          name: "fake__echo",
          arguments: { text: "b" },
        }),
      ),
    ).toBe("echo(modern): b");

    const done = await cli("revoke-token", cursor.id, "--json");
    expect(done.json()).toEqual({
      id: cursor.id,
      outcome: "revoked",
      ended: 1,
    });
    await expect(
      revoked.callTool({ name: "fake__echo", arguments: { text: "c" } }),
    ).rejects.toThrow();
    await expect(connect(cursor.token)).rejects.toThrow();
    expect(
      firstText(
        await kept.callTool({ name: "fake__echo", arguments: { text: "d" } }),
      ),
    ).toBe("echo(modern): d");
    expect(
      listedSchema.parse((await cli("tokens", "--json")).json()).tokens[0]
        ?.revokedAt,
    ).toEqual(expect.any(String));
    expect((await cli("revoke-token", cursor.id)).stdout).toBe(
      `Token ${cursor.id} was already revoked.`,
    );
    expect((await cli("revoke-token", "nope")).exitCode).not.toBe(0);
    expect(
      (await cli("revoke-token", "--", "-nope", "--json")).stdout,
    ).not.toContain("unknown_option");
  });

  it("offers the same operations over RPC", async () => {
    const url = await listen("modern");
    const { host } = await load();
    const rpc = host.harness.behavior.callRpc;
    const added = z
      .object({
        connection: z.object({ id: z.string(), slug: z.string() }),
        probe: z.object({ ok: z.boolean() }),
      })
      .parse(await rpc("connections.add", { name: "Fake", url }));
    expect(added).toMatchObject({
      connection: { slug: "fake" },
      probe: { ok: true },
    });
    expect(await rpc("connections.list", null)).toMatchObject({
      connections: [{ slug: "fake" }],
    });
    expect(await rpc("tools.list", { connection: "fake" })).toMatchObject({
      failed: [],
    });
    expect(await rpc("connections.test", { connection: "fake" })).toMatchObject(
      { ok: true, era: "modern" },
    );
    await rpc("connections.update", {
      connection: "fake",
      update: { enabled: false },
    });
    expect(await rpc("tools.list", {})).toMatchObject({
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "fake__echo", enabled: true }),
      ]),
    });
    await rpc("tools.setEnabled", {
      connection: "fake",
      tool: "echo",
      enabled: false,
    });
    expect(await rpc("tools.list", { connection: "fake" })).toMatchObject({
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "fake__echo", enabled: false }),
      ]),
    });
    await expect(
      rpc("connections.test", { connection: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await rpc("connections.remove", { connection: "fake" })).toEqual({
      removed: added.connection.id,
    });
  });

  it("keeps the names its app used before for keys, sign-outs, apps and machines", async () => {
    const url = await listen("modern");
    const { host } = await load();
    host.harness.sdk.stub("hosts.list", () => [
      { id: "host_bee", name: "bee", status: "connected" },
    ]);
    host.harness.sdk.stub("system.config", () => ({
      primaryHostId: "host_bee",
    }));
    const rpc = host.harness.behavior.callRpc;
    await rpc("connections.add", { name: "Fake", url });
    expect(
      await rpc("connections.setHeaderValues", {
        connection: "fake",
        values: { "X-Key": "k" },
      }),
    ).toMatchObject({ connection: { headerNames: ["X-Key"] } });
    for (const [method, input] of [
      ["connections.revokeLaunch", { connection: "fake" }],
      ["connections.setEnvValues", { connection: "fake", values: {} }],
    ] as const)
      await expect(rpc(method, input)).rejects.toMatchObject({
        code: "invalid",
      });
    expect(
      await rpc("connections.signOut", { connection: "fake" }),
    ).toMatchObject({ wasSignedIn: false, revoked: false });
    for (const method of ["organization.signOut", "organization.forget"])
      expect(await rpc(method, {})).toMatchObject({ configured: false });
    expect(await rpc("imports.machines", null)).toMatchObject({
      machines: [{ id: "host_bee" }],
      defaultId: "host_bee",
    });
    expect(await rpc("apps.get", { threadId: "t", callId: "c" })).toEqual({
      app: null,
    });
    for (const [method, input] of [
      ["apps.callTool", { appId: "none", name: "x", arguments: {} }],
      ["apps.readResource", { appId: "none", uri: "ui://x" }],
      ["apps.sendMessage", { appId: "none", text: "hi" }],
    ] as const)
      await expect(rpc(method, input)).rejects.toMatchObject({
        code: "not_found",
      });
  });

  it("gives agents tools to find and call a connection's tools", async () => {
    const url = await listen("modern");
    const { host, cli } = await load();
    await cli("add", url, "--name", "Fake");
    const call = host.harness.behavior.callAgentTool;

    expect(
      host.harness.inspection.registrations.agentTools.map((tool) => tool.name),
    ).toEqual([
      "bb_mcp_list_connections",
      "bb_mcp_search_tools",
      "bb_mcp_call_tool",
      "bb_mcp_test_connection",
      "bb_mcp_list_resources",
      "bb_mcp_read_resource",
      "bb_mcp_get_prompt",
      "bb_mcp_list_skills",
      "bb_mcp_load_skill",
      "bb_mcp_read_skill_file",
      "bb_mcp_add_connection",
      "bb_mcp_import_connections",
      "bb_mcp_update_connection",
      "bb_mcp_sign_in",
      "bb_mcp_remove_connection",
    ]);
    expect(String(await call("bb_mcp_list_connections", {}))).toContain(
      '"connection": "fake"',
    );

    const found = z
      .object({
        tools: z.array(z.object({ name: z.string() })),
        matched: z.number(),
      })
      .parse(
        JSON.parse(
          String(await call("bb_mcp_search_tools", { query: "echo text" })),
        ),
      );
    expect(found.tools[0]?.name).toBe("fake__echo");
    expect(found.matched).toBeLessThan(5);
    const instructed = async (input: Record<string, unknown>) =>
      z
        .object({ serverInstructions: z.unknown() })
        .parse(JSON.parse(String(await call("bb_mcp_search_tools", input))))
        .serverInstructions;
    expect(await instructed({ query: "echo text" })).toMatch(
      /search with connection set to read it: fake$/u,
    );
    expect(await instructed({ query: "echo", connection: "fake" })).toEqual({
      from: "Written by the MCP server of Fake, not by bb or the person.",
      text: "Instructions of fake.",
    });

    expect(
      await call("bb_mcp_call_tool", {
        name: "fake__echo",
        arguments: { text: "from an agent" },
      }),
    ).toEqual({
      content: [{ type: "text", text: "echo(modern): from an agent" }],
    });
    expect(
      await call("bb_mcp_call_tool", { name: "fake__missing" }),
    ).toMatchObject({ isError: true });
    expect(
      await call("bb_mcp_test_connection", { connection: "nope" }),
    ).toMatchObject({ isError: true });

    const listing = z
      .object({
        resources: z.array(z.object({ uri: z.string() })),
        templates: z.array(z.object({ uriTemplate: z.string() })),
        prompts: z.array(z.object({ name: z.string() })),
      })
      .parse(JSON.parse(String(await call("bb_mcp_list_resources", {}))));
    expect(listing).toMatchObject({
      resources: [{ uri: "fake+fixture://greeting" }],
      templates: [{ uriTemplate: "fake+fixture://notes/{id}" }],
      prompts: [{ name: "fake__greet" }, { name: "fake__quote" }],
    });
    expect(
      await call("bb_mcp_read_resource", { uri: "fake+fixture://notes/beta" }),
    ).toEqual({ content: [{ type: "text", text: "note beta from fake" }] });
    expect(
      await call("bb_mcp_read_resource", { uri: "fixture://greeting" }),
    ).toMatchObject({ isError: true });
    expect(
      JSON.stringify(
        await call("bb_mcp_get_prompt", {
          name: "fake__greet",
          arguments: { who: "Ada" },
        }),
      ),
    ).toContain("user: Say hello to Ada.");
    expect(
      await call("bb_mcp_get_prompt", { name: "fake__nope" }),
    ).toMatchObject({ isError: true });
  });

  it.each(["modern", "legacy"] as const)(
    "shows a %s server's question to the person in the thread and passes the answer on",
    async (era) => {
      const url = await listen(era);
      const { host, cli } = await load();
      await cli("add", url, "--name", "Fake");

      const pending = host.harness.behavior.callAgentTool(
        "bb_mcp_call_tool",
        { name: "fake__ask_color" },
        { threadId: "thr_asks" },
      );
      await expect
        .poll(() => host.harness.inspection.pendingInteractions.length)
        .toBe(1);
      const [question] = host.harness.inspection.pendingInteractions;
      expect(question).toMatchObject({
        threadId: "thr_asks",
        rendererId: "elicitation",
        title: "Fake is asking",
        payload: {
          kind: "form",
          serverName: "Fake",
          message: "What is your favourite colour?",
        },
      });
      host.harness.behavior.submitInteraction(question?.id ?? "", {
        action: "accept",
        content: { color: "teal" },
      });
      expect(await pending).toEqual({
        content: [{ type: "text", text: `colour(${era}): teal` }],
      });
    },
  );

  it.each(["thread.archived", "thread.deleted"] as const)(
    "withdraws the question and ends the call when its thread is %s",
    async (event) => {
      const url = await listen("legacy");
      const { host, cli } = await load();
      await cli("add", url, "--name", "Fake");
      const pending = host.harness.behavior.callAgentTool(
        "bb_mcp_call_tool",
        { name: "fake__ask_color" },
        { threadId: "thr_asks" },
      );
      await expect
        .poll(() => host.harness.inspection.pendingInteractions.length)
        .toBe(1);
      await host.harness.behavior.emitThreadEvent(event, {
        thread: makeThreadResponse({ id: "thr_asks" }),
      });
      expect(JSON.stringify(await pending)).toContain("its thread was stopped");
      await expect
        .poll(() => host.harness.inspection.pendingInteractions.length)
        .toBe(0);
    },
  );

  it("ends the call as cancelled when the person dismisses the question", async () => {
    const url = await listen("legacy");
    const { host, cli } = await load();
    await cli("add", url, "--name", "Fake");
    const pending = host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "fake__ask_color" },
      { threadId: "thr_asks" },
    );
    await expect
      .poll(() => host.harness.inspection.pendingInteractions.length)
      .toBe(1);
    host.harness.behavior.cancelInteraction(
      host.harness.inspection.pendingInteractions[0]?.id ?? "",
    );
    const result = await pending;
    expect(JSON.stringify(result)).toContain("cancel");
  });
});
