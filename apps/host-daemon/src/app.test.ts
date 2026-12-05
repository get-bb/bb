import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import type { AgentRuntime, AgentRuntimeOptions } from "@bb/agent-runtime";
import {
  threadScope,
  turnScope,
  type PendingInteractionCreate,
  type ToolCallRequest,
} from "@bb/domain";
import {
  hostDaemonEventBatchRequestSchema,
  hostDaemonInteractiveInterruptRequestSchema,
  hostDaemonInteractiveWithdrawRequestSchema,
  type HostDaemonInteractiveRequestKey,
  type HostDaemonInteractiveRequestResponse,
  type HostDaemonContributedEnvEntry,
  type HostDaemonOnlineRpcCommand,
} from "@bb/host-daemon-contract";
import type { HostWatcher } from "@bb/host-watcher";
import { createDeferredPromise, makeTempDir } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISPATCH_TEST_BRIDGE_LAUNCH,
  DISPATCH_TEST_ARTIFACT_BYTES,
  dispatchTestRuntimeBridgeLaunch,
} from "../test/command/dispatch-helpers.js";
import {
  createHostDaemonApp,
  startIdleProviderSessionReaper,
  type HostDaemonApp,
} from "./app.js";
import type { HostDaemonLogger } from "./logger.js";
import { ServerRouteResolver } from "./server-routes.js";
import type {
  RuntimeManagerReapIdleProviderSessionsArgs,
  RuntimeManagerReapIdleProviderSessionsResult,
} from "./runtime-manager.js";
import type { FetchFn } from "./server-client.js";
import type { CreateReconnectingWebSocket } from "./server-connection.js";
import type { ReconnectingWebSocketLike } from "./server-connection-support.js";
import { MACHINE_SUSPENSION_MARKER } from "./suspension-marker.js";

interface RecordedFetchRequest {
  body: string | null;
  method: string;
  pathname: string;
}

interface FetchRecorder {
  fetchFn: FetchFn;
  requests: RecordedFetchRequest[];
}

interface CreateFetchRecorderArgs {
  machineEnvironment?: HostDaemonContributedEnvEntry[];
  onToolCallSignal?: (signal: AbortSignal | null | undefined) => void;
  inactiveSessionOnFirstEventPost?: boolean;
  interactiveRequestError?: Error;
  interactiveRequestResponse?: HostDaemonInteractiveRequestResponse;
  interruptResponses?: Array<() => Response>;
  retiredEnvironmentIds?: string[];
  endedInteractiveRequestsOnReconnect?: HostDaemonInteractiveRequestKey[];
  sessionIds?: string[];
}

interface RuntimeOptionsRef {
  current: AgentRuntimeOptions | null;
}

interface HostDaemonAppFixture {
  app: HostDaemonApp;
  dataDir: string;
  fetchRecorder: FetchRecorder;
  logger: ReturnType<typeof createLogger>;
  runtimeOptions: RuntimeOptionsRef;
}

type StartIdleProviderSessionReaperArgsForTest = Parameters<
  typeof startIdleProviderSessionReaper
>[0];

function testRoutes(): ServerRouteResolver {
  return new ServerRouteResolver({
    anchorUrl: "http://127.0.0.1:3334",
    anchorHeaders: {},
    persisted: null,
    logger: createLogger(),
  });
}

function createLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } satisfies HostDaemonLogger;
}

function readFetchUrl(input: RequestInfo | URL): URL {
  if (typeof input === "string") {
    return new URL(input);
  }
  if (input instanceof URL) {
    return input;
  }
  return new URL(input.url);
}

function readFetchBody(init: RequestInit | undefined): string | null {
  const body = init?.body;
  if (body === undefined || body === null) {
    return null;
  }
  if (typeof body === "string") {
    return body;
  }
  throw new Error("Expected string request body");
}

function createFetchRecorder(
  args: CreateFetchRecorderArgs = {},
): FetchRecorder {
  const requests: RecordedFetchRequest[] = [];
  let eventPostCount = 0;
  let interruptCount = 0;
  let sessionOpenCount = 0;
  const fetchFn: FetchFn = async (input, init) => {
    const url = readFetchUrl(input);
    const request = {
      body: readFetchBody(init),
      method: init?.method ?? "GET",
      pathname: url.pathname,
    };
    requests.push(request);

    if (url.pathname === "/internal/session/tool-call")
      args.onToolCallSignal?.(init?.signal);
    if (url.pathname === "/internal/session/open") {
      const sessionId =
        args.sessionIds?.[sessionOpenCount] ??
        args.sessionIds?.at(-1) ??
        "session-app-test";
      sessionOpenCount += 1;
      return Response.json(
        {
          sessionId,
          idleProviderSessionTimeoutMinutes: 30,
          machineEnvironment: {
            revision: 0,
            entries: args.machineEnvironment ?? [],
          },
          heartbeatIntervalMs: 30000,
          leaseTimeoutMs: 90000,
          reconnectGraceMs: 90000,
          retiredEnvironmentIds: args.retiredEnvironmentIds ?? [],
          serverRoutes: { serverId: "srv_test", routes: [] },
          endedInteractiveRequests:
            sessionOpenCount > 1
              ? (args.endedInteractiveRequestsOnReconnect ?? [])
              : [],
        },
        { status: 201 },
      );
    }
    if (url.pathname === "/internal/session/events") {
      eventPostCount += 1;
      if (args.inactiveSessionOnFirstEventPost && eventPostCount === 1) {
        return Response.json(
          {
            code: "inactive_session",
            message: "Session is not active",
            retryable: false,
          },
          { status: 401 },
        );
      }
      return Response.json({
        acceptedEvents: [],
        rejectedEvents: [],
      });
    }
    if (url.pathname === "/internal/session/interactive-request") {
      if (args.interactiveRequestError) {
        throw args.interactiveRequestError;
      }
      const response: HostDaemonInteractiveRequestResponse =
        args.interactiveRequestResponse ?? {
          outcome: "created",
          interactionId: "pint_app_test",
          status: "pending",
        };
      return Response.json(response);
    }
    if (url.pathname === "/internal/session/interactive-request/withdraw") {
      return Response.json({ ok: true, interactionId: "pint_app_test" });
    }
    if (url.pathname === "/internal/session/interactive-request/interrupt") {
      const scripted = args.interruptResponses?.[interruptCount];
      interruptCount += 1;
      if (scripted) {
        return scripted();
      }
      return Response.json({
        ok: true,
        interactionIds: ["pint_app_test"],
      });
    }

    if (
      /^\/internal\/plugins\/[^/]+\/host\/[a-f0-9]{64}$/u.test(url.pathname)
    ) {
      return new Response(new Uint8Array(DISPATCH_TEST_ARTIFACT_BYTES), {
        status: 200,
        headers: {
          "content-length": String(DISPATCH_TEST_ARTIFACT_BYTES.byteLength),
        },
      });
    }

    return new Response(`Unhandled test request: ${url.pathname}`, {
      status: 500,
    });
  };

  return {
    fetchFn,
    requests,
  };
}

function createOpeningWebSocket(
  onCreate?: (socket: ReconnectingWebSocketLike) => void,
): CreateReconnectingWebSocket {
  return (urlProvider) => {
    let readyState = 0;
    const socket: ReconnectingWebSocketLike = {
      get readyState() {
        return readyState;
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: vi.fn(),
      close: vi.fn(() => {
        readyState = 3;
      }),
      reconnect: vi.fn(),
    };
    const openSocket = async () => {
      await urlProvider();
      queueMicrotask(() => {
        readyState = 1;
        socket.onopen?.({ type: "open" });
      });
    };
    socket.reconnect = vi.fn(() => {
      readyState = 3;
      socket.onclose?.({ code: 1000, reason: "test-reconnect" });
      void openSocket();
    });
    onCreate?.(socket);
    void openSocket();
    return socket;
  };
}

function createFakeRuntime(): AgentRuntime {
  return {
    async ensureProvider() {},
    async startThread() {
      return { providerThreadId: "provider-thread-app-test" };
    },
    async prepareThreadRewind() {
      return { providerThreadId: "provider-thread-rewind-app-test" };
    },
    async discardThreadRewind() {},
    async resumeThread() {
      return { providerThreadId: "provider-thread-app-test" };
    },
    async runTurn() {
      return { status: "started" };
    },
    async steerTurn() {
      return { status: "steered" };
    },
    async stopThread() {
      return { providerCheckpointId: null };
    },
    async clearThreadGoal() {
      return { cleared: true };
    },
    async stopBackgroundTask() {
      return { stopped: true };
    },
    async renameThread() {},
    async archiveThread() {},
    async unarchiveThread() {},
    async listModels() {
      return {
        models: [],
        selectedOnlyModels: [],
      };
    },
    async listCommands() {
      return { commands: [] };
    },
    async providerHealth() {
      return { supported: false as const };
    },
    async providerUsage() {
      return { supported: false as const };
    },
    async providerInstallationStatus() {
      throw new Error("Unexpected provider installation status call");
    },
    async providerInstallationRun() {
      throw new Error("Unexpected provider installation run call");
    },
    listRunningProviders() {
      return [];
    },
    getActiveTurnId() {
      return null;
    },
    getActiveTurnRequestIds() {
      return [];
    },
    async waitForActiveTurn() {
      return null;
    },
    getProviderSession() {
      return null;
    },
    getEarliestIdleProviderSessionSinceMs() {
      return null;
    },
    async reapIdleProviderSessions() {
      return { reapedSessions: [] };
    },
    hasThread() {
      return false;
    },
    getLiveThreadIds() {
      return [];
    },
    hasOpenBackgroundWork() {
      return false;
    },
    listOpenBackgroundWork() {
      return [];
    },
    async reconfigureSkillRoots() {
      return { appliedToEveryProvider: false };
    },
    async shutdown() {},
  };
}

function createFakeRuntimeWithModelList(
  listModels: AgentRuntime["listModels"],
): AgentRuntime {
  return {
    ...createFakeRuntime(),
    listModels,
  };
}

function createCommandApprovalRequest(): PendingInteractionCreate {
  return {
    threadId: "thr_app_interactive",
    turnId: "turn_app_interactive",
    providerId: "codex",
    providerThreadId: "provider-thread-app-interactive",
    providerRequestId: "provider-request-app-interactive",
    payload: {
      kind: "approval",
      subject: {
        kind: "command",
        itemId: "item-app-interactive",
        command: "git status",
        cwd: "/tmp/project",
        actions: [],
        sessionGrant: null,
      },
      reason: "Needs approval",
      availableDecisions: ["allow_once", "deny"],
    },
  };
}

function createToolCallRequest(): ToolCallRequest {
  return {
    requestId: "provider-tool-request-app-test",
    threadId: "thr_app_tool",
    providerThreadId: "provider-thread-app-tool",
    turnId: "turn_app_tool",
    callId: "call-app-tool",
    tool: "message_user",
    arguments: {
      text: "hello",
    },
  };
}

async function settleReaperPromiseChain(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function createAppFixture(
  args: CreateFetchRecorderArgs = {},
  options: {
    closeMachineAuthProxy?: () => Promise<void>;
    createRuntime?: Parameters<typeof createHostDaemonApp>[0]["createRuntime"];
    createWebSocket?: CreateReconnectingWebSocket;
    exitProcess?: (code: number) => void;
    nowMs?: () => number;
  } = {},
): Promise<HostDaemonAppFixture> {
  const dataDir = await makeTempDir("bb-host-daemon-app-test-");
  const fetchRecorder = createFetchRecorder(args);
  const logger = createLogger();
  const runtimeOptions: RuntimeOptionsRef = { current: null };
  const app = await createHostDaemonApp({
    dataDir,
    routes: testRoutes(),
    hostKey: "host-key-app-test",
    hostId: "host-app-test",
    hostName: "App Test Host",
    instanceId: "instance-app-test",
    logger,
    releaseLock: async () => undefined,
    localApiConfig: null,
    createRuntime: (runtimeCreateOptions) => {
      runtimeOptions.current = runtimeCreateOptions;
      return options.createRuntime
        ? options.createRuntime(runtimeCreateOptions)
        : createFakeRuntime();
    },
    fetchFn: fetchRecorder.fetchFn,
    createWebSocket: options.createWebSocket ?? createOpeningWebSocket(),
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
    ...(options.exitProcess ? { exitProcess: options.exitProcess } : {}),
    ...(options.closeMachineAuthProxy
      ? { closeMachineAuthProxy: options.closeMachineAuthProxy }
      : {}),
  });

  return {
    app,
    dataDir,
    fetchRecorder,
    logger,
    runtimeOptions,
  };
}

describe("createHostDaemonApp", () => {
  it("installs machine variables into the daemon and child processes before work, then removes overrides live", async () => {
    vi.stubEnv("MACHINE_DAEMON_TEST", "original");
    let socket: ReconnectingWebSocketLike | undefined;
    const { app } = await createAppFixture(
      {
        machineEnvironment: [
          {
            name: "MACHINE_DAEMON_TEST",
            value: "configured",
            source: { core: "machine-environment" },
            reason: "test",
            recordValue: false,
          },
        ],
      },
      {
        createWebSocket: createOpeningWebSocket((created) => {
          socket = created;
        }),
      },
    );
    const readChild = () =>
      execFileSync(
        process.execPath,
        ["-e", "process.stdout.write(process.env.MACHINE_DAEMON_TEST)"],
        { encoding: "utf8" },
      );
    try {
      await app.daemon.start();
      expect(process.env.MACHINE_DAEMON_TEST).toBe("configured");
      expect(readChild()).toBe("configured");
      await app.runtimeManager.replaceBaseShellEnv({
        MACHINE_DAEMON_TEST: "stale-shell",
      });
      expect(app.runtimeManager.getShellEnv().MACHINE_DAEMON_TEST).toBe(
        "configured",
      );
      if (!socket) throw new Error("Expected daemon socket");
      const invalidateMaintenance = vi.spyOn(
        app.runtimeManager,
        "invalidateProviderMaintenanceRuntime",
      );
      const replaceMachineEnvironment = (seq: number) =>
        socket?.onmessage?.({
          data: JSON.stringify({
            seq,
            ack: 0,
            message: {
              type: "machine-environment.replace",
              environment: { revision: seq, entries: [] },
            },
          }),
        });
      replaceMachineEnvironment(1);
      expect(invalidateMaintenance).toHaveBeenCalledOnce();
      replaceMachineEnvironment(2);
      expect(invalidateMaintenance).toHaveBeenCalledOnce();
      expect(process.env.MACHINE_DAEMON_TEST).toBe("original");
      expect(readChild()).toBe("original");
      expect(app.runtimeManager.getShellEnv()).not.toHaveProperty(
        "MACHINE_DAEMON_TEST",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
      vi.unstubAllEnvs();
    }
  });

  it("acknowledges machine shutdown, cleans up, and exits", async () => {
    let socket: ReconnectingWebSocketLike | undefined;
    const exitProcess = vi.fn();
    const { app, dataDir } = await createAppFixture(
      {},
      {
        createWebSocket: createOpeningWebSocket((created) => {
          socket = created;
        }),
        exitProcess,
      },
    );
    await app.daemon.start();
    if (socket === undefined) throw new Error("Expected daemon socket");

    socket.onmessage?.({
      data: JSON.stringify({
        seq: 1,
        ack: 0,
        message: { type: "machine.shutdown" },
      }),
    });
    await app.daemon.waitUntilStopped();

    await expect(
      fs.access(path.join(dataDir, MACHINE_SUSPENSION_MARKER)),
    ).resolves.toBeUndefined();
    expect(
      vi
        .mocked(socket.send)
        .mock.calls.map(([frame]) => JSON.parse(String(frame)).message),
    ).toContainEqual({ type: "machine.shutdown-ack" });
    expect(exitProcess).toHaveBeenCalledWith(0);
  });

  it("closes the machine authentication proxy during daemon shutdown", async () => {
    const closeMachineAuthProxy = vi.fn(async () => undefined);
    const { app } = await createAppFixture({}, { closeMachineAuthProxy });

    await app.daemon.shutdown("test", 0);

    expect(closeMachineAuthProxy).toHaveBeenCalledTimes(1);
  });

  it("refreshes runtime shell env before provider model listing", async () => {
    const dataDir = await makeTempDir("bb-host-daemon-app-models-");
    const fetchRecorder = createFetchRecorder();
    const logger = createLogger();
    const runtimeOptions: RuntimeOptionsRef = { current: null };
    const model = {
      id: "grok-model",
      model: "grok-model",
      displayName: "Grok Model",
      description: "Test model",
      reasoningDiscovery: "known" as const,
      supportedReasoningEfforts: [],
      defaultReasoningEffort: "medium" as const,
      isDefault: true,
    };
    const listModels = vi.fn<AgentRuntime["listModels"]>(async () => ({
      models: [model],
      selectedOnlyModels: [],
    }));
    const resolveRuntimeShellEnv = vi.fn(async () => ({
      PATH: "/shell/bin:/usr/bin",
      BB_SERVER_URL: "http://127.0.0.1:3334",
    }));
    const app = await createHostDaemonApp({
      dataDir,
      routes: testRoutes(),
      hostKey: "host-key-app-test",
      hostId: "host-app-test",
      hostName: "App Test Host",
      instanceId: "instance-app-test",
      logger,
      releaseLock: async () => undefined,
      localApiConfig: null,
      runtimeShellEnv: {
        PATH: "/old/bin:/usr/bin",
      },
      resolveRuntimeShellEnv,
      createRuntime: (options) => {
        runtimeOptions.current = options;
        return createFakeRuntimeWithModelList(listModels);
      },
      fetchFn: fetchRecorder.fetchFn,
      createWebSocket: createOpeningWebSocket(),
    });

    try {
      const response = await app.router.handleOnlineRpcRequest({
        type: "host-rpc.request",
        requestId: "provider-models-app-test",
        command: {
          type: "provider.list_models",
          providerId: "acp-grok",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          contributedEnv: [],
          cwd: "/tmp/worktree",
        },
      });

      expect(response).toMatchObject({
        ok: true,
        result: {
          models: [model],
          selectedOnlyModels: [],
        },
      });
      expect(resolveRuntimeShellEnv).toHaveBeenCalledTimes(1);
      expect(runtimeOptions.current).toEqual(
        expect.objectContaining({
          env: {
            PATH: "/shell/bin:/usr/bin",
          },
          shellEnv: {
            PATH: "/shell/bin:/usr/bin",
            BB_SERVER_URL: "http://127.0.0.1:3334",
          },
        }),
      );
      expect(listModels).toHaveBeenCalledWith({
        providerId: "acp-grok",
        cwd: "/tmp/worktree",
        contributedEnv: [],
        bridgeLaunch: {
          ...dispatchTestRuntimeBridgeLaunch(dataDir),
        },
      });

      await expect(
        app.router.handleOnlineRpcRequest({
          type: "host-rpc.request",
          requestId: "provider-models-app-test-again",
          command: {
            type: "provider.list_models",
            providerId: "acp-grok",
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            contributedEnv: [],
          },
        }),
      ).resolves.toMatchObject({
        ok: true,
      });
      expect(resolveRuntimeShellEnv).toHaveBeenCalledTimes(1);
      expect(listModels).toHaveBeenCalledTimes(2);
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("reuses freshly resolved startup shell env for immediate model listing", async () => {
    const dataDir = await makeTempDir("bb-host-daemon-app-startup-env-");
    const fetchRecorder = createFetchRecorder();
    const logger = createLogger();
    const runtimeOptions: RuntimeOptionsRef = { current: null };
    const model = {
      id: "codex-model",
      model: "codex-model",
      displayName: "Codex Model",
      description: "Test model",
      reasoningDiscovery: "known" as const,
      supportedReasoningEfforts: [],
      defaultReasoningEffort: "medium" as const,
      isDefault: true,
    };
    const listModels = vi.fn<AgentRuntime["listModels"]>(async () => ({
      models: [model],
      selectedOnlyModels: [],
    }));
    const resolveRuntimeShellEnv = vi.fn(async () => ({
      PATH: "/slow-shell/bin:/usr/bin",
      BB_SERVER_URL: "http://127.0.0.1:3334",
    }));
    const app = await createHostDaemonApp({
      dataDir,
      routes: testRoutes(),
      hostKey: "host-key-app-test",
      hostId: "host-app-test",
      hostName: "App Test Host",
      instanceId: "instance-app-test",
      logger,
      releaseLock: async () => undefined,
      localApiConfig: null,
      runtimeShellEnv: {
        PATH: "/startup/bin:/usr/bin",
        BB_SERVER_URL: "http://127.0.0.1:3334",
      },
      runtimeShellEnvResolvedAtMs: 1_000,
      resolveRuntimeShellEnv,
      nowMs: () => 1_500,
      createRuntime: (options) => {
        runtimeOptions.current = options;
        return createFakeRuntimeWithModelList(listModels);
      },
      fetchFn: fetchRecorder.fetchFn,
      createWebSocket: createOpeningWebSocket(),
    });

    try {
      await expect(
        app.router.handleOnlineRpcRequest({
          type: "host-rpc.request",
          requestId: "provider-models-startup-env-test",
          command: {
            type: "provider.list_models",
            providerId: "codex",
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            contributedEnv: [],
          },
        }),
      ).resolves.toMatchObject({
        ok: true,
      });

      expect(resolveRuntimeShellEnv).not.toHaveBeenCalled();
      expect(runtimeOptions.current).toEqual(
        expect.objectContaining({
          env: {
            PATH: "/startup/bin:/usr/bin",
          },
        }),
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  type MaintenanceRuntimeMethod =
    | "listCommands"
    | "listModels"
    | "providerHealth"
    | "providerInstallationRun"
    | "providerInstallationStatus"
    | "providerUsage";

  const maintenanceShellEnvCases: Array<{
    command: HostDaemonOnlineRpcCommand;
    method: MaintenanceRuntimeMethod;
    waitsForFreshShellEnv: boolean;
  }> = [
    {
      command: {
        type: "provider.list_commands",
        contributedEnv: [],
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        cwd: "/tmp/worktree",
      },
      method: "listCommands",
      waitsForFreshShellEnv: false,
    },
    {
      command: {
        type: "provider.usage",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
      method: "providerUsage",
      waitsForFreshShellEnv: false,
    },
    {
      command: {
        type: "provider.list_models",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        contributedEnv: [],
      },
      method: "listModels",
      waitsForFreshShellEnv: true,
    },
    {
      command: {
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        contributedEnv: [],
      },
      method: "providerHealth",
      waitsForFreshShellEnv: true,
    },
    {
      command: {
        type: "provider.installation.status",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        contributedEnv: [],
      },
      method: "providerInstallationStatus",
      waitsForFreshShellEnv: true,
    },
    {
      command: {
        type: "provider.installation.run",
        contributedEnv: [],
        providerId: "codex",
        action: "install",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
      method: "providerInstallationRun",
      waitsForFreshShellEnv: true,
    },
  ];

  async function createExpiredShellEnvApp(args: {
    resolvedAtMs: number | null;
  }) {
    const dataDir = await makeTempDir("bb-host-daemon-app-expired-env-");
    const runtimeOptions: RuntimeOptionsRef = { current: null };
    const freshShellEnv = createDeferredPromise<Record<string, string>>();
    const resolveRuntimeShellEnv = vi.fn(() => freshShellEnv.promise);
    const runtime = createFakeRuntime();
    const calls: MaintenanceRuntimeMethod[] = [];
    const recordCall =
      <TArgs extends unknown[], TResult>(
        method: MaintenanceRuntimeMethod,
        call: (...args: TArgs) => Promise<TResult>,
      ) =>
      (...callArgs: TArgs) => {
        calls.push(method);
        return call(...callArgs);
      };
    const recordingRuntime: AgentRuntime = {
      ...runtime,
      listCommands: recordCall("listCommands", runtime.listCommands),
      listModels: recordCall("listModels", runtime.listModels),
      providerHealth: recordCall("providerHealth", runtime.providerHealth),
      providerUsage: recordCall("providerUsage", runtime.providerUsage),
      providerInstallationStatus: recordCall(
        "providerInstallationStatus",
        runtime.providerInstallationStatus,
      ),
      providerInstallationRun: recordCall(
        "providerInstallationRun",
        runtime.providerInstallationRun,
      ),
    };
    const app = await createHostDaemonApp({
      dataDir,
      routes: testRoutes(),
      hostKey: "host-key-app-test",
      hostId: "host-app-test",
      hostName: "App Test Host",
      instanceId: "instance-app-test",
      logger: createLogger(),
      releaseLock: async () => undefined,
      localApiConfig: null,
      runtimeShellEnv: { PATH: "/last-resolved/bin:/usr/bin" },
      ...(args.resolvedAtMs === null
        ? {}
        : { runtimeShellEnvResolvedAtMs: args.resolvedAtMs }),
      resolveRuntimeShellEnv,
      nowMs: () => 60_000,
      createRuntime: (options) => {
        runtimeOptions.current = options;
        return recordingRuntime;
      },
      fetchFn: createFetchRecorder().fetchFn,
      createWebSocket: createOpeningWebSocket(),
    });
    return {
      app,
      calls,
      freshShellEnv,
      resolveRuntimeShellEnv,
      runtimeOptions,
    };
  }

  it.each(maintenanceShellEnvCases)(
    "$command.type waits for a fresh shell env: $waitsForFreshShellEnv",
    async ({ command, method, waitsForFreshShellEnv }) => {
      const {
        app,
        calls,
        freshShellEnv,
        resolveRuntimeShellEnv,
        runtimeOptions,
      } = await createExpiredShellEnvApp({ resolvedAtMs: 1_000 });
      try {
        const response = app.router.handleOnlineRpcRequest({
          type: "host-rpc.request",
          requestId: `expired-env-${command.type}`,
          command,
        });
        await vi.waitFor(() =>
          expect(resolveRuntimeShellEnv).toHaveBeenCalledTimes(1),
        );

        if (waitsForFreshShellEnv) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          expect(calls).toEqual([]);
          freshShellEnv.resolve({ PATH: "/fresh/bin:/usr/bin" });
          await response;
          expect(calls).toEqual([method]);
          expect(runtimeOptions.current?.env).toEqual({
            PATH: "/fresh/bin:/usr/bin",
          });
        } else {
          await expect(response).resolves.toMatchObject({ ok: true });
          expect(calls).toEqual([method]);
          expect(runtimeOptions.current?.env).toEqual({
            PATH: "/last-resolved/bin:/usr/bin",
          });
          freshShellEnv.resolve({ PATH: "/fresh/bin:/usr/bin" });
        }
      } finally {
        freshShellEnv.resolve({ PATH: "/fresh/bin:/usr/bin" });
        await app.daemon.shutdown("test", 0);
      }
    },
  );

  it("waits for the first shell env resolution before listing commands", async () => {
    const {
      app,
      calls,
      freshShellEnv,
      resolveRuntimeShellEnv,
      runtimeOptions,
    } = await createExpiredShellEnvApp({ resolvedAtMs: null });
    try {
      const response = app.router.handleOnlineRpcRequest({
        type: "host-rpc.request",
        requestId: "first-env-list-commands",
        command: {
          type: "provider.list_commands",
          contributedEnv: [],
          providerId: "codex",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          cwd: "/tmp/worktree",
        },
      });
      await vi.waitFor(() =>
        expect(resolveRuntimeShellEnv).toHaveBeenCalledTimes(1),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls).toEqual([]);

      freshShellEnv.resolve({ PATH: "/fresh/bin:/usr/bin" });
      await expect(response).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["listCommands"]);
      expect(runtimeOptions.current?.env).toEqual({
        PATH: "/fresh/bin:/usr/bin",
      });
    } finally {
      freshShellEnv.resolve({ PATH: "/fresh/bin:/usr/bin" });
      await app.daemon.shutdown("test", 0);
    }
  });

  it("schedules exact idle session deadlines, updates on timeout changes, and avoids overlapping sweeps", async () => {
    const logger = createLogger();
    const firstReap =
      createDeferredPromise<RuntimeManagerReapIdleProviderSessionsResult>();
    const failure = new Error("reaper failed");
    const queuedReaps: Array<
      () => Promise<RuntimeManagerReapIdleProviderSessionsResult>
    > = [
      () => firstReap.promise,
      async () => {
        throw failure;
      },
    ];
    let earliestIdleSinceMs: number | null = 1_000;
    const reapIdleProviderSessions = vi.fn(
      (
        _args: RuntimeManagerReapIdleProviderSessionsArgs,
      ): Promise<RuntimeManagerReapIdleProviderSessionsResult> => {
        const next = queuedReaps.shift();
        return next
          ? next()
          : Promise.resolve({
              reapedSessions: [],
            });
      },
    );
    let nowMs = 61_000;
    const scheduledTimers: Array<{
      callback: () => void;
      cleared: boolean;
      delayMs: number;
      timer: ReturnType<
        StartIdleProviderSessionReaperArgsForTest["setTimeoutFn"]
      >;
    }> = [];
    const setTimeoutFn = vi.fn<
      StartIdleProviderSessionReaperArgsForTest["setTimeoutFn"]
    >((callback, delayMs) => {
      const entry = {
        callback,
        cleared: false,
        delayMs,
        timer: {
          clear: vi.fn(() => {
            entry.cleared = true;
          }),
          unref: vi.fn(),
        },
      };
      scheduledTimers.push(entry);
      return entry.timer;
    });
    const fireLatestTimer = (): void => {
      const latest = scheduledTimers.at(-1);
      if (!latest || latest.cleared) {
        return;
      }
      latest.callback();
    };

    const reaper = startIdleProviderSessionReaper({
      logger,
      nowMs: () => nowMs,
      runtimeManager: {
        getEarliestIdleProviderSessionSinceMs: () => earliestIdleSinceMs,
        reapIdleProviderSessions,
      },
      setTimeoutFn,
    });

    reaper.schedule();
    expect(setTimeoutFn).not.toHaveBeenCalled();

    reaper.setTimeoutMinutes(5);
    expect(setTimeoutFn).toHaveBeenCalledTimes(1);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(240_000);
    expect(scheduledTimers.at(-1)?.timer.unref).toHaveBeenCalledTimes(1);

    reaper.setTimeoutMinutes(60);
    expect(scheduledTimers[0]?.timer.clear).toHaveBeenCalledTimes(1);
    expect(setTimeoutFn).toHaveBeenCalledTimes(2);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(3_540_000);

    reaper.setTimeoutMinutes(5);
    expect(scheduledTimers[1]?.timer.clear).toHaveBeenCalledTimes(1);
    expect(setTimeoutFn).toHaveBeenCalledTimes(3);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(240_000);

    nowMs = 301_000;
    fireLatestTimer();
    expect(reapIdleProviderSessions).toHaveBeenCalledTimes(1);
    expect(reapIdleProviderSessions).toHaveBeenNthCalledWith(1, {
      idleForMs: 300_000,
      nowMs: 301_000,
    });

    nowMs = 302_000;
    reaper.setTimeoutMinutes(60);
    reaper.schedule();
    expect(reapIdleProviderSessions).toHaveBeenCalledTimes(1);

    earliestIdleSinceMs = 302_000;
    firstReap.resolve({
      reapedSessions: [
        {
          environmentId: "env-reaped",
          idleForMs: 300_000,
          providerId: "codex",
          providerThreadId: "provider-thread-reaped",
          threadId: "thread-reaped",
        },
      ],
    });
    await settleReaperPromiseChain();
    expect(logger.info).toHaveBeenCalledWith(
      {
        count: 1,
        sessions: [
          {
            environmentId: "env-reaped",
            idleForMs: 300_000,
            providerId: "codex",
            threadId: "thread-reaped",
          },
        ],
      },
      "Reaped idle provider sessions",
    );
    expect(setTimeoutFn).toHaveBeenCalledTimes(4);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(3_600_000);

    nowMs = 3_902_000;
    fireLatestTimer();
    await settleReaperPromiseChain();
    expect(reapIdleProviderSessions).toHaveBeenCalledTimes(2);
    expect(reapIdleProviderSessions).toHaveBeenNthCalledWith(2, {
      idleForMs: 3_600_000,
      nowMs: 3_902_000,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      {
        err: failure,
      },
      "Idle provider session reaper failed",
    );
    expect(setTimeoutFn).toHaveBeenCalledTimes(5);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(60_000);

    reaper.setTimeoutMinutes(0);
    expect(scheduledTimers[4]?.timer.clear).toHaveBeenCalledTimes(1);
    expect(setTimeoutFn).toHaveBeenCalledTimes(6);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(0);

    fireLatestTimer();
    await settleReaperPromiseChain();
    expect(reapIdleProviderSessions).toHaveBeenNthCalledWith(3, {
      idleForMs: 0,
      nowMs: 3_902_000,
    });
    expect(setTimeoutFn).toHaveBeenCalledTimes(7);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(60_000);

    earliestIdleSinceMs = null;
    reaper.schedule();
    expect(scheduledTimers[6]?.timer.clear).toHaveBeenCalledTimes(1);
    expect(setTimeoutFn).toHaveBeenCalledTimes(7);

    nowMs = 4_000_000;
    earliestIdleSinceMs = 4_000_000;
    reaper.schedule();
    expect(setTimeoutFn).toHaveBeenCalledTimes(8);
    expect(scheduledTimers.at(-1)?.delayMs).toBe(0);

    reaper.stop();
    expect(scheduledTimers[7]?.timer.clear).toHaveBeenCalledTimes(1);
    fireLatestTimer();
    expect(reapIdleProviderSessions).toHaveBeenCalledTimes(3);
  });

  it("releases idle sessions at the configured deadline in createHostDaemonApp", async () => {
    let app: Awaited<ReturnType<typeof createAppFixture>>["app"] | null = null;
    try {
      let nowMs = 1_000_000;
      let earliestIdleSinceMs: number | null = null;
      const reapIdleProviderSessions = vi.fn(async () => {
        earliestIdleSinceMs = null;
        return {
          reapedSessions: [
            {
              providerId: "codex",
              providerThreadId: "provider-thread-1",
              threadId: "thr_idle_deadline",
              idleForMs: 0,
            },
          ],
        };
      });
      const capturedRuntimeOptions: RuntimeOptionsRef = { current: null };
      let socket: ReconnectingWebSocketLike | undefined;

      const fixture = await createAppFixture(
        {},
        {
          nowMs: () => nowMs,
          createWebSocket: createOpeningWebSocket((created) => {
            socket = created;
          }),
          createRuntime: (options) => {
            capturedRuntimeOptions.current = options;
            return {
              ...createFakeRuntime(),
              getEarliestIdleProviderSessionSinceMs: () => earliestIdleSinceMs,
              reapIdleProviderSessions,
            };
          },
        },
      );
      app = fixture.app;
      await app.connection.start();
      if (!socket) {
        throw new Error("Expected daemon socket");
      }

      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-idle-deadline",
        workspacePath: fixture.dataDir,
      });

      vi.useFakeTimers();

      socket.onmessage?.({
        data: JSON.stringify({
          seq: 1,
          ack: 0,
          message: {
            type: "provider-session-policy.replace",
            idleProviderSessionTimeoutMinutes: 0,
          },
        }),
      });

      earliestIdleSinceMs = nowMs;
      capturedRuntimeOptions.current?.onEvent({
        type: "turn/completed",
        threadId: "thr_idle_deadline",
        providerThreadId: "provider-thread-1",
        scope: { kind: "turn", turnId: "turn-1" },
        status: "completed",
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(reapIdleProviderSessions).toHaveBeenCalledTimes(1);
      expect(reapIdleProviderSessions).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          idleForMs: 0,
          nowMs,
        }),
      );

      socket.onmessage?.({
        data: JSON.stringify({
          seq: 2,
          ack: 0,
          message: {
            type: "provider-session-policy.replace",
            idleProviderSessionTimeoutMinutes: 5,
          },
        }),
      });
      earliestIdleSinceMs = nowMs;
      capturedRuntimeOptions.current?.onEvent({
        type: "turn/completed",
        threadId: "thr_idle_deadline",
        providerThreadId: "provider-thread-1",
        scope: { kind: "turn", turnId: "turn-2" },
        status: "completed",
      });

      await vi.advanceTimersByTimeAsync(299_999);
      expect(reapIdleProviderSessions).toHaveBeenCalledTimes(1);

      nowMs += 300_000;
      await vi.advanceTimersByTimeAsync(1);
      expect(reapIdleProviderSessions).toHaveBeenCalledTimes(2);
      expect(reapIdleProviderSessions).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          idleForMs: 300_000,
          nowMs,
        }),
      );
    } finally {
      vi.useRealTimers();
      if (app) {
        await app.daemon.shutdown("test", 0);
      }
    }
  });

  it("reconnects through the server connection when event posting sees an inactive session", async () => {
    const { app, fetchRecorder, logger } = await createAppFixture({
      inactiveSessionOnFirstEventPost: true,
      sessionIds: ["session-app-test-1", "session-app-test-2"],
    });
    try {
      await app.connection.start();

      app.eventSink.emit({
        threadId: "thr_app_inactive_session",
        event: {
          type: "turn/started",
          threadId: "thr_app_inactive_session",
          providerThreadId: "provider-thread-app-inactive-session",
          scope: turnScope("turn-app-inactive-session"),
        },
      });

      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (request) => request.pathname === "/internal/session/open",
          ),
        ).toHaveLength(2);
      });
      expect(logger.info).toHaveBeenCalledWith(
        {
          code: "inactive_session",
          sessionId: "session-app-test-1",
          source: "postEvents",
        },
        "Server reported inactive daemon session; reconnecting",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("reports an open provider question on reconnect and ends it when the server closed it", async () => {
    const request = createCommandApprovalRequest();
    const key = {
      threadId: request.threadId,
      providerId: request.providerId,
      providerThreadId: request.providerThreadId,
      providerRequestId: request.providerRequestId,
    };
    const { app, fetchRecorder, runtimeOptions } = await createAppFixture({
      inactiveSessionOnFirstEventPost: true,
      sessionIds: ["session-app-test-1", "session-app-test-2"],
      endedInteractiveRequestsOnReconnect: [key],
    });
    try {
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-ended-question",
        workspacePath: await makeTempDir("bb-host-daemon-app-ended-"),
      });
      const options = runtimeOptions.current;
      if (!options?.onInteractiveRequest) {
        throw new Error("Expected runtime callbacks to be captured");
      }
      const pending = options.onInteractiveRequest(
        request,
        new AbortController().signal,
      );
      const rejection = expect(pending).rejects.toMatchObject({
        code: "interactive_request_ended",
      });
      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (record) =>
              record.pathname === "/internal/session/interactive-request",
          ),
        ).toHaveLength(1);
      });

      app.eventSink.emit({
        threadId: request.threadId,
        event: {
          type: "turn/started",
          threadId: request.threadId,
          providerThreadId: request.providerThreadId,
          scope: turnScope(request.turnId),
        },
      });

      await rejection;
      const reopened = fetchRecorder.requests
        .filter((record) => record.pathname === "/internal/session/open")
        .map((record) => JSON.parse(record.body ?? "{}"));
      expect(reopened[1]).toMatchObject({
        openThreadWork: [
          {
            threadId: request.threadId,
            backgroundItemIds: [],
            interactiveRequests: [key],
          },
        ],
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("forgets server-retired loaded environments when opening a session", async () => {
    const dataDir = await makeTempDir("bb-host-daemon-app-retired-");
    const workspacePath = await makeTempDir(
      "bb-host-daemon-retired-workspace-",
    );
    const logger = createLogger();
    const fetchRecorder = createFetchRecorder({
      retiredEnvironmentIds: ["env-app-retired"],
    });
    const stopWatchingStatus = vi.fn(async () => undefined);
    const runtime = {
      ...createFakeRuntime(),
      shutdown: vi.fn(async () => undefined),
    } satisfies AgentRuntime;
    const hostWatcher = {
      watchWorkspace: vi.fn(() => stopWatchingStatus),
      watchThreadStorage: vi.fn(() => () => undefined),
    } satisfies HostWatcher;
    const app = await createHostDaemonApp({
      dataDir,
      routes: testRoutes(),
      hostKey: "host-key-retired-env",
      hostId: "host-retired-env",
      hostName: "Retired Environment Host",
      instanceId: "instance-retired-env",
      logger,
      releaseLock: async () => undefined,
      localApiConfig: null,
      createRuntime: () => runtime,
      fetchFn: fetchRecorder.fetchFn,
      hostWatcher,
      createWebSocket: createOpeningWebSocket(),
    });

    try {
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-retired",
        workspacePath,
      });
      expect(app.runtimeManager.get("env-app-retired")).toBeDefined();

      await app.connection.start();

      expect(app.runtimeManager.get("env-app-retired")).toBeUndefined();
      expect(stopWatchingStatus).not.toHaveBeenCalled();
      expect(runtime.shutdown).toHaveBeenCalledTimes(1);
      const openSessionBody = fetchRecorder.requests
        .filter((request) => request.pathname === "/internal/session/open")
        .map((request) => JSON.parse(request.body ?? "{}"));
      expect(openSessionBody[0]).toMatchObject({
        localApiPort: null,
        loadedEnvironments: [{ environmentId: "env-app-retired" }],
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("logs raw stderr for unexpected provider process exits", async () => {
    const { app, logger, runtimeOptions } = await createAppFixture();
    try {
      const workspacePath = await makeTempDir(
        "bb-host-daemon-app-log-workspace-",
      );
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-provider-exit-log",
        workspacePath,
      });
      const options = runtimeOptions.current;
      if (!options?.onProcessExit) {
        throw new Error("Expected process exit callback to be captured");
      }

      options.onProcessExit({
        providerId: "codex",
        threads: [
          {
            threadId: "thr_provider_exit_log",
            activeTurnId: null,
            pendingTurnStart: false,
            providerThreadId: null,
          },
        ],
        code: 1,
        expected: false,
        signal: null,
        stderr: "OPENAI_API_KEY=sk-test-secret\nUsage limit reached.",
      });

      expect(logger.warn).toHaveBeenCalledWith(
        {
          providerId: "codex",
          threadIds: ["thr_provider_exit_log"],
          code: 1,
          signal: null,
          stderr: "OPENAI_API_KEY=sk-test-secret\nUsage limit reached.",
        },
        "Unexpected provider process exited with stderr",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("posts a failure event when a provider exits before turn/started", async () => {
    const { app, fetchRecorder, runtimeOptions } = await createAppFixture();
    try {
      const workspacePath = await makeTempDir(
        "bb-host-daemon-app-pending-turn-exit-",
      );
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-pending-turn-exit",
        workspacePath,
      });
      const options = runtimeOptions.current;
      if (!options?.onProcessExit) {
        throw new Error("Expected process exit callback to be captured");
      }

      options.onProcessExit({
        providerId: "claude-code",
        threads: [
          {
            threadId: "thr_pending_turn_exit",
            activeTurnId: null,
            pendingTurnStart: true,
            providerThreadId: "provider-pending-turn-exit",
          },
        ],
        code: 1,
        expected: false,
        signal: null,
        stderr: null,
      });

      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (request) => request.pathname === "/internal/session/events",
          ),
        ).toHaveLength(1);
      });
      const eventRequest = fetchRecorder.requests.find(
        (request) => request.pathname === "/internal/session/events",
      );
      const payload = hostDaemonEventBatchRequestSchema.parse(
        JSON.parse(eventRequest?.body ?? "{}"),
      );
      expect(payload).toEqual({
        sessionId: "session-app-test",
        eventGroups: [
          {
            threadId: "thr_pending_turn_exit",
            events: [
              {
                type: "system/error",
                threadId: "thr_pending_turn_exit",
                scope: threadScope(),
                code: "provider_process_exited",
                message:
                  'Provider "claude-code" exited unexpectedly with code 1',
              },
            ],
          },
        ],
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("interrupts pending interactive requests when an expected provider exit affects their threads", async () => {
    const { app, fetchRecorder, runtimeOptions } = await createAppFixture();
    try {
      const workspacePath = await makeTempDir("bb-host-daemon-app-workspace-");
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-interactive",
        workspacePath,
      });
      const options = runtimeOptions.current;
      if (!options?.onInteractiveRequest || !options.onProcessExit) {
        throw new Error("Expected runtime callbacks to be captured");
      }

      const request = createCommandApprovalRequest();
      const pending = options.onInteractiveRequest(
        request,
        new AbortController().signal,
      );
      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (record) =>
              record.pathname === "/internal/session/interactive-request",
          ),
        ).toHaveLength(1);
      });

      const pendingRejection = expect(pending).rejects.toThrow(
        'Provider "codex" exited while awaiting user interaction',
      );
      options.onProcessExit({
        providerId: "codex",
        threads: [
          {
            threadId: request.threadId,
            activeTurnId: request.turnId,
            pendingTurnStart: false,
            providerThreadId: request.providerThreadId,
          },
        ],
        code: null,
        expected: true,
        signal: "SIGTERM",
        stderr: null,
      });

      await pendingRejection;
      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (record) =>
              record.pathname ===
              "/internal/session/interactive-request/interrupt",
          ),
        ).toHaveLength(1);
      });
      const interruptRequest = fetchRecorder.requests.find(
        (record) =>
          record.pathname === "/internal/session/interactive-request/interrupt",
      );
      if (!interruptRequest?.body) {
        throw new Error("Expected interactive interrupt request body");
      }
      const payload = hostDaemonInteractiveInterruptRequestSchema.parse(
        JSON.parse(interruptRequest.body),
      );
      expect(payload).toEqual({
        sessionId: "session-app-test",
        providerId: "codex",
        threadIds: [request.threadId],
        reason: 'Provider "codex" exited while awaiting user interaction',
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("tells the server to close an interactive request the provider withdraws", async () => {
    const { app, fetchRecorder, runtimeOptions } = await createAppFixture();
    try {
      const workspacePath = await makeTempDir("bb-host-daemon-app-workspace-");
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-interactive",
        workspacePath,
      });
      const options = runtimeOptions.current;
      if (!options?.onInteractiveRequest) {
        throw new Error("Expected runtime callbacks to be captured");
      }

      const request = createCommandApprovalRequest();
      const provider = new AbortController();
      const pending = options.onInteractiveRequest(request, provider.signal);
      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (record) =>
              record.pathname === "/internal/session/interactive-request",
          ),
        ).toHaveLength(1);
      });

      provider.abort();
      await expect(pending).rejects.toMatchObject({
        code: "interactive_request_withdrawn",
      });
      await vi.waitFor(() => {
        expect(
          fetchRecorder.requests.filter(
            (record) =>
              record.pathname ===
              "/internal/session/interactive-request/withdraw",
          ),
        ).toHaveLength(1);
      });
      const withdrawRequest = fetchRecorder.requests.find(
        (record) =>
          record.pathname === "/internal/session/interactive-request/withdraw",
      );
      if (!withdrawRequest?.body) {
        throw new Error("Expected interactive withdraw request body");
      }
      expect(
        hostDaemonInteractiveWithdrawRequestSchema.parse(
          JSON.parse(withdrawRequest.body),
        ),
      ).toEqual({
        sessionId: "session-app-test",
        request: {
          threadId: request.threadId,
          providerId: request.providerId,
          providerThreadId: request.providerThreadId,
          providerRequestId: request.providerRequestId,
        },
        reason: "The agent stopped waiting for this answer",
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("drops an interactive interrupt the server rejects instead of retrying it ahead of later interrupts", async () => {
    const { app, fetchRecorder, logger, runtimeOptions } =
      await createAppFixture({
        interruptResponses: [
          () =>
            Response.json(
              {
                code: "thread_environment_unavailable",
                message: "Thread environment is unavailable",
              },
              { status: 409 },
            ),
        ],
      });
    try {
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-rejected-interrupt",
        workspacePath: await makeTempDir("bb-host-daemon-app-workspace-"),
      });
      const options = runtimeOptions.current;
      if (!options?.onProcessExit) {
        throw new Error("Expected runtime callbacks to be captured");
      }
      const exitThread = (threadId: string) =>
        options.onProcessExit?.({
          providerId: "codex",
          threads: [
            {
              threadId,
              activeTurnId: null,
              pendingTurnStart: false,
              providerThreadId: null,
            },
          ],
          code: null,
          expected: true,
          signal: "SIGTERM",
          stderr: null,
        });
      const interruptedThreadIds = () =>
        fetchRecorder.requests
          .filter(
            (record) =>
              record.pathname ===
              "/internal/session/interactive-request/interrupt",
          )
          .map(
            (record) =>
              hostDaemonInteractiveInterruptRequestSchema.parse(
                JSON.parse(record.body ?? "{}"),
              ).threadIds,
          );

      exitThread("thr_app_rejected_interrupt");
      await vi.waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            threadIds: ["thr_app_rejected_interrupt"],
          }),
          "Dropped pending interactive interrupt request the server rejected",
        );
      });

      exitThread("thr_app_later_interrupt");
      await vi.waitFor(() => {
        expect(interruptedThreadIds()).toEqual([
          ["thr_app_rejected_interrupt"],
          ["thr_app_later_interrupt"],
        ]);
      });
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("backs off between retries of an interactive interrupt that fails transiently", async () => {
    const unavailable = () => new Response("offline", { status: 503 });
    const { app, fetchRecorder, runtimeOptions } = await createAppFixture({
      interruptResponses: [unavailable, unavailable, unavailable],
    });
    try {
      await app.connection.start();
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-transient-interrupt",
        workspacePath: await makeTempDir("bb-host-daemon-app-workspace-"),
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const options = runtimeOptions.current;
      if (!options?.onProcessExit) {
        throw new Error("Expected runtime callbacks to be captured");
      }
      const interruptAttempts = () =>
        fetchRecorder.requests.filter(
          (record) =>
            record.pathname ===
            "/internal/session/interactive-request/interrupt",
        ).length;

      options.onProcessExit({
        providerId: "codex",
        threads: [
          {
            threadId: "thr_app_transient_interrupt",
            activeTurnId: null,
            pendingTurnStart: false,
            providerThreadId: null,
          },
        ],
        code: null,
        expected: true,
        signal: "SIGTERM",
        stderr: null,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(interruptAttempts()).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(interruptAttempts()).toBe(2);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(interruptAttempts()).toBe(2);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(interruptAttempts()).toBe(3);

      await vi.advanceTimersByTimeAsync(4_000);
      expect(interruptAttempts()).toBe(4);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(interruptAttempts()).toBe(4);
    } finally {
      vi.useRealTimers();
      await app.daemon.shutdown("test", 0);
    }
  });

  it("forwards the runtime cancellation signal through the daemon tool callback", async () => {
    let signal: AbortSignal | null | undefined;
    const { app, runtimeOptions } = await createAppFixture({
      onToolCallSignal: (value) => {
        signal = value;
      },
    });
    try {
      const workspacePath = await makeTempDir("bb-host-daemon-app-abort-");
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-abort",
        workspacePath,
      });
      await app.connection.start();
      const controller = new AbortController();
      const callback = runtimeOptions.current?.onToolCall;
      if (!callback) throw new Error("Tool callback missing");
      await expect(
        callback(createToolCallRequest(), controller.signal),
      ).rejects.toThrow("Failed to call tool");
      controller.abort();
      expect(signal?.aborted).toBe(true);
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("logs stack-bearing fields for dynamic tool forwarding failures", async () => {
    const { app, logger, runtimeOptions } = await createAppFixture();
    try {
      const workspacePath = await makeTempDir("bb-host-daemon-app-tool-");
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-tool",
        workspacePath,
      });
      await app.connection.start();
      const options = runtimeOptions.current;
      if (!options?.onToolCall) {
        throw new Error("Expected tool call callback to be captured");
      }

      const request = createToolCallRequest();
      await expect(options.onToolCall(request)).rejects.toThrow(
        "Failed to call tool",
      );

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          callId: request.callId,
          err: expect.any(Error),
          providerThreadId: request.providerThreadId,
          threadId: request.threadId,
          tool: request.tool,
          turnId: request.turnId,
        }),
        "Failed to forward dynamic tool call to server",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("logs stack-bearing fields for unexpected interactive forwarding failures", async () => {
    const registrationError = new Error("registration transport failed");
    const { app, logger, runtimeOptions } = await createAppFixture({
      interactiveRequestError: registrationError,
    });
    try {
      const workspacePath = await makeTempDir(
        "bb-host-daemon-app-interactive-error-",
      );
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-interactive-error",
        workspacePath,
      });
      await app.connection.start();
      const options = runtimeOptions.current;
      if (!options?.onInteractiveRequest) {
        throw new Error("Expected interactive request callback to be captured");
      }

      const request = createCommandApprovalRequest();
      await expect(
        options.onInteractiveRequest(request, new AbortController().signal),
      ).rejects.toThrow("registration transport failed");

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          err: registrationError,
          kind: request.payload.kind,
          providerRequestId: request.providerRequestId,
          providerThreadId: request.providerThreadId,
          threadId: request.threadId,
          turnId: request.turnId,
        }),
        "Failed to forward interactive provider request to server",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });

  it("logs rejected interactive request registrations with a structured code", async () => {
    const { app, logger, runtimeOptions } = await createAppFixture({
      interactiveRequestResponse: {
        outcome: "rejected",
        reason: "Ask User Question feature is disabled",
      },
    });
    try {
      const workspacePath = await makeTempDir(
        "bb-host-daemon-app-rejected-interactive-",
      );
      await app.runtimeManager.ensureEnvironment({
        environmentId: "env-app-rejected-interactive",
        workspacePath,
      });
      await app.connection.start();
      const options = runtimeOptions.current;
      if (!options?.onInteractiveRequest) {
        throw new Error("Expected interactive request callback to be captured");
      }

      const request = createCommandApprovalRequest();
      await expect(
        options.onInteractiveRequest(request, new AbortController().signal),
      ).rejects.toThrow("Ask User Question feature is disabled");

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          errorMessage: "Ask User Question feature is disabled",
          errorName: "InteractiveRequestRegistryError",
          interactiveRequestErrorCode: "interactive_request_rejected",
          kind: request.payload.kind,
          providerRequestId: request.providerRequestId,
          providerThreadId: request.providerThreadId,
          threadId: request.threadId,
          turnId: request.turnId,
        }),
        "Interactive provider request rejected by server",
      );
      expect(logger.error).not.toHaveBeenCalledWith(
        expect.anything(),
        "Failed to forward interactive provider request to server",
      );
    } finally {
      await app.daemon.shutdown("test", 0);
    }
  });
});
