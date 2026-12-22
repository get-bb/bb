import { getThread, updateThread } from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadSchema,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ThreadParentNotifications,
} from "@bb/domain";
import {
  groupHostDaemonEvents,
  HOST_DAEMON_PROTOCOL_VERSION,
  hostDaemonSessionOpenResponseSchema,
} from "@bb/host-daemon-contract";
import { retryTurnRequestSchema } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPeriodicSweeps } from "../../src/services/system/periodic-sweeps.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import {
  TURN_START_DEADLINE_MS,
  TURN_START_DEADLINE_RECONNECT_GRACE_MS,
  turnStartDeadlineSweep,
} from "../../src/services/threads/thread-lifecycle.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import {
  onDaemonSocketClose,
  onDaemonSocketOpen,
} from "../../src/ws/daemon-protocol.js";
import {
  internalAuthHeaders,
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

afterEach(() => {
  vi.useRealTimers();
});

function seedIdleThread(
  harness: TestAppHarness,
  value: number,
  parentNotifications?: ThreadParentNotifications,
) {
  const { host, session } = seedHostSession(harness.deps, {
    id: `host-turn-start-deadline-${value}`,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/turn-start-deadline-${value}`,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/turn-start-deadline-${value}`,
    status: "ready",
  });
  const parent =
    parentNotifications === undefined
      ? null
      : seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
          title: "Parent",
        });
  if (parent !== null) {
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: `provider-turn-start-deadline-parent-${value}`,
      threadId: parent.id,
    });
  }
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
    parentThreadId: parent?.id ?? null,
    ...(parentNotifications !== undefined ? { parentNotifications } : {}),
  });
  const providerThreadId = `provider-turn-start-deadline-${value}`;
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId,
    threadId: thread.id,
  });
  return {
    environment,
    parent,
    providerThreadId,
    sessionId: session.id,
    thread,
  };
}

function parentSystemRequests(harness: TestAppHarness, parentThreadId: string) {
  return listEvents(harness.db, { threadId: parentThreadId })
    .filter((row) => row.type === "client/turn/requested")
    .map((row) => turnRequestEventDataSchema.parse(JSON.parse(row.data)))
    .filter((data) => data.initiator === "system");
}

async function sendTurnThatNeverStarts(
  harness: TestAppHarness,
  fixture: ReturnType<typeof seedIdleThread>,
  text: string,
): Promise<void> {
  await acceptThreadSendRequest(harness.deps, {
    senderUserId: null,
    requestAuth: { kind: "local" },
    thread: fixture.thread,
    payload: { input: textInput(text), mode: "auto" },
  });
  const submit = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === fixture.thread.id,
  );
  await reportQueuedCommandSuccess(harness, submit, { trace: { spans: [] } });
  expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
}

async function sweepAt(harness: TestAppHarness, now: number): Promise<void> {
  vi.setSystemTime(now);
  await runPeriodicSweeps({
    ...harness.deps,
    pluginSchedules: harness.pluginService,
    plugins: harness.pluginService,
  });
}

async function settleDeadlineStop(
  harness: TestAppHarness,
  threadId: string,
): Promise<void> {
  expect(getThread(harness.db, threadId)?.status).toBe("stopping");
  const stop = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.stop" && command.threadId === threadId,
  );
  await reportQueuedCommandSuccess(harness, stop, {
    providerCheckpointId: null,
  });
}

function deadlineErrorCount(harness: TestAppHarness, threadId: string): number {
  return listEvents(harness.db, { threadId }).filter(
    (event) =>
      event.type === "system/error" &&
      JSON.parse(event.data).code === "provider_turn_start_deadline",
  ).length;
}

function isTurnSubmitFor(threadId: string, text: string) {
  return ({ command }: { command: { type: string } & object }) =>
    command.type === "turn.submit" &&
    "threadId" in command &&
    command.threadId === threadId &&
    JSON.stringify(command).includes(text);
}

describe("turn start deadline", () => {
  it("fails a run whose requested turn never started, and Retry sends it again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 1);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS - 1_000);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.thread.id);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);

      await retryFailedTurn(harness.deps, {
        thread: getThread(harness.db, fixture.thread.id)!,
        request: retryTurnRequestSchema.parse({}),
      });
      await waitForQueuedCommand(
        harness,
        isTurnSubmitFor(fixture.thread.id, "never starts"),
      );
    });
  });

  it("sends a new message after failing a run whose turn never started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 2);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.thread.id);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        requestAuth: { kind: "local" },
        thread: getThread(harness.db, fixture.thread.id)!,
        payload: { input: textInput("try again"), mode: "auto" },
      });
      await waitForQueuedCommand(
        harness,
        isTurnSubmitFor(fixture.thread.id, "try again"),
      );
    });
  });

  it("keeps the deadline when only the thread's metadata changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 3);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS - 60_000);
      updateThread(harness.db, harness.deps.hub, fixture.thread.id, {
        title: "Renamed while waiting",
        lastReadAt: Date.now(),
      });

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 60_000);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("stopping");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);
    });
  });

  it("leaves a run alone once its turn has started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 4);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "starts");
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        threadId: fixture.thread.id,
        turnId: "turn-long",
      });

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS * 10);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);
    });
  });

  it.each([
    { foreground: "running a long command", stops: false },
    { foreground: "finished", stops: true },
  ])(
    "after an unlinked helper turn finishes, stops only when the turn that accepted the follow-up is $foreground",
    async ({ stops }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      await withTestHarness(async (harness) => {
        const fixture = seedIdleThread(harness, 14);
        const startedAt = Date.now();
        await sendTurnThatNeverStarts(harness, fixture, "Run a check");
        const context = {
          threadId: fixture.thread.id,
          environmentId: fixture.environment.id,
          providerThreadId: fixture.providerThreadId,
        };
        const foregroundId = "turn-check";
        const helperId = "turn-helper";
        const foreground = turnScope(foregroundId);
        const helper = turnScope(helperId);
        seedTurnStarted(harness.deps, { ...context, turnId: foregroundId });
        seedEvent(harness.deps, {
          ...context,
          sequence: 99,
          type: "item/started",
          scope: foreground,
          data: {
            item: {
              id: "long-command",
              type: "commandExecution",
              command: "pnpm test",
              cwd: "/workspace",
              status: "pending",
              approvalStatus: null,
            },
          },
        });
        seedTurnStarted(harness.deps, { ...context, turnId: helperId });
        seedEvent(harness.deps, {
          ...context,
          sequence: 100,
          type: "item/completed",
          scope: helper,
          data: {
            item: {
              id: "helper-result",
              type: "agentMessage",
              text: "Check returned",
              parentToolCallId: "delegate-check",
            },
          },
        });
        seedEvent(harness.deps, {
          ...context,
          sequence: 101,
          type: "turn/completed",
          scope: helper,
          data: {
            providerThreadId: context.providerThreadId,
            status: "completed",
          },
        });

        const requestId = encodeClientTurnRequestIdNumber({ value: 102 });
        seedEvent(harness.deps, {
          ...context,
          sequence: 102,
          type: "client/turn/requested",
          scope: threadScope(),
          data: {
            direction: "outbound",
            requestId,
            input: textInput("Also check the output"),
            target: { kind: "steer", expectedTurnId: foregroundId },
            initiator: "user",
            senderThreadId: null,
            request: { method: "turn/start", params: {} },
            execution: {
              model: "gpt-5",
              serviceTier: "default",
              reasoningLevel: "medium",
              permissionMode: "full",
              source: "client/turn/requested",
            },
            source: "tell",
          },
        });
        seedEvent(harness.deps, {
          ...context,
          sequence: 103,
          type: "turn/input/accepted",
          scope: foreground,
          data: {
            providerThreadId: context.providerThreadId,
            clientRequestId: requestId,
          },
        });
        if (stops) {
          seedEvent(harness.deps, {
            ...context,
            sequence: 104,
            type: "turn/completed",
            scope: foreground,
            data: {
              providerThreadId: context.providerThreadId,
              status: "completed",
            },
          });
        }

        await sweepAt(harness, startedAt + TURN_START_DEADLINE_MS + 30_000);

        expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(
          stops ? 1 : 0,
        );
        expect(
          listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
        ).toHaveLength(stops ? 1 : 0);
        expect(getThread(harness.db, fixture.thread.id)?.status).toBe(
          stops ? "stopping" : "active",
        );
      });
    },
  );

  it("leaves a long run alone between a completed turn and its next start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 5);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "long run");
      vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS * 3);
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        threadId: fixture.thread.id,
        turnId: "turn-finished",
      });
      seedEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        sequence: 100,
        type: "turn/completed",
        scope: turnScope("turn-finished"),
        data: {
          providerThreadId: fixture.providerThreadId,
          status: "completed",
        },
      });

      await sweepAt(harness, Date.now() + 60_000);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
    });
  });

  it("skips a thread whose host daemon is offline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 6);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "offline");
      harness.hub.unregisterDaemon(fixture.sessionId);

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS * 2);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
      expect(
        listEvents(harness.db, { threadId: fixture.thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toEqual([]);
    });
  });

  it("waits a minute after the host reconnects before stopping a run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 7);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "reconnects");
      harness.hub.unregisterDaemon(fixture.sessionId);

      const reconnectedAt = requestedAt + TURN_START_DEADLINE_MS * 2;
      vi.setSystemTime(reconnectedAt);
      registerTestHostRpcCapture(harness, {
        hostId: fixture.environment.hostId,
        sessionId: fixture.sessionId,
      });

      await sweepAt(
        harness,
        reconnectedAt + TURN_START_DEADLINE_RECONNECT_GRACE_MS - 1_000,
      );
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);

      await sweepAt(
        harness,
        reconnectedAt + TURN_START_DEADLINE_RECONNECT_GRACE_MS + 1_000,
      );
      await settleDeadlineStop(harness, fixture.thread.id);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);
    });
  });
  it.each([
    { settlesThread: true, status: "idle" },
    { settlesThread: false, status: "active" },
  ])(
    "leaves a long turn alone when it completes after the sweep lists it (thread $status)",
    async ({ settlesThread, status }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      await withTestHarness(async (harness) => {
        const fixture = seedIdleThread(harness, settlesThread ? 8 : 9);
        const requestedAt = Date.now();
        await sendTurnThatNeverStarts(harness, fixture, "long turn");
        seedTurnStarted(harness.deps, {
          environmentId: fixture.environment.id,
          providerThreadId: fixture.providerThreadId,
          threadId: fixture.thread.id,
          turnId: "turn-long",
        });
        vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS * 8);

        const connectedAt = harness.hub.getDaemonConnectedAtForHost.bind(
          harness.hub,
        );
        vi.spyOn(harness.hub, "getDaemonConnectedAtForHost").mockImplementation(
          (hostId) => {
            seedEvent(harness.deps, {
              threadId: fixture.thread.id,
              environmentId: fixture.environment.id,
              providerThreadId: fixture.providerThreadId,
              sequence: 100,
              type: "turn/completed",
              scope: turnScope("turn-long"),
              data: {
                providerThreadId: fixture.providerThreadId,
                status: "completed",
              },
            });
            if (settlesThread) {
              moveThreadStatus(harness.deps, {
                move: "run.succeeded",
                threadId: fixture.thread.id,
              });
            }
            return connectedAt(hostId);
          },
        );
        await turnStartDeadlineSweep(harness.deps, Date.now()).run(
          harness.deps,
          Date.now(),
        );

        expect(harness.hub.getDaemonConnectedAtForHost).toHaveBeenCalledTimes(
          1,
        );
        expect(getThread(harness.db, fixture.thread.id)?.status).toBe(status);
        expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
        expect(
          listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
        ).toEqual([]);
      });
    },
  );

  it.each([
    { parentNotifications: "auto", notified: true },
    { parentNotifications: "stuck", notified: true },
    { parentNotifications: "off", notified: false },
  ] as const)(
    "tells the parent when bb stops a child whose turn never started ($parentNotifications)",
    async ({ parentNotifications, notified }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      await withTestHarness(async (harness) => {
        const fixture = seedIdleThread(harness, 10, parentNotifications);
        const parentId = fixture.parent!.id;
        const requestedAt = Date.now();
        await sendTurnThatNeverStarts(harness, fixture, "never starts");

        await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
        await settleDeadlineStop(harness, fixture.thread.id);
        expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
        vi.setSystemTime(Date.now() + 5_000);

        if (!notified) {
          await new Promise((resolve) => setTimeout(resolve, 2_500));
          expect(parentSystemRequests(harness, parentId)).toEqual([]);
          return;
        }
        await vi.waitFor(
          () =>
            expect(parentSystemRequests(harness, parentId)).toMatchObject([
              { systemMessageKind: "child-failed" },
            ]),
          { timeout: 5_000 },
        );
        expect(
          JSON.stringify(parentSystemRequests(harness, parentId)[0]?.input),
        ).toContain(
          "was stopped by bb because its provider did not start the turn within 5 minutes",
        );
      });
    },
  );
});

describe("a thread start whose reply is lost with the daemon connection", () => {
  async function createThreadAwaitingStart(harness: TestAppHarness) {
    const { host, session } = seedHostSession(harness.deps, {
      id: "host-lost-start-reply",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/lost-start-reply",
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/lost-start-reply",
      status: "ready",
    });
    const response = await harness.app.request("/api/v1/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "First message" }],
        environment: { type: "reuse", environmentId: environment.id },
      }),
    });
    expect(response.status).toBe(201);
    const thread = threadSchema.parse(await readJson(response));
    const start = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.start" && command.threadId === thread.id,
    );
    if (start.command.type !== "thread.start") {
      throw new Error("Expected a thread.start command");
    }
    onDaemonSocketClose(harness.deps, session.id);
    await vi.waitFor(() =>
      expect(getThread(harness.db, thread.id)?.status).toBe("active"),
    );
    expect(threadErrorCodes(harness, thread.id)).toEqual([]);
    return {
      hostId: host.id,
      instanceId: session.instanceId,
      requestId: start.command.requestId,
      threadId: thread.id,
    };
  }

  async function reconnectDaemon(
    harness: TestAppHarness,
    fixture: Awaited<ReturnType<typeof createThreadAwaitingStart>>,
    daemon: "running" | "starting" | "never-received",
  ): Promise<string> {
    const response = await harness.app.request("/internal/session/open", {
      method: "POST",
      headers: internalAuthHeaders(harness, { hostId: fixture.hostId }),
      body: JSON.stringify({
        hostId: fixture.hostId,
        instanceId: fixture.instanceId,
        hostName: "Test Host",
        hasMachineCredential: false,
        platform: "darwin",
        dataDir: "/tmp/host-daemon-lost-start-reply",
        localApiPort: null,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        turnCommandThreadIds: daemon === "starting" ? [fixture.threadId] : [],
        activeThreads:
          daemon === "running" ? [{ threadId: fixture.threadId }] : [],
        openThreadWork: [],
      }),
    });
    expect(response.status).toBe(201);
    const { sessionId } = hostDaemonSessionOpenResponseSchema.parse(
      await response.json(),
    );
    onDaemonSocketOpen(harness.deps, {
      hostId: fixture.hostId,
      sessionId,
      socket: registerTestHostRpcCapture(harness, {
        hostId: fixture.hostId,
        sessionId,
      }),
    });
    return sessionId;
  }

  function threadErrorCodes(harness: TestAppHarness, threadId: string) {
    return listEvents(harness.db, { threadId })
      .filter((event) => event.type === "system/error")
      .map((event) => JSON.parse(event.data).code);
  }

  it("keeps the thread running when the daemon started it, and settles it when the turn ends", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await createThreadAwaitingStart(harness);
      const sessionId = await reconnectDaemon(harness, fixture, "running");
      const turn = {
        threadId: fixture.threadId,
        providerThreadId: "provider-lost-start-reply",
        scope: turnScope("turn-lost-start-reply"),
      };

      const posted = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: fixture.hostId }),
        body: JSON.stringify({
          sessionId,
          eventGroups: groupHostDaemonEvents(
            [
              {
                type: "thread/identity" as const,
                threadId: fixture.threadId,
                providerThreadId: turn.providerThreadId,
                scope: threadScope(),
              },
              { type: "turn/started" as const, ...turn },
              {
                type: "turn/input/accepted" as const,
                ...turn,
                clientRequestId: fixture.requestId,
              },
              {
                type: "turn/completed" as const,
                ...turn,
                status: "completed" as const,
              },
            ].map((event) => ({ threadId: fixture.threadId, event })),
          ),
        }),
      });
      expect(posted.status).toBe(200);

      expect(getThread(harness.db, fixture.threadId)?.status).toBe("idle");
      expect(threadErrorCodes(harness, fixture.threadId)).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "thread.start", fixture.threadId),
      ).toEqual([]);
    });
  });

  it("fails the thread on reconnect when the daemon never received it", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await createThreadAwaitingStart(harness);
      await reconnectDaemon(harness, fixture, "never-received");

      expect(getThread(harness.db, fixture.threadId)?.status).toBe("error");
      expect(threadErrorCodes(harness, fixture.threadId)).toEqual([
        "thread_command_failed",
      ]);
    });
  });

  it("keeps the thread running while the daemon is still starting it, up to the turn-start deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const requestedAt = Date.now();
      const fixture = await createThreadAwaitingStart(harness);
      await reconnectDaemon(harness, fixture, "starting");
      expect(getThread(harness.db, fixture.threadId)?.status).toBe("active");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.threadId);

      expect(getThread(harness.db, fixture.threadId)?.status).toBe("error");
      expect(threadErrorCodes(harness, fixture.threadId)).toEqual([
        "provider_turn_start_deadline",
      ]);
    });
  });
});
