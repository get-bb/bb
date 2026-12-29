import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import type { HttpCaller } from "@get-bb/plugin";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE_SERVER_NAME,
  NATIVE_TOKEN_TTL_MS,
  nativeMcpServer,
} from "./native.js";
import { loadSecretBox } from "./secrets.js";
import entry, { EXPERIMENT_KEY } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { firstText } from "./testing/harness.js";
import {
  ROTATION_GRACE_MS,
  TOKEN_HEADER,
  CLI_TOKEN_MIGRATIONS,
  TOKEN_MIGRATIONS,
  createSessionTokens,
} from "./tokens.js";

const PLUGIN_ID = "bb--mcp-gateway";
const SERVER_PATH = `/api/v1/plugins/${PLUGIN_ID}/http/mcp`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listenFakeServer(
  fake = createFakeServer({ mode: "modern" }),
): Promise<string> {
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

async function loadPlugin(experiments: readonly string[] = [EXPERIMENT_KEY]) {
  const host = createFakePluginHost({
    pluginId: PLUGIN_ID,
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments,
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  await startPlugin(entry, { bb: host.bb });
  return host;
}

function contextFor(threadId: string, providerId: string) {
  return makePluginAgentConfigurationContext({
    thread: { id: threadId },
    provider: { id: providerId },
  });
}

const machine = { kind: "machine", hostId: "host-test" } as const;
type Host = Awaited<ReturnType<typeof loadPlugin>>;

async function nativeToken(
  host: Host,
  threadId: string,
  hostId = "host-test",
): Promise<string> {
  const servers = await host.harness.behavior.experimental_resolveMcpServers(
    makePluginAgentConfigurationContext({
      thread: { id: threadId },
      host: { id: hostId },
    }),
  );
  return z.string().parse(servers[0]?.headers[TOKEN_HEADER]);
}

async function manualToken(host: Host, threadId: string): Promise<string> {
  const result = await host.harness.behavior.runCli(["token", "--json"], {
    threadId,
    projectId: "project-test",
  });
  return z.object({ token: z.string() }).parse(JSON.parse(result.stdout ?? ""))
    .token;
}

const postHeaders = (token: string) => ({
  [TOKEN_HEADER]: token,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
});

async function initialize(
  host: Host,
  token: string,
  caller: HttpCaller,
): Promise<Response> {
  const response = await host.harness.behavior.fetchHttp("POST", "/mcp", {
    experimental_caller: caller,
    headers: postHeaders(token),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    }),
  });
  if (response.ok) await response.body?.cancel();
  return response;
}

describe("handing the gateway to agents", () => {
  it("contributes nothing while the experiment is off or no connection is enabled", async () => {
    const off = await loadPlugin([]);
    expect(off.harness.registrations.experimental_mcpServersProvider).toBe(
      null,
    );

    const on = await loadPlugin();
    const resolve = on.harness.behavior.experimental_resolveMcpServers;
    expect(await resolve(contextFor("thr_1", "claude-code"))).toEqual([]);

    const url = await listenFakeServer();
    await on.harness.behavior.runCli(["add", url, "--slug", "fake"]);
    expect(await resolve(contextFor("thr_1", "claude-code"))).toHaveLength(1);

    await on.harness.behavior.runCli(["disable", "fake"]);
    expect(await resolve(contextFor("thr_1", "claude-code"))).toEqual([]);
  });

  it("gives an MCP harness its route and a token that opens the gateway as that thread", async () => {
    const host = await loadPlugin();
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
            experimental_caller: { kind: "machine", hostId: "host-test" },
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

  it("a stdio-only ACP agent lists and calls the real gateway through the advertised command", async () => {
    const host = await loadPlugin();
    await host.harness.behavior.runCli([
      "add",
      await listenFakeServer(),
      "--slug",
      "fake",
    ]);
    const [contributed] =
      await host.harness.behavior.experimental_resolveMcpServers(
        contextFor("acp", "acp"),
      );
    if (!contributed || typeof contributed.url === "string")
      throw new Error("Expected a contributed plugin route");
    const token = contributed.headers[TOKEN_HEADER]!;
    const gateway = serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) =>
        new URL(request.url).pathname !== SERVER_PATH
          ? new Response(null, { status: 404 })
          : host.harness.behavior.fetchHttp(request.method, "/mcp", {
              signal: request.signal,
              experimental_caller: machine,
              headers: request.headers,
              ...(request.body === null ? {} : { body: await request.text() }),
            }),
    });
    await once(gateway, "listening");
    cleanups.push(
      () => new Promise<void>((resolve) => gateway.close(() => resolve())),
    );
    const { port } = gateway.address() as AddressInfo;
    const file = (relative: string) =>
      fileURLToPath(new URL(relative, import.meta.url));
    const bridge = spawn(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        file(
          "../../../packages/provider-bridge-protocol/src/bridge-worker-entry.ts",
        ),
        file("../../../packages/provider-bridge-acp/src/bridge/bridge.ts"),
        "provider-acp",
        host.bb.storage.experimental_directory(),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const closed = once(bridge, "close");
    cleanups.push(async () => {
      bridge.stdin.end();
      await closed;
    });
    let stderr = "";
    bridge.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const output: string[] = [];
    createInterface({ input: bridge.stdout }).on("line", (line) =>
      output.push(line),
    );
    const options = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };
    const request = (id: number, method: string, params: unknown) =>
      bridge.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    request(1, "thread/start", {
      threadId: "acp",
      cwd: host.bb.storage.experimental_directory(),
      instructionMode: "append",
      options: {
        ...options,
        providerOptions: {
          acpLaunchSpec: {
            displayName: "Fake ACP",
            command: process.execPath,
            args: [
              file(
                "../../../packages/provider-bridge-acp/src/bridge/fake-acp-agent.mjs",
              ),
            ],
            env: {},
          },
        },
      },
      mcpServers: [
        {
          name: contributed.name,
          type: "http",
          url: `http://127.0.0.1:${port}${contributed.url.serverPath}`,
          headers: contributed.headers,
        },
      ],
    });
    const started = () =>
      output
        .map((line) =>
          z
            .object({
              id: z.literal(1),
              result: z.object({ providerThreadId: z.string() }),
            })
            .safeParse(JSON.parse(line)),
        )
        .find((result) => result.success)?.data;
    await expect.poll(started, { timeout: 20_000 }).toBeDefined();
    request(2, "turn/start", {
      threadId: "acp",
      providerThreadId: started()?.result.providerThreadId,
      clientRequestId: "creq_abcdefghjk",
      options,
      input: [{ type: "text", text: "call-gateway-stdio", mentions: [] }],
    });
    await expect
      .poll(
        () =>
          output
            .filter((line) => line.includes('"channel":"agentMessage"'))
            .join("\n")
            .replaceAll(token, "[redacted]"),
        { timeout: 25_000 },
      )
      .toContain("echo(modern): stdio agent");
    expect(stderr).not.toContain(token);
    expect(output.join("")).not.toContain(token);
  }, 60_000);

  it("accepts only the machine named in a token; hostless CLI tokens are for the owner", async () => {
    const host = await loadPlugin();
    await host.harness.behavior.runCli([
      "add",
      await listenFakeServer(),
      "--slug",
      "fake",
    ]);
    const token = await nativeToken(host, "a");
    const manual = await manualToken(host, "a");
    for (const caller of [
      { kind: "machine", hostId: "other-host" },
      { kind: "machine", hostId: null },
      { kind: "owner", serverHostId: null },
      { kind: "owner", serverHostId: "another-host" },
      { kind: "other" },
    ] as const) {
      const refused = await initialize(host, token, caller);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({
        error: { message: expect.stringContaining("calling machine") },
      });
    }
    expect(
      (
        await initialize(host, token, {
          kind: "owner",
          serverHostId: machine.hostId,
        })
      ).status,
    ).toBe(200);
    expect((await initialize(host, manual, { kind: "other" })).status).toBe(
      401,
    );
    expect(
      (await initialize(host, manual, { kind: "machine", hostId: null }))
        .status,
    ).toBe(401);
    expect((await initialize(host, manual, machine)).status).toBe(401);
    expect(
      (await initialize(host, manual, { kind: "owner", serverHostId: null }))
        .status,
    ).toBe(200);
    const sessionB = (
      await initialize(host, await nativeToken(host, "b"), machine)
    ).headers.get("mcp-session-id");
    expect(sessionB).toBeTruthy();
    expect(
      (
        await host.harness.behavior.fetchHttp("POST", "/mcp", {
          experimental_caller: machine,
          headers: {
            ...postHeaders(token),
            "mcp-session-id": sessionB!,
            "mcp-protocol-version": "2025-11-25",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        })
      ).status,
    ).toBe(404);
  });

  it("reopens the same sealed token and enforces the rotation grace on HTTP requests", async () => {
    let clock = Date.now();
    const time = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const host = await loadPlugin();
      await host.harness.behavior.runCli([
        "add",
        await listenFakeServer(),
        "--slug",
        "fake",
      ]);
      const before = await nativeToken(host, "a");
      const restarted = await host.harness.lifecycle.reload(async (bb) => {
        await startPlugin(entry, { bb });
      });
      cleanups.push(() => restarted.harness.lifecycle.dispose());
      expect(await nativeToken(restarted, "a")).toBe(before);
      clock += NATIVE_TOKEN_TTL_MS / 2 + 1;
      const rotated = await nativeToken(restarted, "a");
      expect(rotated).not.toBe(before);
      clock += ROTATION_GRACE_MS - 1;
      expect((await initialize(restarted, before, machine)).status).toBe(200);
      clock++;
      expect((await initialize(restarted, before, machine)).status).toBe(401);
      expect((await initialize(restarted, rotated, machine)).status).toBe(200);
    } finally {
      time.mockRestore();
    }
  });

  it("tells a thread the same about its servers after a plugin reload, until the thread is deleted", async () => {
    const fake = createFakeServer({ mode: "modern" });
    const host = await loadPlugin();
    await host.harness.behavior.runCli([
      "add",
      await listenFakeServer(fake),
      "--slug",
      "fake",
    ]);
    const told = async (current: Host, threadId: string): Promise<string> => {
      const response = await current.harness.behavior.fetchHttp(
        "POST",
        "/mcp",
        {
          experimental_caller: machine,
          headers: postHeaders(await nativeToken(current, threadId)),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          }),
        },
      );
      return /"instructions":"((?:[^"\\]|\\.)*)"/u.exec(
        await response.text(),
      )![1]!;
    };
    const first = await told(host, "a");
    expect(first).toContain("> Instructions of fake.");
    fake.introduces.instructions = "Second text.";
    const reloaded = await host.harness.lifecycle.reload(async (bb) => {
      await startPlugin(entry, { bb });
    });
    cleanups.push(() => reloaded.harness.lifecycle.dispose());
    expect(await told(reloaded, "b")).toContain("> Second text.");
    expect(await told(reloaded, "a")).toBe(first);
    await reloaded.harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: "a" }),
    });
    expect(await told(reloaded, "a")).toBe(first);
    await reloaded.harness.behavior.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({ id: "a" }),
    });
    expect(await told(reloaded, "a")).toContain("> Second text.");
  });

  it("hands a thread the same headers after a restart and never shows its token in logs, RPC answers, CLI output or storage", async () => {
    const host = await loadPlugin();
    await host.harness.behavior.runCli([
      "add",
      await listenFakeServer(),
      "--slug",
      "fake",
    ]);
    const context = makePluginAgentConfigurationContext({
      thread: { id: "a" },
      host: { id: "host-test" },
    });
    const before =
      await host.harness.behavior.experimental_resolveMcpServers(context);
    const token = z.string().parse(before[0]?.headers[TOKEN_HEADER]);
    expect((await initialize(host, token, machine)).status).toBe(200);
    const restarted = await host.harness.lifecycle.reload(async (bb) => {
      await startPlugin(entry, { bb });
    });
    cleanups.push(() => restarted.harness.lifecycle.dispose());
    restarted.harness.sdk.stub("projects.list", () => []);
    expect(
      await restarted.harness.behavior.experimental_resolveMcpServers(context),
    ).toEqual(before);
    expect((await initialize(restarted, token, machine)).status).toBe(200);

    const seen: string[] = [];
    for (const argv of [
      ["list"],
      ["list", "--json"],
      ["tools", "fake"],
      ["logs", "fake"],
    ]) {
      const result = await restarted.harness.behavior
        .runCli(argv, { threadId: "a", projectId: "project-test" })
        .catch((error: unknown) => ({ stdout: String(error), stderr: "" }));
      seen.push(result.stdout ?? "", result.stderr ?? "");
    }
    seen.push(
      JSON.stringify(
        await restarted.harness.behavior.callRpc("connections.list"),
      ),
    );
    const db = restarted.bb.storage.database();
    const tables = z
      .array(z.object({ name: z.string() }))
      .parse(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(),
      );
    for (const { name } of tables) {
      seen.push(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()));
    }
    seen.push(
      JSON.stringify(host.harness.inspection.logEntries),
      JSON.stringify(restarted.harness.inspection.logEntries),
    );
    const signature = z.string().parse(token.split(".")[1]);
    expect(tables.map((table) => table.name)).toContain("session_tokens");
    for (const text of seen) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(signature);
    }
  });

  it.each(["thread.archived", "thread.deleted"] as const)(
    "%s immediately revokes current, retiring and manual tokens for just that thread",
    async (event) => {
      const host = await loadPlugin();
      await host.harness.behavior.runCli([
        "add",
        await listenFakeServer(),
        "--slug",
        "fake",
      ]);
      const before = await nativeToken(host, "a");
      const moved = await nativeToken(host, "a", "moved-host");
      const manual = await manualToken(host, "a");
      const other = await nativeToken(host, "b");
      await host.harness.behavior.emitThreadEvent(event, {
        thread: makeThreadResponse({ id: "a" }),
      });
      expect((await initialize(host, before, machine)).status).toBe(401);
      expect(
        (
          await initialize(host, moved, {
            kind: "machine",
            hostId: "moved-host",
          })
        ).status,
      ).toBe(401);
      expect(
        (await initialize(host, manual, { kind: "owner", serverHostId: null }))
          .status,
      ).toBe(401);
      expect((await initialize(host, other, machine)).status).toBe(200);
    },
  );

  it("keeps a thread's token until half its life is over, and never shares one between threads", async () => {
    const host = createFakePluginHost({ pluginId: PLUGIN_ID });
    cleanups.push(() => host.harness.lifecycle.dispose());
    let clock = 1_000_000;
    const db = host.bb.storage.database();
    host.bb.storage.migrate(db, [...TOKEN_MIGRATIONS, ...CLI_TOKEN_MIGRATIONS]);
    const tokens = createSessionTokens(
      loadSecretBox(host.bb.storage.experimental_directory()),
      { db, now: () => clock },
    );
    host.bb.http.route("POST", "/mcp", () => new Response(null), {
      auth: "local",
    });
    host.bb.agents.experimental_contributeMcpServers(
      nativeMcpServer({
        route: "/mcp",
        tokens,
        hasConnectionFor: () => true,
      }),
    );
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
