import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  NATIVE_SERVER_NAME,
  NATIVE_TOKEN_TTL_MS,
  contributeNativeMcpServer,
} from "./native.js";
import { loadSecretBox } from "./secrets.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { firstText } from "./testing/harness.js";
import {
  ROTATION_GRACE_MS,
  TOKEN_HEADER,
  TOKEN_MIGRATIONS,
  createSessionTokens,
} from "./tokens.js";

const PLUGIN_ID = "bb--mcp-gateway";
const SERVER_PATH = `/api/v1/plugins/${PLUGIN_ID}/http/mcp`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listenFakeServer(): Promise<string> {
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

function loadPlugin(experiments: readonly string[] = [EXPERIMENT_KEY]) {
  const host = createFakePluginHost({
    pluginId: PLUGIN_ID,
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments,
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  plugin(host.bb);
  return host;
}

function contextFor(threadId: string, providerId: string) {
  return makePluginAgentConfigurationContext({
    thread: { id: threadId },
    provider: { id: providerId },
  });
}

describe("handing the gateway to agents", () => {
  it("contributes nothing while the experiment is off or no connection is enabled", async () => {
    const off = loadPlugin([]);
    expect(off.harness.registrations.experimental_mcpServersProvider).toBe(
      null,
    );

    const on = loadPlugin();
    const resolve = on.harness.behavior.experimental_resolveMcpServers;
    expect(await resolve(contextFor("thr_1", "claude-code"))).toEqual([]);

    const url = await listenFakeServer();
    await on.harness.behavior.runCli(["add", url, "--slug", "fake"]);
    expect(await resolve(contextFor("thr_1", "claude-code"))).toHaveLength(1);

    await on.harness.behavior.runCli(["disable", "fake"]);
    expect(await resolve(contextFor("thr_1", "claude-code"))).toEqual([]);
  });

  it("gives an MCP harness its route and a token that opens the gateway as that thread", async () => {
    const host = loadPlugin();
    const url = await listenFakeServer();
    await host.harness.behavior.runCli(["add", url, "--slug", "fake"]);

    const servers = await host.harness.behavior.experimental_resolveMcpServers(
      contextFor("thr_codex", "codex"),
    );
    expect(servers).toEqual([
      {
        name: NATIVE_SERVER_NAME,
        url: { serverPath: SERVER_PATH },
        headers: { [TOKEN_HEADER]: expect.stringMatching(/^bbgw_s_/u) },
      },
    ]);
    expect(
      host.harness.logEntries.filter((entry) => entry.level !== "info"),
    ).toEqual([]);

    const headers = servers[0]?.headers ?? {};
    const client = new Client({ name: "harness", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
        fetch: async (resource, init) => {
          const request = new Request(resource, init);
          const merged = new Headers(request.headers);
          for (const [name, value] of Object.entries(headers)) {
            merged.set(name, value);
          }
          return host.harness.behavior.fetchHttp(request.method, "/mcp", {
            headers: Object.fromEntries(merged.entries()),
            ...(request.method === "POST"
              ? { body: await request.text() }
              : {}),
          });
        },
      }),
    );
    cleanups.push(() => client.close());
    const result = await client.callTool({
      name: "fake__echo",
      arguments: { text: "native" },
    });
    expect(firstText(result)).toBe("echo(modern): native");
  });

  it("keeps a thread's token until half its life is over, and never shares one between threads", async () => {
    const host = createFakePluginHost({ pluginId: PLUGIN_ID });
    cleanups.push(() => host.harness.lifecycle.dispose());
    let clock = 1_000_000;
    const db = host.bb.storage.database();
    host.bb.storage.migrate(db, [...TOKEN_MIGRATIONS]);
    const tokens = createSessionTokens(
      loadSecretBox(host.bb.storage.experimental_directory()),
      { db, now: () => clock },
    );
    host.bb.http.route("POST", "/mcp", () => new Response(null), {
      auth: "local",
    });
    contributeNativeMcpServer(host.bb, {
      route: "/mcp",
      tokens,
      hasConnectionFor: () => true,
    });
    const tokenFor = async (threadId: string): Promise<string> => {
      const servers =
        await host.harness.behavior.experimental_resolveMcpServers(
          contextFor(threadId, "claude-code"),
        );
      return servers[0]?.headers[TOKEN_HEADER] ?? "";
    };

    const first = await tokenFor("thr_a");
    expect(tokens.verify(first)).toMatchObject({ threadId: "thr_a" });
    expect(await tokenFor("thr_a")).toBe(first);
    const other = await tokenFor("thr_b");
    expect(other).not.toBe(first);
    expect(tokens.verify(other)).toMatchObject({ threadId: "thr_b" });

    clock += NATIVE_TOKEN_TTL_MS / 2 + 1;
    const renewed = await tokenFor("thr_a");
    expect(renewed).not.toBe(first);
    expect(tokens.verify(first)).toMatchObject({ threadId: "thr_a" });
    clock += ROTATION_GRACE_MS;
    expect(tokens.verify(first)).toBe(null);
    expect(tokens.verify(renewed)).toMatchObject({ threadId: "thr_a" });
  });
});
