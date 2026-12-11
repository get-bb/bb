import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentRuntime } from "@bb/agent-runtime";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import {
  createFakeServer,
  type FakeServerMode,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { register } from "tsx/esm/api";
import { expect } from "vitest";
import { z } from "zod";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
} from "../../src/services/threads/thread-commands.js";
import {
  BB_HARNESS_PROVIDER_ID,
  installBbHarness,
  lastAnswer,
  scriptLine,
} from "./bb-harness.js";
import { startLocalPluginRoutes } from "./local-plugin-routes.js";
import { startGatewayServer } from "./mcp-gateway.js";
import { textInput } from "./prompt-input.js";
import {
  seedEnvironment,
  seedPrimaryHost,
  seedSession,
  seedThread,
  seedThreadFixture,
} from "./seed.js";
import {
  createServerPlacedThread,
  send,
  waitFor,
  waitForStatus,
} from "./server-placed.js";

export type Cleanup = (task: () => void | Promise<void>) => void;

/** What a test may ask of a fake upstream: every option of createFakeServer but its name. */
export type FakeServerOptions = Omit<
  Parameters<typeof createFakeServer>[0],
  "mode" | "name"
> & { mode?: FakeServerMode };

const FAKE_AGENT = fileURLToPath(
  new URL(
    "../../../../plugins/mcp-gateway/src/testing/fake-agent.mjs",
    import.meta.url,
  ),
);
const CLAUDE_BRIDGE = fileURLToPath(
  new URL(
    "../../../../plugins/provider-claude-code/src/bridge/bridge.ts",
    import.meta.url,
  ),
);

const Reply = z.union([
  z.object({ result: z.record(z.string(), z.unknown()) }),
  z.object({
    error: z.object({ message: z.string(), code: z.unknown() }),
  }),
]);

export type AgentReply = z.infer<typeof Reply>;

export interface NativeAgent {
  threadId: string;
  /** The names of the tools bb's start command offered the thread as its own tools. */
  offered: string[];
  /** The command line the agent was started with, when startNativeAgent was asked to record it. */
  argv(): Promise<string[]>;
  pluginRouteUrl: string;
  request(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<AgentReply>;
  result(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  notifications(): Promise<{ method: string; params?: unknown }[]>;
  /** The address and headers bb's start command gives the thread for each MCP server, by name, as built now. */
  mcpServers(): Promise<
    Record<string, { url: string; headers: Record<string, string> }>
  >;
  server(): Promise<{
    session: string | null;
    capabilities: Record<string, unknown> | null;
    instructions: string | null;
  }>;
}

export interface HarnessRun {
  threadId: string;
  answer: string;
}

export async function startGatewayRig(cleanup: Cleanup) {
  const unregister = register();
  cleanup(async () => {
    await unregister();
  });
  let gateway = await startGatewayServer(true);
  cleanup(async () => {
    await gateway.server.close();
  });
  let harnessInstalled = false;
  let primary: ReturnType<typeof seedThreadFixture> | null = null;

  async function startFakeUpstream(
    name: string,
    options: FakeServerOptions = {},
  ) {
    const socket = await listen();
    cleanup(async () => {
      await socket.close();
    });
    const upstream = createFakeServer({
      ...options,
      mode: options.mode ?? "modern",
      name: name.toLowerCase(),
    });
    cleanup(async () => {
      await upstream.close();
    });
    socket.handle(upstream.fetch);
    return { upstream, url: socket.origin + "/mcp" };
  }

  async function addFakeServer(name: string, options: FakeServerOptions = {}) {
    const { upstream, url } = await startFakeUpstream(name, options);
    const added = await gateway.rpc("connections.add", { name, url });
    return { upstream, url, added };
  }

  async function startNativeAgent(
    options: {
      capabilities?: Record<string, unknown>;
      /** Build the start command only once bb offers a tool by this name. */
      waitForTool?: string;
      /** Start the agent through a wrapper that records its command line. */
      recordArgv?: boolean;
    } = {},
  ): Promise<NativeAgent> {
    const { server } = gateway;
    const cwd = await mkdtemp(join(tmpdir(), "bb-mcp-agent-"));
    cleanup(async () => {
      await rm(cwd, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    });
    let seeded: ReturnType<typeof seedThreadFixture>;
    if (primary === null) {
      seeded = seedThreadFixture(server, {
        environment: { path: cwd },
        thread: { providerId: "claude-code" },
      });
      seedPrimaryHost(server.deps, seeded.host.id);
      primary = seeded;
    } else {
      const environment = seedEnvironment(server.deps, {
        hostId: primary.host.id,
        projectId: primary.project.id,
        path: cwd,
      });
      const thread = seedThread(server.deps, {
        projectId: primary.project.id,
        environmentId: environment.id,
        providerId: "claude-code",
      });
      seeded = { ...primary, environment, thread };
    }
    const { project, environment, thread } = seeded;
    const pluginRoutes = await startLocalPluginRoutes(server, seeded.host.id);
    cleanup(() => pluginRoutes.close());
    const startCommand = async () =>
      buildThreadStartCommand(gateway.server.deps, {
        environment,
        thread,
        projectId: project.id,
        providerId: thread.providerId,
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        execution: await buildExecutionOptions(
          gateway.server.deps,
          { model: "default" },
          { threadId: thread.id },
        ),
        fork: null,
        input: textInput("test MCP"),
        permissionEscalation: "ask",
        syncGeneratedTitle: false,
      });
    const waitForTool = options.waitForTool;
    if (waitForTool !== undefined) {
      await expect
        .poll(
          async () =>
            (await startCommand()).dynamicTools.map((tool) => tool.name),
          { timeout: 20000, interval: 200 },
        )
        .toContain(waitForTool);
    }
    const command = await startCommand();
    const argvFile = join(cwd, "agent-argv.json");
    let executable = FAKE_AGENT;
    if (options.recordArgv === true) {
      executable = join(cwd, "agent.mjs");
      await writeFile(
        executable,
        [
          "#!/usr/bin/env node",
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          "writeFileSync(" +
            JSON.stringify(argvFile) +
            ", JSON.stringify(process.argv.slice(2)));",
          "const child = spawn(process.execPath, [" +
            JSON.stringify(FAKE_AGENT) +
            ', ...process.argv.slice(2)], { stdio: "inherit" });',
          'child.on("exit", (code) => process.exit(code ?? 0));',
          'process.on("SIGTERM", () => child.kill("SIGTERM"));',
        ].join("\n"),
        { mode: 0o755 },
      );
    }
    const stderr: string[] = [];
    const runtime = createAgentRuntime({
      workspacePath: cwd,
      shellEnv: { BB_SERVER_URL: server.baseUrl },
      pluginRouteProxy: pluginRoutes,
      env: {
        HOME: cwd,
        USERPROFILE: cwd,
        CLAUDE_CONFIG_DIR: cwd,
        BB_CLAUDE_CODE_EXECUTABLE: executable,
        BB_FAKE_AGENT_CAPABILITIES: JSON.stringify(options.capabilities ?? {}),
      },
      onEvent: (event) => {
        if (event.type === "provider/error") stderr.push(event.message);
      },
      onStderr: (line) => stderr.push(line),
      onToolCall: async () => ({ contentItems: [], success: false }),
    });
    cleanup(async () => {
      await runtime.shutdown();
    });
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
          artifactPath: CLAUDE_BRIDGE,
        },
      },
    });
    const portFile = join(cwd, "mcp-control");
    await expect
      .poll(
        async () => readFile(portFile, "utf8").catch(() => stderr.join("\n")),
        { timeout: 15000 },
      )
      .toMatch(/^\d+$/u);
    const port = z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(await readFile(portFile, "utf8"));
    const control = new URL("http://127.0.0.1:" + port);
    async function call(path: string, init?: RequestInit): Promise<unknown> {
      const response = await fetch(new URL(path, control), {
        ...init,
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    }
    async function request(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<AgentReply> {
      return Reply.parse(
        await call("/request", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, params }),
        }),
      );
    }
    return {
      threadId: thread.id,
      offered: command.dynamicTools.map((tool) => tool.name),
      async argv() {
        return z
          .array(z.string())
          .parse(JSON.parse(await readFile(argvFile, "utf8")));
      },
      pluginRouteUrl: pluginRoutes.url,
      request,
      async result(method, params) {
        const reply = await request(method, params);
        if ("error" in reply)
          throw new Error(method + ": " + reply.error.message);
        return reply.result;
      },
      async mcpServers() {
        return Object.fromEntries(
          (await startCommand()).mcpServers.map((server) => [
            server.name,
            {
              url:
                typeof server.url === "string"
                  ? server.url
                  : new URL(
                      server.url.serverPath,
                      pluginRoutes.admit(server.url.serverPath)
                        ? pluginRoutes.url
                        : gateway.server.baseUrl,
                    ).href,
              headers: server.headers,
            },
          ]),
        );
      },
      async notifications() {
        return z
          .array(
            z.object({ method: z.string(), params: z.unknown().optional() }),
          )
          .parse(await call("/notifications"));
      },
      async server() {
        return z
          .object({
            session: z.string().nullable(),
            capabilities: z.record(z.string(), z.unknown()).nullable(),
            instructions: z.string().nullable(),
          })
          .parse(await call("/server"));
      },
    };
  }

  async function harnessReady(): Promise<void> {
    if (harnessInstalled) return;
    process.env.BB_HARNESS_ECHO = "1";
    await installBbHarness(gateway.server, "code-only");
    harnessInstalled = true;
  }

  async function runHarnessScript(
    code: string,
    threadId?: string,
  ): Promise<HarnessRun> {
    await harnessReady();
    const { server } = gateway;
    let id = threadId;
    if (id === undefined) {
      const thread = await createServerPlacedThread(
        server,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      id = thread.id;
    } else {
      const before = lastAnswer(server, id);
      await send(server, id, scriptLine(code));
      await waitFor(
        "the next answer",
        () => lastAnswer(server, id!) !== before,
        60000,
      );
    }
    await waitForStatus(server, id, "idle", 60000);
    return { threadId: id, answer: lastAnswer(server, id) };
  }

  async function restart(): Promise<void> {
    const { server } = gateway;
    const port = Number(new URL(server.baseUrl).port);
    await server.stop();
    gateway = await startGatewayServer(true, {
      dataDir: server.config.dataDir,
      db: server.db,
      port,
    });
    if (primary !== null) seedSession(gateway.server.deps, primary.host.id);
  }

  return {
    get server() {
      return gateway.server;
    },
    cli: (argv: string[]) => gateway.cli(argv),
    rpc: (method: string, input: unknown) => gateway.rpc(method, input),
    restart,
    startFakeUpstream,
    addFakeServer,
    startNativeAgent,
    runHarnessScript,
  };
}
