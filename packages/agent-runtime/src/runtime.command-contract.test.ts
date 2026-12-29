import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DynamicTool, ThreadEvent } from "@bb/domain";
import { promptTextInput } from "./test/prompt-input.js";
import type { AgentRuntimeMcpServer } from "./types.js";
import {
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  createScriptedEchoRuntime,
  fullRuntimeOptions,
  scriptedEchoProcessEnv,
  wait,
  waitForRuntimeThreadEvent,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  type CreateScriptedEchoLaunchOptions,
  type LaunchBoundAgentRuntime,
  type ScriptedEchoRequestRecord,
} from "./test/runtime-test-harness.js";

interface CreateContractRuntimeArgs {
  env?: Record<string, string>;
  launch?: CreateScriptedEchoLaunchOptions;
  onEvent?: (event: ThreadEvent) => void;
  onStderr?: (line: string) => void;
  shellEnv?: Record<string, string>;
  localAccessToken?: () => string | null;
}

interface ContractRuntime {
  record: ScriptedEchoRequestRecord;
  runtime: LaunchBoundAgentRuntime;
}

const acpLaunchSpec = {
  displayName: "Custom ACP",
  command: "custom-agent",
  args: ["serve"],
  env: { CUSTOM_AGENT_TOKEN: "token" },
};
const codexEmptyRolloutRenameError =
  "failed to set thread name: rollout at /tmp/new-rollout.jsonl is empty";

describe("createAgentRuntime command contracts", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "bb-runtime-test-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function createContractRuntime(
    args: CreateContractRuntimeArgs = {},
  ): ContractRuntime {
    const record = createScriptedEchoRequestRecord();
    const runtime = createScriptedEchoRuntime({
      runtime: {
        workspacePath: tmpDir,
        env: { ...record.env, ...args.env },
        onEvent: args.onEvent ?? (() => {}),
        ...(args.onStderr !== undefined ? { onStderr: args.onStderr } : {}),
        ...(args.shellEnv !== undefined ? { shellEnv: args.shellEnv } : {}),
        ...(args.localAccessToken !== undefined
          ? { localAccessToken: args.localAccessToken }
          : {}),
        onToolCall: async () => ({
          contentItems: [{ type: "inputText", text: "ok" }],
          success: true,
        }),
      },
      ...(args.launch !== undefined ? { launch: args.launch } : {}),
    });
    return { record, runtime };
  }

  it("sends each thread its own workspace-write roots on session start and turns", async () => {
    const t1Roots = ["/repo/.git/worktrees/bb13", "/data/thread-storage/t1"];
    const t2Roots = ["/repo/.git/worktrees/bb13", "/data/thread-storage/t2"];
    const { record, runtime } = createContractRuntime();

    try {
      await runtime.listModels({ providerId: "fake", contributedEnv: [] });
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: t1Roots,
      });
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t2",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: t2Roots,
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: t1Roots,
        clientRequestId: "creq_222222225t",
        threadId: "t1",
        input: [promptTextInput({ text: "hello" })],
        options: fullRuntimeOptions,
      });

      expect(record.last("model/list")?.params).toEqual({ envVars: {} });
      const starts = record
        .read()
        .filter((request) => request.method === "thread/start");
      expect(starts.map((request) => request.params)).toMatchObject([
        {
          threadId: "t1",
          options: {
            providerOptions: { additionalWorkspaceWriteRoots: t1Roots },
          },
        },
        {
          threadId: "t2",
          options: {
            providerOptions: { additionalWorkspaceWriteRoots: t2Roots },
          },
        },
      ]);
      expect(record.last("turn/start")?.params).toMatchObject({
        threadId: "t1",
        options: {
          providerOptions: { additionalWorkspaceWriteRoots: t1Roots },
        },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("sends a turn the write roots it was submitted with, so a removed folder loses access", async () => {
    const withFolder = ["/work/api", "/data/thread-storage/t1"];
    const withoutFolder = ["/data/thread-storage/t1"];
    const { record, runtime } = createContractRuntime();

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: withFolder,
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: withoutFolder,
        clientRequestId: "creq_222222226t",
        threadId: "t1",
        input: [promptTextInput({ text: "hello" })],
        options: fullRuntimeOptions,
      });

      expect(record.last("turn/start")?.params).toMatchObject({
        threadId: "t1",
        options: {
          providerOptions: { additionalWorkspaceWriteRoots: withoutFolder },
        },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("forwards additionalDirectories separately from additionalWorkspaceWriteRoots", async () => {
    const writeRoots = ["/repo/.git/worktrees/bb13", "/data/thread-storage/t1"];
    const additionalDirectories = ["/data/thread-storage/t1"];
    const { record, runtime } = createContractRuntime();

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        additionalWorkspaceWriteRoots: writeRoots,
        additionalDirectories,
      });
      await runtime.runTurn({
        additionalWorkspaceWriteRoots: ["/repo/.git/worktrees/bb13"],
        additionalDirectories: [],
        clientRequestId: "creq_222222227t",
        threadId: "t1",
        input: [promptTextInput({ text: "hello" })],
        options: fullRuntimeOptions,
      });

      expect(record.last("thread/start")?.params).toMatchObject({
        threadId: "t1",
        options: {
          providerOptions: {
            additionalWorkspaceWriteRoots: writeRoots,
            additionalDirectories,
          },
        },
      });
      expect(record.last("turn/start")?.params).toMatchObject({
        threadId: "t1",
        options: {
          providerOptions: {
            additionalWorkspaceWriteRoots: ["/repo/.git/worktrees/bb13"],
            additionalDirectories: [],
          },
        },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("expands contributed provider environment for model list against the server URL", async () => {
    const { record, runtime } = createContractRuntime({
      shellEnv: { BB_SERVER_URL: "http://server.test" },
    });

    try {
      await runtime.listModels({
        providerId: "fake",
        contributedEnv: [
          {
            name: "CODEX_OPENAI_BASE_URL",
            value: { serverPath: "/pool/v1" },
            source: { plugin: "account-pool" },
            reason: "pooled",
            recordValue: false,
          },
          {
            name: "CODEX_POOL_AUTH_TOKEN",
            value: "machine-token",
            source: { plugin: "account-pool" },
            reason: "pooled",
            recordValue: false,
          },
        ],
      });

      expect(record.last("model/list")?.params).toMatchObject({
        envVars: {
          CODEX_OPENAI_BASE_URL: "http://server.test/pool/v1",
          CODEX_POOL_AUTH_TOKEN: "machine-token",
        },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("hands contributed MCP servers to a bridge that accepts them, on start and on resume", async () => {
    const events: ThreadEvent[] = [];
    const { record, runtime } = createContractRuntime({
      env: scriptedEchoProcessEnv({ acceptsHttpMcpServers: true }),
      onEvent: (event) => events.push(event),
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
    });
    const mcpServers = [
      {
        name: "bb",
        url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
        headers: { "x-gateway-token": "token-1" },
        source: { plugin: "gateway" },
      },
    ];
    const expected = [
      {
        type: "http",
        name: "bb",
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        headers: { "x-gateway-token": "token-1" },
      },
    ];
    const ownTool = { name: "own", description: "Own.", inputSchema: {} };
    const dynamicTools = [
      ownTool,
      {
        name: "docs__echo",
        description: "Echo.",
        inputSchema: {},
        mcpFallback: { plugin: "gateway" },
      },
    ];

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t-mcp-start",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        dynamicTools,
        mcpServers,
      });
      await runtime.resumeThread({
        environmentId: "env-1",
        threadId: "t-mcp-resume",
        projectId: "p1",
        providerThreadId: "provider-mcp-resume",
        providerId: "fake",
        options: fullRuntimeOptions,
        dynamicTools,
        mcpServers,
      });
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t-mcp-none",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });

      const started = record
        .read()
        .filter((entry) => entry.method === "thread/start");
      expect(started[0]?.params).toMatchObject({
        threadId: "t-mcp-start",
        mcpServers: expected,
        dynamicTools: [ownTool],
      });
      expect(started[1]?.params).toMatchObject({ threadId: "t-mcp-none" });
      expect(started[1]?.params).not.toHaveProperty("mcpServers");
      expect(record.last("thread/resume")?.params).toMatchObject({
        threadId: "t-mcp-resume",
        mcpServers: expected,
        dynamicTools: [ownTool],
      });
      expect(
        events.filter((event) => event.type === "provider/warning"),
      ).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  it("gives a live session changed plugin tools before its next turn, and leaves an unchanged one alone", async () => {
    const events: ThreadEvent[] = [];
    const { record, runtime } = createContractRuntime({
      env: scriptedEchoProcessEnv({ acceptsHttpMcpServers: true }),
      onEvent: (event) => events.push(event),
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
    });
    const tool = (name: string, description = name) => ({
      name,
      description,
      inputSchema: { type: "object" },
    });
    const viaGateway = {
      ...tool("docs__echo"),
      mcpFallback: { plugin: "gateway" },
    };
    const mcpServers = [
      {
        name: "bb",
        url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
        headers: {},
        source: { plugin: "gateway" },
      },
    ];
    const resumes = () =>
      record.read().filter((entry) => entry.method === "thread/resume");
    let completedTurns = 0;
    const turn = async (
      clientRequestId: string,
      text: string,
      dynamicTools: DynamicTool[],
    ) => {
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId,
        threadId: "t-tools",
        input: [promptTextInput({ text })],
        options: fullRuntimeOptions,
        dynamicTools,
        mcpServers,
      });
      completedTurns += 1;
      await vi.waitFor(() =>
        expect(
          events.filter((event) => event.type === "turn/completed"),
        ).toHaveLength(completedTurns),
      );
    };

    try {
      const { providerThreadId } = await runtime.startThread({
        environmentId: "env-1",
        threadId: "t-tools",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        dynamicTools: [tool("a"), tool("b"), viaGateway],
        mcpServers,
      });

      await turn("creq_222222227a", "same", [tool("b"), tool("a")]);
      expect(resumes()).toEqual([]);

      await turn("creq_222222227b", "changed", [tool("a", "new"), tool("c")]);
      expect(resumes()).toHaveLength(1);
      expect(resumes()[0]?.params).toMatchObject({
        providerThreadId,
        dynamicTools: [tool("a", "new"), tool("c")],
      });
      expect(
        record
          .read()
          .slice(-2)
          .map((entry) => entry.method),
      ).toEqual(["thread/resume", "turn/start"]);

      await turn("creq_222222227c", "bg_task", [tool("a", "new"), tool("c")]);
      expect(resumes()).toHaveLength(1);

      await turn("creq_222222227d", "held", []);
      await turn("creq_222222227e", "bg_task_done", []);
      expect(resumes()).toHaveLength(1);
      expect(
        events.filter((event) => event.type === "provider/warning"),
      ).toMatchObject([
        { category: "config", summary: expect.stringContaining("old ones") },
      ]);

      await vi.waitFor(() =>
        expect(runtime.hasOpenBackgroundWork()).toBe(false),
      );
      await turn("creq_222222227f", "after", []);
      expect(resumes()).toHaveLength(2);
      expect(resumes()[1]?.params).toMatchObject({ dynamicTools: [] });
    } finally {
      await runtime.shutdown();
    }
  });

  it("lets a plugin route's MCP server reach the server as its owner, by reference, only on a machine that shares the server's data dir", async () => {
    const mcpServers: AgentRuntimeMcpServer[] = [
      {
        name: "bb",
        url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
        headers: { "x-gateway-token": "token-1" },
        source: { plugin: "gateway" },
      },
      {
        name: "docs",
        url: "https://docs.example/mcp",
        headers: {},
        source: { plugin: "docs" },
      },
      {
        name: "signed",
        url: { serverPath: "/api/v1/plugins/signed/http/mcp" },
        headers: { authorization: "Bearer plugin-own" },
        source: { plugin: "signed" },
      },
    ];
    const unkeyed = [
      {
        type: "http",
        name: "bb",
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        headers: { "x-gateway-token": "token-1" },
      },
      {
        type: "http",
        name: "docs",
        url: "https://docs.example/mcp",
        headers: {},
      },
      {
        type: "http",
        name: "signed",
        url: "http://127.0.0.1:4100/api/v1/plugins/signed/http/mcp",
        headers: { authorization: "Bearer plugin-own" },
      },
    ];
    const events: ThreadEvent[] = [];
    const local = createContractRuntime({
      env: scriptedEchoProcessEnv({ acceptsHttpMcpServers: true }),
      onEvent: (event) => events.push(event),
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
      localAccessToken: () => "bbl_local-secret",
    });
    try {
      await local.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-local",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        mcpServers,
      });
      await local.runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222226t",
        threadId: "t-local",
        input: [promptTextInput({ text: "hello" })],
        options: fullRuntimeOptions,
      });
      await local.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-local-remote-only",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        mcpServers: [mcpServers[1]!],
      });

      const starts = local.record
        .read()
        .filter((entry) => entry.method === "thread/start");
      expect(starts[0]?.params).toMatchObject({
        threadId: "t-local",
        mcpServers: [
          {
            ...unkeyed[0],
            headers: {
              "x-gateway-token": "token-1",
              Authorization: "Bearer ${BB_LOCAL_ACCESS_TOKEN}",
            },
          },
          unkeyed[1],
          unkeyed[2],
        ],
        options: { envVars: { BB_LOCAL_ACCESS_TOKEN: "bbl_local-secret" } },
      });
      expect(local.record.last("turn/start")?.params).toMatchObject({
        threadId: "t-local",
        options: { envVars: { BB_LOCAL_ACCESS_TOKEN: "bbl_local-secret" } },
      });
      expect(JSON.stringify(starts[1]?.params)).not.toContain(
        "BB_LOCAL_ACCESS_TOKEN",
      );
      expect(JSON.stringify(starts[0]?.params?.mcpServers)).not.toContain(
        "bbl_local-secret",
      );
      expect(
        events.some((event) => event.type === "provider.env-resolved"),
      ).toBe(true);
      expect(JSON.stringify(events)).not.toContain("BB_LOCAL_ACCESS_TOKEN");
      expect(JSON.stringify(events)).not.toContain("bbl_local-secret");
    } finally {
      await local.runtime.shutdown();
    }

    const remote = createContractRuntime({
      env: scriptedEchoProcessEnv({ acceptsHttpMcpServers: true }),
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
    });
    try {
      await remote.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-remote",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        mcpServers,
      });
      expect(remote.record.last("thread/start")?.params).toMatchObject({
        mcpServers: unkeyed,
      });
      expect(
        JSON.stringify(remote.record.last("thread/start")?.params),
      ).not.toContain("BB_LOCAL_ACCESS_TOKEN");
    } finally {
      await remote.runtime.shutdown();
    }

    const silent = createContractRuntime({
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
      localAccessToken: () => "bbl_local-secret",
    });
    try {
      await silent.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-silent",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        mcpServers,
      });
      expect(
        JSON.stringify(silent.record.last("thread/start")?.params),
      ).not.toContain("bbl_local-secret");
    } finally {
      await silent.runtime.shutdown();
    }
  });

  it("keeps MCP servers from a bridge that does not accept them, and warns when a plugin route has no address", async () => {
    const stderr: string[] = [];
    const silent = createContractRuntime({
      onStderr: (line) => stderr.push(line),
      shellEnv: { BB_SERVER_URL: "http://127.0.0.1:4100" },
    });
    const mcpServers = [
      {
        name: "bb",
        url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
        headers: {},
        source: { plugin: "gateway" },
      },
    ];
    try {
      await silent.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-mcp-unsupported",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        dynamicTools: [
          {
            name: "docs__echo",
            description: "Echo.",
            inputSchema: {},
            mcpFallback: { plugin: "gateway" },
          },
        ],
        mcpServers,
      });
      expect(silent.record.last("thread/start")?.params).not.toHaveProperty(
        "mcpServers",
      );
      expect(silent.record.last("thread/start")?.params).toMatchObject({
        dynamicTools: [
          { name: "docs__echo", description: "Echo.", inputSchema: {} },
        ],
      });
      expect(
        JSON.stringify(silent.record.last("thread/start")?.params),
      ).not.toContain("mcpFallback");
      expect(stderr.join("\n")).toContain(
        'Provider "fake" does not accept HTTP MCP servers; not attaching "bb".',
      );
    } finally {
      await silent.runtime.shutdown();
    }

    const events: ThreadEvent[] = [];
    const unaddressed = createContractRuntime({
      env: scriptedEchoProcessEnv({ acceptsHttpMcpServers: true }),
      onEvent: (event) => events.push(event),
    });
    try {
      await unaddressed.runtime.startThread({
        environmentId: "env-1",
        threadId: "t-mcp-unaddressed",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
        mcpServers,
      });
      expect(
        unaddressed.record.last("thread/start")?.params,
      ).not.toHaveProperty("mcpServers");
      expect(
        events.filter((event) => event.type === "provider/warning"),
      ).toMatchObject([
        {
          threadId: "t-mcp-unaddressed",
          category: "config",
          summary: 'Dropped MCP server "bb" from plugin "gateway".',
        },
      ]);
    } finally {
      await unaddressed.runtime.shutdown();
    }
  });

  it("passes a provider's declared launch spec on model list, start, and resume", async () => {
    const { record, runtime } = createContractRuntime();
    const bridgeLaunch = createScriptedEchoLaunch({
      providerOptions: { acpLaunchSpec },
    });

    try {
      await runtime.listModels({
        providerId: "acp-custom",
        bridgeLaunch,
        contributedEnv: [],
      });
      await runtime.startThread({
        bridgeLaunch,
        environmentId: "env-1",
        threadId: "t-start",
        projectId: "p1",
        providerId: "acp-custom",
        options: fullRuntimeOptions,
      });
      await runtime.resumeThread({
        bridgeLaunch,
        environmentId: "env-1",
        threadId: "t-resume",
        projectId: "p1",
        providerThreadId: "provider-resume",
        providerId: "acp-custom",
        options: fullRuntimeOptions,
      });

      expect(record.last("model/list")?.params).toEqual({
        providerOptions: { acpLaunchSpec },
        envVars: {},
      });
      expect(record.last("thread/start")?.params).toMatchObject({
        threadId: "t-start",
        options: { providerOptions: { acpLaunchSpec } },
      });
      expect(record.last("thread/resume")?.params).toMatchObject({
        threadId: "t-resume",
        providerThreadId: "provider-resume",
        options: { providerOptions: { acpLaunchSpec } },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("launches the caller's bridge for archive and unarchive", async () => {
    const { record, runtime } = createContractRuntime();
    const bridgeLaunch = createScriptedEchoLaunch({
      pluginId: "provider-graduated",
    });

    try {
      await runtime.archiveThread({
        bridgeLaunch,
        threadId: "t-archive-bridge",
        providerId: "graduated",
        providerThreadId: "provider-explicit",
      });
      await runtime.unarchiveThread({
        bridgeLaunch,
        threadId: "t-archive-bridge",
        providerId: "graduated",
        providerThreadId: "provider-explicit",
      });

      const requests = record.read();
      expect(
        requests.filter((entry) => entry.method === "initialize"),
      ).toHaveLength(2);
      expect(requests).toContainEqual({
        method: "thread/archive",
        params: {
          threadId: "t-archive-bridge",
          providerThreadId: "provider-explicit",
        },
      });
      expect(requests).toContainEqual({
        method: "thread/unarchive",
        params: {
          threadId: "t-archive-bridge",
          providerThreadId: "provider-explicit",
        },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it("prefixes provider rename titles and normalizes provider title events", async () => {
    const events: ThreadEvent[] = [];
    const { record, runtime } = createContractRuntime({
      onEvent: (event) => events.push(event),
    });

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      await runtime.renameThread({ threadId: "t1", title: "New Title" });
      await waitForRuntimeThreadEvent({
        events,
        label: "normalized provider title event",
        predicate: (event) =>
          event.type === "thread/name/updated" &&
          event.threadId === "t1" &&
          event.threadName === "New Title",
        runtime,
        threadId: "t1",
      });

      expect(record.last("thread/name/set")?.params).toEqual({
        threadId: "t1",
        providerThreadId: "prov-1",
        title: "[bb] New Title",
      });
      expect(events).not.toContainEqual(
        expect.objectContaining({
          threadName: "[bb] New Title",
          type: "thread/name/updated",
        }),
      );
    } finally {
      await runtime.shutdown();
    }
  });

  it("does not retry a rename: the bridge owns the not-ready-rollout ladder", async () => {
    const { record, runtime } = createContractRuntime({
      launch: {
        scripted: {
          failMethods: [
            {
              method: "thread/name/set",
              message: codexEmptyRolloutRenameError,
              times: 1,
            },
          ],
        },
      },
    });

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "codex",
        options: fullRuntimeOptions,
      });

      await expect(
        runtime.renameThread({ threadId: "t1", title: "New Title" }),
      ).rejects.toThrow(/rollout at .+ is empty/i);
      expect(
        record.read().filter((entry) => entry.method === "thread/name/set"),
      ).toHaveLength(1);
    } finally {
      await runtime.shutdown();
    }
  });

  it("rejects unsupported thread rename instead of silently succeeding", async () => {
    const { record, runtime } = createContractRuntime({
      launch: { capabilities: { supportsThreadRename: false } },
    });

    try {
      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      await expect(
        runtime.renameThread({ threadId: "t1", title: "New Title" }),
      ).rejects.toThrow(/does not support thread rename/);
      expect(record.last("thread/name/set")).toBeUndefined();
    } finally {
      await runtime.shutdown();
    }
  });

  it.each([
    { reportedCleared: true, label: "confirms success" },
    { reportedCleared: false, label: "reconciles a stale failure" },
  ])(
    "$label after a provider persists a delayed Goal clear",
    async ({ reportedCleared }) => {
      const events: ThreadEvent[] = [];
      const { record, runtime } = createContractRuntime({
        onEvent: (event) => events.push(event),
        launch: {
          scripted: {
            goalClearNotifyDelayMs: 600,
            goalClearReportsCleared: reportedCleared,
          },
        },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t-goal",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        let settled = false;
        const clearPromise = runtime.clearThreadGoal({
          threadId: "t-goal",
        });
        void clearPromise.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );

        await vi.waitFor(() => {
          expect(record.last("thread/goal/clear")).toBeDefined();
        });
        await wait(100);
        expect(settled).toBe(false);

        await expect(clearPromise).resolves.toEqual({ cleared: true });
        expect(events).toContainEqual(
          expect.objectContaining({
            threadId: "t-goal",
            type: "thread/extensionState/updated",
            kind: "provider-codex/goal",
            payload: null,
          }),
        );
      } finally {
        await runtime.shutdown();
      }
    },
    10_000,
  );

  it.each([
    {
      method: "turn/start",
      send: (runtime: LaunchBoundAgentRuntime) =>
        runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222224t",
          threadId: "t1",
          input: [promptTextInput({ text: "hello" })],
          options: fullRuntimeOptions,
        }),
    },
    {
      method: "thread/name/set",
      send: (runtime: LaunchBoundAgentRuntime) =>
        runtime.renameThread({ threadId: "t1", title: "New Title" }),
    },
  ])(
    "rejects $method while thread/start has not returned a providerThreadId",
    async ({ method, send }) => {
      const { record, runtime } = createContractRuntime({
        launch: { scripted: { startDelayMs: 1_000 } },
      });
      try {
        const start = runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        await vi.waitFor(() => {
          expect(record.last("thread/start")).toBeDefined();
        });
        await expect(send(runtime)).rejects.toThrow(
          /No provider thread id available for t1/,
        );
        expect(record.last(method)).toBeUndefined();
        await start;
      } finally {
        await runtime.shutdown();
      }
    },
  );

  it("propagates a bridge's archive and unarchive rejections verbatim", async () => {
    const { record, runtime } = createContractRuntime({
      env: scriptedEchoProcessEnv({
        failMethods: [
          {
            method: "thread/archive",
            message: "no rollout found for thread id provider-explicit",
          },
          {
            method: "thread/unarchive",
            message:
              "no archived rollout found for thread id provider-explicit",
          },
        ],
      }),
    });
    const bridgeLaunch = createScriptedEchoLaunch();

    try {
      await expect(
        runtime.archiveThread({
          bridgeLaunch,
          threadId: "t-archive-rejected",
          providerId: "fake",
          providerThreadId: "provider-explicit",
        }),
      ).rejects.toThrow("no rollout found for thread id provider-explicit");
      await expect(
        runtime.unarchiveThread({
          bridgeLaunch,
          threadId: "t-archive-rejected",
          providerId: "fake",
          providerThreadId: "provider-explicit",
        }),
      ).rejects.toThrow(
        "no archived rollout found for thread id provider-explicit",
      );
      expect(record.last("thread/archive")).toBeDefined();
      expect(record.last("thread/unarchive")).toBeDefined();
    } finally {
      await runtime.shutdown();
    }
  });

  function createArchivedSessionRuntime(
    args: {
      env?: Record<string, string>;
      exitAfterArchivedError?: boolean;
    } = {},
  ): ContractRuntime {
    return createContractRuntime({
      ...(args.env !== undefined ? { env: args.env } : {}),
      launch: {
        scripted: {
          archivedSession: true,
          ...(args.exitAfterArchivedError === true
            ? { exitAfterArchivedError: true }
            : {}),
        },
      },
    });
  }

  it("unarchives Codex sessions before retrying a resume", async () => {
    const { record, runtime } = createArchivedSessionRuntime();

    try {
      await expect(
        runtime.resumeThread({
          environmentId: "env-1",
          projectId: "p1",
          providerId: "codex",
          providerThreadId: "prov-archived-resume",
          threadId: "t-archived-resume",
          options: fullRuntimeOptions,
        }),
      ).resolves.toEqual({ providerThreadId: "prov-archived-resume" });

      const requests = record.read();
      expect(requests).toContainEqual({
        method: "thread/unarchive",
        params: {
          threadId: "t-archived-resume",
          providerThreadId: "prov-archived-resume",
        },
      });
      expect(
        requests.filter((entry) => entry.method === "thread/resume"),
      ).toHaveLength(2);
    } finally {
      await runtime.shutdown();
    }
  });

  it("reports the archived-session error when unarchiving fails", async () => {
    const { record, runtime } = createArchivedSessionRuntime({
      env: scriptedEchoProcessEnv({ unarchiveFails: true }),
    });

    try {
      await expect(
        runtime.resumeThread({
          environmentId: "env-1",
          projectId: "p1",
          providerId: "codex",
          providerThreadId: "prov-unarchive-fails",
          threadId: "t-unarchive-fails",
          options: fullRuntimeOptions,
        }),
      ).rejects.toThrow(/session prov-unarchive-fails is archived/);
      const requests = record.read();
      expect(requests).toContainEqual({
        method: "thread/unarchive",
        params: {
          threadId: "t-unarchive-fails",
          providerThreadId: "prov-unarchive-fails",
        },
      });
      expect(
        requests.filter((entry) => entry.method === "thread/resume"),
      ).toHaveLength(1);
    } finally {
      await runtime.shutdown();
    }
  });

  it("keeps the archived-session error when the provider exits mid-recovery", async () => {
    const { runtime } = createArchivedSessionRuntime({
      exitAfterArchivedError: true,
    });

    try {
      await expect(
        runtime.resumeThread({
          environmentId: "env-1",
          projectId: "p1",
          providerId: "codex",
          providerThreadId: "prov-exit-recovery",
          threadId: "t-exit-recovery",
          options: fullRuntimeOptions,
        }),
      ).rejects.toThrow(/session prov-exit-recovery is archived/);
    } finally {
      await runtime.shutdown();
    }
  });

  it("rejects unsupported execution options before they reach the provider", async () => {
    const { record, runtime } = createContractRuntime();

    await expect(
      runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: {
          ...fullRuntimeOptions,
          serviceTier: "fast",
        },
      }),
    ).rejects.toThrow(/does not support service tiers/);
    expect(record.last("thread/start")).toBeUndefined();
    await runtime.shutdown();
  });

  it("interrupts an active turn on stop and releases an idle thread", async () => {
    const events: ThreadEvent[] = [];
    const { record, runtime } = createContractRuntime({
      onEvent: (event) => events.push(event),
    });

    const startResult = await runtime.startThread({
      environmentId: "env-1",
      threadId: "t1",
      projectId: "p1",
      providerId: "fake",
      options: fullRuntimeOptions,
    });
    await expect(runtime.stopThread({ threadId: "t1" })).resolves.toEqual({
      providerCheckpointId: null,
    });
    expect(record.last("thread/stop")?.params).toEqual({
      threadId: "t1",
      providerThreadId: startResult.providerThreadId,
      intent: "release",
      activeTurnId: null,
    });

    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.getProviderSession("t1")).toBeNull();
    expect(runtime.listRunningProviders()).toEqual([]);
    await runtime.resumeThread({
      environmentId: "env-1",
      threadId: "t1",
      projectId: "p1",
      providerThreadId: startResult.providerThreadId,
      providerId: "fake",
      options: fullRuntimeOptions,
    });
    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_222222224v",
      threadId: "t1",
      input: [promptTextInput({ text: "delay:500" })],
      options: fullRuntimeOptions,
    });
    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: "fake",
      runtime,
      threadId: "t1",
    });
    await runtime.stopThread({ threadId: "t1" });
    expect(record.last("thread/stop")?.params).toEqual({
      threadId: "t1",
      providerThreadId: startResult.providerThreadId,
      intent: "interrupt",
      activeTurnId: "turn-1",
    });
    await waitForThreadTurnCompleted({
      events,
      providerId: "fake",
      runtime,
      threadId: "t1",
      turnId,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t1",
        status: "interrupted",
      }),
    );

    await runtime.shutdown();
  });
});
