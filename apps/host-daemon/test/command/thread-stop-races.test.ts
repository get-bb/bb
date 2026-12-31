import { readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentRuntime,
  type AgentRuntime,
  type AgentRuntimeProcessExitInfo,
} from "@bb/agent-runtime";
import {
  createScriptedEchoRequestRecord,
  type ScriptedEchoLaunchScript,
  type ScriptedEchoRequestRecord,
} from "@bb/agent-runtime/test";
import { buildPluginHost, resolvePluginBuildToolchain } from "@bb/plugin-build";
import {
  encodeClientTurnRequestIdNumber,
  type ClientTurnRequestId,
  type ThreadEvent,
} from "@bb/domain";
import type {
  HostDaemonBridgeLaunch,
  HostDaemonCommand,
  HostDaemonOnlineRpcResponseMessage,
} from "@bb/host-daemon-contract";
import { BRIDGE_JSON_RPC_ERRORS } from "@bb/provider-bridge-protocol";
import { makeTempDir } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "../../src/command-dispatch.js";
import {
  resolveRuntimeBridgeLaunch,
  type CommandDispatchOptions,
  type CommandOf,
} from "../../src/command-dispatch-support.js";
import { CommandRouter } from "../../src/command-router.js";
import { RuntimeManager } from "../../src/runtime-manager.js";
import {
  artifactBody,
  createFakeWorkspace,
  makeDispatchOptions,
  noopEventSink,
  unexpectedProjectAttachmentFetch,
  unexpectedProviderMaintenance,
} from "./dispatch-helpers.js";

const ENVIRONMENT_ID = "env-stop-race";
const THREAD_STOP_ACTIVE_TURN_WAIT_MS = 5_000;

interface RaceHarness {
  dispatchOptions: CommandDispatchOptions;
  events: ThreadEvent[];
  launch: HostDaemonBridgeLaunch;
  manager: RuntimeManager;
  unexpectedProcessExit: Promise<AgentRuntimeProcessExitInfo>;
  record: ScriptedEchoRequestRecord;
  requireRuntime: () => AgentRuntime;
  workspacePath: string;
}

interface ThreadStartArgs {
  threadId: string;
  providerId?: string;
  inputText?: string;
  bridgeLaunch?: HostDaemonBridgeLaunch;
}

interface TurnSubmitArgs {
  threadId: string;
  inputText: string;
}

const managers: RuntimeManager[] = [];
let nextClientRequestIdValue = 1;
let nextRpcRequestIdValue = 1;

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(managers.splice(0).map((manager) => manager.shutdownAll()));
});

function nextClientRequestId(): ClientTurnRequestId {
  const requestId = encodeClientTurnRequestIdNumber({
    value: nextClientRequestIdValue,
  });
  nextClientRequestIdValue += 1;
  return requestId;
}

function nextMacrotask(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

let scriptedEchoArtifact: Promise<{
  bytes: Uint8Array;
  digest: string;
}> | null = null;

function buildScriptedEchoArtifact(): Promise<{
  bytes: Uint8Array;
  digest: string;
}> {
  scriptedEchoArtifact ??= (async () => {
    const rootDir = fileURLToPath(
      new URL("../../../../tests/scripted-echo-provider", import.meta.url),
    );
    const toolchain = await resolvePluginBuildToolchain(
      path.join(os.tmpdir(), "bb-plugin-build-toolchain"),
    );
    const build = await buildPluginHost(rootDir, "0.0.0-test", toolchain);
    return {
      bytes: await readFile(build.jsPath),
      digest: build.artifactDigest,
    };
  })();
  return scriptedEchoArtifact;
}

async function scriptedEchoDispatchLaunch(
  options: { pluginId?: string; scripted?: ScriptedEchoLaunchScript } = {},
): Promise<HostDaemonBridgeLaunch> {
  const artifact = await buildScriptedEchoArtifact();
  return {
    pluginId: options.pluginId ?? "provider-scripted-echo",
    source: {
      kind: "artifact",
      digest: artifact.digest,
      byteLength: artifact.bytes.byteLength,
    },
    providerOptions:
      options.scripted === undefined
        ? {}
        : { scripted: JSON.parse(JSON.stringify(options.scripted)) },
    envPassthrough: [],
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["accept-edits", "auto", "full"],
      supportsThreadArchive: true,
      supportsThreadRename: true,
      fork: "checkpoint",
    },
  };
}

async function createRaceHarness(
  providerEnv: Record<string, string> = {},
): Promise<RaceHarness> {
  const workspacePath = await makeTempDir("bb-stop-race-workspace-");
  const events: ThreadEvent[] = [];
  const record = createScriptedEchoRequestRecord();
  let resolveUnexpectedProcessExit: (
    info: AgentRuntimeProcessExitInfo,
  ) => void = () => undefined;
  const unexpectedProcessExit = new Promise<AgentRuntimeProcessExitInfo>(
    (resolve) => {
      resolveUnexpectedProcessExit = resolve;
    },
  );
  let runtime: AgentRuntime | null = null;
  const manager = new RuntimeManager({
    provisionWorkspace: async () =>
      createFakeWorkspace(workspacePath).workspace,
    createRuntime: (options) => {
      runtime = createAgentRuntime({
        ...options,
        env: { ...options.env, ...record.env, ...providerEnv },
      });
      return runtime;
    },
    onEvent: ({ event }) => {
      events.push(event);
    },
    onProcessExit: (info) => {
      if (!info.expected) {
        resolveUnexpectedProcessExit(info);
      }
    },
  });
  managers.push(manager);

  const artifact = await buildScriptedEchoArtifact();
  const dataDir = await makeTempDir("bb-stop-race-daemon-data-");
  return {
    dispatchOptions: makeDispatchOptions({
      runtimeManager: manager,
      dataDir,
      fetchPluginHostArtifact: async ({ digest }) => {
        if (digest !== artifact.digest) {
          throw new Error(`unknown plugin host artifact ${digest}`);
        }
        return artifactBody(artifact.bytes);
      },
    }),
    events,
    launch: await scriptedEchoDispatchLaunch(),
    manager,
    record,
    requireRuntime: () => {
      if (!runtime) {
        throw new Error("Runtime has not been created yet");
      }
      return runtime;
    },
    unexpectedProcessExit,
    workspacePath,
  };
}

function threadStartCommand(
  harness: RaceHarness,
  args: ThreadStartArgs,
): CommandOf<"thread.start"> {
  return {
    bridgeLaunch: args.bridgeLaunch ?? harness.launch,
    type: "thread.start",
    environmentId: ENVIRONMENT_ID,
    threadId: args.threadId,
    workspaceContext: {
      workspacePath: harness.workspacePath,
    },
    projectId: "project-stop-race",
    providerId: args.providerId ?? "fake",
    requestId: nextClientRequestId(),
    input:
      args.inputText === undefined
        ? []
        : [{ type: "text", text: args.inputText, mentions: [] }],
    options: {
      model: "fake-model",
      serviceTier: "default",
      reasoningLevel: "medium",
      providerOptions: {},
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    },
    instructions: "Be a helpful coding agent.",
    additionalWorkspaceFolders: [],
    dynamicTools: [],
    mcpServers: [],
    contributedEnv: [],
    injectedSkillSources: [],
    instructionMode: "append",
  };
}

function turnSubmitCommand(
  harness: RaceHarness,
  args: TurnSubmitArgs,
): CommandOf<"turn.submit"> {
  return {
    bridgeLaunch: harness.launch,
    type: "turn.submit",
    environmentId: ENVIRONMENT_ID,
    threadId: args.threadId,
    requestId: nextClientRequestId(),
    input: [{ type: "text", text: args.inputText, mentions: [] }],
    options: {
      model: "fake-model",
      serviceTier: "default",
      reasoningLevel: "medium",
      providerOptions: {},
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    },
    resumeContext: {
      bridgeLaunch: harness.launch,
      workspaceContext: {
        workspacePath: harness.workspacePath,
      },
      projectId: "project-stop-race",
      providerId: "fake",
      providerThreadId: "prov-1",
      providerThreadPrompted: true,
      instructions: "Be a helpful coding agent.",
      additionalWorkspaceFolders: [],
      dynamicTools: [],
      mcpServers: [],
      contributedEnv: [],
      injectedSkillSources: [],
      instructionMode: "append",
    },
    target: { mode: "start" },
  };
}

function threadStopCommand(
  threadId: string,
  aimedAt: CommandOf<"thread.stop">["aimedAt"] = null,
): CommandOf<"thread.stop"> {
  return {
    type: "thread.stop",
    aimedAt,
    intent: "interrupt",
    environmentId: ENVIRONMENT_ID,
    threadId,
  };
}

function recordedThreadStops(harness: RaceHarness): Record<string, unknown>[] {
  return harness.record
    .read()
    .filter((request) => request.method === "thread/stop")
    .map((request) => request.params ?? {});
}

function routerCommand(
  router: CommandRouter,
  command: HostDaemonCommand,
): Promise<HostDaemonOnlineRpcResponseMessage> {
  const requestId = `stop-race-rpc-${nextRpcRequestIdValue}`;
  nextRpcRequestIdValue += 1;
  return router.handleOnlineRpcRequest({
    type: "host-rpc.request",
    requestId,
    command,
  });
}

function routerStop(
  router: CommandRouter,
  threadId: string,
): Promise<HostDaemonOnlineRpcResponseMessage> {
  return routerCommand(router, threadStopCommand(threadId));
}

function createRaceRouter(harness: RaceHarness): CommandRouter {
  return new CommandRouter({
    dataDir: "/tmp/bb-stop-race-data",
    eventSink: noopEventSink,
    fetchProjectAttachment: unexpectedProjectAttachmentFetch,
    fetchPluginHostArtifact: harness.dispatchOptions.fetchPluginHostArtifact,
    ...unexpectedProviderMaintenance,
    logger: { debug: () => undefined, warn: () => undefined },
    runtimeManager: harness.manager,
    threadStorageRootPath: "/tmp/bb-stop-race-thread-storage",
  });
}

describe("deleted workspace commands", () => {
  async function createReapedHarness(
    scripted: ScriptedEchoLaunchScript = {},
  ): Promise<RaceHarness> {
    const harness = await createRaceHarness({
      SCRIPTED_ECHO_OPTIONS: JSON.stringify(scripted),
    });
    harness.launch = await scriptedEchoDispatchLaunch({
      scripted: { sessionRestorable: true, ...scripted },
    });
    await dispatchCommand(
      threadStartCommand(harness, {
        threadId: "thread-deleted-workspace",
        inputText: "hello",
      }),
      harness.dispatchOptions,
    );
    await expect
      .poll(() =>
        harness.events.some((event) => event.type === "turn/completed"),
      )
      .toBe(true);
    const result = await harness.manager.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now(),
    });
    expect(result.reapedSessions).toHaveLength(1);
    await rm(harness.workspacePath, { recursive: true });
    return harness;
  }

  it("identifies a deleted workspace instead of a missing bridge executable on submit", async () => {
    const harness = await createReapedHarness();
    const result = await routerCommand(
      new CommandRouter(harness.dispatchOptions),
      turnSubmitCommand(harness, {
        threadId: "thread-deleted-workspace",
        inputText: "hello",
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      errorCode: "path_not_found",
      errorMessage: expect.stringContaining(harness.workspacePath),
    });
  });

  it("archives through the provider after its workspace is deleted", async () => {
    const harness = await createReapedHarness();
    await expect(
      dispatchCommand(
        {
          type: "thread.archive",
          bridgeLaunch: harness.launch,
          environmentId: ENVIRONMENT_ID,
          threadId: "thread-deleted-workspace",
          providerId: "fake",
          providerThreadId: "prov-1",
          workspaceContext: { workspacePath: harness.workspacePath },
        },
        harness.dispatchOptions,
      ),
    ).resolves.toEqual({});
    expect(harness.record.last("thread/archive")?.params).toMatchObject({
      providerThreadId: "prov-1",
    });
  });

  it("archives a deleted workspace without a cached environment", async () => {
    const harness = await createReapedHarness();
    const manager = new RuntimeManager({
      createRuntime: (options) =>
        createAgentRuntime({
          ...options,
          env: { ...options.env, ...harness.record.env },
        }),
    });
    managers.push(manager);
    await expect(
      dispatchCommand(
        {
          type: "thread.archive",
          bridgeLaunch: harness.launch,
          environmentId: ENVIRONMENT_ID,
          threadId: "thread-deleted-workspace",
          providerId: "fake",
          providerThreadId: "prov-1",
          workspaceContext: { workspacePath: harness.workspacePath },
        },
        { ...harness.dispatchOptions, runtimeManager: manager },
      ),
    ).resolves.toEqual({});
    expect(harness.record.last("thread/archive")?.params).toMatchObject({
      providerThreadId: "prov-1",
    });
  });

  it("preserves a missing executable error when the workspace exists", async () => {
    const harness = await createRaceHarness();
    harness.launch = await scriptedEchoDispatchLaunch({
      scripted: {
        failMethods: [
          {
            method: "thread/resume",
            message: "provider executable unavailable",
            code: BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
          },
        ],
      },
    });
    const result = await routerCommand(
      new CommandRouter(harness.dispatchOptions),
      turnSubmitCommand(harness, {
        threadId: "thread-missing-executable",
        inputText: "hello",
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      errorCode: "missing_executable",
      errorMessage: expect.stringContaining("provider executable unavailable"),
    });
  });

  it("preserves a missing executable error from the maintenance archive runtime", async () => {
    const harness = await createReapedHarness({
      failMethods: [
        {
          method: "thread/archive",
          message: "provider executable unavailable",
          code: BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
        },
      ],
    });
    const result = await routerCommand(
      new CommandRouter(harness.dispatchOptions),
      {
        type: "thread.archive",
        bridgeLaunch: harness.launch,
        environmentId: ENVIRONMENT_ID,
        threadId: "thread-deleted-workspace",
        providerId: "fake",
        providerThreadId: "prov-1",
        workspaceContext: { workspacePath: harness.workspacePath },
      },
    );
    expect(result).toMatchObject({
      ok: false,
      errorCode: "missing_executable",
      errorMessage: expect.stringContaining("provider executable unavailable"),
    });
  });
});

describe("thread.stop race semantics", () => {
  it("interrupts the turn of a submit that was still in flight when the stop arrived", async () => {
    const harness = await createRaceHarness();
    const router = createRaceRouter(harness);
    await dispatchCommand(
      threadStartCommand(harness, { threadId: "t-race" }),
      harness.dispatchOptions,
    );
    const runtime = harness.requireRuntime();
    expect(runtime.hasThread("t-race")).toBe(true);
    expect(runtime.getActiveTurnId("t-race")).toBeNull();

    const submitPromise = routerCommand(
      router,
      turnSubmitCommand(harness, {
        threadId: "t-race",
        inputText: "delay:60000",
      }),
    );
    await nextMacrotask();
    const stopPromise = routerStop(router, "t-race");

    await expect(submitPromise).resolves.toMatchObject({ ok: true });
    await expect(stopPromise).resolves.toMatchObject({
      ok: true,
      result: { providerCheckpointId: null },
    });

    expect(recordedThreadStops(harness)).toEqual([
      expect.objectContaining({
        threadId: "t-race",
        intent: "interrupt",
        activeTurnId: "turn-1",
      }),
    ]);
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t-race",
        status: "interrupted",
      }),
    );
    expect(runtime.getActiveTurnId("t-race")).toBeNull();
    expect(runtime.hasThread("t-race")).toBe(false);
  });

  it("stops an idle loaded thread without waiting for a turn to start", async () => {
    const harness = await createRaceHarness();
    await dispatchCommand(
      threadStartCommand(harness, { threadId: "t-idle" }),
      harness.dispatchOptions,
    );
    const runtime = harness.requireRuntime();
    expect(runtime.getActiveTurnId("t-idle")).toBeNull();

    const startedAt = performance.now();
    await expect(
      dispatchCommand(threadStopCommand("t-idle"), harness.dispatchOptions),
    ).resolves.toEqual({ providerCheckpointId: null });
    expect(performance.now() - startedAt).toBeLessThan(
      THREAD_STOP_ACTIVE_TURN_WAIT_MS,
    );
    expect(recordedThreadStops(harness)).toEqual([
      expect.objectContaining({
        threadId: "t-idle",
        intent: "release",
        activeTurnId: null,
      }),
    ]);
    expect(runtime.hasThread("t-idle")).toBe(false);
    expect(
      harness.events.filter((event) => event.type === "turn/completed"),
    ).toEqual([]);
  });

  it("clears the active turn when the provider crashes mid-turn so a later stop noops", async () => {
    const harness = await createRaceHarness();
    const crasherLaunch = await scriptedEchoDispatchLaunch({
      pluginId: "provider-crasher",
      scripted: { exitAfter: "turn/start" },
    });
    const entry = await harness.manager.ensureEnvironment({
      environmentId: ENVIRONMENT_ID,
      workspacePath: harness.workspacePath,
    });
    const healthyLaunch = await resolveRuntimeBridgeLaunch(
      harness.launch,
      harness.dispatchOptions,
    );
    const healthyStart = entry.runtime.ensureProvider({
      providerId: "fake",
      bridgeLaunch: healthyLaunch,
    });
    const crashStart = dispatchCommand(
      threadStartCommand(harness, {
        threadId: "t-crash",
        providerId: "crasher",
        inputText: "boom",
        bridgeLaunch: crasherLaunch,
      }),
      harness.dispatchOptions,
    );
    await Promise.all([healthyStart, crashStart]);

    const crashExit = await harness.unexpectedProcessExit;
    expect(crashExit.providerId).toBe("crasher");
    expect(crashExit.threads).toEqual([
      expect.objectContaining({
        threadId: "t-crash",
        providerThreadId: "prov-1",
        activeTurnId: expect.any(String),
      }),
    ]);
    const runtime = harness.requireRuntime();
    expect(runtime.getActiveTurnId("t-crash")).toBeNull();
    expect(runtime.hasThread("t-crash")).toBe(false);
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t-crash",
        status: "failed",
      }),
    );
    expect(await harness.manager.getOrAwait(ENVIRONMENT_ID)).toBe(entry);

    await expect(
      dispatchCommand(threadStopCommand("t-crash"), harness.dispatchOptions),
    ).resolves.toEqual({ providerCheckpointId: null });
    expect(recordedThreadStops(harness)).toHaveLength(0);
  });

  it("treats the second of two racing stops as an idempotent no-op", async () => {
    const harness = await createRaceHarness();
    const router = createRaceRouter(harness);
    await dispatchCommand(
      threadStartCommand(harness, {
        threadId: "t-double",
        inputText: "delay:60000",
      }),
      harness.dispatchOptions,
    );
    const runtime = harness.requireRuntime();
    await vi.waitFor(
      () => {
        expect(runtime.getActiveTurnId("t-double")).not.toBeNull();
      },
      { timeout: 5_000 },
    );

    const [firstStop, secondStop] = await Promise.all([
      routerStop(router, "t-double"),
      routerStop(router, "t-double"),
    ]);

    expect(firstStop.ok).toBe(true);
    expect(secondStop.ok).toBe(true);
    expect(recordedThreadStops(harness)).toHaveLength(1);
    expect(
      harness.events.filter(
        (event) =>
          event.type === "turn/completed" && event.threadId === "t-double",
      ),
    ).toEqual([
      expect.objectContaining({
        status: "interrupted",
      }),
    ]);
    expect(runtime.hasThread("t-double")).toBe(false);
  });

  it.each([
    { aimedAt: "its message", interrupted: true },
    { aimedAt: "another turn", interrupted: false },
  ])(
    "interrupts a running turn only when the stop is aimed at it ($aimedAt)",
    async ({ interrupted }) => {
      const harness = await createRaceHarness();
      const start = threadStartCommand(harness, {
        threadId: "t-aimed",
        inputText: "delay:60000",
      });
      await dispatchCommand(start, harness.dispatchOptions);
      const runtime = harness.requireRuntime();
      await vi.waitFor(
        () => {
          expect(runtime.getActiveTurnId("t-aimed")).not.toBeNull();
        },
        { timeout: 5_000 },
      );

      const result = await dispatchCommand(
        threadStopCommand("t-aimed", {
          turnId: interrupted ? null : "turn-before-this-one",
          requestIds: interrupted ? [start.requestId] : [],
        }),
        harness.dispatchOptions,
      );

      expect(recordedThreadStops(harness)).toHaveLength(interrupted ? 1 : 0);
      expect(result).toEqual(
        interrupted
          ? { providerCheckpointId: null }
          : { providerCheckpointId: null, activeTurnRetained: true },
      );
      expect(runtime.getActiveTurnId("t-aimed") !== null).toBe(!interrupted);
    },
  );

  it("retires an idle non-archiving provider bridge cleanly on environment.retire without unexpected exit", async () => {
    const harness = await createRaceHarness();
    let unexpectedExits = 0;
    void harness.unexpectedProcessExit.then(() => {
      unexpectedExits += 1;
    });

    const nonArchivingLaunch: HostDaemonBridgeLaunch = {
      ...harness.launch,
      capabilities: {
        ...harness.launch.capabilities,
        supportsThreadArchive: false,
      },
    };
    await dispatchCommand(
      threadStartCommand(harness, {
        threadId: "t-retire-idle",
        inputText: "hello",
        bridgeLaunch: nonArchivingLaunch,
      }),
      harness.dispatchOptions,
    );

    await vi.waitFor(
      () => {
        expect(
          harness.events.some(
            (event) =>
              event.threadId === "t-retire-idle" &&
              event.type === "turn/completed",
          ),
        ).toBe(true);
      },
      { timeout: 5_000 },
    );

    const retireResult = await dispatchOnlineRpcCommand(
      {
        type: "environment.retire",
        environmentId: ENVIRONMENT_ID,
      },
      harness.dispatchOptions,
      new AbortController().signal,
    );

    expect(retireResult).toEqual({});
    expect(harness.manager.get(ENVIRONMENT_ID)).toBeUndefined();
    expect(unexpectedExits).toBe(0);
    expect(harness.requireRuntime().listRunningProviders()).toEqual([]);
  });
});
