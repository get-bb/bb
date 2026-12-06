import { serve } from "@hono/node-server";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import plugin, { EXPERIMENT_KEY } from "./server.js";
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
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    await fake.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

function load(experiments: readonly string[] = [EXPERIMENT_KEY]) {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments,
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  plugin(host.bb);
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
  it("registers nothing while the experiment is off", () => {
    const { host } = load([]);
    expect(host.harness.registrations.httpRoutes).toEqual([]);
    expect(host.harness.registrations.cli).toBeNull();
  });

  it("adds a server, lists its tools and calls one from the CLI", async () => {
    const url = await listen("legacy", "s3cret");
    const { cli } = load();
    expect((await cli("list")).stdout).toContain("No connections yet");

    const refused = await cli("add", url, "--name", "Docs");
    expect(refused.stdout).toContain("Could not reach the server");
    await cli("remove", "docs");

    const added = await cli("add", url, "--name", "Docs", "--bearer", "s3cret");
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain('Added "Docs" as docs.');
    expect(added.stdout).toContain("protocol 2025-11-25, 5 tools");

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
    const { host, cli } = load();
    await cli("add", url, "--slug", "fake");
    expect(
      host.harness.registrations.httpRoutes.map((route) => [
        route.method,
        route.path,
        route.auth,
      ]),
    ).toEqual([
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

  it("offers the same operations over RPC", async () => {
    const url = await listen("modern");
    const { host } = load();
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
    expect(await rpc("tools.list", {})).toEqual({ tools: [], failed: [] });
    await expect(
      rpc("connections.test", { connection: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await rpc("connections.remove", { connection: "fake" })).toEqual({
      removed: added.connection.id,
    });
  });
});
