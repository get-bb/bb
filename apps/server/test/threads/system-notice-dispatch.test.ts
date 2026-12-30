import {
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  getAppSettings,
  getLatestThreadSequence,
  listQueuedThreadMessages,
  readThreadRunState,
  setAppSettings,
  setThreadExecutionOverride,
  updateQueuedThreadMessage,
  getOwnerUserId,
} from "@bb/db";
import {
  createStandaloneBuiltinCompactCommandInput,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type TurnRequestEventData,
} from "@bb/domain";
import type {
  MessageDispatchHookContext,
  PluginHookName,
} from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import {
  queueChildThreadTurnNotificationBatchItem,
  queueChildThreadTurnNotificationBestEffort,
} from "../../src/services/threads/child-thread-notifications.js";
import { queueChildThreadNeedsAttentionNotificationBestEffort } from "../../src/services/threads/child-thread-notifications.js";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { recordQueuedMessageWait } from "../../src/services/threads/queue-waits.js";
import {
  createQueuedMessageForThread,
  releaseOrphanedQueuedMessageDispatchClaims,
  sendQueuedMessageNow,
} from "../../src/services/threads/queued-messages.js";
import { runThreadLifecycle } from "../../src/services/threads/lifecycle/finish.js";
import { returnMessagesToQueueInTransaction } from "../../src/services/threads/lifecycle/return-to-queue.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { handleThreadOwnershipChange } from "../../src/services/threads/thread-ownership.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import {
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  createUserAnswerResolution,
  createUserQuestionPayload,
} from "../helpers/pending-interactions.js";
import { recordQueuedMessageEvents } from "../helpers/plugin-thread-events.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const WORKSPACE_PATH = "/tmp/system-notice-project";

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

function installDispatchHook(
  handler: (
    context: MessageDispatchHookContext,
  ) =>
    | { action: "proceed" }
    | { action: "wait"; reason: string }
    | Promise<{ action: "proceed" }>,
): void {
  const registry: HookRegistry = {
    "thread.delete_finalize": [],
    "message.dispatch": [{ pluginId: "notice-test", handler }],
  };
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
    isLoadingPlugins: () => false,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  setPluginHookProvider(undefined);
  setPluginThreadEventEmitter(undefined);
});

function seedRunnableThread(
  harness: TestAppHarness,
  args: { hostId: string; status: "idle" | "active"; title?: string },
) {
  const { host, session } = seedHostSession(harness.deps, {
    id: args.hostId,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: WORKSPACE_PATH,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: WORKSPACE_PATH,
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: args.status,
    ...(args.title !== undefined ? { title: args.title } : {}),
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-${args.hostId}`,
    threadId: thread.id,
  });
  if (args.status === "active") {
    seedTurnStarted(harness.deps, {
      environmentId: environment.id,
      threadId: thread.id,
      turnId: `turn-${args.hostId}`,
      providerThreadId: `provider-${args.hostId}`,
    });
  }
  return { environment, host, project, session, thread };
}

function turnRequests(
  harness: TestAppHarness,
  threadId: string,
): TurnRequestEventData[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function queuedRows(harness: TestAppHarness, threadId: string) {
  return listQueuedThreadMessages(harness.db, threadId).map(
    toThreadQueuedMessage,
  );
}

describe("system notices", () => {
  it("run the dispatch hook as a system turn and wait while it holds them", async () => {
    await withTestHarness(async (harness) => {
      const seen: MessageDispatchHookContext["initiator"][] = [];
      installDispatchHook((context) => {
        seen.push(context.initiator);
        return { action: "wait", reason: "At capacity" };
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-notice-hook",
        status: "idle",
      });
      const before = turnRequests(harness, thread.id).length;

      await expect(
        queueParentSystemMessage(harness.deps, {
          input: textInput("Child completed"),
          parentThreadId: thread.id,
          systemMessageKind: "child-completed",
          systemMessageSubject: null,
        }),
      ).resolves.toBe(true);

      expect(seen).toEqual(["system"]);
      expect(turnRequests(harness, thread.id)).toHaveLength(before);
      expect(queuedRows(harness, thread.id)).toEqual([
        expect.objectContaining({
          initiator: "system",
          waitingOn: {
            kind: "plugin",
            pluginId: "notice-test",
            reason: "At capacity",
          },
        }),
      ]);
    });
  });

  it("wait for a parent that has no environment yet instead of starting it", async () => {
    await withTestHarness(async (harness) => {
      installDispatchHook(() => ({ action: "wait", reason: "Not yet" }));
      const { host, project } = seedRunnableThread(harness, {
        hostId: "host-pending-parent",
        status: "idle",
      });
      const parent = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: `${WORKSPACE_PATH}-parent` },
        },
        input: textInput("Created first"),
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      });
      expect(parent.status).toBe("pending");
      setPluginHookProvider(undefined);

      await expect(
        queueParentSystemMessage(harness.deps, {
          input: textInput("Child completed"),
          parentThreadId: parent.id,
          systemMessageKind: "child-completed",
          systemMessageSubject: null,
        }),
      ).resolves.toBe(true);

      expect(
        queuedRows(harness, parent.id).filter(
          (row) => row.initiator === "system",
        ),
      ).toEqual([
        expect.objectContaining({ waitingOn: { kind: "provisioning" } }),
      ]);
      expect(turnRequests(harness, parent.id)).toEqual([]);
    });
  });
});

describe("child outcome notices", () => {
  it("are one durable row per window that the due sweep delivers as one turn", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-child-outcomes",
        status: "idle",
      });
      const children = ["First child", "Second child"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      const before = turnRequests(harness, parent.id).length;

      for (const child of children) {
        await queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread: child,
          parentThreadId: parent.id,
          turnStatus: "completed",
          turnId: null,
        });
      }

      const [row, ...rest] = listQueuedThreadMessages(harness.db, parent.id);
      expect(rest).toEqual([]);
      expect(row).toMatchObject({
        coalesceKey: "child-outcomes",
        state: "scheduled",
      });
      expect(toThreadQueuedMessage(row!)).toMatchObject({
        initiator: "system",
        waitingOn: { kind: "time" },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: row!.sendAt! + 1,
      });

      const delivered = turnRequests(harness, parent.id).slice(before);
      expect(delivered).toEqual([
        expect.objectContaining({
          initiator: "system",
          systemMessageKind: "child-outcome-batch",
          systemMessageSubject: expect.objectContaining({
            count: 2,
            kind: "thread-batch",
          }),
        }),
      ]);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
    });
  });
});

describe("child outcome window timer", () => {
  it("delivers the row when it fires before the wall clock reaches sendAt", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-early-timer",
        status: "idle",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
      });
      const before = turnRequests(harness, parent.id).length;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        await queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread: child,
          parentThreadId: parent.id,
          turnId: null,
          turnStatus: "completed",
        });
        const [row] = listQueuedThreadMessages(harness.db, parent.id);
        const delay = row!.sendAt! - Date.now();
        vi.setSystemTime(Date.now() - 5);

        await vi.advanceTimersByTimeAsync(delay + 50);

        await vi.waitFor(() => {
          expect(turnRequests(harness, parent.id).slice(before)).toEqual([
            expect.objectContaining({ systemMessageKind: "child-completed" }),
          ]);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
    });
  });
});

describe("notice durability", () => {
  it("keeps a notice whose dispatch hook throws, for the retry sweep", async () => {
    await withTestHarness(async (harness) => {
      installDispatchHook(() => {
        throw new Error("limiter crashed");
      });
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-notice-hook-throws",
        status: "idle",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Blocked child",
      });
      const before = turnRequests(harness, parent.id).length;

      await queueChildThreadNeedsAttentionNotificationBestEffort(harness.deps, {
        blockerSummary: null,
        childThread: child,
        parentThreadId: parent.id,
      });

      expect(turnRequests(harness, parent.id)).toHaveLength(before);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({
          initiator: "system",
          state: "failed_retrying",
        }),
      ]);
    });
  });

  it("delivers a notice whose parent finished provisioning while the hook ran", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project } = seedRunnableThread(harness, {
        hostId: "host-notice-race",
        status: "idle",
      });
      const parent = seedThread(harness.deps, {
        projectId: project.id,
        status: "pending",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: null,
        providerThreadId: "provider-notice-race",
        threadId: parent.id,
      });
      let calls = 0;
      installDispatchHook(async () => {
        calls += 1;
        if (calls === 1) {
          harness.db.$client
            .prepare(
              "UPDATE threads SET status = 'idle', environment_id = ? WHERE id = ?",
            )
            .run(environment.id, parent.id);
          await runQueuedMessageDispatch(harness.deps, {
            kind: "workspace-ready",
            threadId: parent.id,
          });
        }
        return { action: "proceed" };
      });

      await queueParentSystemMessage(harness.deps, {
        input: textInput("Child completed"),
        parentThreadId: parent.id,
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
      setPluginHookProvider(undefined);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: parent.id,
      });

      expect(queuedRows(harness, parent.id)).toEqual([]);
      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(1);
    });
  });

  it("resolves the parent's execution options when a queued notice is delivered", async () => {
    await withTestHarness(async (harness) => {
      let holding = true;
      installDispatchHook(() =>
        holding ? { action: "wait", reason: "Hold" } : { action: "proceed" },
      );
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-notice-execution",
        status: "idle",
      });
      await queueParentSystemMessage(harness.deps, {
        input: textInput("Child completed"),
        parentThreadId: parent.id,
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
      setThreadExecutionOverride(harness.db, {
        threadId: parent.id,
        reasoningLevelOverride: "xhigh",
      });
      holding = false;

      await runQueuedMessageDispatch(harness.deps, {
        kind: "plugin-unregistered",
        pluginId: "notice-test",
      });

      const notice = turnRequests(harness, parent.id).find(
        (request) => request.initiator === "system",
      );
      expect(notice?.execution.reasoningLevel).toBe("xhigh");
    });
  });
});

describe("coalesced notices", () => {
  it("merge later outcomes into a row still waiting on the parent", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-waiting-notice",
        status: "active",
      });
      const registered =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: parent.id,
            turnId: "turn-host-waiting-notice",
            providerId: "codex",
            providerThreadId: "provider-host-waiting-notice",
            providerRequestId: "request-waiting-notice",
            payload: createUserQuestionPayload(),
          },
        });
      if (registered.outcome === "rejected") {
        throw new Error(`Expected registration: ${registered.reason}`);
      }
      const [first, second] = ["First", "Second"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      const notify = (
        childThread: NonNullable<typeof first>,
        turnStatus: "completed" | "failed",
      ) =>
        queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread,
          parentThreadId: parent.id,
          turnId: null,
          turnStatus,
        });
      await notify(first!, "completed");
      const [scheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: scheduled!.sendAt! + 1,
      });
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "interaction" } }),
      ]);

      await notify(first!, "failed");
      await notify(second!, "completed");

      const rows = listQueuedThreadMessages(harness.db, parent.id);
      expect(rows).toHaveLength(1);
      expect(toThreadQueuedMessage(rows[0]!)).toMatchObject({
        waitingOn: { kind: "interaction" },
      });
      expect(JSON.parse(rows[0]!.systemNotice ?? "null")).toMatchObject({
        kind: "child-outcome-batch",
        subject: {
          count: 2,
          outcomes: [
            { threadId: first!.id, status: "failed" },
            { threadId: second!.id, status: "completed" },
          ],
        },
      });
      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
    });
  });

  it("leave an edited row alone when the next outcome arrives", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-edited-notice",
        status: "idle",
      });
      const [first, second] = ["First", "Second"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: first!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: null,
      });
      const [row] = listQueuedThreadMessages(harness.db, parent.id);
      updateQueuedThreadMessage(harness.db, harness.hub, {
        content: textInput("Edited by hand"),
        execution: null,
        expectedUpdatedAt: row!.updatedAt,
        id: row!.id,
        reschedule: null,
        threadId: parent.id,
      });

      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: second!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: null,
      });

      const rows = queuedRows(harness, parent.id);
      expect(rows).toHaveLength(2);
      expect(rows[0]?.content).toEqual(textInput("Edited by hand"));
    });
  });

  function seedChildOutput(
    harness: TestAppHarness,
    args: { childId: string; turnId: string; text: string },
  ) {
    seedEvent(harness.deps, {
      threadId: args.childId,
      environmentId: null,
      providerThreadId: `provider-${args.childId}`,
      sequence:
        getLatestThreadSequence(harness.db, { threadId: args.childId }) + 1,
      type: "item/completed",
      scope: turnScope(args.turnId),
      data: {
        providerThreadId: `provider-${args.childId}`,
        item: {
          id: `msg-${args.turnId}`,
          type: "agentMessage",
          text: args.text,
        },
      },
    });
  }

  async function dispatchFirstUnreadNotice(
    harness: TestAppHarness,
    args: {
      childThread: { id: string; projectId: string; title: string | null };
      parentId: string;
      turnId?: string;
    },
  ) {
    await queueChildThreadTurnNotificationBestEffort(harness.deps, {
      childThread: args.childThread,
      parentThreadId: args.parentId,
      turnStatus: "completed",
      turnId: args.turnId ?? null,
    });
    const [scheduled] = listQueuedThreadMessages(harness.db, args.parentId);
    await runQueuedMessageDispatch(harness.deps, {
      kind: "time-reached",
      now: scheduled!.sendAt! + 1,
    });
    const command = await waitForQueuedCommand(
      harness,
      ({ command: candidate }) =>
        candidate.type === "turn.submit" &&
        candidate.threadId === args.parentId,
    );
    if (command.command.type !== "turn.submit") {
      throw new Error(`Expected turn.submit, got ${command.command.type}`);
    }
    const requestId = command.command.requestId;
    await reportQueuedCommandSuccess(harness, command, {
      trace: { spans: [] },
    });
    await vi.waitFor(() => {
      expect(readThreadRunState(harness.db, args.parentId).requests).toEqual([
        expect.objectContaining({
          phase: "unread",
          requestId,
        }),
      ]);
    });
    return { requestId };
  }

  it("holds and coalesces later outcomes while an earlier coalesced steer is unread, then dispatches one batch on acceptance", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-coalesce",
        status: "active",
      });
      const [childA, childB] = ["Child A", "Child B"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-t1",
        text: "A turn 1",
      });
      const firstCommand = await dispatchFirstUnreadNotice(harness, {
        childThread: childA!,
        parentId: parent.id,
        turnId: "a-t1",
      });

      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-t2",
        text: "A turn 2",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-t2",
      });
      const [secondScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: secondScheduled!.sendAt! + 1,
      });

      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([
        expect.objectContaining({
          coalesceKey: "child-outcomes",
          state: "waiting",
        }),
      ]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);

      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-t3",
        text: "A turn 3",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-t3",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childB!,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });

      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      const heldRows = listQueuedThreadMessages(harness.db, parent.id);
      expect(heldRows).toHaveLength(1);
      expect(heldRows[0]?.coalesceState).toContain("A turn 3");
      expect(heldRows[0]?.coalesceState).not.toContain("A turn 2");
      expect(heldRows[0]?.coalesceState).toContain(childB!.id);

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "request.accepted",
        requestId: firstCommand.requestId,
      });

      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", parent.id),
        ).toHaveLength(1);
      });
      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(2);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
      const delivered = listQueuedThreadCommands(
        harness,
        "turn.submit",
        parent.id,
      )[0]!;
      expect(delivered.type === "turn.submit" ? delivered.input : []).toEqual([
        expect.objectContaining({
          type: "text",
          text: expect.stringContaining(childA!.id),
        }),
      ]);
      expect(
        delivered.type === "turn.submit" &&
          delivered.input[0]?.type === "text" &&
          delivered.input[0].text,
      ).toContain(childB!.id);
    });
  });

  it("merges an unread coalesced steer returned on turn failure underneath a newer waiting row", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-return-merge",
        status: "active",
      });
      const [childA, childB, childC] = ["Child A", "Child B", "Child C"].map(
        (title) =>
          seedThread(harness.deps, {
            parentThreadId: parent.id,
            projectId: project.id,
            title,
          }),
      );
      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-old",
        text: "A old",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-old",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childC!,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [firstScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: firstScheduled!.sendAt! + 1,
      });
      const firstCommand = await waitForQueuedCommand(
        harness,
        ({ command: candidate }) =>
          candidate.type === "turn.submit" && candidate.threadId === parent.id,
      );
      await reportQueuedCommandSuccess(harness, firstCommand, {
        trace: { spans: [] },
      });
      await vi.waitFor(() => {
        expect(readThreadRunState(harness.db, parent.id).requests).toEqual([
          expect.objectContaining({ phase: "unread" }),
        ]);
      });

      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-new",
        text: "A new",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-new",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childB!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: null,
      });
      const [secondScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: secondScheduled!.sendAt! + 1,
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toHaveLength(1);

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });

      const rows = listQueuedThreadMessages(harness.db, parent.id);
      const [rowView] = queuedRows(harness, parent.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.coalesceKey).toBe("child-outcomes");
      expect(rowView?.systemNotice).toMatchObject({
        kind: "child-outcome-batch",
      });
      const mergedState = z
        .array(
          z.object({
            childThread: z.object({ id: z.string() }),
            terminalOutput: z.string().nullable(),
            turnStatus: z.string(),
          }),
        )
        .parse(JSON.parse(rows[0]!.coalesceState ?? "[]"));
      expect(mergedState).toHaveLength(3);
      expect(
        mergedState.find((entry) => entry.childThread.id === childA!.id)
          ?.terminalOutput,
      ).toBe("A new");
      expect(
        mergedState.find((entry) => entry.childThread.id === childB!.id)
          ?.turnStatus,
      ).toBe("completed");
      expect(
        mergedState.find((entry) => entry.childThread.id === childC!.id)
          ?.turnStatus,
      ).toBe("failed");
      expect(rowView?.waitingOn).toEqual({ kind: "thread-busy" });
      expect(JSON.stringify(rowView?.content)).toContain(childA!.id);
      expect(JSON.stringify(rowView?.content)).toContain(childB!.id);
      expect(JSON.stringify(rowView?.content)).toContain(childC!.id);
    });
  });

  it("preserves coalesceKey when an unread coalesced steer returns to an empty queue", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-return-empty",
        status: "active",
      });
      const childA = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child A",
      });
      seedChildOutput(harness, {
        childId: childA.id,
        turnId: "a-t1",
        text: "A first",
      });
      await dispatchFirstUnreadNotice(harness, {
        childThread: childA,
        parentId: parent.id,
        turnId: "a-t1",
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });
      const returnedRows = listQueuedThreadMessages(harness.db, parent.id);
      expect(returnedRows).toHaveLength(1);
      expect(returnedRows[0]?.coalesceKey).toBe("child-outcomes");

      seedChildOutput(harness, {
        childId: childA.id,
        turnId: "a-t2",
        text: "A second",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-t2",
      });

      const coalescedRows = listQueuedThreadMessages(harness.db, parent.id);
      expect(coalescedRows).toHaveLength(1);
      expect(coalescedRows[0]?.coalesceState).toContain("A second");
      expect(coalescedRows[0]?.coalesceState).not.toContain("A first");
    });
  });

  it("lets explicit Send now bypass the unread-coalesced hold", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-send-now",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      await dispatchFirstUnreadNotice(harness, {
        childThread: child,
        parentId: parent.id,
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [held] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: held!.sendAt! + 1,
      });
      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);

      const sent = await sendQueuedMessageNow(harness.deps, {
        mode: "auto",
        queuedMessageId: held!.id,
        threadId: parent.id,
      });
      expect(sent).toEqual({ delivery: "sent" });
      expect(turnSubmitTargets(harness, parent.id)).toHaveLength(1);
      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(2);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
    });
  });

  it("does not release a user-edited held row when the unread coalesced steer is accepted", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-edited",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      const firstCommand = await dispatchFirstUnreadNotice(harness, {
        childThread: child,
        parentId: parent.id,
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [held] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: held!.sendAt! + 1,
      });
      const [busyRow] = listQueuedThreadMessages(harness.db, parent.id);
      updateQueuedThreadMessage(harness.db, harness.hub, {
        content: textInput("Edited by user"),
        execution: null,
        expectedUpdatedAt: busyRow!.updatedAt,
        id: busyRow!.id,
        reschedule: null,
        threadId: parent.id,
      });

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "request.accepted",
        requestId: firstCommand.requestId,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await runQueuedMessageDispatch(harness.deps, {
        kind: "coalesced-wait-released",
        coalesceKey: "child-outcomes",
        threadId: parent.id,
      });

      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({
          content: textInput("Edited by user"),
          waitingOn: { kind: "thread-busy" },
        }),
      ]);
    });
  });

  it("does not release a coalesced row waiting on an interaction when the unread steer is accepted", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-unread-interaction",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      const firstCommand = await dispatchFirstUnreadNotice(harness, {
        childThread: child,
        parentId: parent.id,
      });
      const registered =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: parent.id,
            turnId: "turn-host-unread-interaction",
            providerId: "codex",
            providerThreadId: "provider-host-unread-interaction",
            providerRequestId: "request-unread-interaction",
            payload: createUserQuestionPayload(),
          },
        });
      if (registered.outcome === "rejected") {
        throw new Error(`Expected registration: ${registered.reason}`);
      }
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [held] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: held!.sendAt! + 1,
      });
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "interaction" } }),
      ]);

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "request.accepted",
        requestId: firstCommand.requestId,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await runQueuedMessageDispatch(harness.deps, {
        kind: "coalesced-wait-released",
        coalesceKey: "child-outcomes",
        threadId: parent.id,
      });

      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "interaction" } }),
      ]);
    });
  });

  it.each([
    { name: "unconfirmed", answer: { kind: "unconfirmed" as const } },
    {
      name: "lost",
      answer: {
        kind: "lost" as const,
        joinsRunningTurn: false,
        startsTurn: false,
      },
    },
  ])(
    "releases a held coalesced row when a sent steer becomes $name",
    async ({ name, answer }) => {
      await withTestHarness(async (harness) => {
        const { project, thread: parent } = seedRunnableThread(harness, {
          hostId: `host-unconfirmed-release-${name}`,
          status: "active",
        });
        const child = seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title: "Child",
        });
        await queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread: child,
          parentThreadId: parent.id,
          turnStatus: "completed",
          turnId: null,
        });
        const [firstScheduled] = listQueuedThreadMessages(
          harness.db,
          parent.id,
        );
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: firstScheduled!.sendAt! + 1,
        });
        const firstCommand = await waitForQueuedCommand(
          harness,
          ({ command: candidate }) =>
            candidate.type === "turn.submit" &&
            candidate.threadId === parent.id,
        );
        if (firstCommand.command.type !== "turn.submit") {
          throw new Error(
            `Expected turn.submit, got ${firstCommand.command.type}`,
          );
        }

        await queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread: child,
          parentThreadId: parent.id,
          turnStatus: "failed",
          turnId: null,
        });
        const [secondScheduled] = listQueuedThreadMessages(
          harness.db,
          parent.id,
        );
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: secondScheduled!.sendAt! + 1,
        });
        expect(queuedRows(harness, parent.id)).toEqual([
          expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
        ]);

        await runThreadLifecycle(harness.deps, parent.id, {
          type: "request.answered",
          requestId: firstCommand.command.requestId,
          answer,
        });

        await vi.waitFor(() => {
          expect(
            turnRequests(harness, parent.id).filter(
              (request) => request.initiator === "system",
            ),
          ).toHaveLength(2);
        });
        expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
      });
    },
  );

  it("merges a claimed coalesced row into a newer row that arrived mid-claim and announces the surviving row's new wait", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-claimed-merge",
        status: "active",
      });
      const [childA, childB] = ["Child A", "Child B"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-old",
        text: "A old",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-old",
      });
      const [rowB] = listQueuedThreadMessages(harness.db, parent.id);
      const claimed = claimQueuedThreadMessageGroup(
        harness.db,
        harness.hub,
        rowB!.id,
        { kind: "explicit-send" },
      );
      if (claimed === null || claimed.length !== 1) {
        throw new Error("Expected single claimed coalesced row");
      }

      seedChildOutput(harness, {
        childId: childA!.id,
        turnId: "a-new",
        text: "A new",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-new",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childB!,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [rowC] = listQueuedThreadMessages(harness.db, parent.id).filter(
        (row) => row.id !== rowB!.id,
      );
      if (!rowC) {
        throw new Error("Expected rowC created mid-claim");
      }

      const events = recordQueuedMessageEvents();
      const lead = claimed[0]!;
      const leadView = toThreadQueuedMessage(lead);
      const recheckAt = Date.now() + 15_000;
      const mergedView = recordQueuedMessageWait(harness.deps, {
        thread: parent,
        message: {
          input: leadView.content,
          execution: {
            model: lead.model,
            reasoningLevel: lead.reasoningLevel,
            permissionMode: lead.permissionMode,
            serviceTier: lead.serviceTier,
            source: "client/turn/requested",
          },
          senderThreadId: lead.senderThreadId,
          origin: lead.origin,
          originPluginId: lead.originPluginId,
          senderUserId: lead.senderUserId,
          requestedBy: null,
          payload: leadView.payload,
          systemNotice: leadView.systemNotice,
          deliveryMode: lead.deliveryMode,
          executionInputSources: lead.executionInputSources,
          compactFirst: lead.compactFirst,
        },
        placement: "back",
        waitingOn: { kind: "plugin", pluginId: "limiter", reason: "busy" },
        sendAt: null,
        recheckAt,
        claimed,
        preserveSchedule: true,
      });

      expect(mergedView).not.toBeNull();
      expect(mergedView?.id).toBe(rowB!.id);
      expect(events).toEqual([
        { event: "cancelled", id: rowC.id },
        { event: "queued", id: rowB!.id },
      ]);
      const rows = listQueuedThreadMessages(harness.db, parent.id);
      const [rowView] = queuedRows(harness, parent.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(rowB!.id);
      expect(rows[0]?.sendAt).toBeNull();
      expect(rows[0]?.recheckAt).toBe(recheckAt);
      expect(rowView?.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limiter",
        reason: "busy",
      });
      expect(rowView?.systemNotice).toMatchObject({
        kind: "child-outcome-batch",
      });
      const mergedState = z
        .array(
          z.object({
            childThread: z.object({ id: z.string() }),
            terminalOutput: z.string().nullable(),
            turnStatus: z.string(),
          }),
        )
        .parse(JSON.parse(rows[0]!.coalesceState ?? "[]"));
      expect(mergedState).toHaveLength(2);
      expect(
        mergedState.find((entry) => entry.childThread.id === childA!.id)
          ?.terminalOutput,
      ).toBe("A new");
      expect(
        mergedState.find((entry) => entry.childThread.id === childB!.id)
          ?.turnStatus,
      ).toBe("failed");
      expect(
        JSON.stringify(queuedRows(harness, parent.id)[0]?.content),
      ).toContain(childA!.id);
      expect(
        JSON.stringify(queuedRows(harness, parent.id)[0]?.content),
      ).toContain(childB!.id);
    });
  });

  it("keeps the newer child outcome when an older unread steer returns before a newer sendNow steer", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-out-of-order-return",
        status: "active",
      });
      const childA = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child A",
      });
      seedChildOutput(harness, {
        childId: childA.id,
        turnId: "a-old",
        text: "A old",
      });
      await dispatchFirstUnreadNotice(harness, {
        childThread: childA,
        parentId: parent.id,
        turnId: "a-old",
      });

      seedChildOutput(harness, {
        childId: childA.id,
        turnId: "a-new",
        text: "A new",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "a-new",
      });
      const [held] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: held!.sendAt! + 1,
      });
      await sendQueuedMessageNow(harness.deps, {
        mode: "auto",
        queuedMessageId: held!.id,
        threadId: parent.id,
      });
      const secondCommand = await waitForQueuedCommand(
        harness,
        ({ command: candidate }) =>
          candidate.type === "turn.submit" && candidate.threadId === parent.id,
      );
      if (secondCommand.command.type !== "turn.submit") {
        throw new Error(
          `Expected turn.submit, got ${secondCommand.command.type}`,
        );
      }
      const secondRequestId = secondCommand.command.requestId;

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });
      await reportQueuedCommandSuccess(harness, secondCommand, {
        trace: { spans: [] },
      });
      await vi.waitFor(() => {
        expect(readThreadRunState(harness.db, parent.id).requests).toEqual([
          expect.objectContaining({
            phase: "unread",
            requestId: secondRequestId,
          }),
        ]);
      });

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "steer-read.overdue",
      });

      const rows = listQueuedThreadMessages(harness.db, parent.id);
      expect(rows).toHaveLength(1);
      const mergedState = z
        .array(
          z.object({
            childThread: z.object({ id: z.string() }),
            terminalOutput: z.string().nullable(),
          }),
        )
        .parse(JSON.parse(rows[0]!.coalesceState ?? "[]"));
      expect(mergedState).toHaveLength(1);
      expect(mergedState[0]?.terminalOutput).toBe("A new");
      const contentText = JSON.stringify(
        queuedRows(harness, parent.id)[0]?.content,
      );
      expect(contentText).toContain("A new");
      expect(contentText).not.toContain("A old");
    });
  });

  it("does not clear thread-busy on coalesced-wait-released after provider.failed, and drains when idle", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-release-error",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      const firstCommand = await dispatchFirstUnreadNotice(harness, {
        childThread: child,
        parentId: parent.id,
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [held] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: held!.sendAt! + 1,
      });
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);
      await runThreadLifecycle(harness.deps, parent.id, {
        type: "request.accepted",
        requestId: firstCommand.requestId,
      });
      await runThreadLifecycle(harness.deps, parent.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "coalesced-wait-released",
        coalesceKey: "child-outcomes",
        threadId: parent.id,
      });
      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({
          waitingOn: { kind: "thread-busy" },
        }),
      ]);

      const idleSetup = seedRunnableThread(harness, {
        hostId: "host-release-idle",
        status: "idle",
      });
      const idleChild = seedThread(harness.deps, {
        parentThreadId: idleSetup.thread.id,
        projectId: idleSetup.project.id,
        title: "Idle Child",
      });
      harness.db.transaction((tx) =>
        returnMessagesToQueueInTransaction(
          { db: tx, hub: harness.hub },
          {
            threadId: idleSetup.thread.id,
            messages: [
              {
                content: textInput(`Child ${idleChild.id} failed`),
                senderUserId: null,
                model: "model-1",
                reasoningLevel: "medium",
                permissionMode: "full",
                serviceTier: "default",
                payload: { kind: "inline" },
                systemNotice: {
                  kind: "child-failed",
                  subject: {
                    kind: "thread",
                    threadId: idleChild.id,
                    threadName: "Idle Child",
                    outcomes: [{ threadId: idleChild.id, status: "failed" }],
                  },
                },
                deliveryMode: "queue",
                coalesce: {
                  key: "child-outcomes",
                  state: JSON.stringify([
                    {
                      activeWorkflowCount: 0,
                      childThread: {
                        id: idleChild.id,
                        projectId: idleSetup.project.id,
                        title: "Idle Child",
                      },
                      terminalOutput: null,
                      turnStatus: "failed",
                      recordedAt: 1,
                    },
                  ]),
                },
              },
            ],
          },
        ),
      );
      expect(queuedRows(harness, idleSetup.thread.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "coalesced-wait-released",
        coalesceKey: "child-outcomes",
        threadId: idleSetup.thread.id,
      });
      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(harness, "turn.submit", idleSetup.thread.id),
        ).toHaveLength(1);
      });
    });
  });

  it("returns the final post-merge snapshot when returning multiple coalesced steers into an empty queue", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-return-final-snapshot",
        status: "active",
      });
      const [childA, childB, childC] = ["Child A", "Child B", "Child C"].map(
        (title) =>
          seedThread(harness.deps, {
            parentThreadId: parent.id,
            projectId: project.id,
            title,
          }),
      );
      const base = {
        content: textInput("Notice"),
        senderUserId: null,
        model: "model-1",
        reasoningLevel: "medium",
        permissionMode: "full" as const,
        serviceTier: "default",
        payload: { kind: "inline" as const },
        systemNotice: { kind: "child-outcome-batch" as const, subject: null },
        deliveryMode: "steer-if-supported" as const,
      };
      const firstReturned = harness.db.transaction((tx) =>
        returnMessagesToQueueInTransaction(
          { db: tx, hub: harness.hub },
          {
            threadId: parent.id,
            messages: [
              {
                ...base,
                coalesce: {
                  key: "child-outcomes",
                  state: JSON.stringify([
                    {
                      activeWorkflowCount: 0,
                      childThread: {
                        id: childA!.id,
                        projectId: project.id,
                        title: "Child A",
                      },
                      terminalOutput: "A old",
                      turnStatus: "completed",
                      recordedAt: 100,
                    },
                    {
                      activeWorkflowCount: 0,
                      childThread: {
                        id: childB!.id,
                        projectId: project.id,
                        title: "Child B",
                      },
                      terminalOutput: null,
                      turnStatus: "failed",
                      recordedAt: 201,
                    },
                  ]),
                },
              },
              {
                ...base,
                coalesce: {
                  key: "child-outcomes",
                  state: JSON.stringify([
                    {
                      activeWorkflowCount: 0,
                      childThread: {
                        id: childA!.id,
                        projectId: project.id,
                        title: "Child A",
                      },
                      terminalOutput: "A new",
                      turnStatus: "completed",
                      recordedAt: 200,
                    },
                  ]),
                },
              },
            ],
          },
        ),
      );

      expect(firstReturned.queued).toHaveLength(1);
      expect(firstReturned.cancelled).toEqual([]);
      expect(firstReturned.queued[0]?.systemNotice).toMatchObject({
        kind: "child-outcome-batch",
      });
      const announcedText = JSON.stringify(firstReturned.queued[0]?.content);
      expect(announcedText).toContain(childA!.id);
      expect(announcedText).toContain(childB!.id);
      expect(announcedText).not.toContain("A old");

      const secondReturned = harness.db.transaction((tx) =>
        returnMessagesToQueueInTransaction(
          { db: tx, hub: harness.hub },
          {
            threadId: parent.id,
            messages: [
              {
                ...base,
                coalesce: {
                  key: "child-outcomes",
                  state: JSON.stringify([
                    {
                      activeWorkflowCount: 0,
                      childThread: {
                        id: childC!.id,
                        projectId: project.id,
                        title: "Child C",
                      },
                      terminalOutput: null,
                      turnStatus: "failed",
                      recordedAt: 300,
                    },
                  ]),
                },
              },
            ],
          },
        ),
      );
      expect(secondReturned).toEqual({ cancelled: [], queued: [] });
      const finalRows = listQueuedThreadMessages(harness.db, parent.id);
      expect(finalRows).toHaveLength(1);
      expect(finalRows[0]?.coalesceState).toContain(childC!.id);
    });
  });

  it("wakes an error parent when a new child outcome merges into a returned turn-starting or thread-busy row", async () => {
    await withTestHarness(async (harness) => {
      const checkCase = async (mode: "turn-starting" | "thread-busy") => {
        const { project, thread: parent } = seedRunnableThread(harness, {
          hostId: `host-error-wake-${mode}`,
          status: "active",
        });
        const [childA, childB] = ["Child A", "Child B"].map((title) =>
          seedThread(harness.deps, {
            parentThreadId: parent.id,
            projectId: project.id,
            title,
          }),
        );
        const firstCommand = await dispatchFirstUnreadNotice(harness, {
          childThread: childA!,
          parentId: parent.id,
        });
        if (mode === "thread-busy") {
          await queueChildThreadTurnNotificationBestEffort(harness.deps, {
            childThread: childA!,
            parentThreadId: parent.id,
            turnStatus: "failed",
            turnId: null,
          });
          const [held] = listQueuedThreadMessages(harness.db, parent.id);
          await runQueuedMessageDispatch(harness.deps, {
            kind: "time-reached",
            now: held!.sendAt! + 1,
          });
          await runThreadLifecycle(harness.deps, parent.id, {
            type: "request.accepted",
            requestId: firstCommand.requestId,
          });
        }
        await runThreadLifecycle(harness.deps, parent.id, {
          type: "provider.failed",
          unstartedRequestId: null,
        });
        expect(queuedRows(harness, parent.id)).toEqual([
          expect.objectContaining({ waitingOn: { kind: mode } }),
        ]);

        await queueChildThreadTurnNotificationBestEffort(harness.deps, {
          childThread: childB!,
          parentThreadId: parent.id,
          turnStatus: "failed",
          turnId: null,
        });
        const [merged] = listQueuedThreadMessages(harness.db, parent.id);
        expect(merged?.state).toBe("scheduled");
        expect(merged?.sendAt).not.toBeNull();
        expect(queuedRows(harness, parent.id)[0]?.waitingOn).toEqual({
          kind: "time",
        });

        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: merged!.sendAt! + 1,
        });
        await vi.waitFor(() => {
          expect(
            turnRequests(harness, parent.id).filter(
              (request) => request.initiator === "system",
            ),
          ).toHaveLength(2);
        });
        expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
      };

      await checkCase("turn-starting");
      await checkCase("thread-busy");
    });
  });

  it("releases a held coalesced row after server.restarted and recovers orphaned active thread-busy rows via idle-recovery", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-server-restart-release",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: null,
      });
      const [firstScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: firstScheduled!.sendAt! + 1,
      });
      await waitForQueuedCommand(
        harness,
        ({ command: candidate }) =>
          candidate.type === "turn.submit" && candidate.threadId === parent.id,
      );
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "failed",
        turnId: null,
      });
      const [secondScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: secondScheduled!.sendAt! + 1,
      });
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);

      await runThreadLifecycle(harness.deps, parent.id, {
        type: "server.restarted",
      });
      await vi.waitFor(() => {
        expect(
          turnRequests(harness, parent.id).filter(
            (request) => request.initiator === "system",
          ),
        ).toHaveLength(2);
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);

      const orphanSetup = seedRunnableThread(harness, {
        hostId: "host-orphan-coalesced",
        status: "active",
      });
      const orphanChild = seedThread(harness.deps, {
        parentThreadId: orphanSetup.thread.id,
        projectId: orphanSetup.project.id,
        title: "Orphan Child",
      });
      createQueuedThreadMessage(harness.db, harness.hub, {
        senderUserId: null,
        threadId: orphanSetup.thread.id,
        content: textInput(`Child ${orphanChild.id} failed`),
        model: "model-1",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: { kind: "thread-busy" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: {
          kind: "child-failed",
          subject: {
            kind: "thread",
            threadId: orphanChild.id,
            threadName: "Orphan Child",
            outcomes: [{ threadId: orphanChild.id, status: "failed" }],
          },
        },
        deliveryMode: "steer-if-supported",
        coalesce: {
          key: "child-outcomes",
          state: JSON.stringify([
            {
              activeWorkflowCount: 0,
              childThread: {
                id: orphanChild.id,
                projectId: orphanSetup.project.id,
                title: "Orphan Child",
              },
              terminalOutput: null,
              turnStatus: "failed",
              recordedAt: 1,
            },
          ]),
        },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      await vi.waitFor(() => {
        expect(
          listQueuedThreadCommands(
            harness,
            "turn.submit",
            orphanSetup.thread.id,
          ),
        ).toHaveLength(1);
      });
      expect(
        listQueuedThreadMessages(harness.db, orphanSetup.thread.id),
      ).toEqual([]);
    });
  });

  it.each(["non-steerable-provider", "live-retry", "compaction"] as const)(
    "leaves a held row alone on every recovery sweep while the turn cannot take it: %s",
    async (reason) => {
      await withTestHarness(async (harness) => {
        const {
          environment,
          project,
          thread: parent,
        } = seedRunnableThread(harness, {
          hostId: `host-held-${reason}`,
          status: "active",
        });
        const child = seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title: "Child",
        });
        const execution = {
          model: "model-1",
          permissionMode: "full" as const,
          reasoningLevel: "medium",
          serviceTier: "default",
        };
        if (reason === "non-steerable-provider") {
          const registration = harness.deps.providerRegistry.get(
            parent.providerId,
          );
          vi.spyOn(harness.deps.providerRegistry, "get").mockReturnValue({
            ...registration!,
            placement: "server",
            serverBridge: null,
          });
        } else if (reason === "live-retry") {
          setAppSettings(harness.db, {
            ...getAppSettings(harness.db),
            resumeThreadsAfterRestart: true,
          });
          createQueuedThreadMessage(harness.db, harness.hub, {
            ...execution,
            content: textInput("Retry"),
            payload: {
              attempt: 2,
              kind: "retry",
              reason: "Rate limited",
              retryOfTurnRequestId: turnRequests(harness, parent.id).at(-1)!
                .requestId,
            },
            sendAt: null,
            senderUserId: null,
            systemNotice: null,
            threadId: parent.id,
            waitingOn: { kind: "thread-busy" },
          });
        } else {
          const [request] = turnRequests(harness, parent.id);
          seedEvent(harness.deps, {
            data: {
              ...request!,
              input: createStandaloneBuiltinCompactCommandInput(),
            },
            environmentId: environment.id,
            providerThreadId: `provider-host-held-${reason}`,
            scope: threadScope(),
            sequence:
              getLatestThreadSequence(harness.db, { threadId: parent.id }) + 1,
            threadId: parent.id,
            type: "client/turn/requested",
          });
        }
        const held = createQueuedThreadMessage(harness.db, harness.hub, {
          ...execution,
          coalesce: {
            key: "child-outcomes",
            state: JSON.stringify([
              {
                activeWorkflowCount: 0,
                childThread: {
                  id: child.id,
                  projectId: project.id,
                  title: "Child",
                },
                terminalOutput: null,
                turnStatus: "failed",
              },
            ]),
          },
          content: textInput(`Child ${child.id} failed`),
          deliveryMode: "steer-if-supported",
          payload: { kind: "inline" },
          sendAt: null,
          senderUserId: null,
          systemNotice: { kind: "child-failed", subject: null },
          threadId: parent.id,
          waitingOn: { kind: "thread-busy" },
        });
        let hookCalls = 0;
        installDispatchHook(() => {
          hookCalls += 1;
          return { action: "proceed" };
        });
        const events = recordQueuedMessageEvents();

        for (let sweep = 0; sweep < 3; sweep += 1) {
          await runQueuedMessageDispatch(harness.deps, {
            kind: "idle-recovery",
            now: Date.now(),
          });
        }

        expect(hookCalls).toBe(0);
        expect(events).toEqual([]);
        expect(
          queuedRows(harness, parent.id).find((row) => row.id === held.id),
        ).toMatchObject({ waitingOn: { kind: "thread-busy" } });
      });
    },
  );

  it("reports delivery queued with the surviving row ID when sendQueuedMessageNow merges mid-claim", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-send-now-mid-claim-merge",
        status: "active",
      });
      const [childA, childB] = ["Child A", "Child B"].map((title) =>
        seedThread(harness.deps, {
          parentThreadId: parent.id,
          projectId: project.id,
          title,
        }),
      );
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: childA!,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: null,
      });
      const [rowB] = listQueuedThreadMessages(harness.db, parent.id);
      const events = recordQueuedMessageEvents();
      let rowCId: string | undefined;
      const interactionSpy = vi
        .spyOn(
          harness.deps.pendingInteractions,
          "hasTurnBoundPendingThreadInteraction",
        )
        .mockImplementationOnce(() => {
          queueChildThreadTurnNotificationBatchItem(harness.deps, {
            childThread: childB!,
            parentThreadId: parent.id,
            turnStatus: "failed",
            turnId: null,
          });
          rowCId = listQueuedThreadMessages(harness.db, parent.id).find(
            (row) => row.id !== rowB!.id,
          )?.id;
          return true;
        });

      const outcome = await sendQueuedMessageNow(harness.deps, {
        mode: "steer",
        queuedMessageId: rowB!.id,
        threadId: parent.id,
      });
      interactionSpy.mockRestore();

      expect(rowCId).toBeDefined();
      expect(outcome).toMatchObject({
        delivery: "queued",
        queuedMessage: {
          id: rowB!.id,
          waitingOn: { kind: "interaction" },
        },
      });
      expect(events.filter((event) => event.event === "cancelled")).toEqual([
        { event: "cancelled", id: rowCId! },
      ]);
      expect(events.filter((event) => event.event === "queued")).toEqual([
        { event: "queued", id: rowCId! },
        { event: "queued", id: rowB!.id },
      ]);
      const rows = listQueuedThreadMessages(harness.db, parent.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(rowB!.id);
      expect(rows[0]?.coalesceState).toContain(childA!.id);
      expect(rows[0]?.coalesceState).toContain(childB!.id);
    });
  });

  it("cancels out and merges returned thread-ownership notices without leaving stale entries", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-ownership-return",
        status: "active",
      });
      const childX = seedThread(harness.deps, {
        parentThreadId: null,
        projectId: project.id,
        title: "Child X",
      });
      const childY = seedThread(harness.deps, {
        parentThreadId: null,
        projectId: project.id,
        title: "Child Y",
      });
      const assignedX = { ...childX, parentThreadId: parent.id };
      const assignedY = { ...childY, parentThreadId: parent.id };

      await handleThreadOwnershipChange(harness.deps, {
        previousThread: childX,
        updatedThread: assignedX,
      });
      const [firstScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: firstScheduled!.sendAt! + 1,
      });
      const firstCommand = await waitForQueuedCommand(
        harness,
        ({ command: candidate }) =>
          candidate.type === "turn.submit" && candidate.threadId === parent.id,
      );
      await reportQueuedCommandSuccess(harness, firstCommand, {
        trace: { spans: [] },
      });
      await vi.waitFor(() => {
        expect(readThreadRunState(harness.db, parent.id).requests).toEqual([
          expect.objectContaining({ phase: "unread" }),
        ]);
      });

      await handleThreadOwnershipChange(harness.deps, {
        previousThread: assignedX,
        updatedThread: { ...assignedX, parentThreadId: null },
      });
      const [heldScheduled] = listQueuedThreadMessages(harness.db, parent.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: heldScheduled!.sendAt! + 1,
      });
      const [heldRemoved] = listQueuedThreadMessages(harness.db, parent.id);
      expect(heldRemoved?.coalesceKey).toBe("thread-ownership");

      const events = recordQueuedMessageEvents();
      await runThreadLifecycle(harness.deps, parent.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
      expect(events.filter((event) => event.event === "cancelled")).toEqual([
        { event: "cancelled", id: heldRemoved!.id },
      ]);

      await handleThreadOwnershipChange(harness.deps, {
        previousThread: childX,
        updatedThread: assignedX,
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toHaveLength(1);
      expect(
        listQueuedThreadMessages(harness.db, parent.id)[0]?.coalesceState,
      ).toContain('"assigned"');

      const mergeSetup = seedRunnableThread(harness, {
        hostId: "host-ownership-return-merge",
        status: "active",
      });
      const mergeX = seedThread(harness.deps, {
        parentThreadId: null,
        projectId: mergeSetup.project.id,
        title: "Merge X",
      });
      const mergeY = seedThread(harness.deps, {
        parentThreadId: null,
        projectId: mergeSetup.project.id,
        title: "Merge Y",
      });
      const assignedMergeX = {
        ...mergeX,
        parentThreadId: mergeSetup.thread.id,
      };
      await handleThreadOwnershipChange(harness.deps, {
        previousThread: mergeX,
        updatedThread: assignedMergeX,
      });
      const [mergeScheduled] = listQueuedThreadMessages(
        harness.db,
        mergeSetup.thread.id,
      );
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: mergeScheduled!.sendAt! + 1,
      });
      const mergeCmd = await waitForQueuedCommand(
        harness,
        ({ command: candidate }) =>
          candidate.type === "turn.submit" &&
          candidate.threadId === mergeSetup.thread.id,
      );
      await reportQueuedCommandSuccess(harness, mergeCmd, {
        trace: { spans: [] },
      });
      await vi.waitFor(() => {
        expect(
          readThreadRunState(harness.db, mergeSetup.thread.id).requests,
        ).toEqual([expect.objectContaining({ phase: "unread" })]);
      });
      await handleThreadOwnershipChange(harness.deps, {
        previousThread: assignedMergeX,
        updatedThread: { ...assignedMergeX, parentThreadId: null },
      });
      await handleThreadOwnershipChange(harness.deps, {
        previousThread: mergeY,
        updatedThread: { ...mergeY, parentThreadId: mergeSetup.thread.id },
      });
      await runThreadLifecycle(harness.deps, mergeSetup.thread.id, {
        type: "provider.failed",
        unstartedRequestId: null,
      });
      const mergedRows = listQueuedThreadMessages(
        harness.db,
        mergeSetup.thread.id,
      );
      expect(mergedRows).toHaveLength(1);
      expect(mergedRows[0]?.coalesceState).toContain(mergeY.id);
      expect(mergedRows[0]?.coalesceState).not.toContain(mergeX.id);
      expect(assignedY.id).toBe(childY.id);
    });
  });

  it("lets a live child outcome overwrite a stored entry with a future recordedAt after clock rollback", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: parent } = seedRunnableThread(harness, {
        hostId: "host-clock-rollback",
        status: "active",
      });
      const child = seedThread(harness.deps, {
        parentThreadId: parent.id,
        projectId: project.id,
        title: "Child",
      });
      const futureRecordedAt = Date.now() + 3_600_000;
      createQueuedThreadMessage(harness.db, harness.hub, {
        senderUserId: null,
        threadId: parent.id,
        content: textInput("Stale future outcome"),
        model: "model-1",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: { kind: "thread-busy" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: { kind: "child-completed", subject: null },
        deliveryMode: "steer-if-supported",
        coalesce: {
          key: "child-outcomes",
          state: JSON.stringify([
            {
              activeWorkflowCount: 0,
              childThread: {
                id: child.id,
                projectId: project.id,
                title: "Child",
              },
              terminalOutput: "Stale future output",
              turnStatus: "completed",
              recordedAt: futureRecordedAt,
            },
          ]),
        },
      });

      seedChildOutput(harness, {
        childId: child.id,
        turnId: "fresh-turn",
        text: "Fresh live output",
      });
      await queueChildThreadTurnNotificationBestEffort(harness.deps, {
        childThread: child,
        parentThreadId: parent.id,
        turnStatus: "completed",
        turnId: "fresh-turn",
      });

      const [row] = listQueuedThreadMessages(harness.db, parent.id);
      const parsed = z
        .array(
          z.object({
            terminalOutput: z.string().nullable(),
            recordedAt: z.number().int().nonnegative(),
          }),
        )
        .parse(JSON.parse(row?.coalesceState ?? "[]"));
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.terminalOutput).toBe("Fresh live output");
      expect(parsed[0]!.recordedAt).toBeGreaterThan(futureRecordedAt);
    });
  });
});

describe("notice recovery", () => {
  it("recovers a notice whose first attempt never ran on a parent that stays active", async () => {
    await withTestHarness(async (harness) => {
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-notice-recovery",
        status: "active",
      });
      const blocker = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        thread: parent,
        payload: { input: textInput("Behind the turn") },
      });
      claimQueuedThreadMessageGroup(harness.db, harness.hub, blocker.id, {
        kind: "explicit-send",
      });

      await queueParentSystemMessage(harness.deps, {
        input: textInput("Child completed"),
        parentThreadId: parent.id,
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
      releaseOrphanedQueuedMessageDispatchClaims(harness.deps, Date.now());
      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });

      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(1);
    });
  });
});

function queueChildCompletedNotice(harness: TestAppHarness, parentId: string) {
  return queueParentSystemMessage(harness.deps, {
    input: textInput("Child completed"),
    parentThreadId: parentId,
    systemMessageKind: "child-completed",
    systemMessageSubject: null,
  });
}

function turnSubmitTargets(harness: TestAppHarness, threadId: string) {
  return listQueuedThreadCommands(harness, "turn.submit", threadId).map(
    (command) => (command.type === "turn.submit" ? command.target : null),
  );
}

describe("notices to a parent mid-turn", () => {
  it("steer into the running turn", async () => {
    await withTestHarness(async (harness) => {
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-steer-running",
        status: "active",
      });

      await expect(queueChildCompletedNotice(harness, parent.id)).resolves.toBe(
        true,
      );

      expect(turnSubmitTargets(harness, parent.id)).toEqual([
        {
          mode: "auto",
          expectedTurnId: "turn-host-steer-running",
          interrupt: false,
        },
      ]);
      expect(queuedRows(harness, parent.id)).toEqual([]);
    });
  });

  it("pass a limiter at its cap as a join-turn attempt", async () => {
    await withTestHarness(async (harness) => {
      const attempts: MessageDispatchHookContext["attempt"][] = [];
      installDispatchHook((context) => {
        attempts.push(context.attempt);
        return context.attempt === "join-turn"
          ? { action: "proceed" }
          : { action: "wait", reason: "At capacity" };
      });
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-steer-at-cap",
        status: "active",
      });

      await queueChildCompletedNotice(harness, parent.id);

      expect(attempts).toEqual(["join-turn"]);
      expect(turnSubmitTargets(harness, parent.id)).toEqual([
        {
          mode: "auto",
          expectedTurnId: "turn-host-steer-at-cap",
          interrupt: false,
        },
      ]);
      expect(queuedRows(harness, parent.id)).toEqual([]);
    });
  });

  it("keep a held notice as a steer row that joins the turn when released", async () => {
    await withTestHarness(async (harness) => {
      let holding = true;
      installDispatchHook(() =>
        holding ? { action: "wait", reason: "Hold" } : { action: "proceed" },
      );
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-steer-held",
        status: "active",
      });

      await queueChildCompletedNotice(harness, parent.id);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([
        expect.objectContaining({ deliveryMode: "steer-if-supported" }),
      ]);

      holding = false;
      await runQueuedMessageDispatch(harness.deps, {
        kind: "plugin-unregistered",
        pluginId: "notice-test",
      });

      expect(turnSubmitTargets(harness, parent.id)).toEqual([
        {
          mode: "auto",
          expectedTurnId: "turn-host-steer-held",
          interrupt: false,
        },
      ]);
      expect(queuedRows(harness, parent.id)).toEqual([]);
    });
  });

  it("wait on a pending question, then steer into the same turn", async () => {
    await withTestHarness(async (harness) => {
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-steer-question",
        status: "active",
      });
      const registered =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: parent.id,
            turnId: "turn-host-steer-question",
            providerId: "codex",
            providerThreadId: "provider-host-steer-question",
            providerRequestId: "request-steer-question",
            payload: createUserQuestionPayload(),
          },
        });
      if (registered.outcome === "rejected") {
        throw new Error(`Expected registration: ${registered.reason}`);
      }

      await queueChildCompletedNotice(harness, parent.id);
      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "interaction" } }),
      ]);

      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: parent.id,
        interactionId: registered.interaction.id,
        resolution: createUserAnswerResolution(),
      });
      const resolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === registered.interaction.id,
      );
      await reportQueuedCommandSuccess(harness, resolve, {});

      await vi.waitFor(() => {
        expect(turnSubmitTargets(harness, parent.id)).toEqual([
          {
            mode: "auto",
            expectedTurnId: "turn-host-steer-question",
            interrupt: false,
          },
        ]);
      });
      expect(queuedRows(harness, parent.id)).toEqual([]);
    });
  });

  it("wait for an offline host, then steer into the same turn", async () => {
    await withTestHarness(async (harness) => {
      const {
        host,
        session,
        thread: parent,
      } = seedRunnableThread(harness, {
        hostId: "host-steer-offline",
        status: "active",
      });
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      harness.hub.cancelPendingDaemonDisconnect(session.id);

      await queueChildCompletedNotice(harness, parent.id);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([
        expect.objectContaining({ deliveryMode: "steer-if-supported" }),
      ]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({
          waitingOn: { kind: "host-offline", hostName: host.name },
        }),
      ]);

      const reconnect = seedSession(harness.deps, host.id);
      onDaemonSocketOpen(harness.deps, {
        hostId: host.id,
        sessionId: reconnect.id,
        socket: registerTestHostRpcCapture(harness.deps, {
          hostId: host.id,
          sessionId: reconnect.id,
        }),
      });

      await vi.waitFor(() => {
        expect(turnSubmitTargets(harness, parent.id)).toEqual([
          {
            mode: "auto",
            expectedTurnId: "turn-host-steer-offline",
            interrupt: false,
          },
        ]);
      });
      expect(queuedRows(harness, parent.id)).toEqual([]);
    });
  });

  it("re-checks pending interactions inside the dispatch transaction when a question lands mid-dispatch", async () => {
    await withTestHarness(async (harness) => {
      const { thread: parent } = seedRunnableThread(harness, {
        hostId: "host-steer-question-toctou",
        status: "active",
      });

      const originalHasPending =
        harness.deps.pendingInteractions.hasTurnBoundPendingThreadInteraction.bind(
          harness.deps.pendingInteractions,
        );
      let injected = false;
      vi.spyOn(
        harness.deps.pendingInteractions,
        "hasTurnBoundPendingThreadInteraction",
      ).mockImplementation((threadId) => {
        const result = originalHasPending(threadId);
        if (!result && !injected && threadId === parent.id) {
          injected = true;
          queueMicrotask(() => {
            const registered =
              harness.deps.pendingInteractions.registerPendingInteraction({
                interaction: {
                  threadId: parent.id,
                  turnId: "turn-host-steer-question-toctou",
                  providerId: "codex",
                  providerThreadId: "provider-host-steer-question-toctou",
                  providerRequestId: "request-steer-question-toctou",
                  payload: createUserQuestionPayload(),
                },
              });
            if (registered.outcome === "rejected") {
              throw new Error(`Expected registration: ${registered.reason}`);
            }
          });
        }
        return result;
      });

      await queueChildCompletedNotice(harness, parent.id);

      expect(turnSubmitTargets(harness, parent.id)).toEqual([]);
      expect(queuedRows(harness, parent.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "interaction" } }),
      ]);
    });
  });
});
