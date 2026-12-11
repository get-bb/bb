import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentRuntime } from "@bb/agent-runtime";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import {
  createFakeAuthServer,
  protectServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-auth-server.js";
import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { register } from "tsx/esm/api";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
} from "../../src/services/threads/thread-commands.js";
import { startGatewayServer } from "../helpers/mcp-gateway.js";
import { textInput } from "../helpers/prompt-input.js";
import { startLocalPluginRoutes } from "../helpers/local-plugin-routes.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";

it("adds and signs in to a protected MCP server, then withdraws it twice from a running Claude session", async ({
  onTestFinished,
}) => {
  onTestFinished(register());
  const { server, rpc } = await startGatewayServer(true);
  onTestFinished(() => server.close());
  const authSocket = await listen();
  onTestFinished(() => authSocket.close());
  const mcpSocket = await listen();
  onTestFinished(() => mcpSocket.close());
  const upstream = createFakeServer({ mode: "modern", name: "notes" });
  onTestFinished(() => upstream.close());
  const url = mcpSocket.origin + "/mcp";
  const auth = createFakeAuthServer({
    issuer: authSocket.origin,
    resource: url,
  });
  mcpSocket.handle(protectServer({ url, fetch: upstream.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);

  expect(await rpc("connections.add", { name: "Notes", url })).toMatchObject({
    probe: { ok: false, reason: "needs_sign_in" },
  });
  const { authorizationUrl } = z
    .object({ status: z.literal("open"), authorizationUrl: z.string() })
    .parse(
      await rpc("connections.signIn", {
        connection: "notes",
        origin: server.baseUrl,
      }),
    );
  const callback = await fetch(authorizationUrl);
  expect(callback.ok).toBe(true);
  expect(await callback.text()).toContain("Signed in to Notes");

  const cwd = server.config.dataDir;
  const { host, project, environment, thread } = seedThreadFixture(server, {
    environment: { path: cwd },
    thread: { providerId: "claude-code" },
  });
  seedPrimaryHost(server.deps, host.id);
  const pluginRoutes = await startLocalPluginRoutes(server, host.id);
  onTestFinished(() => pluginRoutes.close());
  const command = await buildThreadStartCommand(server.deps, {
    environment,
    thread,
    projectId: project.id,
    providerId: thread.providerId,
    requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
    execution: await buildExecutionOptions(
      server.deps,
      { model: "default" },
      { threadId: thread.id },
    ),
    fork: null,
    input: textInput("test MCP"),
    permissionEscalation: "ask",
    syncGeneratedTitle: false,
  });
  const stderr: string[] = [];
  const runtime = createAgentRuntime({
    workspacePath: cwd,
    shellEnv: { BB_SERVER_URL: server.baseUrl },
    pluginRouteProxy: pluginRoutes,
    env: {
      HOME: cwd,
      USERPROFILE: cwd,
      CLAUDE_CONFIG_DIR: cwd,
      BB_CLAUDE_CODE_EXECUTABLE: fileURLToPath(
        new URL(
          "../../../../plugins/mcp-gateway/src/testing/fake-claude.mjs",
          import.meta.url,
        ),
      ),
    },
    onEvent: (event) => {
      if (event.type === "provider/error") stderr.push(event.message);
    },
    onStderr: (line) => stderr.push(line),
    onToolCall: async () => ({ contentItems: [], success: false }),
  });
  onTestFinished(() => runtime.shutdown());
  await runtime.startThread({
    ...command,
    clientRequestId: command.requestId,
    additionalDirectories: [],
    additionalWorkspaceWriteRoots: [],
    bridgeLaunch: {
      ...command.bridgeLaunch,
      envPassthrough: [],
      dataDir: cwd,
      source: {
        kind: "artifact",
        digest: "test-claude",
        artifactPath: fileURLToPath(
          new URL(
            "../../../../plugins/provider-claude-code/src/bridge/bridge.ts",
            import.meta.url,
          ),
        ),
      },
    },
  });

  const portFile = join(cwd, "mcp-control");
  await expect
    .poll(
      async () => readFile(portFile, "utf8").catch(() => stderr.join("\n")),
      { timeout: 10000 },
    )
    .toMatch(/^\d+$/u);
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(await readFile(portFile, "utf8"));
  const control = new URL("http://127.0.0.1:" + port);
  const get = async (path: string) => {
    const response = await fetch(new URL(path, control), {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  };
  const inspect = async (after: number) =>
    z
      .object({
        session: z.string().min(1),
        revision: z.number().int(),
        names: z.array(z.string()),
        call: z.unknown(),
      })
      .parse(await get("/inspect?after=" + after));
  const initial = await inspect(-1);
  const success = {
    content: [{ type: "text", text: "echo(modern): from Claude" }],
  };
  expect(initial).toMatchObject({
    names: expect.arrayContaining(["notes__echo"]),
    call: success,
  });
  async function change(update: () => Promise<unknown>, enabled: boolean) {
    const revision = z
      .number()
      .int()
      .parse(await get("/revision"));
    await update();
    const report = await inspect(revision);
    expect(report.session).toBe(initial.session);
    expect(report.revision).toBeGreaterThan(revision);
    expect(report.names.includes("notes__echo")).toBe(enabled);
    expect(report.call).toMatchObject(
      enabled
        ? success
        : { error: expect.stringContaining("Unknown tool: notes__echo") },
    );
  }
  const setDefault = (enabled: boolean) =>
    rpc("connections.update", { connection: "notes", update: { enabled } });
  await change(() => setDefault(false), false);
  await change(() => setDefault(true), true);
  await change(
    () =>
      rpc("access.setThread", {
        connection: "notes",
        threadId: thread.id,
        override: "off",
      }),
    false,
  );
  expect(
    upstream.received.filter((request) => request.rpcMethod === "tools/call"),
  ).toHaveLength(2);
}, 90000);
