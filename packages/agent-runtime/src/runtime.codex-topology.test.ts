import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ThreadEvent } from "@bb/domain";
import {
  createProcessLifeline,
  trackChildProcesses,
  type ProcessLifeline,
} from "@bb/test-helpers";
import { createAgentRuntime } from "./runtime.js";
import {
  createScriptedEchoLaunch,
  fullRuntimeOptions,
  waitForRuntimeState,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  withBridgeLaunch,
  type LaunchBoundAgentRuntime,
} from "./test/runtime-test-harness.js";
import { promptTextInput } from "./test/prompt-input.js";
import type { AgentRuntime, AgentRuntimeBridgeLaunch } from "./types.js";

const codexBridgeModulePath = fileURLToPath(
  new URL(
    "../../../plugins/provider-codex/src/bridge/bridge.ts",
    import.meta.url,
  ),
);
const fakeAppServerPath = fileURLToPath(
  new URL(
    "../../../plugins/provider-codex/src/bridge/fake-codex-app-server.mjs",
    import.meta.url,
  ),
);

interface CodexTopologyRuntime {
  events: ThreadEvent[];
  runtime: LaunchBoundAgentRuntime;
  spawned(): number;
  exited(): number;
  bridges(): number;
  appServersExited(): Promise<void>;
  bridgeExits: { expected: boolean }[];
  launch(digest: string): AgentRuntimeBridgeLaunch;
}

describe("codex process topology", () => {
  let workspaceDir: string;
  let lifeline: ProcessLifeline;
  const runtimes: AgentRuntime[] = [];

  beforeEach(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-topology-"));
    lifeline = await createProcessLifeline();
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
    await lifeline.close();
    await rm(workspaceDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  function createCodexTopologyRuntime(
    args: {
      fakeScript?: Record<string, unknown>;
      threadCreationTimeoutMs?: number;
    } = {},
  ): CodexTopologyRuntime {
    const processLogPath = join(workspaceDir, "app-server-processes.log");
    const scriptPath = join(workspaceDir, "fake-codex-script.json");
    const lifelinePreloadPath = join(workspaceDir, "app-server-lifeline.mjs");
    writeFileSync(lifelinePreloadPath, lifeline.holdSource("app-server"));
    writeFileSync(
      scriptPath,
      JSON.stringify({
        processLogPath,
        archiveStatePath: join(workspaceDir, "fake-codex-archived.json"),
        ...args.fakeScript,
      }),
    );
    const events: ThreadEvent[] = [];
    const bridgeExits: { expected: boolean }[] = [];
    const launch = (digest: string): AgentRuntimeBridgeLaunch =>
      createScriptedEchoLaunch({
        pluginId: "provider-codex",
        digest,
        modulePath: codexBridgeModulePath,
      });
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        onProviderSessionIdle: () => {},
        workspacePath: workspaceDir,
        env: {
          BB_CODEX_BRIDGE_APP_SERVER_COMMAND: process.execPath,
          BB_CODEX_BRIDGE_APP_SERVER_ARGS: JSON.stringify([
            "--import",
            pathToFileURL(lifelinePreloadPath).href,
            fakeAppServerPath,
            scriptPath,
          ]),
        },
        onEvent: (event) => events.push(event),
        onProcessExit: (info) => bridgeExits.push({ expected: info.expected }),
        onToolCall: async () => ({ contentItems: [], success: true }),
        ...(args.threadCreationTimeoutMs === undefined
          ? {}
          : {
              threadCreation: {
                requestTimeoutMs: args.threadCreationTimeoutMs,
              },
            }),
      }),
      launch("codex-v1"),
    );
    runtimes.push(runtime);
    const readLog = (): string[] => {
      try {
        return readFileSync(processLogPath, "utf8")
          .split("\n")
          .filter((line) => line.length > 0);
      } catch {
        return [];
      }
    };
    const spawnLines = (): string[] =>
      readLog().filter((line) => line.startsWith("spawn:"));
    return {
      events,
      runtime,
      async appServersExited() {
        const holders = await lifeline.waitForHolders(spawnLines().length);
        await Promise.all(holders.map((holder) => holder.exited));
      },
      spawned: () => spawnLines().length,
      exited: () => readLog().filter((line) => line.startsWith("exit:")).length,
      bridges: () =>
        new Set(spawnLines().map((line) => line.split(":")[2])).size,
      bridgeExits,
      launch,
    };
  }

  function hosted(runtime: AgentRuntime): string[] {
    return ["t1", "t2", "t3", "t4"].filter((threadId) =>
      runtime.hasThread(threadId),
    );
  }

  async function startCodexThread(
    runtime: LaunchBoundAgentRuntime,
    threadId: string,
    bridgeLaunch?: AgentRuntimeBridgeLaunch,
  ): Promise<string> {
    const { providerThreadId } = await runtime.startThread({
      ...(bridgeLaunch === undefined ? {} : { bridgeLaunch }),
      environmentId: "env-1",
      projectId: "p1",
      providerId: "codex",
      threadId,
      options: fullRuntimeOptions,
    });
    return providerThreadId;
  }

  it("keeps a fork checkpoint paired with its session after another thread starts", async () => {
    const { runtime, events } = createCodexTopologyRuntime();
    const source = await runtime.startThread({
      environmentId: "env-1",
      providerId: "codex",
      threadId: "source",
      projectId: "p1",
      options: fullRuntimeOptions,
      fork: { sourceProviderThreadId: "historical-session" },
    });
    const sibling = await startCodexThread(runtime, "sibling");
    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_cdxtpgy328",
      threadId: "source",
      input: [promptTextInput({ text: "continue source" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadTurnCompleted({
      events,
      providerId: "codex",
      runtime,
      threadId: "source",
    });
    expect(source.providerThreadId).not.toBe(sibling);
    expect(
      events.find((event) => event.type === "turn/completed"),
    ).toMatchObject({
      providerThreadId: source.providerThreadId,
      providerCheckpointId: "turn-fx-1",
    });
    expect(runtime.getProviderSession("source")?.providerThreadId).toBe(
      source.providerThreadId,
    );
  });

  it("runs N codex threads on one bridge process with one app-server child each, and reaps the children on stop, archive, and bridge retirement", async () => {
    const topology = createCodexTopologyRuntime();
    const { runtime, events } = topology;

    await startCodexThread(runtime, "t1");
    await startCodexThread(runtime, "t2");
    await startCodexThread(runtime, "t3");

    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t1", "t2", "t3"]);
    expect(topology.spawned()).toBe(3);
    expect(topology.bridges()).toBe(1);
    expect(topology.exited()).toBe(0);

    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_cdxtpgy222",
      threadId: "t2",
      input: [promptTextInput({ text: "hello" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "hello from codex turn",
      threadId: "t2",
    });
    expect(topology.spawned()).toBe(3);

    await runtime.stopThread({ threadId: "t1" });
    await waitForRuntimeState({
      label: "t1's app-server child exited",
      predicate: () => topology.exited() === 1,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t2", "t3"]);

    const session2 = runtime.getProviderSession("t2");
    if (!session2) throw new Error("expected a codex session for t2");
    await runtime.archiveThread({
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
    });
    await waitForRuntimeState({
      label: "t2's app-server child exited",
      predicate: () => topology.exited() === 2,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t3"]);
    expect(topology.spawned()).toBe(3);

    const v2 = topology.launch("codex-v2");
    await startCodexThread(runtime, "t4", v2);
    expect(topology.spawned()).toBe(4);
    expect(topology.bridges()).toBe(2);
    expect(topology.exited()).toBe(2);
    expect(topology.bridgeExits).toEqual([]);

    await runtime.stopThread({ threadId: "t3" });
    await waitForRuntimeState({
      label: "the superseded bridge and t3's child exited",
      predicate: () =>
        topology.exited() === 3 && topology.bridgeExits.length === 1,
      timeoutMs: 10_000,
    });
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
    expect(hosted(runtime)).toEqual(["t4"]);
    expect(topology.spawned()).toBe(4);

    await runtime.unarchiveThread({
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
      bridgeLaunch: v2,
    });
    await runtime.resumeThread({
      bridgeLaunch: v2,
      environmentId: "env-1",
      projectId: "p1",
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
      options: fullRuntimeOptions,
    });
    expect(hosted(runtime)).toEqual(["t2", "t4"]);
    await waitForRuntimeState({
      label: "the maintenance child was reaped",
      predicate: () => topology.exited() === 4,
      timeoutMs: 5_000,
    });
    expect(topology.spawned()).toBe(6);
    expect(topology.bridges()).toBe(2);
    expect(topology.bridgeExits).toHaveLength(1);
  }, 60_000);

  it("interrupt-stop settles the turn on the wire and then releases the thread's child", async () => {
    const topology = createCodexTopologyRuntime();
    const { runtime, events } = topology;
    await startCodexThread(runtime, "t1");
    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_cdxtpgy223",
      threadId: "t1",
      input: [promptTextInput({ text: "/wait-for-interrupt" })],
      options: fullRuntimeOptions,
    });
    await waitForRuntimeState({
      label: "the held turn started",
      predicate: () => runtime.getActiveTurnId("t1") !== null,
      runtime,
      timeoutMs: 5_000,
    });
    expect(topology.spawned()).toBe(1);

    await runtime.stopThread({ threadId: "t1" });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t1",
        status: "interrupted",
      }),
    );
    expect(runtime.hasThread("t1")).toBe(false);
    await waitForRuntimeState({
      label: "t1's app-server child exited after the interrupt-stop",
      predicate: () => topology.exited() === 1,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
  }, 30_000);

  it("reaps the stalled app-server child when the runtime times out thread construction", async () => {
    const realSetTimeout = setTimeout;
    const sleepReal = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        realSetTimeout(resolve, ms);
      });
    const topology = createCodexTopologyRuntime({
      fakeScript: { stallThreadStart: true },
      threadCreationTimeoutMs: 200,
    });
    const { runtime } = topology;
    await runtime.ensureProvider({ providerId: "codex" });
    vi.useFakeTimers();
    try {
      const startOutcome = startCodexThread(runtime, "t1").then(
        (providerThreadId) => ({
          status: "resolved" as const,
          providerThreadId,
        }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      for (let attempt = 0; topology.spawned() === 0; attempt += 1) {
        if (attempt >= 1_000) {
          throw new Error("The fake app-server child never started");
        }
        await sleepReal(10);
      }

      await vi.advanceTimersByTimeAsync(201);
      const outcome = await startOutcome;
      if (outcome.status === "resolved") {
        throw new Error(
          `Expected thread construction to time out, but it resolved as ${outcome.providerThreadId}`,
        );
      }
      expect(outcome.error).toBeInstanceOf(Error);
      expect(String(outcome.error)).toMatch(/timed out: thread\/start/i);
    } finally {
      vi.useRealTimers();
    }

    expect(runtime.hasThread("t1")).toBe(false);
    await waitForRuntimeState({
      label: "the stalled construction child exited gracefully",
      predicate: () => topology.exited() === 1,
      timeoutMs: 10_000,
    });
    await topology.appServersExited();
    expect(topology.spawned()).toBe(1);
    expect(topology.exited()).toBe(1);
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
  }, 30_000);

  it("refuses to resume a provider thread that another hosted thread already owns", async () => {
    const topology = createCodexTopologyRuntime();
    const { runtime } = topology;

    const providerThreadId1 = await startCodexThread(runtime, "t1");

    await expect(
      runtime.resumeThread({
        environmentId: "env-1",
        projectId: "p1",
        providerId: "codex",
        providerThreadId: providerThreadId1,
        threadId: "t2",
        options: fullRuntimeOptions,
      }),
    ).rejects.toThrow(
      `provider thread "${providerThreadId1}" is already hosted by thread "t1"`,
    );
    expect(runtime.hasThread("t2")).toBe(false);
    expect(runtime.getProviderSession("t1")?.providerThreadId).toBe(
      providerThreadId1,
    );
    expect(topology.spawned()).toBe(1);
  }, 30_000);

  it("sweeps every app-server child when the bridge dies unexpectedly", async () => {
    const children = trackChildProcesses();
    onTestFinished(() => children.dispose());
    const topology = createCodexTopologyRuntime();
    const { runtime } = topology;
    await startCodexThread(runtime, "t1");
    await startCodexThread(runtime, "t2");
    expect(topology.spawned()).toBe(2);
    const bridgePid = Number(
      readFileSync(join(workspaceDir, "app-server-processes.log"), "utf8")
        .split("\n")[0]
        ?.split(":")[2],
    );

    const bridge = children.running().find((child) => child.pid === bridgePid);
    if (bridge === undefined) throw new Error("The bridge is not running");
    bridge.kill("SIGKILL");
    await waitForRuntimeState({
      label: "the runtime reported the unexpected bridge exit",
      predicate: () => topology.bridgeExits.length === 1,
      timeoutMs: 10_000,
    });
    expect(topology.bridgeExits).toEqual([{ expected: false }]);
    await topology.appServersExited();
    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.hasThread("t2")).toBe(false);
  }, 30_000);
});
