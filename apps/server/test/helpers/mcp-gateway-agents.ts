import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import { startGatewayServer } from "./mcp-gateway.js";
import { textInput } from "./prompt-input.js";
import {
  seedEnvironment,
  seedPrimaryHost,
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
  request(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<AgentReply>;
  result(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  notifications(): Promise<{ method: string; params?: unknown }[]>;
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
  const gateway = await startGatewayServer(true);
  cleanup(async () => {
    await gateway.server.close();
  });
  let harnessInstalled = false;
  let primary: ReturnType<typeof seedThreadFixture> | null = null;

  async function startFakeUpstream(
    name: string,
    options: {
      mode?: FakeServerMode;
      notes?: boolean;
      skills?: boolean;
      tasks?: boolean;
      toolsOnly?: boolean;
    } = {},
  ) {
    const socket = await listen();
    cleanup(async () => {
      await socket.close();
    });
    const upstream = createFakeServer({
      mode: options.mode ?? "modern",
      name: name.toLowerCase(),
      notes: options.notes,
      skills: options.skills,
      tasks: options.tasks,
      toolsOnly: options.toolsOnly,
    });
    cleanup(async () => {
      await upstream.close();
    });
    socket.handle(upstream.fetch);
    return { upstream, url: socket.origin + "/mcp" };
  }

  async function addFakeServer(
    name: string,
    options: {
      mode?: FakeServerMode;
      notes?: boolean;
      skills?: boolean;
      tasks?: boolean;
      toolsOnly?: boolean;
    } = {},
  ) {
    const { upstream, url } = await startFakeUpstream(name, options);
    const added = await gateway.rpc("connections.add", { name, url });
    return { upstream, url, added };
  }

  async function startNativeAgent(
    options: { capabilities?: Record<string, unknown> } = {},
  ): Promise<NativeAgent> {
    const { server } = gateway;
    const cwd = await mkdtemp(join(tmpdir(), "bb-mcp-agent-"));
    cleanup(async () => {
      await rm(cwd, { recursive: true, force: true });
    });
    // Every agent's thread is on bb's own machine (the primary host), as with
    // a local daemon, so each thread's token is accepted from the owner.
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
      env: {
        HOME: cwd,
        USERPROFILE: cwd,
        CLAUDE_CONFIG_DIR: cwd,
        BB_CLAUDE_CODE_EXECUTABLE: FAKE_AGENT,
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
      request,
      async result(method, params) {
        const reply = await request(method, params);
        if ("error" in reply)
          throw new Error(method + ": " + reply.error.message);
        return reply.result;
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

  return {
    ...gateway,
    startFakeUpstream,
    addFakeServer,
    startNativeAgent,
    runHarnessScript,
  };
}
