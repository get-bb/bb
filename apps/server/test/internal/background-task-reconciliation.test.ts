import {
  closeSession,
  getThread,
  hostDaemonSessions,
  listQueuedThreadMessages,
} from "@bb/db";
import { eq } from "drizzle-orm";
import { HOST_RECONNECT_GRACE_MS } from "../../src/constants.js";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  groupHostDaemonEvents,
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonServerWsMessageSchema,
  type HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
} from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listOpenThreadBackgroundTasks,
  settleDanglingBackgroundTasks,
  settleDanglingBackgroundTasksForStoppedThreadInTransaction,
} from "../../src/services/threads/background-task-reconciliation.js";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import { runThreadLifecycleTransaction } from "../../src/services/threads/lifecycle/run.js";
import {
  createTestDaemonEventEnvelope,
  internalAuthHeaders,
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedStoredEvent,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedThreadStop,
  seedTurnStarted,
} from "../helpers/seed.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const HOST_DISCONNECTED_FOR_MS = 10 * 60_000;

function backgroundTaskItemData(args: {
  itemId: string;
  taskStatus: string;
  status: string;
}): Record<string, unknown> {
  return {
    providerThreadId: "claude-session-1",
    item: {
      id: args.itemId,
      type: "backgroundTask",
      taskType: "local_workflow",
      description: "fixture workflow",
      status: args.status,
      taskStatus: args.taskStatus,
      skipTranscript: false,
      foreground: false,
      workflowName: "fixture-mini",
      usage: { totalTokens: 100, toolUses: 2, durationMs: 1500 },
    },
  };
}

interface SeedOpenBackgroundTaskArgs {
  itemId?: string;
  taskStatus?: string;
  status?: string;
}

function seedOpenBackgroundTaskThread(
  harness: TestAppHarness,
  args: SeedOpenBackgroundTaskArgs = {},
) {
  const fixture = seedThreadFixture(harness, {});
  const itemId = args.itemId ?? "task:wf-1";
  seedStoredEvent(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    sequence: 1,
    type: "turn/started",
    scope: turnScope("turn-1"),
    providerThreadId: "claude-session-1",
    data: { providerThreadId: "claude-session-1" },
  });
  seedStoredEvent(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    sequence: 2,
    type: "item/started",
    scope: turnScope("turn-1"),
    providerThreadId: "claude-session-1",
    itemId,
    itemKind: "backgroundTask",
    data: backgroundTaskItemData({
      itemId,
      status: "pending",
      taskStatus: "running",
    }),
  });
  seedStoredEvent(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    sequence: 3,
    type: "item/backgroundTask/progress",
    scope: threadScope(),
    providerThreadId: "claude-session-1",
    itemId,
    itemKind: "backgroundTask",
    data: backgroundTaskItemData({
      itemId,
      status: args.status ?? "pending",
      taskStatus: args.taskStatus ?? "running",
    }),
  });
  return { ...fixture, itemId };
}

function seedActiveTurnThread(harness: TestAppHarness) {
  const fixture = seedThreadFixture(harness, {
    thread: { status: "active" },
  });
  seedTurnStarted(harness.deps, {
    environmentId: fixture.environment.id,
    threadId: fixture.thread.id,
    turnId: "turn-live-1",
  });
  return fixture;
}

async function reopenSessionWithoutThreads(
  harness: TestAppHarness,
  session: { hostId: string; instanceId: string },
): Promise<void> {
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: session.hostId }),
    body: JSON.stringify({
      hostId: session.hostId,
      instanceId: session.instanceId,
      hostName: "Test Host",
      hasMachineCredential: false,
      platform: "darwin",
      dataDir: "/tmp/host-daemon-reopened",
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [],
      openThreadWork: [],
    }),
  });
  expect(response.status).toBe(201);
}

async function reopenSessionBeforeSlowSocket(
  harness: TestAppHarness,
  fixture: ReturnType<typeof seedThreadFixture>,
): Promise<string> {
  handleDaemonSocketClosed(harness.deps, { sessionId: fixture.session.id });
  harness.hub.cancelPendingDaemonDisconnect(fixture.session.id);
  const socketWait = vi
    .spyOn(harness.hub, "waitForDaemonForHost")
    .mockResolvedValue(false);
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: fixture.host.id }),
    body: JSON.stringify({
      hostId: fixture.host.id,
      instanceId: fixture.session.instanceId,
      hostName: fixture.host.name,
      hasMachineCredential: false,
      platform: "darwin",
      dataDir: "/tmp/host-daemon-slow-socket",
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [{ threadId: fixture.thread.id }],
      openThreadWork: [],
    }),
  });
  expect(response.status).toBe(201);
  await vi.waitFor(() => expect(socketWait).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
  socketWait.mockRestore();
  const { sessionId } = (await response.json()) as { sessionId: string };
  return sessionId;
}

function seedStoppedTurnStillRunning(harness: TestAppHarness) {
  const fixture = seedThreadFixture(harness, { thread: { status: "idle" } });
  seedTurnStarted(harness.deps, {
    environmentId: fixture.environment.id,
    threadId: fixture.thread.id,
    turnId: "turn-stopped",
  });
  seedStoredEvent(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    sequence: 2,
    type: "system/thread/interrupted",
    scope: threadScope(),
    data: { reason: "manual-stop" },
  });
  seedThreadStop(harness.deps, { acked: false, threadId: fixture.thread.id });
  return fixture;
}

function openDaemonSocket(
  harness: TestAppHarness,
  args: { hostId: string; sessionId: string },
): void {
  onDaemonSocketOpen(harness.deps, {
    ...args,
    socket: registerTestHostRpcCapture(harness, args),
  });
}

function listSettledBackgroundTaskItems(
  harness: TestAppHarness,
  threadId: string,
): Array<{ status: string; taskStatus: string }> {
  return listEvents(harness.deps.db, { threadId })
    .filter((row) => row.type === "item/backgroundTask/completed")
    .map((row) => {
      const { item } = JSON.parse(row.data) as {
        item: { status: string; taskStatus: string };
      };
      return { status: item.status, taskStatus: item.taskStatus };
    });
}

describe("settleDanglingBackgroundTasks", () => {
  it("settles open backgroundTask items as interrupted and is idempotent", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-1"),
        providerThreadId: "claude-session-1",
        data: { providerThreadId: "claude-session-1" },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 2,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "claude-session-1",
        itemId: "task:wf-1",
        itemKind: "backgroundTask",
        data: backgroundTaskItemData({
          itemId: "task:wf-1",
          status: "pending",
          taskStatus: "running",
        }),
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 3,
        type: "item/backgroundTask/progress",
        scope: threadScope(),
        providerThreadId: "claude-session-1",
        itemId: "task:wf-1",
        itemKind: "backgroundTask",
        data: backgroundTaskItemData({
          itemId: "task:wf-1",
          status: "pending",
          taskStatus: "running",
        }),
      });

      settleDanglingBackgroundTasks(harness.deps, {
        hostId: host.id,
        reason: "host-daemon-restarted",
      });

      const rows = listEvents(harness.deps.db, { threadId: thread.id });
      const completed = rows.filter(
        (row) => row.type === "item/backgroundTask/completed",
      );
      expect(completed).toHaveLength(1);
      const data = JSON.parse(completed[0]!.data) as {
        item: {
          ownerStopped?: true;
          status: string;
          taskStatus: string;
          workflowName: string;
        };
      };
      expect(data.item.status).toBe("interrupted");
      expect(data.item.taskStatus).toBe("stopped");
      expect(data.item.ownerStopped).toBe(true);
      expect(data.item.workflowName).toBe("fixture-mini");

      settleDanglingBackgroundTasks(harness.deps, {
        hostId: host.id,
        reason: "host-daemon-restarted",
      });
      expect(
        listEvents(harness.deps.db, { threadId: thread.id }).filter(
          (row) => row.type === "item/backgroundTask/completed",
        ),
      ).toHaveLength(1);
    });
  });

  it("does not touch already-settled tasks or other hosts", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps);
      const otherHost = seedHost(harness.deps, {
        id: "host_other",
        name: "Other Host",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-1"),
        data: { providerThreadId: "claude-session-1" },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 2,
        type: "item/started",
        scope: turnScope("turn-1"),
        itemId: "task:wf-done",
        itemKind: "backgroundTask",
        data: backgroundTaskItemData({
          itemId: "task:wf-done",
          status: "pending",
          taskStatus: "running",
        }),
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 3,
        type: "item/backgroundTask/completed",
        scope: threadScope(),
        itemId: "task:wf-done",
        itemKind: "backgroundTask",
        data: backgroundTaskItemData({
          itemId: "task:wf-done",
          status: "completed",
          taskStatus: "completed",
        }),
      });

      settleDanglingBackgroundTasks(harness.deps, {
        hostId: otherHost.id,
        reason: "host-daemon-restarted",
      });
      settleDanglingBackgroundTasks(harness.deps, {
        hostId: host.id,
        reason: "host-daemon-restarted",
      });

      const completed = listEvents(harness.deps.db, {
        threadId: thread.id,
      }).filter((row) => row.type === "item/backgroundTask/completed");
      expect(completed).toHaveLength(1);
      const data = JSON.parse(completed[0]!.data) as {
        item: { status: string };
      };
      expect(data.item.status).toBe("completed");
    });
  });

  it("settles a task stored before items carried the foreground flag", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, thread } = seedThreadFixture(harness, {});
      const data = backgroundTaskItemData({
        itemId: "task:legacy",
        status: "pending",
        taskStatus: "running",
      });
      const { foreground: _foreground, ...legacyItem } = data.item as Record<
        string,
        unknown
      >;
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "claude-session-1",
        itemId: "task:legacy",
        itemKind: "backgroundTask",
        data: { ...data, item: legacyItem },
      });

      settleDanglingBackgroundTasks(harness.deps, {
        hostId: host.id,
        reason: "host-daemon-restarted",
      });

      const completed = listEvents(harness.deps.db, {
        threadId: thread.id,
      }).filter((row) => row.type === "item/backgroundTask/completed");
      expect(completed).toHaveLength(1);
      expect(JSON.parse(completed[0]!.data)).toMatchObject({
        item: {
          status: "interrupted",
          taskStatus: "stopped",
          foreground: false,
        },
      });
    });
  });

  it("interrupts a background task's still-open command with the output it streamed", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {});
      const seed = (
        sequence: number,
        event: Omit<
          Parameters<typeof seedStoredEvent>[1],
          "threadId" | "environmentId" | "sequence" | "providerThreadId"
        >,
      ) =>
        seedStoredEvent(harness.deps, {
          threadId: fixture.thread.id,
          environmentId: fixture.environment.id,
          sequence,
          providerThreadId: "codex-thread-1",
          ...event,
        });
      seed(1, {
        type: "turn/started",
        scope: turnScope("turn-1"),
        data: { providerThreadId: "codex-thread-1" },
      });
      seed(2, {
        type: "item/started",
        scope: turnScope("turn-1"),
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            type: "commandExecution",
            id: "cmd-1",
            command: "npm run dev",
            cwd: "/repo",
            status: "pending",
            approvalStatus: null,
          },
        },
      });
      for (const [sequence, delta] of [
        [3, "ready on :3000\n"],
        [6, "GET / 200\n"],
      ] as const) {
        seed(sequence, {
          type: "item/commandExecution/outputDelta",
          scope: turnScope("turn-1"),
          itemId: "cmd-1",
          data: { providerThreadId: "codex-thread-1", itemId: "cmd-1", delta },
        });
      }
      seed(4, {
        type: "item/started",
        scope: turnScope("turn-1"),
        itemId: "background-cmd-1",
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            id: "background-cmd-1",
            type: "backgroundTask",
            familyId: "exec-1",
            taskType: "local_bash",
            description: "npm run dev",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
            foreground: false,
            stoppable: true,
            parentToolCallId: "cmd-1",
          },
        },
      });
      seed(5, {
        type: "turn/completed",
        scope: turnScope("turn-1"),
        data: { providerThreadId: "codex-thread-1", status: "completed" },
      });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        settleDanglingBackgroundTasks(harness.deps, {
          hostId: fixture.host.id,
          reason: "host-daemon-restarted",
        });
      }

      const commandCompletions = listEvents(harness.deps.db, {
        threadId: fixture.thread.id,
      }).filter((row) => row.type === "item/completed");
      expect(commandCompletions).toHaveLength(1);
      expect(commandCompletions[0]).toMatchObject({
        itemId: "cmd-1",
        turnId: "turn-1",
      });
      expect(JSON.parse(commandCompletions[0]!.data)).toMatchObject({
        item: {
          type: "commandExecution",
          command: "npm run dev",
          status: "interrupted",
          aggregatedOutput: "ready on :3000\nGET / 200\n",
        },
      });
      expect(
        listSettledBackgroundTaskItems(harness, fixture.thread.id),
      ).toEqual([{ status: "interrupted", taskStatus: "stopped" }]);
    });
  });

  it("preserves an already-finished task status instead of stomping it to interrupted", async () => {
    await withTestHarness(async (harness) => {
      const { host, thread } = seedOpenBackgroundTaskThread(harness, {
        status: "completed",
        taskStatus: "completed",
      });

      settleDanglingBackgroundTasks(harness.deps, {
        hostId: host.id,
        reason: "host-daemon-restarted",
      });

      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([
        { status: "completed", taskStatus: "completed" },
      ]);
    });
  });
});

describe("settling the background tasks of a stopped thread", () => {
  function seedCommandAndScript(harness: TestAppHarness): string {
    const fixture = seedThreadFixture(harness, {});
    const tasks = [
      { itemId: "task:bash-1", taskType: "local_bash" },
      { itemId: "task:script-1", taskType: "local_script" },
    ];
    seedStoredEvent(harness.deps, {
      threadId: fixture.thread.id,
      environmentId: fixture.environment.id,
      sequence: 1,
      type: "turn/started",
      scope: turnScope("turn-1"),
      providerThreadId: "session-1",
      data: { providerThreadId: "session-1" },
    });
    tasks.forEach((task, index) => {
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 2 + index,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "session-1",
        itemId: task.itemId,
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "session-1",
          item: {
            id: task.itemId,
            type: "backgroundTask",
            taskType: task.taskType,
            description: task.taskType,
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
            foreground: false,
          },
        },
      });
    });
    return fixture.thread.id;
  }

  function settle(
    harness: TestAppHarness,
    threadId: string,
    keepScripts: boolean,
  ): string[] {
    harness.deps.db.transaction(
      (tx) => {
        settleDanglingBackgroundTasksForStoppedThreadInTransaction(
          { db: tx, hub: harness.deps.hub, logger: harness.deps.logger },
          { keepScripts, threadId },
        );
      },
      { behavior: "immediate" },
    );
    return listOpenThreadBackgroundTasks(harness.deps.db, { threadId }).map(
      (task) => task.taskType,
    );
  }

  it("leaves a background script open when its provider answered the stop, for the provider to settle, and settles the rest", async () => {
    await withTestHarness(async (harness) => {
      const threadId = seedCommandAndScript(harness);
      expect(settle(harness, threadId, true)).toEqual(["local_script"]);
      expect(settle(harness, threadId, true)).toEqual(["local_script"]);
    });
  });

  it("settles a background script too when no provider is left to do it", async () => {
    await withTestHarness(async (harness) => {
      const threadId = seedCommandAndScript(harness);
      expect(settle(harness, threadId, false)).toEqual([]);
    });
  });
});

describe("background-task lifecycle reconciliation triggers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles open tasks when a restarted daemon re-registers after its previous session already closed", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);

      closeSession(
        harness.deps.db,
        harness.deps.hub,
        session.id,
        "daemon-disconnect",
      );

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-restarted",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-settle-restart",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [],
        }),
      });

      expect(response.status).toBe(201);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([
        { status: "interrupted", taskStatus: "stopped" },
      ]);
    });
  });

  it("does not settle tasks the same daemon instance still runs when it reconnects", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);

      closeSession(
        harness.deps.db,
        harness.deps.hub,
        session.id,
        "daemon-disconnect",
      );

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-1",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-settle-same-instance",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [
            {
              threadId: thread.id,
              backgroundItemIds: ["task:wf-1"],
              interactiveRequests: [],
            },
          ],
        }),
      });

      expect(response.status).toBe(201);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([]);
    });
  });

  it("settles a task the same daemon instance no longer runs when it reconnects", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);

      closeSession(
        harness.deps.db,
        harness.deps.hub,
        session.id,
        "daemon-disconnect",
      );

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-1",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-settle-same-instance-gone",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [],
        }),
      });

      expect(response.status).toBe(201);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([
        { status: "interrupted", taskStatus: "stopped" },
      ]);
    });
  });

  it("keeps a task the same daemon instance no longer reports while the thread's buffered events are still arriving", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);

      closeSession(
        harness.deps.db,
        harness.deps.hub,
        session.id,
        "daemon-disconnect",
      );

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-1",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-settle-same-instance-buffered",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [],
          undeliveredEventThreadIds: [thread.id],
        }),
      });

      expect(response.status).toBe(201);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([]);
    });
  });

  it("does not tell a live daemon to shut down when that same instance reconnects", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);
      const previousSocket = createMockHubSocket();
      harness.deps.hub.registerDaemon(session.id, host.id, previousSocket);

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: session.instanceId,
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-live-same-instance",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [
            {
              threadId: thread.id,
              backgroundItemIds: ["task:wf-1"],
              interactiveRequests: [],
            },
          ],
        }),
      });

      expect(response.status).toBe(201);
      expect(
        previousSocket.messages.map((message) =>
          hostDaemonServerWsMessageSchema.parse(JSON.parse(message)),
        ),
      ).toEqual([
        {
          type: "provider-session-policy.replace",
          idleProviderSessionTimeoutMinutes: 30,
        },
        {
          type: "machine-environment.replace",
          environment: { revision: expect.any(Number), entries: [] },
        },
      ]);
      expect(previousSocket.closed).toEqual([
        { code: 1000, reason: "replaced" },
      ]);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([]);
    });
  });

  it("still tells a superseded daemon instance to shut down", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedOpenBackgroundTaskThread(harness);
      const previousSocket = createMockHubSocket();
      harness.deps.hub.registerDaemon(session.id, host.id, previousSocket);

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-restarted",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-task-live-restarted",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [],
        }),
      });

      expect(response.status).toBe(201);
      expect(
        previousSocket.messages.map((message) =>
          hostDaemonServerWsMessageSchema.parse(JSON.parse(message)),
        ),
      ).toEqual([
        {
          type: "provider-session-policy.replace",
          idleProviderSessionTimeoutMinutes: 30,
        },
        {
          type: "machine-environment.replace",
          environment: { revision: expect.any(Number), entries: [] },
        },
        { type: "session-close", reason: "replaced" },
      ]);
      expect(previousSocket.closed).toEqual([
        { code: 1000, reason: "replaced" },
      ]);
      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([
        { status: "interrupted", taskStatus: "stopped" },
      ]);
    });
  });

  it("keeps open tasks while the host stays disconnected", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedOpenBackgroundTaskThread(harness);

      vi.useFakeTimers();
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      vi.advanceTimersByTime(HOST_DISCONNECTED_FOR_MS);

      expect(listSettledBackgroundTaskItems(harness, thread.id)).toEqual([]);
      harness.hub.cancelPendingDaemonDisconnect(session.id);
    });
  });
});

describe("active thread disconnect reconciliation triggers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not interrupt active turns when the same daemon instance reconnects with the thread active", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedActiveTurnThread(harness);

      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, {
          hostId: host.id,
        }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: "instance-1",
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-active-same-instance",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [{ threadId: thread.id }],
          openThreadWork: [],
        }),
      });

      expect(response.status).toBe(201);
      expect(getThread(harness.deps.db, thread.id)?.status).toBe("active");
      expect(
        listEvents(harness.deps.db, { threadId: thread.id })
          .filter((row) => row.type !== "turn/started")
          .map((row) => row.type),
      ).toEqual([]);
    });
  });

  it.each(["instance-1", "instance-restarted"])(
    "distinguishes a missing turn from a daemon restart for %s",
    async (instanceId) => {
      await withTestHarness(async (harness) => {
        const { host, session, thread } = seedActiveTurnThread(harness);

        handleDaemonSocketClosed(harness.deps, { sessionId: session.id });

        const response = await harness.app.request("/internal/session/open", {
          method: "POST",
          headers: internalAuthHeaders(harness, {
            hostId: host.id,
          }),
          body: JSON.stringify({
            hostId: host.id,
            instanceId,
            hostName: host.name,
            hasMachineCredential: false,
            platform: "darwin",
            dataDir: "/tmp/host-daemon-active-restarted-instance",
            localApiPort: null,
            protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
            activeThreads: [],
            openThreadWork: [],
          }),
        });

        expect(response.status).toBe(201);
        expect(getThread(harness.deps.db, thread.id)?.status).toBe("error");
        const rows = listEvents(harness.deps.db, {
          threadId: thread.id,
        }).filter((row) => row.type !== "turn/started");
        expect(rows.map((row) => row.type)).toEqual([
          "turn/completed",
          "system/error",
          "system/thread/interrupted",
        ]);
        expect(JSON.parse(rows[0]!.data)).toMatchObject({
          status: "interrupted",
        });
        expect(JSON.parse(rows[1]!.data)).toMatchObject({
          code: "thread_command_failed",
          message:
            instanceId === "instance-1"
              ? "Thread interrupted because the connection to the host was lost"
              : "Thread interrupted because the host daemon disconnected",
          detail: "Please retry the thread to continue.",
        });
        expect(JSON.parse(rows[2]!.data)).toEqual({
          reason: "host-daemon-restarted",
          ...(instanceId === "instance-1"
            ? { cause: "host-connection-lost" }
            : {}),
        });
      });
    },
  );

  it("queues the parent notice when a reconnect interrupts a child and the parent shares the host", async () => {
    await withTestHarness(async (harness) => {
      const {
        session,
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness);
      seedThreadRuntimeState(harness.deps, {
        threadId: parent.id,
        environmentId: environment.id,
        providerThreadId: "parent-provider-thread",
      });
      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
        status: "active",
        title: "Worker child",
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        threadId: child.id,
        turnId: "child-turn",
      });

      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      vi.useFakeTimers();
      await reopenSessionWithoutThreads(harness, session);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.runOnlyPendingTimersAsync();

      const parentNotices = listQueuedThreadMessages(
        harness.deps.db,
        parent.id,
      );
      expect(parentNotices).toHaveLength(1);
      expect(JSON.parse(parentNotices[0]!.waitingOn!)).toEqual({
        kind: "host-offline",
        hostName: "Test Host",
      });
      expect(JSON.parse(parentNotices[0]!.systemNotice!)).toEqual({
        kind: "child-interrupted",
        subject: {
          kind: "thread",
          threadId: child.id,
          threadName: "Worker child",
          outcomes: [
            {
              threadId: child.id,
              status: "interrupted",
              interruption: {
                reason: "host-daemon-restarted",
                cause: "host-connection-lost",
              },
            },
          ],
        },
      });
      expect(JSON.stringify(parentNotices[0]!.content)).toContain(
        "because its host connection was lost",
      );
    });
  });

  it("notifies a parent on another host when a reconnect interrupts its child", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment: parentEnvironment,
        thread: parent,
      } = seedThreadFixture(harness);
      seedThreadRuntimeState(harness.deps, {
        threadId: parent.id,
        environmentId: parentEnvironment.id,
        providerThreadId: "parent-provider-thread",
      });
      const { host, session } = seedHostSession(harness.deps);
      const childEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: childEnvironment.id,
        parentThreadId: parent.id,
        status: "active",
        title: "Worker child",
      });
      seedTurnStarted(harness.deps, {
        environmentId: childEnvironment.id,
        threadId: child.id,
        turnId: "child-turn",
      });

      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      vi.useFakeTimers();
      await reopenSessionWithoutThreads(harness, session);
      await vi.advanceTimersByTimeAsync(2_000);

      const parentNotices = await vi.waitFor(() => {
        const notices = listEvents(harness.deps.db, {
          threadId: parent.id,
        })
          .filter((row) => row.type === "client/turn/requested")
          .map((row) => turnRequestEventDataSchema.parse(JSON.parse(row.data)))
          .filter((data) => data.initiator === "system");
        expect(notices).toHaveLength(1);
        return notices;
      });
      expect(parentNotices[0]).toMatchObject({
        systemMessageKind: "child-interrupted",
        systemMessageSubject: {
          kind: "thread",
          threadId: child.id,
          threadName: "Worker child",
          outcomes: [
            {
              threadId: child.id,
              status: "interrupted",
              interruption: {
                reason: "host-daemon-restarted",
                cause: "host-connection-lost",
              },
            },
          ],
        },
      });
      expect(JSON.stringify(parentNotices[0]?.input)).toContain(
        "because its host connection was lost",
      );
    });
  });

  it("finishes a turn that ended while the host was away once the reconnected daemon delivers its held events", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedActiveTurnThread(harness);
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: host.id }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: session.instanceId,
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-held-events",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
          openThreadWork: [],
          undeliveredEventThreadIds: [thread.id],
        }),
      });
      expect(response.status).toBe(201);
      expect(getThread(harness.deps.db, thread.id)?.status).toBe("active");

      const { sessionId } = (await response.json()) as { sessionId: string };
      const providerThreadId = "provider-turn-live-1";
      const eventsResponse = await harness.app.request(
        "/internal/session/events",
        {
          method: "POST",
          headers: internalAuthHeaders(harness, { hostId: host.id }),
          body: JSON.stringify({
            sessionId,
            eventGroups: groupHostDaemonEvents([
              {
                threadId: thread.id,
                event: {
                  type: "item/completed",
                  threadId: thread.id,
                  providerThreadId,
                  scope: turnScope("turn-live-1"),
                  item: {
                    id: "msg-final",
                    type: "agentMessage",
                    text: "done",
                  },
                },
              },
              {
                threadId: thread.id,
                event: {
                  type: "turn/completed",
                  threadId: thread.id,
                  providerThreadId,
                  scope: turnScope("turn-live-1"),
                  status: "completed",
                },
              },
            ]),
          }),
        },
      );

      expect(eventsResponse.status).toBe(200);
      expect(getThread(harness.deps.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.deps.db, { threadId: thread.id }).map(
          (row) => row.type,
        ),
      ).toEqual(["turn/started", "item/completed", "turn/completed"]);
    });
  });

  it("settles a stop requested while the host is offline and stops the run when the same daemon reconnects", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedActiveTurnThread(harness);
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      harness.hub.cancelPendingDaemonDisconnect(session.id);
      harness.deps.db
        .update(hostDaemonSessions)
        .set({ closedAt: Date.now() - HOST_RECONNECT_GRACE_MS - 1 })
        .where(eq(hostDaemonSessions.id, session.id))
        .run();

      await harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });
      expect(getThread(harness.deps.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.deps.db, { threadId: thread.id })
          .filter((row) => row.type === "turn/completed")
          .map((row) => JSON.parse(row.data).status),
      ).toEqual(["interrupted"]);

      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: host.id }),
        body: JSON.stringify({
          hostId: host.id,
          instanceId: session.instanceId,
          hostName: host.name,
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-daemon-stop-after-reconnect",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [{ threadId: thread.id }],
          openThreadWork: [],
        }),
      });
      expect(response.status).toBe(201);
      const { sessionId } = (await response.json()) as { sessionId: string };
      const commandTypes: string[] = [];
      harness.hub.registerDaemon(sessionId, host.id, {
        close() {},
        send(data) {
          const message = hostDaemonServerWsMessageSchema.parse(
            JSON.parse(data),
          );
          if (message.type === "host-rpc.request") {
            commandTypes.push(message.command.type);
          }
        },
      });

      await vi.waitFor(() => expect(commandTypes).toContain("thread.stop"));
      expect(getThread(harness.deps.db, thread.id)?.status).toBe("idle");
    });
  });

  function stopCommands(
    requests: readonly HostDaemonOnlineRpcRequestMessage[],
  ) {
    return requests.flatMap((request) =>
      request.command.type === "thread.stop" ? [request.command] : [],
    );
  }

  async function reopenSameInstanceSession(
    harness: TestAppHarness,
    fixture: ReturnType<typeof seedThreadFixture>,
  ): Promise<{
    requests: HostDaemonOnlineRpcRequestMessage[];
    sessionId: string;
  }> {
    handleDaemonSocketClosed(harness.deps, { sessionId: fixture.session.id });
    harness.hub.cancelPendingDaemonDisconnect(fixture.session.id);
    const response = await harness.app.request("/internal/session/open", {
      method: "POST",
      headers: internalAuthHeaders(harness, { hostId: fixture.host.id }),
      body: JSON.stringify({
        hostId: fixture.host.id,
        instanceId: fixture.session.instanceId,
        hostName: fixture.host.name,
        hasMachineCredential: false,
        platform: "darwin",
        dataDir: "/tmp/host-daemon-revive-after-new-turn",
        localApiPort: null,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [{ threadId: fixture.thread.id }],
        openThreadWork: [],
      }),
    });
    expect(response.status).toBe(201);
    const { sessionId } = (await response.json()) as { sessionId: string };
    const requests: HostDaemonOnlineRpcRequestMessage[] = [];
    harness.hub.registerDaemon(sessionId, fixture.host.id, {
      close() {},
      send(data) {
        const message = hostDaemonServerWsMessageSchema.parse(JSON.parse(data));
        if (message.type === "host-rpc.request") {
          requests.push(message);
        }
      },
    });
    return { requests, sessionId };
  }

  function seedStopThenTurn(
    harness: TestAppHarness,
    args: { requestAfterStop: boolean; requestFinishedBeforeStop?: boolean },
  ) {
    const fixture = seedThreadFixture(harness, { thread: { status: "idle" } });
    const { environment, thread } = fixture;
    if (!args.requestAfterStop) {
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-thread-after-stop",
        sequenceStart: 1,
        threadId: thread.id,
      });
    }
    if (args.requestFinishedBeforeStop) {
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 3,
        type: "turn/started",
        scope: turnScope("turn-before-stop"),
        providerThreadId: "provider-thread-after-stop",
        data: { providerThreadId: "provider-thread-after-stop" },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 4,
        type: "turn/input/accepted",
        scope: turnScope("turn-before-stop"),
        providerThreadId: "provider-thread-after-stop",
        data: {
          providerThreadId: "provider-thread-after-stop",
          clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        },
      });
    }
    seedStoredEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      sequence: 10,
      type: "system/thread/interrupted",
      scope: threadScope(),
      data: { reason: "manual-stop" },
    });
    if (!args.requestAfterStop) {
      seedThreadStop(harness.deps, { acked: true, threadId: thread.id });
    }
    if (args.requestAfterStop) {
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-thread-after-stop",
        sequenceStart: 11,
        threadId: thread.id,
      });
    }
    seedStoredEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      sequence: 20,
      type: "turn/started",
      scope: turnScope("turn-after-stop"),
      providerThreadId: "provider-thread-after-stop",
      data: { providerThreadId: "provider-thread-after-stop" },
    });
    return fixture;
  }

  it("revives rather than stops a thread that started a new turn after its last stop", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedStopThenTurn(harness, { requestAfterStop: true });

      const { requests } = await reopenSameInstanceSession(harness, fixture);

      expect(getThread(harness.deps.db, fixture.thread.id)?.status).toBe(
        "active",
      );
      expect(stopCommands(requests)).toEqual([]);
    });
  });

  it("re-sends the stop for a turn that started from a request made before the stop", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedStopThenTurn(harness, { requestAfterStop: false });

      const { requests } = await reopenSameInstanceSession(harness, fixture);

      await vi.waitFor(() => expect(stopCommands(requests)).toHaveLength(1));
      expect(stopCommands(requests)[0]?.aimedAt).toEqual({
        turnId: null,
        requestIds: [encodeClientTurnRequestIdNumber({ value: 1 })],
      });
      expect(getThread(harness.deps.db, fixture.thread.id)?.status).toBe(
        "idle",
      );
    });
  });

  it("aims a re-sent stop at the turn it stopped and revives the thread when the daemon keeps the agent's own turn", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedStopThenTurn(harness, {
        requestAfterStop: false,
        requestFinishedBeforeStop: true,
      });

      const { requests, sessionId } = await reopenSameInstanceSession(
        harness,
        fixture,
      );

      await vi.waitFor(() => expect(stopCommands(requests)).toHaveLength(1));
      expect(stopCommands(requests)[0]?.aimedAt).toEqual({
        turnId: "turn-before-stop",
        requestIds: [encodeClientTurnRequestIdNumber({ value: 1 })],
      });
      const [stopRequest] = requests.filter(
        (request) => request.command.type === "thread.stop",
      );
      harness.hub.recordHostOnlineRpcResponse({
        message: hostDaemonOnlineRpcResponseMessageSchema.parse({
          type: "host-rpc.response",
          requestId: stopRequest?.requestId,
          commandType: "thread.stop",
          ok: true,
          result: { providerCheckpointId: null, activeTurnRetained: true },
        }),
        sessionId,
      });

      await vi.waitFor(() =>
        expect(getThread(harness.deps.db, fixture.thread.id)?.status).toBe(
          "active",
        ),
      );
    });
  });

  it("re-sends a reconnect stop that missed the daemon once its socket opens", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedStoppedTurnStillRunning(harness);
      const sessionId = await reopenSessionBeforeSlowSocket(harness, fixture);
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);

      openDaemonSocket(harness, { hostId: fixture.host.id, sessionId });

      await vi.waitFor(() =>
        expect(
          listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
        ).toHaveLength(1),
      );
      expect(getThread(harness.deps.db, fixture.thread.id)?.status).toBe(
        "idle",
      );
    });
  });

  it("does not re-send a missed stop once a newer run was requested", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedStoppedTurnStillRunning(harness);
      const sessionId = await reopenSessionBeforeSlowSocket(harness, fixture);
      runThreadLifecycleTransaction(harness.deps, fixture.thread.id, {
        type: "request.sent",
        request: {
          hostId: fixture.host.id,
          kind: "new-turn",
          requestId: "creq_after_missed_stop",
          syncTitle: false,
        },
        now: Date.now(),
      });

      openDaemonSocket(harness, { hostId: fixture.host.id, sessionId });

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);
    });
  });

  it("keeps an active turn running while the host stays disconnected", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedActiveTurnThread(harness);

      vi.useFakeTimers();
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      await vi.advanceTimersByTimeAsync(HOST_DISCONNECTED_FOR_MS);

      expect(getThread(harness.deps.db, thread.id)?.status).toBe("active");
      expect(
        listEvents(harness.deps.db, { threadId: thread.id })
          .filter((row) => row.type !== "turn/started")
          .map((row) => row.type),
      ).toEqual([]);
      harness.hub.cancelPendingDaemonDisconnect(session.id);
    });
  });

  it("closes an open parent command when /internal/session/events ingests an interrupted background task completion", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {});
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        data: { providerThreadId: "codex-thread-1" },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 2,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            id: "cmd-1",
            type: "commandExecution",
            command: "npm run dev",
            cwd: "/tmp/workspace",
            approvalStatus: null,
            status: "pending",
          },
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 3,
        type: "item/commandExecution/outputDelta",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: {
          providerThreadId: "codex-thread-1",
          itemId: "cmd-1",
          delta: "ready on :3000\n",
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 4,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        itemId: "background-cmd-1",
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            id: "background-cmd-1",
            type: "backgroundTask",
            familyId: "exec-1",
            taskType: "local_bash",
            description: "npm run dev",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
            foreground: false,
            stoppable: true,
            parentToolCallId: "cmd-1",
          },
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 5,
        type: "turn/completed",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        data: { providerThreadId: "codex-thread-1", status: "completed" },
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: {
          ...internalAuthHeaders(harness),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sessionId: fixture.session.id,
          eventGroups: groupHostDaemonEvents([
            createTestDaemonEventEnvelope({
              event: {
                type: "item/backgroundTask/completed",
                threadId: fixture.thread.id,
                providerThreadId: "codex-thread-1",
                scope: threadScope(),
                item: {
                  id: "background-cmd-1",
                  type: "backgroundTask",
                  familyId: "exec-1",
                  taskType: "local_bash",
                  description: "npm run dev",
                  status: "interrupted",
                  taskStatus: "stopped",
                  skipTranscript: false,
                  foreground: false,
                  stoppable: true,
                  parentToolCallId: "cmd-1",
                },
              },
            }),
          ]),
        }),
      });
      expect(response.status).toBe(200);

      const commandCompletions = listEvents(harness.deps.db, {
        threadId: fixture.thread.id,
      }).filter((row) => row.type === "item/completed");
      expect(commandCompletions).toHaveLength(1);
      expect(JSON.parse(commandCompletions[0]!.data)).toMatchObject({
        item: {
          id: "cmd-1",
          type: "commandExecution",
          status: "interrupted",
          aggregatedOutput: "ready on :3000\n",
        },
      });
    });
  });

  it("does not duplicate parent command completion when item/completed arrives in the same batch", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {});
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        data: { providerThreadId: "codex-thread-1" },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 2,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            id: "cmd-1",
            type: "commandExecution",
            command: "npm run dev",
            cwd: "/tmp/workspace",
            approvalStatus: null,
            status: "pending",
          },
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        sequence: 3,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "codex-thread-1",
        itemId: "background-cmd-1",
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "codex-thread-1",
          item: {
            id: "background-cmd-1",
            type: "backgroundTask",
            familyId: "exec-1",
            taskType: "local_bash",
            description: "npm run dev",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
            foreground: false,
            stoppable: true,
            parentToolCallId: "cmd-1",
          },
        },
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: {
          ...internalAuthHeaders(harness),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sessionId: fixture.session.id,
          eventGroups: groupHostDaemonEvents([
            createTestDaemonEventEnvelope({
              event: {
                type: "item/completed",
                threadId: fixture.thread.id,
                providerThreadId: "codex-thread-1",
                scope: turnScope("turn-1"),
                item: {
                  id: "cmd-1",
                  type: "commandExecution",
                  command: "npm run dev",
                  cwd: "/tmp/workspace",
                  approvalStatus: null,
                  status: "interrupted",
                  aggregatedOutput: "done\n",
                },
              },
            }),
            createTestDaemonEventEnvelope({
              event: {
                type: "item/backgroundTask/completed",
                threadId: fixture.thread.id,
                providerThreadId: "codex-thread-1",
                scope: threadScope(),
                item: {
                  id: "background-cmd-1",
                  type: "backgroundTask",
                  familyId: "exec-1",
                  taskType: "local_bash",
                  description: "npm run dev",
                  status: "interrupted",
                  taskStatus: "stopped",
                  skipTranscript: false,
                  foreground: false,
                  stoppable: true,
                  parentToolCallId: "cmd-1",
                },
              },
            }),
          ]),
        }),
      });
      expect(response.status).toBe(200);

      const commandCompletions = listEvents(harness.deps.db, {
        threadId: fixture.thread.id,
      }).filter((row) => row.type === "item/completed");
      expect(commandCompletions).toHaveLength(1);
    });
  });
});
