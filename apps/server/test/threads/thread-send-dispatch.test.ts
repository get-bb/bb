import {
  archiveThread,
  getAppSettings,
  getHost,
  getSessionById,
  updateHost,
  getQueuedThreadMessage,
  getThread,
  listQueuedThreadMessages,
  markThreadDeleted,
  setAppSettings,
  setQueuedThreadMessageFailureReason,
  setQueuedThreadMessageGroupBoundary,
} from "@bb/db";
import type { EnvironmentRow } from "@bb/db";
import {
  changedMessageSchema,
  threadScope,
  turnScope,
  type PromptInput,
  type ServiceTier,
  type Thread,
  type ThreadChangedMessage,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import {
  retryTurnRequestSchema,
  type SendMessageRequest,
} from "@bb/server-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TelemetryService } from "../../src/services/system/telemetry.js";
import * as queuedDispatch from "../../src/services/threads/queued-message-dispatch.js";
import * as threadEvents from "../../src/services/threads/thread-events.js";
import * as threadCommands from "../../src/services/threads/thread-commands.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  createAutomaticQueuedMessageGroupEligibility,
  createQueuedMessageForThread,
  sendQueuedMessage,
  sendQueuedMessageNow,
} from "../../src/services/threads/queued-messages.js";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { handleUpdateEnvironmentDirectoryToolCall } from "../../src/services/threads/thread-environment-directory.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import { buildExecutionOptions } from "../../src/services/threads/thread-commands.js";
import { applyThreadSessionOptionPatch } from "../../src/services/threads/thread-session-options.js";
import { sendThreadMessage } from "../../src/services/threads/thread-send.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import { compactThreadContext } from "../../src/services/threads/dispatch-attempt.js";
import {
  recoverThreadLifecyclesAfterRestart,
  UNREAD_STEER_DEADLINE_MS,
} from "../../src/services/threads/thread-lifecycle.js";
import { runPeriodicSweeps } from "../../src/services/system/periodic-sweeps.js";
import {
  internalAuthHeaders,
  listQueuedThreadCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedStoredEvent,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

interface IdleThreadFixture {
  environment: EnvironmentRow;
  sessionId: string;
  thread: Thread;
}

interface SeedIdleThreadFixtureArgs {
  harness: TestAppHarness;
  value: number;
}

interface SeedProviderThreadFixtureArgs extends SeedIdleThreadFixtureArgs {
  status?: "active" | "idle" | "starting";
  serviceTier?: ServiceTier;
}

afterEach(() => vi.restoreAllMocks());

function seedProviderThreadFixture(
  args: SeedProviderThreadFixtureArgs,
): IdleThreadFixture {
  const { host, session } = seedHostSession(args.harness.deps, {
    id: `host-send-dispatch-${args.value}`,
  });
  const { project } = seedProjectWithSource(args.harness.deps, {
    hostId: host.id,
    path: `/tmp/send-dispatch-${args.value}`,
  });
  const environment = seedEnvironment(args.harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/send-dispatch-${args.value}`,
    status: "ready",
  });
  const thread = seedThread(args.harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: args.status ?? "idle",
  });
  seedThreadRuntimeState(args.harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-send-dispatch-${args.value}`,
    serviceTier: args.serviceTier,
    threadId: thread.id,
  });

  return { environment, sessionId: session.id, thread };
}

function seedColdIdleThreadFixture(
  args: SeedIdleThreadFixtureArgs,
): IdleThreadFixture {
  const { host, session } = seedHostSession(args.harness.deps, {
    id: `host-send-dispatch-${args.value}`,
  });
  const { project } = seedProjectWithSource(args.harness.deps, {
    hostId: host.id,
    path: `/tmp/send-dispatch-${args.value}`,
  });
  const environment = seedEnvironment(args.harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/send-dispatch-${args.value}`,
    status: "ready",
  });
  const thread = seedThread(args.harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });

  return { environment, sessionId: session.id, thread };
}

function installTelemetryCaptureSpy(harness: TestAppHarness) {
  const capture = vi.fn<TelemetryService["count"]>();
  harness.deps.telemetry = { ...harness.deps.telemetry, count: capture };
  return capture;
}

function parseThreadMessages(
  messages: readonly string[],
): ThreadChangedMessage[] {
  return messages.flatMap((raw) => {
    const message = changedMessageSchema.parse(JSON.parse(raw));
    return message.entity === "thread" ? [message] : [];
  });
}

function latestClientTurnRequestSequence(
  harness: TestAppHarness,
  threadId: string,
): number {
  const request = listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .at(-1);
  if (request === undefined) {
    throw new Error("No client/turn/requested event was recorded");
  }
  return request.sequence;
}

describe("queued message dispatch hook", () => {
  it("rolls back and sends no host command when the idle thread was archived between claim and dispatch", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({ harness, value: 1 });
      const queued = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("queued while idle"),
      });

      archiveThread(harness.db, harness.hub, thread.id);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "idle",
        archivedAt: expect.any(Number),
      });

      await expect(
        sendQueuedMessage(harness.deps, {
          claimPolicy: {
            kind: "automatic",
            isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
              harness.deps,
              { now: Date.now(), retryingFailure: false, thread },
            ),
            retryingFailure: false,
          },
          threadId: thread.id,
          queuedMessageId: queued.id,
          mode: "auto",
        }),
      ).rejects.toMatchObject({
        body: { code: "thread_not_writable" },
      });

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
      expect(getQueuedThreadMessage(harness.db, queued.id)).not.toBeNull();
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
      ).toContain(queued.id);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "idle",
      });
    });
  });

  it("rolls back and sends no host command when the idle thread was deleted between claim and dispatch", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({ harness, value: 2 });
      const queued = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("queued while idle"),
      });

      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });

      await expect(
        sendQueuedMessage(harness.deps, {
          claimPolicy: {
            kind: "automatic",
            isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
              harness.deps,
              { now: Date.now(), retryingFailure: false, thread },
            ),
            retryingFailure: false,
          },
          threadId: thread.id,
          queuedMessageId: queued.id,
          mode: "auto",
        }),
      ).rejects.toMatchObject({
        body: { code: "thread_not_writable" },
      });

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
      expect(getQueuedThreadMessage(harness.db, queued.id)).not.toBeNull();
    });
  });
});

describe("queued message auto-send notification", () => {
  it("carries the statusChange row snapshot when the auto-send activates the thread", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({ harness, value: 41 });
      const queued = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("queued while idle"),
        reasoningLevel: "high",
      });
      const socket = createMockHubSocket();
      harness.hub.subscribe(socket, { kind: "thread-list" });

      await sendQueuedMessage(harness.deps, {
        claimPolicy: {
          kind: "automatic",
          isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
            harness.deps,
            { now: Date.now(), retryingFailure: false, thread },
          ),
          retryingFailure: false,
        },
        threadId: thread.id,
        queuedMessageId: queued.id,
        mode: "auto",
      });

      expect(
        threadEvents.getLastExecutionOptions(harness.deps, thread.id),
      ).toMatchObject({ model: queued.model, reasoningLevel: "high" });
      const statusMessages = parseThreadMessages(socket.messages).filter(
        (message) =>
          message.id === thread.id &&
          message.changes.includes("status-changed"),
      );
      expect(statusMessages.length).toBeGreaterThan(0);
      for (const message of statusMessages) {
        expect(message.metadata?.statusChange).toMatchObject({
          status: "active",
          runtime: { displayStatus: "active" },
        });
      }
    });
  });
});

describe("user message telemetry", () => {
  it("captures direct user sends", async () => {
    await withTestHarness(async (harness) => {
      const capture = installTelemetryCaptureSpy(harness);
      const { environment, thread } = seedColdIdleThreadFixture({
        harness,
        value: 5,
      });

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("telemetry user send"),
          mode: "start",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread,
        trigger: "user",
      });

      expect(
        threadEvents.getLastExecutionOptions(harness.deps, thread.id),
      ).toMatchObject({ model: "gpt-5", reasoningLevel: "medium" });
      expect(capture).toHaveBeenCalledWith({
        name: "message_sent",
        initiator: "user",
        provider: "codex",
        isChildThread: false,
        messageSource: "thread_send",
      });
    });
  });

  it("counts a send from the automations plugin as automation", async () => {
    await withTestHarness(async (harness) => {
      const capture = installTelemetryCaptureSpy(harness);
      harness.deps.config.featureFlags = {
        ...harness.deps.config.featureFlags,
        initiatorTelemetry: true,
      };
      const { environment, thread } = seedColdIdleThreadFixture({
        harness,
        value: 7,
      });

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("automation run into an existing thread"),
          mode: "start",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
          originPluginId: "automations",
        },
        thread,
        trigger: "user",
      });

      expect(capture).toHaveBeenCalledWith({
        name: "message_sent",
        provider: "codex",
        initiator: "automation",
        isChildThread: false,
        messageSource: "thread_send",
      });
    });
  });

  it("does not capture agent-originated sends", async () => {
    await withTestHarness(async (harness) => {
      const capture = installTelemetryCaptureSpy(harness);
      const { environment, thread } = seedColdIdleThreadFixture({
        harness,
        value: 6,
      });
      const senderThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: thread.projectId,
      });

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("telemetry agent send"),
          mode: "start",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          senderThreadId: senderThread.id,
          serviceTier: "default",
        },
        thread,
        trigger: "user",
      });

      expect(capture).not.toHaveBeenCalled();
    });
  });
});

describe("active thread admission before host readiness", () => {
  it.each(["stale", "fresh"] as const)(
    "rejects a start with a %s snapshot without waking a suspended host",
    async (snapshot) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedProviderThreadFixture({
          harness,
          value: 3987,
        });
        updateHost(harness.db, harness.hub, environment.hostId, {
          phase: "suspended",
          suspendedAt: Date.now(),
        });
        moveThreadStatus(harness.deps, {
          move: "run.started",
          threadId: thread.id,
        });
        const current = getThread(harness.db, thread.id);
        expect(current?.status).toBe("active");
        if (current === null) throw new Error("Missing seeded thread");
        const readiness = vi
          .spyOn(queuedDispatch, "requestQueuedMachineReadiness")
          .mockImplementation(() => {});

        await expect(
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            thread: snapshot === "stale" ? thread : current,
            payload: { input: textInput("begin another turn"), mode: "start" },
          }),
        ).rejects.toMatchObject({
          status: 409,
          body: {
            code: "thread_not_writable",
            details: { reason: "already_active" },
          },
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
        expect(readiness).not.toHaveBeenCalled();
      });
    },
  );

  it("keeps the host wait for queue-if-active after a stale idle snapshot", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedProviderThreadFixture({
        harness,
        value: 3988,
      });
      updateHost(harness.db, harness.hub, environment.hostId, {
        phase: "suspended",
        suspendedAt: Date.now(),
      });
      moveThreadStatus(harness.deps, {
        move: "run.started",
        threadId: thread.id,
      });
      const readiness = vi
        .spyOn(queuedDispatch, "requestQueuedMachineReadiness")
        .mockImplementation(() => {});

      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          thread,
          payload: {
            input: textInput("follow up later"),
            mode: "queue-if-active",
          },
        }),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "host-offline" } },
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
      expect(readiness).toHaveBeenCalledWith(harness.deps, environment.hostId);
    });
  });
});

describe("startup queue waits", () => {
  it("steers provisioning input into the first turn in queue order", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedProviderThreadFixture({
        harness,
        status: "starting",
        value: 69,
      });
      for (const text of [
        "first provisioning steer",
        "second provisioning steer",
      ]) {
        await expect(
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            payload: {
              input: textInput(text),
              mode: "steer-if-active",
            },
            thread,
          }),
        ).resolves.toMatchObject({
          delivery: "queued",
          queuedMessage: { waitingOn: { kind: "provisioning" } },
        });
      }

      await runQueuedMessageDispatch(harness.deps, {
        kind: "workspace-ready",
        threadId: thread.id,
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { waitingOn: JSON.stringify({ kind: "provisioning" }) },
        { waitingOn: JSON.stringify({ kind: "provisioning" }) },
      ]);

      moveThreadStatus(harness.deps, {
        move: "run.started",
        threadId: thread.id,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-69",
        threadId: thread.id,
        turnId: "turn-send-dispatch-69",
      });
      await runQueuedMessageDispatch(harness.deps, {
        kind: "turn-started",
        threadId: thread.id,
      });

      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toMatchObject([
        {
          input: textInput("first provisioning steer"),
          target: {
            mode: "auto",
            expectedTurnId: "turn-send-dispatch-69",
            interrupt: true,
          },
        },
        {
          input: textInput("second provisioning steer"),
          target: {
            mode: "auto",
            expectedTurnId: "turn-send-dispatch-69",
            interrupt: true,
          },
        },
      ]);
    });
  });

  it("keeps an explicitly steered queued row parked during provisioning", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "starting",
        value: 70,
      });
      const queued = seedQueuedMessage(harness.deps, {
        content: textInput("steer this queued row when ready"),
        threadId: thread.id,
        waitingOn: { kind: "thread-busy" },
      });

      await expect(
        sendQueuedMessageNow(harness.deps, {
          mode: "steer",
          queuedMessageId: queued.id,
          threadId: thread.id,
        }),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: {
          id: queued.id,
          waitingOn: { kind: "provisioning" },
        },
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        {
          id: queued.id,
          waitingOn: JSON.stringify({ kind: "provisioning" }),
        },
      ]);
    });
  });

  it("starts a new turn when startup settles before its queued wake", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "idle",
        value: 66,
      });
      seedQueuedMessage(harness.deps, {
        content: textInput("follow-up after startup settled"),
        threadId: thread.id,
        waitingOn: { kind: "turn-starting" },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });

      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([
        expect.objectContaining({
          input: textInput("follow-up after startup settled"),
          target: { mode: "auto", expectedTurnId: null, interrupt: true },
        }),
      ]);
    });
  });

  it.each([
    ["archive", "archived"],
    ["delete", "deleted"],
  ] as const)(
    "does not queue an ordinary follow-up after %s wins before admission",
    async (operation, reason) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedProviderThreadFixture({
          harness,
          status: "active",
          value: operation === "archive" ? 63 : 64,
        });
        if (operation === "archive") {
          archiveThread(harness.db, harness.hub, thread.id);
        } else {
          markThreadDeleted(harness.db, harness.hub, {
            threadId: thread.id,
          });
        }

        await expect(
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            payload: {
              input: textInput(`follow-up after ${operation}`),
              mode: "steer",
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
            },
            thread,
          }),
        ).rejects.toMatchObject({
          body: {
            code: "thread_not_writable",
            details: { reason },
          },
          status: 409,
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      });
    },
  );

  it.each([
    ["archive", "archived"],
    ["delete", "deleted"],
  ] as const)(
    "does not queue a scheduled send when %s wins during preparation",
    async (operation, reason) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedProviderThreadFixture({
          harness,
          status: "idle",
          value: operation === "archive" ? 168 : 169,
        });
        const build = threadCommands.buildExecutionOptions;
        vi.spyOn(threadCommands, "buildExecutionOptions").mockImplementation(
          async (...args) => {
            if (operation === "archive") {
              archiveThread(harness.db, harness.hub, thread.id);
            } else {
              markThreadDeleted(harness.db, harness.hub, {
                threadId: thread.id,
              });
            }
            return build(...args);
          },
        );
        const notifyThread = vi.spyOn(harness.hub, "notifyThread");

        await expect(
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            payload: {
              input: textInput(`scheduled send racing ${operation}`),
              mode: "auto",
              sendAt: Date.now() + 60 * 60_000,
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
            },
            thread,
          }),
        ).rejects.toMatchObject({
          body: {
            code: "thread_not_writable",
            details: { reason },
          },
          status: 409,
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
        expect(notifyThread).not.toHaveBeenCalledWith(thread.id, [
          "queue-changed",
        ]);
      });
    },
  );

  it("rejects a steer when the thread fails during startup admission", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 67,
      });
      vi.spyOn(threadEvents, "getActiveTurnId").mockImplementationOnce(() => {
        moveThreadStatus(harness.deps, {
          move: "run.failed",
          threadId: thread.id,
        });
        return null;
      });

      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: {
            input: textInput("do not strand this steer"),
            mode: "steer",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          },
          thread,
        }),
      ).rejects.toMatchObject({
        body: {
          code: "thread_not_writable",
          details: { reason: "errored", threadStatus: "error" },
        },
        status: 409,
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("starts a turn when steer-if-active observes a startup failure", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 68,
      });
      const input = textInput("recover this send as a new turn");
      vi.spyOn(threadEvents, "getActiveTurnId").mockImplementationOnce(() => {
        moveThreadStatus(harness.deps, {
          move: "run.failed",
          threadId: thread.id,
        });
        return null;
      });

      const sent = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input,
          mode: "steer-if-active",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread,
      });
      expect(sent).toEqual({
        ok: true,
        delivery: "sent",
        messageSequence: latestClientTurnRequestSequence(harness, thread.id),
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([
        expect.objectContaining({
          input,
          target: { mode: "auto", expectedTurnId: null, interrupt: true },
        }),
      ]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("keeps a failed grouped sibling out of the automatic turn-start send", async () => {
    await withTestHarness(async (harness) => {
      const { sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 66,
      });
      const lead = seedQueuedMessage(harness.deps, {
        content: textInput("clean turn-starting lead"),
        threadId: thread.id,
        waitingOn: { kind: "turn-starting" },
      });
      const failed = seedQueuedMessage(harness.deps, {
        content: textInput("failed scheduled sibling"),
        threadId: thread.id,
        waitingOn: { kind: "time" },
        sendAt: Date.now() - 1_000,
      });
      setQueuedThreadMessageFailureReason(harness.db, harness.hub, {
        id: failed.id,
        threadId: thread.id,
        failureReason: "Terminal failure",
        now: Date.now(),
        retryDelaysMs: [],
      });
      setQueuedThreadMessageGroupBoundary({
        db: harness.db,
        notifier: harness.hub,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: [lead.id, failed.id],
        groupBoundaryQueuedMessageId: failed.id,
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: thread.id,
              event: {
                type: "turn/started",
                threadId: thread.id,
                providerThreadId: "provider-send-dispatch-66",
                scope: turnScope("turn-failed-group"),
              },
            },
          ]),
        }),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
      ).toEqual([lead.id, failed.id]);
    });
  });

  it("parks a steer until turn/started and then steers it into that turn", async () => {
    await withTestHarness(async (harness) => {
      const { sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 6,
      });
      const pluginInput = textInput("plugin-held lead");
      const input = textInput("steer when ready");
      const secondInput = textInput("also steer when ready");
      const pluginHeld = seedQueuedMessage(harness.deps, {
        content: pluginInput,
        threadId: thread.id,
        waitingOn: {
          kind: "plugin",
          pluginId: "limiter",
          reason: "At capacity",
        },
      });
      const queueChangedInTransactions: boolean[] = [];
      const notifyThread = harness.hub.notifyThread.bind(harness.hub);
      vi.spyOn(harness.hub, "notifyThread").mockImplementation(
        (threadId, changes, metadata) => {
          if (changes.includes("queue-changed")) {
            queueChangedInTransactions.push(harness.db.$client.inTransaction);
          }
          notifyThread(threadId, changes, metadata);
        },
      );

      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: {
            input,
            mode: "steer",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          },
          thread,
        }),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "turn-starting" } },
      });
      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: {
            input: secondInput,
            mode: "auto",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          },
          thread,
        }),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "turn-starting" } },
      });
      expect(queueChangedInTransactions).toEqual([false, false]);
      const queued = listQueuedThreadMessages(harness.db, thread.id);
      setQueuedThreadMessageGroupBoundary({
        db: harness.db,
        notifier: harness.deps.hub,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: [pluginHeld.id, queued[1]!.id],
        groupBoundaryQueuedMessageId: queued[1]!.id,
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);

      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) => ({
          content: JSON.parse(row.content),
          waitingOn: JSON.parse(row.waitingOn!),
        })),
      ).toEqual([
        {
          content: pluginInput,
          waitingOn: {
            kind: "plugin",
            pluginId: "limiter",
            reason: "At capacity",
          },
        },
        { content: input, waitingOn: { kind: "turn-starting" } },
        { content: secondInput, waitingOn: { kind: "turn-starting" } },
      ]);
      const busy = seedQueuedMessage(harness.deps, {
        content: textInput("wait for idle"),
        threadId: thread.id,
        waitingOn: { kind: "thread-busy" },
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: thread.id,
              event: {
                type: "turn/started",
                threadId: thread.id,
                providerThreadId: "provider-send-dispatch-6",
                scope: turnScope("turn-ready"),
              },
            },
          ]),
        }),
      });
      expect(response.status).toBe(200);

      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toHaveLength(2);
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([
        expect.objectContaining({
          inputGroups: [pluginInput, input],
          target: {
            mode: "auto",
            expectedTurnId: "turn-ready",
            interrupt: true,
          },
        }),
        expect.objectContaining({
          input: secondInput,
          target: {
            mode: "auto",
            expectedTurnId: "turn-ready",
            interrupt: true,
          },
        }),
      ]);
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
      ).toEqual([busy.id]);
      expect(
        JSON.parse(
          listQueuedThreadMessages(harness.db, thread.id)[0]!.waitingOn!,
        ),
      ).toEqual({ kind: "thread-busy" });

      vi.spyOn(threadEvents, "getActiveTurnId").mockReturnValueOnce(null);
      const sent = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("send after the wake scan"),
          mode: "steer",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread,
      });
      expect(sent).toEqual({
        ok: true,
        delivery: "sent",
        messageSequence: latestClientTurnRequestSequence(harness, thread.id),
      });
    });
  });

  it("parks a parent system notice with its taxonomy while a turn starts", async () => {
    await withTestHarness(async (harness) => {
      const { sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 62,
      });
      const input = textInput("child finished");

      await expect(
        queueParentSystemMessage(harness.deps, {
          input,
          parentThreadId: thread.id,
          systemMessageKind: "child-completed",
          systemMessageSubject: {
            kind: "thread",
            threadId: "child-1",
            threadName: "Child",
          },
        }),
      ).resolves.toBe(true);

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      const parked = listQueuedThreadMessages(harness.db, thread.id)[0]!;
      expect(JSON.parse(parked.content)).toEqual(input);
      expect(JSON.parse(parked.waitingOn!)).toEqual({
        kind: "turn-starting",
      });
      expect(JSON.parse(parked.systemNotice!)).toEqual({
        kind: "child-completed",
        subject: {
          kind: "thread",
          threadId: "child-1",
          threadName: "Child",
        },
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: thread.id,
              event: {
                type: "turn/started",
                threadId: thread.id,
                providerThreadId: "provider-send-dispatch-62",
                scope: turnScope("turn-system-notice-ready"),
              },
            },
          ]),
        }),
      });
      expect(response.status).toBe(200);

      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toHaveLength(1);
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([
        expect.objectContaining({
          input,
          target: {
            mode: "auto",
            expectedTurnId: "turn-system-notice-ready",
            interrupt: false,
          },
        }),
      ]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);

      vi.spyOn(threadEvents, "getActiveTurnId").mockReturnValueOnce(null);
      await expect(
        queueParentSystemMessage(harness.deps, {
          input,
          parentThreadId: thread.id,
          systemMessageKind: "child-completed",
          systemMessageSubject: {
            kind: "thread",
            threadId: "child-2",
            threadName: "Other child",
          },
        }),
      ).resolves.toBe(true);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(0);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(2);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id)[1],
      ).toMatchObject({
        target: {
          mode: "auto",
          expectedTurnId: "turn-system-notice-ready",
          interrupt: false,
        },
      });
    });
  });

  it("sends to an idle thread while a plugin's question card is still open", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "idle",
        value: 66,
      });
      const pending = harness.deps.pendingInteractions.requestPluginInteraction(
        {
          pluginId: "ask-user-question",
          threadId: thread.id,
          rendererId: "ask-user-question",
          title: "Which database?",
          payload: {},
          presentation: {
            label: { pending: "Asking a question", completed: "Asked" },
            icon: { glyph: "MessageQuestion" },
          },
          describeSubmission: null,
          timeoutMs: 10_000,
          owner: { pluginId: "ask-user-question" },
        },
      );
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      expect(interaction).toMatchObject({ turnId: null, status: "pending" });

      const sent = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("carry on without waiting for the card"),
          mode: "auto",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread,
      });
      expect(sent).toEqual({
        ok: true,
        delivery: "sent",
        messageSequence: latestClientTurnRequestSequence(harness, thread.id),
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(
        harness.deps.pendingInteractions.getThreadInteraction({
          threadId: thread.id,
          interactionId: interaction!.id,
        }),
      ).toMatchObject({ status: "pending" });

      harness.deps.pendingInteractions.cancelPluginInteraction({
        threadId: thread.id,
        interactionId: interaction!.id,
        reason: "user",
      });
      await expect(pending).resolves.toMatchObject({ outcome: "cancelled" });
    });
  });

  it("does not queue a parent notice when archive wins during preparation", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 65,
      });

      const delivered = queueParentSystemMessage(harness.deps, {
        input: textInput("child finished after archive"),
        parentThreadId: thread.id,
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
      archiveThread(harness.db, harness.hub, thread.id);

      await expect(delivered).resolves.toBe(false);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });
});

describe("turn submit failure settlement", () => {
  it("records a terminal rejection for the failed client request", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 7,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-7",
        sequence: 3,
        threadId: thread.id,
        turnId: "turn-active",
      });
      const activeThread = getThread(harness.db, thread.id);
      if (!activeThread) throw new Error("Expected an active thread");

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("failed steer"),
          mode: "steer",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread: activeThread,
        trigger: "user",
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) =>
          candidate.command.type === "turn.submit" &&
          candidate.command.threadId === thread.id,
      );
      if (queued.command.type !== "turn.submit") {
        throw new Error("Expected a turn.submit command");
      }
      await reportQueuedCommandError(harness, queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "No active turn to steer",
      });

      const rejection = listEvents(harness.db, {
        threadId: thread.id,
      }).find((event) => event.type === "client/turn/rejected");
      expect(rejection).toBeDefined();
      expect(JSON.parse(rejection?.data ?? "{}")).toEqual({
        requestId: queued.command.requestId,
        reason: "provider_rpc_error",
        message: "No active turn to steer",
      });
    });
  });

  it("records a rejection after the target turn completes", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 8,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-8",
        sequence: 3,
        threadId: thread.id,
        turnId: "turn-active",
      });
      const activeThread = getThread(harness.db, thread.id);
      if (!activeThread) throw new Error("Expected an active thread");

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("late failed steer"),
          mode: "steer",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread: activeThread,
        trigger: "user",
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) =>
          candidate.command.type === "turn.submit" &&
          candidate.command.threadId === thread.id,
      );
      if (
        queued.command.type !== "turn.submit" ||
        queued.command.target.mode === "start" ||
        queued.command.target.expectedTurnId === null
      ) {
        throw new Error("Expected a turn.submit command with a target turn");
      }
      seedStoredEvent(harness.deps, {
        data: { status: "completed" },
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-8",
        scope: turnScope(queued.command.target.expectedTurnId),
        sequence: 100,
        threadId: thread.id,
        type: "turn/completed",
      });
      await reportQueuedCommandError(harness, queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "No active turn to steer",
      });

      const eventTypes = listEvents(harness.db, {
        threadId: thread.id,
      }).map((event) => event.type);
      expect(eventTypes).toContain("client/turn/rejected");
    });
  });

  it("does not reject an accepted client request", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 9,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-9",
        sequence: 3,
        threadId: thread.id,
        turnId: "turn-active",
      });
      const activeThread = getThread(harness.db, thread.id);
      if (!activeThread) throw new Error("Expected an active thread");

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("accepted steer"),
          mode: "steer",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread: activeThread,
        trigger: "user",
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) =>
          candidate.command.type === "turn.submit" &&
          candidate.command.threadId === thread.id,
      );
      if (queued.command.type !== "turn.submit") {
        throw new Error("Expected a turn.submit command");
      }
      await postProviderEvents(harness, sessionId, [
        {
          type: "turn/input/accepted",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-9",
          clientRequestId: queued.command.requestId,
          scope: turnScope("turn-active"),
        },
      ]);

      await reportQueuedCommandError(harness, queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "Response arrived after acceptance",
      });

      const eventTypes = listEvents(harness.db, {
        threadId: thread.id,
      }).map((event) => event.type);
      expect(eventTypes).not.toContain("client/turn/rejected");
      expect(eventTypes).not.toContain("system/error");
    });
  });
});

async function postProviderEvents(
  harness: TestAppHarness,
  sessionId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId: event.threadId, event })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

describe("unconfirmed steers", () => {
  async function steerIntoActiveTurn(harness: TestAppHarness, value: number) {
    const fixture = seedProviderThreadFixture({
      harness,
      status: "active",
      value,
    });
    seedTurnStarted(harness.deps, {
      environmentId: fixture.environment.id,
      providerThreadId: `provider-send-dispatch-${value}`,
      sequence: 3,
      threadId: fixture.thread.id,
      turnId: "turn-active",
    });
    const activeThread = getThread(harness.db, fixture.thread.id);
    if (!activeThread) throw new Error("Expected an active thread");
    await sendThreadMessage(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      environment: fixture.environment,
      payload: {
        input: textInput("steer while the provider is unresponsive"),
        mode: "steer",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread: activeThread,
      trigger: "user",
    });
    const queued = await waitForQueuedCommand(
      harness,
      (candidate) =>
        candidate.command.type === "turn.submit" &&
        candidate.command.threadId === fixture.thread.id,
    );
    if (queued.command.type !== "turn.submit") {
      throw new Error("Expected a turn.submit command");
    }
    await reportQueuedCommandError(harness, queued, {
      errorCode: "steer_unconfirmed",
      errorMessage:
        "The agent did not confirm the steer for turn turn-active before the request timed out",
    });
    return { ...fixture, requestId: queued.command.requestId };
  }

  it("keeps the turn running and accepts the steer when the provider confirms it late", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, sessionId, thread } = await steerIntoActiveTurn(
        harness,
        71,
      );

      expect(getThread(harness.db, thread.id)?.status).toBe("active");
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.type,
        ),
      ).not.toEqual(
        expect.arrayContaining(["client/turn/rejected", "system/error"]),
      );

      await postProviderEvents(harness, sessionId, [
        {
          type: "turn/input/accepted",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-71",
          scope: turnScope("turn-active"),
          clientRequestId: requestId,
        },
        {
          type: "turn/completed",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-71",
          scope: turnScope("turn-active"),
          status: "completed",
        },
      ]);

      const eventTypes = listEvents(harness.db, { threadId: thread.id }).map(
        (event) => event.type,
      );
      expect(eventTypes).not.toContain("client/turn/rejected");
      expect(eventTypes).not.toContain("system/error");
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });

  it("marks the steer failed without failing the thread when its turn ends unconfirmed", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, sessionId, thread } = await steerIntoActiveTurn(
        harness,
        72,
      );

      await postProviderEvents(harness, sessionId, [
        {
          type: "turn/completed",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-72",
          scope: turnScope("turn-active"),
          status: "completed",
        },
      ]);

      const events = listEvents(harness.db, { threadId: thread.id });
      const rejections = events.filter(
        (event) => event.type === "client/turn/rejected",
      );
      expect(rejections.map((event) => JSON.parse(event.data))).toEqual([
        {
          requestId,
          reason: "steer_unconfirmed",
          message: "The turn ended before the agent confirmed this steer",
        },
      ]);
      expect(events.some((event) => event.type === "system/error")).toBe(false);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });
});

describe("unconfirmed turn starts", () => {
  async function startTurnOnIdleThread(harness: TestAppHarness, value: number) {
    const fixture = seedProviderThreadFixture({ harness, value });
    await sendThreadMessage(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      environment: fixture.environment,
      payload: {
        input: textInput("start while the provider is unresponsive"),
        mode: "start",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread: fixture.thread,
      trigger: "user",
    });
    const queued = await waitForQueuedCommand(
      harness,
      (candidate) =>
        candidate.command.type === "turn.submit" &&
        candidate.command.threadId === fixture.thread.id,
    );
    if (queued.command.type !== "turn.submit") {
      throw new Error("Expected a turn.submit command");
    }
    await reportQueuedCommandError(harness, queued, {
      errorCode: "turn_start_unconfirmed",
      errorMessage: `The agent did not confirm the turn start for thread ${fixture.thread.id} before the request timed out`,
    });
    return { ...fixture, requestId: queued.command.requestId };
  }

  it("keeps the thread active and runs the turn when the provider starts it late", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, sessionId, thread } = await startTurnOnIdleThread(
        harness,
        81,
      );

      expect(getThread(harness.db, thread.id)?.status).toBe("active");
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.type,
        ),
      ).not.toEqual(
        expect.arrayContaining(["client/turn/rejected", "system/error"]),
      );

      await postProviderEvents(harness, sessionId, [
        {
          type: "turn/started",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-81",
          scope: turnScope("turn-late"),
        },
        {
          type: "turn/input/accepted",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-81",
          scope: turnScope("turn-late"),
          clientRequestId: requestId,
        },
        {
          type: "turn/completed",
          threadId: thread.id,
          providerThreadId: "provider-send-dispatch-81",
          scope: turnScope("turn-late"),
          status: "completed",
        },
      ]);

      const eventTypes = listEvents(harness.db, { threadId: thread.id }).map(
        (event) => event.type,
      );
      expect(eventTypes).not.toContain("client/turn/rejected");
      expect(eventTypes).not.toContain("system/error");
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });

  it.each([
    { code: "provider_process_exited", value: 82 },
    { code: "provider_turn_start_failed", value: 83 },
  ])(
    "marks the message failed when $code settles a turn that never started",
    async ({ code, value }) => {
      await withTestHarness(async (harness) => {
        const { requestId, sessionId, thread } = await startTurnOnIdleThread(
          harness,
          value,
        );

        await postProviderEvents(harness, sessionId, [
          {
            type: "system/error",
            threadId: thread.id,
            scope: threadScope(),
            code,
            message: "The provider lost the turn start",
          },
        ]);

        const events = listEvents(harness.db, { threadId: thread.id });
        expect(
          events
            .filter((event) => event.type === "client/turn/rejected")
            .map((event) => JSON.parse(event.data)),
        ).toEqual([
          {
            requestId,
            reason: "turn_start_unconfirmed",
            message: "The agent did not start a turn for this message",
          },
        ]);
        expect(
          events
            .filter((event) => event.type === "system/error")
            .map((event) => JSON.parse(event.data).code),
        ).toEqual([code]);
        expect(getThread(harness.db, thread.id)?.status).toBe("error");
      });
    },
  );
});

describe("idle cold-start activation", () => {
  it("activates an idle thread immediately when it does a cold thread.start", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedColdIdleThreadFixture({
        harness,
        value: 3,
      });

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: textInput("cold start from idle"),
          mode: "start",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread,
        trigger: "user",
      });

      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "active",
      });
      await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(1);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
    });
  });

  it("resumes provider continuity after an environment directory update", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedProviderThreadFixture({
        harness,
        value: 4,
      });
      const targetEnvironment = seedEnvironment(harness.deps, {
        hostId: environment.hostId,
        projectId: environment.projectId,
        path: "/tmp/send-dispatch-switched",
        status: "ready",
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-send-dispatch-4",
        sequence: 3,
        threadId: thread.id,
        turnId: "turn_before_switch",
      });
      const updateResult = await handleUpdateEnvironmentDirectoryToolCall(
        harness.deps,
        {
          currentEnvironment: environment,
          input: { path: targetEnvironment.path },
          thread,
          turnId: "turn_before_switch",
        },
      );
      expect(updateResult).toMatchObject({ success: true });
      expect(getThread(harness.db, thread.id)).toMatchObject({
        environmentId: targetEnvironment.id,
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: targetEnvironment.id,
        providerThreadId: `provider-send-dispatch-4`,
        sequence: 5,
        type: "turn/completed",
        scope: turnScope("turn_after_switch"),
        data: {
          providerThreadId: `provider-send-dispatch-4`,
          status: "completed",
        },
      });
      const switchedThread = getThread(harness.db, thread.id);
      if (!switchedThread) {
        throw new Error("Expected switched thread to exist");
      }

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment: targetEnvironment,
        payload: {
          input: textInput("start after switch"),
          mode: "start",
          model: "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        thread: switchedThread,
        trigger: "user",
      });

      await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "turn.submit" &&
          queued.command.threadId === thread.id,
      );
      const turnSubmitCommands = listQueuedThreadCommands(
        harness,
        "turn.submit",
        thread.id,
      );
      expect(turnSubmitCommands).toHaveLength(1);
      expect(turnSubmitCommands[0]).toMatchObject({
        type: "turn.submit",
        environmentId: targetEnvironment.id,
        resumeContext: {
          providerThreadId: "provider-send-dispatch-4",
          workspaceContext: {
            workspacePath: targetEnvironment.path,
          },
        },
      });
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
    });
  });
});

describe("session option selection dispatch", () => {
  async function submitOptionsAfter(
    harness: TestAppHarness,
    value: number,
    choose: (thread: Thread) => void,
  ) {
    const { thread } = seedProviderThreadFixture({ harness, value });
    threadEvents.appendThreadEvent(harness.deps, {
      threadId: thread.id,
      environmentId: thread.environmentId,
      type: "thread/extensionState/updated",
      scope: threadScope(),
      data: {
        providerThreadId: `provider-send-dispatch-${value}`,
        kind: "bb/session-options",
        payload: {
          options: [
            {
              type: "select",
              id: "mode",
              label: "Mode",
              value: "plan",
              values: [
                { id: "plan", label: "Plan" },
                { id: "build", label: "Build" },
              ],
            },
          ],
        },
      },
    });
    choose(thread);
    const queued = await createQueuedMessageForThread(harness.deps, {
      senderUserId: null,
      thread,
      payload: { input: textInput("next turn") },
    });
    await sendQueuedMessage(harness.deps, {
      claimPolicy: {
        kind: "automatic",
        isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
          harness.deps,
          { now: Date.now(), retryingFailure: false, thread },
        ),
        retryingFailure: false,
      },
      threadId: thread.id,
      queuedMessageId: queued.id,
      mode: "auto",
    });
    const commands = listQueuedThreadCommands(
      harness,
      "turn.submit",
      thread.id,
    );
    expect(commands).toHaveLength(1);
    const command = commands[0];
    return command?.type === "turn.submit" ? command.options : null;
  }

  it("sends a chosen session option with the next turn, and nothing when no choice is pending", async () => {
    await withTestHarness(async (harness) => {
      expect(
        await submitOptionsAfter(harness, 91, () => undefined),
      ).not.toHaveProperty("sessionOptions");
      expect(
        await submitOptionsAfter(harness, 92, (thread) =>
          applyThreadSessionOptionPatch(harness.deps, {
            thread,
            patch: { mode: "plan" },
          }),
        ),
      ).not.toHaveProperty("sessionOptions");
      expect(
        await submitOptionsAfter(harness, 93, (thread) =>
          applyThreadSessionOptionPatch(harness.deps, {
            thread,
            patch: { mode: "build" },
          }),
        ),
      ).toMatchObject({ sessionOptions: { mode: "build" } });
    });
  });
});

describe("service tier execution lifecycle", () => {
  it("dispatches a previously queued fast message at the default tier after fast is disabled", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        value: 82,
        serviceTier: "fast",
      });
      const queued = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        thread,
        payload: { input: textInput("queued fast turn"), serviceTier: "fast" },
      });
      expect(queued.serviceTier).toBe("fast");
      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        allowFastServiceTier: false,
      });

      await sendQueuedMessage(harness.deps, {
        claimPolicy: {
          kind: "automatic",
          isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
            harness.deps,
            { now: Date.now(), retryingFailure: false, thread },
          ),
          retryingFailure: false,
        },
        threadId: thread.id,
        queuedMessageId: queued.id,
        mode: "auto",
      });

      expect(
        threadEvents.getLastExecutionOptions(harness.deps, thread.id),
      ).toMatchObject({ serviceTier: "default" });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toContainEqual(
        expect.objectContaining({
          options: expect.objectContaining({ serviceTier: "default" }),
        }),
      );
    });
  });

  it.each(["fast", "default"] as const)(
    "uses an accepted direct %s choice as the next default",
    async (serviceTier) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedProviderThreadFixture({
          harness,
          value: 80,
          serviceTier: serviceTier === "fast" ? "default" : "fast",
        });
        await expect(
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            thread,
            payload: {
              input: textInput("change tier"),
              mode: "start",
              serviceTier,
            },
          }),
        ).resolves.toMatchObject({ delivery: "sent" });
        expect(
          threadEvents.getLastExecutionOptions(harness.deps, thread.id),
        ).toMatchObject({ serviceTier });
        await expect(
          buildExecutionOptions(harness.deps, {}, { threadId: thread.id }),
        ).resolves.toMatchObject({ serviceTier });
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toContainEqual(
          expect.objectContaining({
            options: expect.objectContaining({ serviceTier }),
          }),
        );
      });
    },
  );

  it.each(["next", "targeted"] as const)(
    "keeps queued choices separate until dispatch and preserves the next row with a competing %s claim",
    async (claim) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedProviderThreadFixture({
          harness,
          value: 81,
          status: "active",
          serviceTier: "fast",
        });
        const older = await createQueuedMessageForThread(harness.deps, {
          senderUserId: null,
          thread,
          payload: {
            input: textInput("older standard turn"),
            serviceTier: "default",
          },
        });
        const newer = await createQueuedMessageForThread(harness.deps, {
          senderUserId: null,
          thread,
          payload: { input: textInput("newer fast turn"), serviceTier: "fast" },
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
          { id: older.id, serviceTier: "default" },
          { id: newer.id, serviceTier: "fast" },
        ]);
        await expect(
          buildExecutionOptions(harness.deps, {}, { threadId: thread.id }),
        ).resolves.toMatchObject({ serviceTier: "fast" });
        const idle = moveThreadStatus(harness.deps, {
          move: "run.succeeded",
          threadId: thread.id,
        });
        if (!idle.applied)
          throw new Error("Expected the queued thread to become idle");
        const preparing = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        const prepare = threadCommands.prepareTurnSubmitCommandPayload;
        vi.spyOn(
          threadCommands,
          "prepareTurnSubmitCommandPayload",
        ).mockImplementationOnce(async (...args) => {
          preparing.resolve();
          await release.promise;
          return prepare(...args);
        });
        const sendAutomatically = (queuedMessageId: string) =>
          sendQueuedMessage(harness.deps, {
            claimPolicy: {
              kind: "automatic",
              isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
                harness.deps,
                {
                  now: Date.now(),
                  retryingFailure: false,
                  thread: idle.thread,
                },
              ),
              retryingFailure: false,
            },
            threadId: thread.id,
            queuedMessageId,
            mode: "auto",
          });
        const sending = sendAutomatically(older.id);
        try {
          await preparing.promise;
          if (claim === "next") {
            await runQueuedMessageDispatch(harness.deps, {
              kind: "thread-ready",
              threadId: thread.id,
            });
          } else {
            await sendAutomatically(newer.id);
          }
        } finally {
          release.resolve();
          await sending;
        }
        expect(
          threadEvents.getLastExecutionOptions(harness.deps, thread.id),
        ).toMatchObject({ serviceTier: "default" });
        await expect(
          buildExecutionOptions(harness.deps, {}, { threadId: thread.id }),
        ).resolves.toMatchObject({ serviceTier: "default" });
        await vi.waitFor(() => {
          expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject(
            [{ id: newer.id, serviceTier: "fast" }],
          );
        });
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toHaveLength(1);
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toContainEqual(
          expect.objectContaining({
            options: expect.objectContaining({ serviceTier: "default" }),
          }),
        );
      });
    },
  );

  it("snapshots a busy follow-up without changing the active tier", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        value: 83,
        status: "active",
        serviceTier: "fast",
      });
      const result = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        thread,
        payload: {
          input: textInput("wait for standard"),
          mode: "queue-if-active",
          serviceTier: "default",
        },
      });
      expect(result).toMatchObject({
        delivery: "queued",
        queuedMessage: { serviceTier: "default" },
      });
      expect(
        threadEvents.getLastExecutionOptions(harness.deps, thread.id),
      ).toMatchObject({ serviceTier: "fast" });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
    });
  });

  it("does not save a rejected default choice or consume its queued snapshot", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({
        harness,
        value: 82,
        serviceTier: "fast",
      });
      const queued = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        thread,
        payload: { input: textInput("standard turn"), serviceTier: "default" },
      });
      archiveThread(harness.db, harness.hub, thread.id);
      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          thread,
          payload: {
            input: textInput("rejected"),
            mode: "start",
            serviceTier: "default",
          },
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        sendQueuedMessageNow(harness.deps, {
          threadId: thread.id,
          queuedMessageId: queued.id,
          mode: "auto",
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        threadEvents.getLastExecutionOptions(harness.deps, thread.id),
      ).toMatchObject({ serviceTier: "fast" });
      expect(getQueuedThreadMessage(harness.db, queued.id)).toMatchObject({
        serviceTier: "default",
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
    });
  });
});

describe("concurrent idle dispatch regression", () => {
  it("retains every concurrent queue-mode send", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedProviderThreadFixture({ harness, value: 3716 });
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, (_, index) =>
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            thread,
            payload: {
              input: textInput(`concurrent message ${index}`),
              mode: "queue-if-active",
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
            },
          }),
        ),
      );
      expect(
        results.map((result) =>
          result.status === "rejected" ? String(result.reason) : result.status,
        ),
        `queued=${listQueuedThreadMessages(harness.db, thread.id).length}; commands=${listQueuedThreadCommands(harness, "turn.submit", thread.id).length}`,
      ).toEqual(Array.from({ length: 4 }, () => "fulfilled"));
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(3);
    });
  });
});

describe("competing turn refusals", () => {
  const competingTurnMessage = (threadId: string) =>
    `Refusing to start a competing turn for thread "${threadId}" while another turn is active or starting`;

  async function sendStartFromIdle(
    harness: TestAppHarness,
    fixture: IdleThreadFixture,
  ) {
    await sendThreadMessage(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      environment: fixture.environment,
      payload: {
        input: textInput("send while the daemon runs a turn"),
        mode: "start",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread: fixture.thread,
      trigger: "user",
    });
    expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
    const queued = await waitForQueuedCommand(
      harness,
      (candidate) =>
        candidate.command.type === "turn.submit" &&
        candidate.command.threadId === fixture.thread.id,
    );
    if (queued.command.type !== "turn.submit") {
      throw new Error("Expected a turn.submit command");
    }
    return { queued, requestId: queued.command.requestId };
  }

  it("keeps the thread active when the daemon refuses a competing turn while a root turn is running", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedProviderThreadFixture({
        harness,
        status: "idle",
        value: 61,
      });
      const { queued, requestId } = await sendStartFromIdle(harness, fixture);
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: "provider-send-dispatch-61",
        threadId: fixture.thread.id,
        turnId: "turn-unrequested",
      });

      await reportQueuedCommandError(harness, queued, {
        errorCode: "competing_turn",
        errorMessage: competingTurnMessage(fixture.thread.id),
      });

      const events = listEvents(harness.db, { threadId: fixture.thread.id });
      const rejection = events.find(
        (event) => event.type === "client/turn/rejected",
      );
      expect(JSON.parse(rejection?.data ?? "{}")).toEqual({
        requestId,
        reason: "competing_turn",
        message: competingTurnMessage(fixture.thread.id),
      });
      expect(events.some((event) => event.type === "system/error")).toBe(false);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");

      const completed = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: fixture.sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: fixture.thread.id,
              event: {
                type: "turn/completed",
                threadId: fixture.thread.id,
                providerThreadId: "provider-send-dispatch-61",
                scope: turnScope("turn-unrequested"),
                status: "completed",
              },
            },
          ]),
        }),
      });
      expect(completed.status, await completed.clone().text()).toBe(200);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("idle");
    });
  });

  function commandInput(
    name: string,
    source: "command" | "skill",
    origin: "builtin" | "project" | "user",
  ): PromptInput[] {
    const text = `/${name} the change`;
    return [
      {
        type: "text",
        text,
        mentions: [
          {
            start: 0,
            end: name.length + 1,
            resource: {
              kind: "command",
              trigger: "/",
              name,
              source,
              origin,
              label: name,
              argumentHint: null,
            },
          },
        ],
      },
    ];
  }

  async function sendFromIdle(
    harness: TestAppHarness,
    fixture: IdleThreadFixture,
    args: { input: PromptInput[]; mode: SendMessageRequest["mode"] },
  ): Promise<void> {
    await sendThreadMessage(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      environment: fixture.environment,
      payload: {
        input: args.input,
        mode: args.mode,
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread: fixture.thread,
      trigger: "user",
    });
  }

  const sendsFromIdle: {
    name: string;
    joins: false | { interrupt: boolean };
    start: (
      harness: TestAppHarness,
      fixture: IdleThreadFixture,
    ) => Promise<void>;
  }[] = [
    {
      name: "an auto send",
      joins: { interrupt: true },
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("auto"),
          mode: "auto",
        }),
    },
    {
      name: "a steer",
      joins: { interrupt: true },
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("steer"),
          mode: "steer",
        }),
    },
    {
      name: "a steer-if-active send",
      joins: { interrupt: true },
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("steer if active"),
          mode: "steer-if-active",
        }),
    },
    {
      name: "a steer-if-supported send",
      joins: { interrupt: false },
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("steer if supported"),
          mode: "steer-if-supported",
        }),
    },
    {
      name: "an explicit start",
      joins: false,
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("start"),
          mode: "start",
        }),
    },
    {
      name: "a queue-if-active send",
      joins: { interrupt: true },
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: textInput("queue if active"),
          mode: "queue-if-active",
        }),
    },
    {
      name: "a plan request",
      joins: false,
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: commandInput("plan", "command", "builtin"),
          mode: "auto",
        }),
    },
    {
      name: "a goal command",
      joins: false,
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: commandInput("goal", "command", "builtin"),
          mode: "auto",
        }),
    },
    {
      name: "a project command",
      joins: false,
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: commandInput("review", "command", "project"),
          mode: "steer",
        }),
    },
    {
      name: "a skill invocation",
      joins: false,
      start: (harness, fixture) =>
        sendFromIdle(harness, fixture, {
          input: commandInput("deslop", "skill", "user"),
          mode: "auto",
        }),
    },
    {
      name: "manual compaction",
      joins: false,
      start: (harness, fixture) =>
        compactThreadContext(harness.deps, fixture.thread, null),
    },
    {
      name: "a retry of a failed turn",
      joins: false,
      start: async (harness, fixture) => {
        for (const type of ["run.started", "run.failed"] as const) {
          moveThreadStatus(harness.deps, {
            move: type,
            threadId: fixture.thread.id,
          });
        }
        await retryFailedTurn(harness.deps, {
          thread: getThread(harness.db, fixture.thread.id)!,
          request: retryTurnRequestSchema.parse({}),
        });
      },
    },
    {
      name: "a queued message the queue drains",
      joins: { interrupt: true },
      start: async (harness, fixture) => {
        seedQueuedMessage(harness.deps, {
          threadId: fixture.thread.id,
          content: textInput("queued"),
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: fixture.thread.id,
        });
      },
    },
  ];

  it.each(
    sendsFromIdle.map((entry, index) => [entry.name, entry, index] as const),
  )(
    "sends %s from an idle thread so that it joins a turn the agent started only when it is a plain message",
    async (_name, entry, index) => {
      await withTestHarness(async (harness) => {
        const value = 70 + index;
        const fixture = seedProviderThreadFixture({
          harness,
          status: "idle",
          value,
        });
        await entry.start(harness, fixture);
        const queued = await waitForQueuedCommand(
          harness,
          (candidate) =>
            candidate.command.type === "turn.submit" &&
            candidate.command.threadId === fixture.thread.id,
        );
        if (queued.command.type !== "turn.submit") {
          throw new Error("Expected a turn.submit command");
        }
        if (entry.joins !== false) {
          expect(queued.command.target).toEqual({
            mode: "auto",
            expectedTurnId: null,
            interrupt: entry.joins.interrupt,
          });
          return;
        }
        expect(queued.command.target).toEqual({ mode: "start" });
        const { requestId } = queued.command;
        seedTurnStarted(harness.deps, {
          environmentId: fixture.environment.id,
          providerThreadId: `provider-send-dispatch-${value}`,
          threadId: fixture.thread.id,
          turnId: "turn-the-agent-started",
        });

        await reportQueuedCommandError(harness, queued, {
          errorCode: "competing_turn",
          errorMessage: competingTurnMessage(fixture.thread.id),
        });

        expect(
          listEvents(harness.db, { threadId: fixture.thread.id })
            .filter((event) => event.type === "client/turn/rejected")
            .map((event) => JSON.parse(event.data)),
        ).toEqual([
          expect.objectContaining({ requestId, reason: "competing_turn" }),
        ]);
        expect(
          listQueuedThreadCommands(harness, "turn.submit", fixture.thread.id),
        ).toEqual([]);
        expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      });
    },
  );

  it("fails the run when a competing-turn refusal arrives without a running root turn", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedProviderThreadFixture({
        harness,
        status: "idle",
        value: 62,
      });
      const { queued } = await sendStartFromIdle(harness, fixture);

      await reportQueuedCommandError(harness, queued, {
        errorCode: "competing_turn",
        errorMessage: competingTurnMessage(fixture.thread.id),
      });

      const events = listEvents(harness.db, { threadId: fixture.thread.id });
      expect(
        events.some((event) => event.type === "client/turn/rejected"),
      ).toBe(true);
      expect(events.some((event) => event.type === "system/error")).toBe(true);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
    });
  });

  it("still fails the run for other refusals while a root turn is stored", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedProviderThreadFixture({
        harness,
        status: "idle",
        value: 63,
      });
      const { queued } = await sendStartFromIdle(harness, fixture);
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: "provider-send-dispatch-63",
        threadId: fixture.thread.id,
        turnId: "turn-unrequested",
      });

      await reportQueuedCommandError(harness, queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "Provider rejected the turn",
      });

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
    });
  });
});

describe("turn held open for background work", () => {
  async function postTurnEvents(
    harness: TestAppHarness,
    args: {
      events: ThreadEvent[];
      sessionId: string;
      threadId: string;
    },
  ): Promise<void> {
    const response = await harness.app.request("/internal/session/events", {
      method: "POST",
      headers: internalAuthHeaders(harness),
      body: JSON.stringify({
        sessionId: args.sessionId,
        eventGroups: groupHostDaemonEvents(
          args.events.map((event) => ({ threadId: args.threadId, event })),
        ),
      }),
    });
    expect(response.status).toBe(200);
  }

  function mainRunEvent(
    threadId: string,
    state: "idle" | "running",
  ): ThreadEvent {
    return {
      type: "turn/mainRun/updated",
      threadId,
      providerThreadId: "provider-send-dispatch-40",
      scope: turnScope("turn-held"),
      state,
    };
  }

  function queueIfActive(
    harness: TestAppHarness,
    thread: Thread,
    text: string,
  ) {
    return acceptThreadSendRequest(harness.deps, {
      senderUserId: null,
      payload: {
        input: textInput(text),
        mode: "queue-if-active",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread,
    });
  }

  it("queues while the main run works and delivers once only background work holds the turn", async () => {
    await withTestHarness(async (harness) => {
      const { sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 40,
      });
      await postTurnEvents(harness, {
        sessionId,
        threadId: thread.id,
        events: [
          {
            type: "turn/started",
            threadId: thread.id,
            providerThreadId: "provider-send-dispatch-40",
            scope: turnScope("turn-held"),
          },
        ],
      });

      await expect(
        queueIfActive(harness, thread, "while working"),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "thread-busy" } },
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);

      await postTurnEvents(harness, {
        sessionId,
        threadId: thread.id,
        events: [mainRunEvent(thread.id, "idle")],
      });
      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toEqual([
          expect.objectContaining({
            input: textInput("while working"),
            target: {
              mode: "auto",
              expectedTurnId: "turn-held",
              interrupt: true,
            },
          }),
        ]);
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(getThread(harness.db, thread.id)?.status).toBe("active");

      const sent = await queueIfActive(
        harness,
        thread,
        "while only agents run",
      );
      expect(sent).toEqual({
        ok: true,
        delivery: "sent",
        messageSequence: latestClientTurnRequestSequence(harness, thread.id),
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id).at(-1),
      ).toMatchObject({
        input: textInput("while only agents run"),
        target: { mode: "steer", expectedTurnId: "turn-held", interrupt: true },
      });

      await postTurnEvents(harness, {
        sessionId,
        threadId: thread.id,
        events: [mainRunEvent(thread.id, "running")],
      });
      await expect(
        queueIfActive(harness, thread, "after the main run resumed"),
      ).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "thread-busy" } },
      });
    });
  });

  it("delivers a message queued while only background work holds the turn", async () => {
    await withTestHarness(async (harness) => {
      const { sessionId, thread } = seedProviderThreadFixture({
        harness,
        status: "active",
        value: 40,
      });
      const idleWake = vi
        .spyOn(queuedDispatch, "runQueuedMessageDispatch")
        .mockResolvedValue(undefined);
      await postTurnEvents(harness, {
        sessionId,
        threadId: thread.id,
        events: [
          {
            type: "turn/started",
            threadId: thread.id,
            providerThreadId: "provider-send-dispatch-40",
            scope: turnScope("turn-held"),
          },
          mainRunEvent(thread.id, "idle"),
        ],
      });
      await vi.waitFor(() => {
        expect(idleWake).toHaveBeenCalledWith(expect.anything(), {
          kind: "thread-ready",
          threadId: thread.id,
        });
      });
      idleWake.mockRestore();

      const queued = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        thread,
        payload: { input: textInput("queued while held") },
      });
      expect(queued.waitingOn).toEqual({ kind: "thread-busy" });
      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toEqual([
          expect.objectContaining({
            input: textInput("queued while held"),
            target: {
              mode: "auto",
              expectedTurnId: "turn-held",
              interrupt: true,
            },
          }),
        ]);
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });
});

describe("a turn request in flight when a turn ends", () => {
  interface FakeDaemon {
    activeTurnId: string | null;
    providerThreadId: string;
    sessionId: string;
    startedTurns: number;
    threadId: string;
  }

  function activeThreadWithTurn(harness: TestAppHarness, value: number) {
    const fixture = seedProviderThreadFixture({
      harness,
      status: "active",
      value,
    });
    const providerThreadId = `provider-send-dispatch-${value}`;
    seedTurnStarted(harness.deps, {
      environmentId: fixture.environment.id,
      providerThreadId,
      sequence: 3,
      threadId: fixture.thread.id,
      turnId: "turn-1",
    });
    const daemon: FakeDaemon = {
      activeTurnId: "turn-1",
      providerThreadId,
      sessionId: fixture.sessionId,
      startedTurns: 1,
      threadId: fixture.thread.id,
    };
    return { daemon, threadId: fixture.thread.id };
  }

  function idleThread(harness: TestAppHarness, value: number) {
    const fixture = seedProviderThreadFixture({ harness, value });
    const daemon: FakeDaemon = {
      activeTurnId: null,
      providerThreadId: `provider-send-dispatch-${value}`,
      sessionId: fixture.sessionId,
      startedTurns: 0,
      threadId: fixture.thread.id,
    };
    return { daemon, threadId: fixture.thread.id };
  }

  async function runProviderInitiatedTurn(
    harness: TestAppHarness,
    daemon: FakeDaemon,
  ) {
    daemon.startedTurns += 1;
    daemon.activeTurnId = `turn-${daemon.startedTurns}`;
    await postProviderEvents(harness, daemon.sessionId, [
      {
        type: "turn/started",
        threadId: daemon.threadId,
        providerThreadId: daemon.providerThreadId,
        scope: turnScope(daemon.activeTurnId),
      },
    ]);
    await completeTurn(harness, daemon);
  }

  async function send(
    harness: TestAppHarness,
    threadId: string,
    text: string,
    mode: "auto" | "steer" | "steer-if-supported",
  ) {
    const thread = getThread(harness.db, threadId);
    if (!thread) throw new Error("Expected the thread");
    return acceptThreadSendRequest(harness.deps, {
      senderUserId: null,
      payload: {
        input: textInput(text),
        mode,
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread,
    });
  }

  async function heldSubmit(
    harness: TestAppHarness,
    threadId: string,
    text: string,
  ) {
    const queued = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "turn.submit" &&
        command.threadId === threadId &&
        JSON.stringify(command.input).includes(text),
    );
    if (queued.command.type !== "turn.submit") {
      throw new Error("Expected a turn.submit command");
    }
    return { queued, command: queued.command };
  }

  async function completeTurn(harness: TestAppHarness, daemon: FakeDaemon) {
    const turnId = daemon.activeTurnId;
    if (turnId === null) throw new Error("Expected a running turn");
    daemon.activeTurnId = null;
    await postProviderEvents(harness, daemon.sessionId, [
      {
        type: "turn/completed",
        threadId: daemon.threadId,
        providerThreadId: daemon.providerThreadId,
        scope: turnScope(turnId),
        status: "completed",
      },
    ]);
  }

  async function acceptInto(
    harness: TestAppHarness,
    daemon: FakeDaemon,
    requestId: string,
  ) {
    const turnId = daemon.activeTurnId;
    if (turnId === null) throw new Error("Expected a running turn");
    await postProviderEvents(harness, daemon.sessionId, [
      {
        type: "turn/input/accepted",
        threadId: daemon.threadId,
        providerThreadId: daemon.providerThreadId,
        scope: turnScope(turnId),
        clientRequestId: requestId,
      },
    ]);
  }

  async function deliverLikeDaemon(
    harness: TestAppHarness,
    daemon: FakeDaemon,
    held: Awaited<ReturnType<typeof heldSubmit>>,
  ) {
    if (held.command.target.mode === "start" && daemon.activeTurnId !== null) {
      await reportQueuedCommandError(harness, held.queued, {
        errorCode: "competing_turn",
        errorMessage: `Refusing to start a competing turn for thread "${daemon.threadId}" while another turn is active or starting`,
      });
      return;
    }
    if (daemon.activeTurnId === null) {
      daemon.startedTurns += 1;
      daemon.activeTurnId = `turn-${daemon.startedTurns}`;
      await postProviderEvents(harness, daemon.sessionId, [
        {
          type: "turn/started",
          threadId: daemon.threadId,
          providerThreadId: daemon.providerThreadId,
          scope: turnScope(daemon.activeTurnId),
        },
      ]);
    }
    await acceptInto(harness, daemon, held.command.requestId);
    await reportQueuedCommandSuccess(harness, held.queued, {
      trace: { spans: [] },
    });
  }

  function deliveryOutcomes(harness: TestAppHarness, threadId: string) {
    const events = listEvents(harness.db, { threadId });
    return events.flatMap((event) => {
      if (
        event.type !== "client/turn/requested" ||
        !/steer A|start A|send B/.test(event.data)
      ) {
        return [];
      }
      const { requestId } = JSON.parse(event.data);
      const terminal = events.filter(
        (candidate) =>
          (candidate.type === "turn/input/accepted" &&
            JSON.parse(candidate.data).clientRequestId === requestId) ||
          (candidate.type === "client/turn/rejected" &&
            JSON.parse(candidate.data).requestId === requestId),
      );
      return [
        {
          input: JSON.parse(event.data).input,
          outcomes: terminal.map((candidate) =>
            candidate.type === "client/turn/rejected"
              ? `rejected:${JSON.parse(candidate.data).reason}`
              : "accepted",
          ),
        },
      ];
    });
  }

  async function expectHeldUntilRequestSettles(
    harness: TestAppHarness,
    threadId: string,
    text: string,
  ) {
    expect(getThread(harness.db, threadId)?.status).toBe("active");
    await expect(send(harness, threadId, text, "auto")).resolves.toMatchObject({
      delivery: "queued",
      queuedMessage: { waitingOn: { kind: "turn-starting" } },
    });
    expect(
      listQueuedThreadCommands(harness, "turn.submit", threadId).filter(
        (command) => JSON.stringify(command).includes(text),
      ),
    ).toEqual([]);
  }

  async function settleIdle(harness: TestAppHarness, threadId: string) {
    await vi.waitFor(() => {
      expect(getThread(harness.db, threadId)?.status).toBe("idle");
      expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
    });
  }

  async function steerAnsweredAfterItsTurnEnded(
    harness: TestAppHarness,
    value: number,
  ) {
    const { daemon, threadId } = activeThreadWithTurn(harness, value);
    await send(harness, threadId, "steer A", "steer");
    const steer = await heldSubmit(harness, threadId, "steer A");
    await completeTurn(harness, daemon);
    await reportQueuedCommandSuccess(harness, steer.queued, {
      trace: { spans: [] },
    });
    await vi.waitFor(() => {
      expect(getThread(harness.db, threadId)?.status).toBe("idle");
    });
    return { daemon, steer, threadId };
  }

  async function sweepUnreadSteers(harness: TestAppHarness, now: number) {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    try {
      await runPeriodicSweeps({
        ...harness.deps,
        pluginSchedules: harness.pluginService,
        plugins: harness.pluginService,
      });
    } finally {
      vi.useRealTimers();
    }
  }

  it("sends a steer again when the agent answered it after the turn ended and never read it", async () => {
    await withTestHarness(async (harness) => {
      const { steer, threadId } = await steerAnsweredAfterItsTurnEnded(
        harness,
        121,
      );

      await sweepUnreadSteers(
        harness,
        Date.now() + UNREAD_STEER_DEADLINE_MS / 2,
      );
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("steer A"), outcomes: [] },
      ]);

      await sweepUnreadSteers(
        harness,
        Date.now() + UNREAD_STEER_DEADLINE_MS * 2,
      );
      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", threadId).filter(
            (command) =>
              command.type === "turn.submit" &&
              command.requestId !== steer.command.requestId,
          ),
        ).toEqual([expect.objectContaining({ input: textInput("steer A") })]);
      });
      expect(deliveryOutcomes(harness, threadId)[0]).toEqual({
        input: textInput("steer A"),
        outcomes: ["rejected:returned_to_queue"],
      });
    });
  });

  it("delivers steers a failed turn never read in the next turn, whatever starts it", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 123);
      await send(harness, threadId, "steer A", "steer");
      const first = await heldSubmit(harness, threadId, "steer A");
      await reportQueuedCommandSuccess(harness, first.queued, {
        trace: { spans: [] },
      });
      daemon.activeTurnId = null;
      await postProviderEvents(harness, daemon.sessionId, [
        {
          type: "turn/completed",
          threadId,
          providerThreadId: daemon.providerThreadId,
          scope: turnScope("turn-1"),
          status: "failed",
          error: { message: "The agent process exited" },
        },
      ]);
      await vi.waitFor(() => {
        expect(getThread(harness.db, threadId)?.status).toBe("error");
        expect(listQueuedThreadMessages(harness.db, threadId)).toHaveLength(1);
      });

      await send(harness, threadId, "send B", "auto");
      const next = await heldSubmit(harness, threadId, "send B");
      await deliverLikeDaemon(harness, daemon, next);

      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", threadId).filter(
            (command) =>
              command.type === "turn.submit" &&
              command.requestId !== first.command.requestId &&
              JSON.stringify(command.input).includes("steer A"),
          ),
        ).toEqual([
          expect.objectContaining({
            target: expect.objectContaining({ expectedTurnId: "turn-2" }),
          }),
        ]);
      });
      expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
    });
  });

  it("does not send a steer again when the agent reads it in the turn after the one it aimed at", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, steer, threadId } = await steerAnsweredAfterItsTurnEnded(
        harness,
        122,
      );
      daemon.startedTurns += 1;
      daemon.activeTurnId = "turn-2";
      await postProviderEvents(harness, daemon.sessionId, [
        {
          type: "turn/started",
          threadId,
          providerThreadId: daemon.providerThreadId,
          scope: turnScope("turn-2"),
        },
      ]);
      await acceptInto(harness, daemon, steer.command.requestId);
      await completeTurn(harness, daemon);
      await settleIdle(harness, threadId);

      await sweepUnreadSteers(
        harness,
        Date.now() + UNREAD_STEER_DEADLINE_MS * 2,
      );

      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("steer A"), outcomes: ["accepted"] },
      ]);
      expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
    });
  });

  it.each(["auto", "steer"] as const)(
    "continues with the turn the daemon starts from a %s steer and steers the next send into it",
    async (mode) => {
      await withTestHarness(async (harness) => {
        const { daemon, threadId } = activeThreadWithTurn(
          harness,
          mode === "auto" ? 101 : 102,
        );
        await send(harness, threadId, "steer A", mode);
        const steer = await heldSubmit(harness, threadId, "steer A");

        await completeTurn(harness, daemon);
        await send(harness, threadId, "send B", "auto");
        await deliverLikeDaemon(harness, daemon, steer);
        const next = await heldSubmit(harness, threadId, "send B");
        await deliverLikeDaemon(harness, daemon, next);
        await completeTurn(harness, daemon);

        await settleIdle(harness, threadId);
        expect(deliveryOutcomes(harness, threadId)).toEqual([
          { input: textInput("steer A"), outcomes: ["accepted"] },
          { input: textInput("send B"), outcomes: ["accepted"] },
        ]);
        expect(next.command.target).toEqual({
          mode: "auto",
          expectedTurnId: "turn-2",
          interrupt: true,
        });
        expect(daemon.startedTurns).toBe(2);
      });
    },
  );

  it.each([
    ["steer", true],
    ["auto", true],
    ["steer-if-supported", false],
  ] as const)(
    "tells the daemon whether a %s send into the running turn may interrupt it",
    async (mode, interrupt) => {
      await withTestHarness(async (harness) => {
        const { threadId } = activeThreadWithTurn(harness, 103);
        await send(harness, threadId, "join the turn", mode);
        const steer = await heldSubmit(harness, threadId, "join the turn");

        expect(steer.command.target).toEqual({
          mode: mode === "steer" ? "steer" : "auto",
          expectedTurnId: "turn-1",
          interrupt,
        });
      });
    },
  );

  async function reopenDaemonSession(
    harness: TestAppHarness,
    daemon: FakeDaemon,
    activeThreadIds: readonly string[],
  ) {
    const session = getSessionById(harness.db, { sessionId: daemon.sessionId });
    if (session === null) throw new Error("Expected the daemon session");
    const host = getHost(harness.db, session.hostId);
    if (host === null) throw new Error("Expected the daemon host");
    const response = await harness.app.request("/internal/session/open", {
      method: "POST",
      headers: internalAuthHeaders(harness, { hostId: host.id }),
      body: JSON.stringify({
        hostId: host.id,
        instanceId: session.instanceId,
        hostName: host.name,
        hasMachineCredential: false,
        platform: "darwin",
        dataDir: session.dataDir,
        localApiPort: null,
        protocolVersion: session.protocolVersion,
        activeThreads: activeThreadIds.map((threadId) => ({ threadId })),
        openThreadWork: [],
      }),
    });
    expect(response.status).toBe(201);
    const { sessionId } = (await response.json()) as { sessionId: string };
    daemon.sessionId = sessionId;
  }

  it("settles a turn whose completion was held when the server restarted", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 120);
      await send(harness, threadId, "steer A", "steer");
      await heldSubmit(harness, threadId, "steer A");
      await completeTurn(harness, daemon);
      expect(getThread(harness.db, threadId)?.status).toBe("active");

      await expect(
        recoverThreadLifecyclesAfterRestart(harness.deps),
      ).resolves.toBe(1);
      expect(getThread(harness.db, threadId)?.status).toBe("idle");

      await reopenDaemonSession(harness, daemon, []);
      expect(getThread(harness.db, threadId)?.status).toBe("idle");
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        {
          input: textInput("steer A"),
          outcomes: ["rejected:steer_unconfirmed"],
        },
      ]);
      expect(
        listEvents(harness.db, { threadId }).filter(
          (event) => event.type === "system/error",
        ),
      ).toEqual([]);
    });
  });

  it("keeps the turn and the steer a restart cut off when the daemon still runs them", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 121);
      await send(harness, threadId, "steer A", "steer");
      const steer = await heldSubmit(harness, threadId, "steer A");

      await recoverThreadLifecyclesAfterRestart(harness.deps);
      await reopenDaemonSession(harness, daemon, [threadId]);
      expect(getThread(harness.db, threadId)?.status).toBe("active");

      await acceptInto(harness, daemon, steer.command.requestId);
      await completeTurn(harness, daemon);
      await settleIdle(harness, threadId);
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("steer A"), outcomes: ["accepted"] },
      ]);
    });
  });

  it("finishes the idle transition once a steer acknowledged into the ending turn settles", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 103);
      await send(harness, threadId, "steer A", "steer");
      const steer = await heldSubmit(harness, threadId, "steer A");

      await acceptInto(harness, daemon, steer.command.requestId);
      await completeTurn(harness, daemon);
      await expectHeldUntilRequestSettles(harness, threadId, "send B");

      await reportQueuedCommandSuccess(harness, steer.queued, {
        trace: { spans: [] },
      });
      const next = await heldSubmit(harness, threadId, "send B");
      expect(next.command.target).toEqual({
        mode: "auto",
        expectedTurnId: null,
        interrupt: true,
      });
      await deliverLikeDaemon(harness, daemon, next);
      await completeTurn(harness, daemon);

      await settleIdle(harness, threadId);
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("steer A"), outcomes: ["accepted"] },
        { input: textInput("send B"), outcomes: ["accepted"] },
      ]);
    });
  });

  it("redelivers a steer that missed every turn as the next turn", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 104);
      await send(harness, threadId, "steer A", "auto");
      const steer = await heldSubmit(harness, threadId, "steer A");

      await completeTurn(harness, daemon);
      await expectHeldUntilRequestSettles(harness, threadId, "send B");

      await reportQueuedCommandError(harness, steer.queued, {
        errorCode: "stale_turn",
        errorMessage: `Expected active turn turn-1 for thread ${threadId}, but active turn is none`,
      });
      const redelivered = await heldSubmit(harness, threadId, "steer A");
      expect(redelivered.command).toMatchObject({
        requestId: steer.command.requestId,
        target: { mode: "auto", expectedTurnId: null, interrupt: true },
      });
      expect(getThread(harness.db, threadId)?.status).toBe("active");
      await deliverLikeDaemon(harness, daemon, redelivered);
      const next = await heldSubmit(harness, threadId, "send B");
      expect(next.command.target).toEqual({
        mode: "auto",
        expectedTurnId: "turn-2",
        interrupt: true,
      });
      await deliverLikeDaemon(harness, daemon, next);
      await completeTurn(harness, daemon);

      await settleIdle(harness, threadId);
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("steer A"), outcomes: ["accepted"] },
        { input: textInput("send B"), outcomes: ["accepted"] },
      ]);
    });
  });

  it("rejects a steer that fails definitively after its turn ended and then delivers the next send as a new turn", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = activeThreadWithTurn(harness, 106);
      await send(harness, threadId, "steer A", "auto");
      const steer = await heldSubmit(harness, threadId, "steer A");

      await completeTurn(harness, daemon);
      await expectHeldUntilRequestSettles(harness, threadId, "send B");

      await reportQueuedCommandError(harness, steer.queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "The provider refused the steer",
      });
      const next = await heldSubmit(harness, threadId, "send B");
      expect(next.command.target).toEqual({
        mode: "auto",
        expectedTurnId: null,
        interrupt: true,
      });
      await deliverLikeDaemon(harness, daemon, next);
      await completeTurn(harness, daemon);

      await settleIdle(harness, threadId);
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        {
          input: textInput("steer A"),
          outcomes: ["rejected:provider_rpc_error"],
        },
        { input: textInput("send B"), outcomes: ["accepted"] },
      ]);
    });
  });

  it("keeps the thread active while a new turn is in flight and steers the next send into it", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = idleThread(harness, 107);
      await send(harness, threadId, "start A", "auto");
      const start = await heldSubmit(harness, threadId, "start A");
      expect(start.command.target).toEqual({
        mode: "auto",
        expectedTurnId: null,
        interrupt: true,
      });

      await runProviderInitiatedTurn(harness, daemon);
      await expectHeldUntilRequestSettles(harness, threadId, "send B");

      await deliverLikeDaemon(harness, daemon, start);
      const next = await heldSubmit(harness, threadId, "send B");
      expect(next.command.target).toEqual({
        mode: "auto",
        expectedTurnId: "turn-2",
        interrupt: true,
      });
      await deliverLikeDaemon(harness, daemon, next);
      await completeTurn(harness, daemon);

      await settleIdle(harness, threadId);
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        { input: textInput("start A"), outcomes: ["accepted"] },
        { input: textInput("send B"), outcomes: ["accepted"] },
      ]);
      expect(daemon.startedTurns).toBe(2);
    });
  });

  it("settles a new turn in flight that fails after another turn ended as it would without that turn", async () => {
    await withTestHarness(async (harness) => {
      const { daemon, threadId } = idleThread(harness, 108);
      await send(harness, threadId, "start A", "auto");
      const start = await heldSubmit(harness, threadId, "start A");

      await runProviderInitiatedTurn(harness, daemon);
      await expectHeldUntilRequestSettles(harness, threadId, "send B");

      await reportQueuedCommandError(harness, start.queued, {
        errorCode: "provider_rpc_error",
        errorMessage: "The provider refused the turn",
      });

      await vi.waitFor(() => {
        expect(getThread(harness.db, threadId)?.status).toBe("error");
      });
      expect(deliveryOutcomes(harness, threadId)).toEqual([
        {
          input: textInput("start A"),
          outcomes: ["rejected:provider_rpc_error"],
        },
      ]);
      expect(listQueuedThreadMessages(harness.db, threadId)).toHaveLength(1);
    });
  });
});
