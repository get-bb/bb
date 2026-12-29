import { eq } from "drizzle-orm";
import {
  createConnection,
  getLatestThreadSequence,
  getThread,
  listQueuedThreadMessages,
  getAppSettings,
  setAppSettings,
  threads,
} from "@bb/db";
import {
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ThreadParentNotifications,
} from "@bb/domain";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  groupHostDaemonEvents,
} from "@bb/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import {
  createAppUpdateSendHold,
  releaseSendsHeldAcrossRestart,
} from "../../src/services/system/app-update-send-hold.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import {
  internalAuthHeaders,
  registerTestHostRpcCapture,
} from "../helpers/commands.js";
import { createUserQuestionPayload } from "../helpers/pending-interactions.js";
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
import { finishThreadLifecycle } from "../../src/services/threads/lifecycle/finish.js";
import { runThreadLifecycleTransaction } from "../../src/services/threads/lifecycle/run.js";
import { recoverThreadLifecyclesAfterRestart } from "../../src/services/threads/thread-lifecycle.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const HOST_ID = "host-restart";
const RESUMED_WHILE_WORKING = expect.stringContaining(
  "bb restarted while you were working. The restart cut off your turn, not the user, even if your history says the user rejected it.",
);
const WORKSPACE_PATH = "/tmp/restart-resume-project";

afterEach(() => vi.useRealTimers());

function continueAfterRestarts(harness: TestAppHarness, enabled: boolean) {
  setAppSettings(harness.db, {
    ...getAppSettings(harness.db),
    resumeThreadsAfterRestart: enabled,
  });
}

function seedHostWithProject(harness: TestAppHarness) {
  const { host, session } = seedHostSession(harness.deps, { id: HOST_ID });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: WORKSPACE_PATH,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: WORKSPACE_PATH,
  });
  return { environment, host, project, session };
}

type HostFixture = ReturnType<typeof seedHostWithProject>;

function seedRunningThread(
  harness: TestAppHarness,
  fixture: HostFixture,
  args: {
    parentNotifications?: ThreadParentNotifications;
    parentThreadId?: string;
    text?: string;
    turnId?: string;
  } = {},
) {
  const thread = seedThread(harness.deps, {
    environmentId: fixture.environment.id,
    projectId: fixture.project.id,
    status: "active",
    ...(args.parentThreadId === undefined
      ? {}
      : {
          parentThreadId: args.parentThreadId,
          parentNotifications: args.parentNotifications ?? "auto",
        }),
  });
  const providerThreadId = `provider-${thread.id}`;
  seedThreadRuntimeState(harness.deps, {
    environmentId: fixture.environment.id,
    inputText: args.text ?? "Do the thing",
    providerThreadId,
    threadId: thread.id,
  });
  const turnId = args.turnId ?? `turn-${thread.id}`;
  seedTurnStarted(harness.deps, {
    environmentId: fixture.environment.id,
    providerThreadId,
    threadId: thread.id,
    turnId,
  });
  const requestId = lastTurnRequest(harness, thread.id).requestId;
  seedEvent(harness.deps, {
    threadId: thread.id,
    environmentId: fixture.environment.id,
    providerThreadId,
    sequence: getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
    type: "turn/input/accepted",
    scope: turnScope(turnId),
    data: { providerThreadId, clientRequestId: requestId },
  });
  return { providerThreadId, requestId, thread, turnId };
}

function seedNextEvent(
  harness: TestAppHarness,
  fixture: HostFixture,
  args: {
    data: Record<string, unknown>;
    providerThreadId: string;
    threadId: string;
    turnId: string;
    type: "item/started" | "item/completed";
  },
) {
  seedEvent(harness.deps, {
    threadId: args.threadId,
    environmentId: fixture.environment.id,
    providerThreadId: args.providerThreadId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: args.threadId }) + 1,
    type: args.type,
    scope: turnScope(args.turnId),
    data: { providerThreadId: args.providerThreadId, ...args.data },
  });
}

function commandItem(args: {
  command: string;
  id: string;
  status: "pending" | "completed";
}) {
  return {
    item: {
      type: "commandExecution",
      id: args.id,
      command: args.command,
      cwd: "",
      status: args.status,
      approvalStatus: null,
    },
  };
}

function seedBackgroundCommand(
  harness: TestAppHarness,
  fixture: HostFixture,
  running: ReturnType<typeof seedRunningThread>,
  args: { command: string; description: string; id: string },
) {
  const toolCallId = `${args.id}-tool`;
  const base = {
    providerThreadId: running.providerThreadId,
    threadId: running.thread.id,
    turnId: running.turnId,
  };
  seedNextEvent(harness, fixture, {
    ...base,
    type: "item/started",
    data: commandItem({
      command: args.command,
      id: toolCallId,
      status: "pending",
    }),
  });
  seedNextEvent(harness, fixture, {
    ...base,
    type: "item/started",
    data: {
      item: {
        type: "backgroundTask",
        id: args.id,
        taskType: "local_bash",
        description: args.description,
        status: "pending",
        taskStatus: "running",
        skipTranscript: false,
        foreground: false,
        parentToolCallId: toolCallId,
      },
    },
  });
  seedNextEvent(harness, fixture, {
    ...base,
    type: "item/completed",
    data: commandItem({
      command: args.command,
      id: toolCallId,
      status: "completed",
    }),
  });
}

function settleBackgroundCommand(
  harness: TestAppHarness,
  fixture: HostFixture,
  running: ReturnType<typeof seedRunningThread>,
  args: { description: string; id: string; ownerStopped: boolean },
) {
  seedEvent(harness.deps, {
    threadId: running.thread.id,
    environmentId: fixture.environment.id,
    providerThreadId: running.providerThreadId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: running.thread.id }) + 1,
    type: "item/backgroundTask/completed",
    scope: threadScope(),
    data: {
      providerThreadId: running.providerThreadId,
      item: {
        type: "backgroundTask",
        id: args.id,
        taskType: "local_bash",
        description: args.description,
        status: "interrupted",
        taskStatus: "stopped",
        skipTranscript: false,
        foreground: false,
        parentToolCallId: `${args.id}-tool`,
        ...(args.ownerStopped ? { ownerStopped: true } : {}),
      },
    },
  });
}

function finishTurn(harness: TestAppHarness, threadId: string) {
  moveThreadStatus(harness.deps, { move: "run.succeeded", threadId });
}

let instanceCounter = 0;

async function restartDaemon(
  harness: TestAppHarness,
  fixture: HostFixture,
): Promise<string> {
  instanceCounter += 1;
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: fixture.host.id }),
    body: JSON.stringify({
      hostId: fixture.host.id,
      instanceId: `instance-restarted-${instanceCounter}`,
      hostName: "Test Host",
      hasMachineCredential: false,
      platform: "darwin",
      dataDir: `/tmp/bb-host-data/${fixture.host.id}`,
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [],
      openThreadWork: [],
    }),
  });
  expect(response.status).toBe(201);
  const { sessionId } = (await response.json()) as { sessionId: string };
  registerTestHostRpcCapture(harness.deps, {
    hostId: fixture.host.id,
    sessionId,
  });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "host-connected",
    hostId: fixture.host.id,
  });
  return sessionId;
}

function turnRequests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function lastTurnRequest(harness: TestAppHarness, threadId: string) {
  const last = turnRequests(harness, threadId).at(-1);
  if (last === undefined) throw new Error("expected a turn request");
  return last;
}

function requestTexts(harness: TestAppHarness, threadId: string): string[] {
  return turnRequests(harness, threadId).map((request) => {
    const block = request.input[0];
    return block?.type === "text" ? block.text : "";
  });
}

function queue(harness: TestAppHarness, threadId: string) {
  return listQueuedThreadMessages(harness.db, threadId).map(
    toThreadQueuedMessage,
  );
}

function threadStatus(harness: TestAppHarness, threadId: string) {
  return getThread(harness.db, threadId)?.status;
}

function interruptionErrors(
  harness: TestAppHarness,
  threadId: string,
): { detail: string; message: string }[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "system/error")
    .map((event) => {
      const { detail, message } = JSON.parse(event.data) as {
        detail: string;
        message: string;
      };
      return { detail, message };
    })
    .filter((data) => data.message.startsWith("Thread interrupted"));
}

function interruptionErrorDetails(
  harness: TestAppHarness,
  threadId: string,
): string[] {
  return interruptionErrors(harness, threadId).map((data) => data.detail);
}

async function sweepPastResume(harness: TestAppHarness): Promise<void> {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: Date.now() + 120_000,
  });
}

async function finishTurnAndDrain(
  harness: TestAppHarness,
  threadId: string,
): Promise<void> {
  moveThreadStatus(harness.deps, { move: "run.succeeded", threadId });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "thread-ready",
    threadId,
  });
}

async function sendMessage(
  harness: TestAppHarness,
  args: {
    mode: "auto" | "queue-if-active";
    text: string;
    threadId: string;
  },
): Promise<void> {
  const thread = getThread(harness.db, args.threadId);
  if (thread === null) throw new Error("expected a thread");
  await acceptThreadSendRequest(harness.deps, {
    senderUserId: null,
    payload: { input: textInput(args.text), mode: args.mode },
    thread,
  });
}

function requireRetryPayload(
  row: ReturnType<typeof queue>[number] | undefined,
) {
  if (row?.payload.kind !== "retry") {
    throw new Error("expected a retry row");
  }
  return row.payload;
}

async function failWithScheduledRetryBehindAMessage(harness: TestAppHarness) {
  const fixture = seedHostWithProject(harness);
  const { requestId, thread } = seedRunningThread(harness, fixture);
  moveThreadStatus(harness.deps, { move: "run.failed", threadId: thread.id });
  const failed = getThread(harness.db, thread.id);
  if (failed === null) throw new Error("expected a thread");
  await acceptThreadSendRequest(harness.deps, {
    senderUserId: null,
    payload: {
      input: textInput("Also update the docs"),
      mode: "auto",
      sendAt: Date.now() + 30_000,
    },
    thread: failed,
  });
  await retryFailedTurn(harness.deps, {
    thread: failed,
    request: {
      turnRequestId: requestId,
      sendAt: Date.now() + 60_000,
      reason: "Rate limited",
    },
  });
  return thread;
}

describe("retries going first", () => {
  it("puts a retry ahead of messages queued before it, and holds them behind it, with the experiment on", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const thread = await failWithScheduledRetryBehindAMessage(harness);

      expect(queue(harness, thread.id).map((row) => row.payload.kind)).toEqual([
        "retry",
        "inline",
      ]);

      await sweepPastResume(harness);

      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Please continue.",
      ]);
      const [held, ...rest] = queue(harness, thread.id);
      expect(rest).toEqual([]);
      expect(held?.waitingOn).toEqual({ kind: "thread-busy" });

      await finishTurnAndDrain(harness, thread.id);
      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Please continue.",
        "Also update the docs",
      ]);
    });
  });

  it("leaves retry order and holding as before with the experiment off", async () => {
    await withTestHarness(async (harness) => {
      const thread = await failWithScheduledRetryBehindAMessage(harness);

      expect(queue(harness, thread.id).map((row) => row.payload.kind)).toEqual([
        "inline",
        "retry",
      ]);

      await sweepPastResume(harness);

      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Also update the docs",
      ]);
    });
  });
});

function seedRestartFamily(harness: TestAppHarness, count: number) {
  const fixture = seedHostWithProject(harness);
  const parent = seedThread(harness.deps, {
    environmentId: fixture.environment.id,
    projectId: fixture.project.id,
    status: "idle",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: fixture.environment.id,
    inputText: "Delegate the work",
    providerThreadId: `provider-${parent.id}`,
    threadId: parent.id,
  });
  const children = Array.from(
    { length: count },
    (_, index) =>
      seedRunningThread(harness, fixture, {
        parentThreadId: parent.id,
        parentNotifications: index % 2 === 0 ? "stuck" : "auto",
      }).thread,
  );
  return { fixture, parent, children };
}

function commitDaemonLoss(harness: TestAppHarness, threadId: string) {
  return runThreadLifecycleTransaction(harness.deps, threadId, {
    type: "daemon.lost",
    reason: "host-daemon-restarted",
    resuming: false,
  });
}

describe("parent notices across a restart", () => {
  it("delivers one batch after shutdown between the interruption commit and its follow-ups", async () => {
    const before = await createTestAppHarness();
    const { fixture, parent, children } = seedRestartFamily(before, 8);
    handleDaemonSocketClosed(before.deps, { sessionId: fixture.session.id });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const child of children) {
      commitDaemonLoss(before, child.id);
    }
    const snapshot = before.db.$client.serialize();
    vi.clearAllTimers();
    vi.useRealTimers();
    await before.shutdown();
    before.db.$client.close();
    const after = await createTestAppHarness({
      restartOn: {
        db: createConnection(snapshot),
        dataDir: before.config.dataDir,
      },
    });
    try {
      await recoverThreadLifecyclesAfterRestart(after.deps);
      await restartDaemon(after, fixture);
      await sweepPastResume(after);
      await sweepPastResume(after);
      for (const child of children)
        expect(threadStatus(after, child.id)).toBe("error");
      expect(
        turnRequests(after, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toMatchObject([
        {
          systemMessageKind: "child-outcome-batch",
          systemMessageSubject: {
            count: children.length,
            outcomes: children.map((child) => ({
              threadId: child.id,
              status: "interrupted",
              interruption: { reason: "host-daemon-restarted" },
            })),
          },
        },
      ]);
      expect(queue(after, parent.id)).toEqual([]);
    } finally {
      await after.cleanup();
      after.db.$client.close();
    }
  });

  it("rolls back the notice with the child without publishing a queue change", async () => {
    await withTestHarness(async (harness) => {
      const { parent, children } = seedRestartFamily(harness, 1);
      const child = children[0]!;
      const notify = vi.spyOn(harness.hub, "notifyThread");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      expect(() =>
        harness.db.transaction(() => {
          commitDaemonLoss(harness, child.id);
          expect(queue(harness, parent.id)).toHaveLength(1);
          throw new Error("abort interruption");
        }),
      ).toThrow("abort interruption");
      expect(queue(harness, parent.id)).toEqual([]);
      expect(threadStatus(harness, child.id)).toBe("active");
      expect(notify.mock.calls.filter(([id]) => id === parent.id)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });
  });

  it("preserves the interruption if the queue write fails and retries at follow-up", async () => {
    await withTestHarness(async (harness) => {
      const { parent, children } = seedRestartFamily(harness, 1);
      const child = children[0]!;
      harness.db.$client.exec(
        "CREATE TEMP TRIGGER fail_notice BEFORE INSERT ON queued_thread_messages BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END",
      );
      const outcome = commitDaemonLoss(harness, child.id);
      expect(threadStatus(harness, child.id)).toBe("error");
      expect(queue(harness, parent.id)).toEqual([]);
      harness.db.$client.exec("DROP TRIGGER fail_notice");
      await finishThreadLifecycle(harness.deps, outcome);
      expect(queue(harness, parent.id)).toHaveLength(1);
    });
  });

  it("does not enqueue an interruption with notifications off or a resume planned", async () => {
    await withTestHarness(async (harness) => {
      const { parent, fixture, children } = seedRestartFamily(harness, 1);
      const silent = seedRunningThread(harness, fixture, {
        parentThreadId: parent.id,
        parentNotifications: "off",
      });
      await finishThreadLifecycle(
        harness.deps,
        commitDaemonLoss(harness, silent.thread.id),
      );
      const resuming = runThreadLifecycleTransaction(
        harness.deps,
        children[0]!.id,
        {
          type: "daemon.lost",
          reason: "host-daemon-restarted",
          resuming: true,
        },
      );
      await finishThreadLifecycle(harness.deps, resuming);
      expect(queue(harness, parent.id)).toEqual([]);
    });
  });

  it("does not requeue a delivered interruption when follow-ups run late", async () => {
    await withTestHarness(async (harness) => {
      const { parent, children, fixture } = seedRestartFamily(harness, 1);
      const outcome = commitDaemonLoss(harness, children[0]!.id);
      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);
      expect(
        turnRequests(harness, parent.id).filter(
          (request) => request.initiator === "system",
        ),
      ).toHaveLength(1);
      await finishThreadLifecycle(harness.deps, outcome);
      expect(queue(harness, parent.id)).toEqual([]);
    });
  });
});

describe("resuming threads after a restart", () => {
  it("queues a resume for a turn a daemon restart cut off, then resumes it", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const { requestId, thread } = seedRunningThread(harness, fixture);

      await restartDaemon(harness, fixture);

      expect(threadStatus(harness, thread.id)).toBe("error");
      expect(interruptionErrors(harness, thread.id)).toEqual([
        {
          message: "Thread interrupted because bb restarted",
          detail: "bb will resume the thread shortly.",
        },
      ]);
      const [resume, ...rest] = queue(harness, thread.id);
      expect(rest).toEqual([]);
      expect(requireRetryPayload(resume)).toEqual({
        kind: "retry",
        retryOfTurnRequestId: requestId,
        attempt: 2,
        reason: "bb restarted",
      });
      expect(resume?.waitingOn).toEqual({ kind: "time" });
      expect(resume?.sendAt).toBeGreaterThan(Date.now());

      await sweepPastResume(harness);

      expect(threadStatus(harness, thread.id)).toBe("active");
      expect(queue(harness, thread.id)).toEqual([]);
      expect(lastTurnRequest(harness, thread.id)).toMatchObject({
        retryOfRequestId: requestId,
        retryAttempt: 2,
        input: [
          expect.objectContaining({
            text: RESUMED_WHILE_WORKING,
            visibility: "agent-only",
          }),
        ],
      });
    });
  });

  it.each(["queue-if-active", "auto"] as const)(
    "sends messages sent with mode %s during the restart after the resume, in order",
    async (mode) => {
      await withTestHarness(async (harness) => {
        continueAfterRestarts(harness, true);
        const fixture = seedHostWithProject(harness);
        const { thread } = seedRunningThread(harness, fixture);

        handleDaemonSocketClosed(harness.deps, {
          sessionId: fixture.session.id,
        });
        await sendMessage(harness, {
          mode,
          text: "First follow-up",
          threadId: thread.id,
        });
        await sendMessage(harness, {
          mode,
          text: "Second follow-up",
          threadId: thread.id,
        });
        await restartDaemon(harness, fixture);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: thread.id,
        });

        expect(requestTexts(harness, thread.id)).toEqual(["Do the thing"]);
        expect(
          queue(harness, thread.id).map((row) => row.payload.kind),
        ).toEqual(["retry", "inline", "inline"]);

        await sweepPastResume(harness);
        await finishTurnAndDrain(harness, thread.id);
        await finishTurnAndDrain(harness, thread.id);

        expect(requestTexts(harness, thread.id)).toEqual([
          "Do the thing",
          RESUMED_WHILE_WORKING,
          "First follow-up",
          "Second follow-up",
        ]);
        expect(queue(harness, thread.id)).toEqual([]);
      });
    },
  );

  it("resumes the task a restart cut, with a message still on its way to the agent", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const { requestId, thread } = seedRunningThread(harness, fixture);
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
      });
      await sendMessage(harness, {
        mode: "auto",
        text: "Your child thread finished",
        threadId: thread.id,
      });
      expect(queue(harness, thread.id)).toEqual([]);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      const resumed = lastTurnRequest(harness, thread.id);
      expect(resumed).toMatchObject({
        retryOfRequestId: requestId,
        retryAttempt: 2,
      });
      expect(resumed.input).toEqual([
        expect.objectContaining({ text: RESUMED_WHILE_WORKING }),
        expect.objectContaining({
          text: expect.stringContaining("you may not have read"),
          visibility: "agent-only",
        }),
        expect.objectContaining({
          text: "Your child thread finished",
          visibility: "agent-only",
        }),
      ]);
    });
  });

  it("drops a pending resume when the user sends a message first", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const { thread } = seedRunningThread(harness, fixture);

      await restartDaemon(harness, fixture);
      expect(queue(harness, thread.id).map((row) => row.payload.kind)).toEqual([
        "retry",
      ]);

      await sendMessage(harness, {
        mode: "auto",
        text: "Actually, do this instead",
        threadId: thread.id,
      });
      await sweepPastResume(harness);

      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Actually, do this instead",
      ]);
      expect(queue(harness, thread.id)).toEqual([]);
    });
  });

  it("resumes only turns the restart cut: not a manual stop, a pending question, or an archived thread", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const running = seedRunningThread(harness, fixture);
      const stopped = seedRunningThread(harness, fixture);
      moveThreadStatus(harness.deps, {
        move: "stop.requested",
        threadId: stopped.thread.id,
      });
      const asking = seedRunningThread(harness, fixture);
      const registered =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: asking.thread.id,
            turnId: asking.turnId,
            providerId: "codex",
            providerThreadId: asking.providerThreadId,
            providerRequestId: "question-1",
            payload: createUserQuestionPayload(),
          },
        });
      expect(registered.outcome).not.toBe("rejected");
      const archived = seedRunningThread(harness, fixture);
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, archived.thread.id))
        .run();

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(requestTexts(harness, running.thread.id)).toEqual([
        "Do the thing",
        RESUMED_WHILE_WORKING,
      ]);
      for (const other of [stopped, asking, archived]) {
        expect(queue(harness, other.thread.id)).toEqual([]);
        expect(requestTexts(harness, other.thread.id)).toEqual([
          "Do the thing",
        ]);
      }
      expect(threadStatus(harness, stopped.thread.id)).toBe("idle");
      expect(threadStatus(harness, asking.thread.id)).toBe("error");
      expect(interruptionErrorDetails(harness, asking.thread.id)).toEqual([
        "Please retry the thread to continue.",
      ]);
    });
  });

  it("wakes an idle thread whose background command the restart stopped, naming the command", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture, {
        text: "Run the migration",
      });
      seedBackgroundCommand(harness, fixture, waiting, {
        command: "./migrate.sh",
        description: "Run database migration",
        id: "task-migrate",
      });
      finishTurn(harness, waiting.thread.id);
      const quiet = seedRunningThread(harness, fixture);
      finishTurn(harness, quiet.thread.id);
      const archived = seedRunningThread(harness, fixture);
      seedBackgroundCommand(harness, fixture, archived, {
        command: "./archived.sh",
        description: "Archived job",
        id: "task-archived",
      });
      finishTurn(harness, archived.thread.id);
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, archived.thread.id))
        .run();
      expect(threadStatus(harness, waiting.thread.id)).toBe("idle");

      await restartDaemon(harness, fixture);

      expect(requireRetryPayload(queue(harness, waiting.thread.id)[0])).toEqual(
        {
          kind: "retry",
          retryOfTurnRequestId: waiting.requestId,
          attempt: 2,
          reason: "bb restarted",
        },
      );
      expect(interruptionErrors(harness, waiting.thread.id)).toEqual([]);

      await sweepPastResume(harness);

      expect(threadStatus(harness, waiting.thread.id)).toBe("active");
      expect(lastTurnRequest(harness, waiting.thread.id)).toMatchObject({
        retryOfRequestId: waiting.requestId,
        retryAttempt: 2,
        input: [
          {
            type: "text",
            visibility: "agent-only",
            text: [
              "[bb system]",
              "",
              "bb restarted and may have stopped this background work: `./migrate.sh` (Run database migration). The user didn't stop it. Check whether it's still running and how far it got, then restart it only if that is safe.",
            ].join("\n"),
          },
        ],
      });
      for (const other of [quiet, archived]) {
        expect(queue(harness, other.thread.id)).toEqual([]);
        expect(turnRequests(harness, other.thread.id)).toHaveLength(1);
      }
    });
  });

  it("names a long background command without splitting an emoji", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture, {
        text: "Run the migration",
      });
      seedBackgroundCommand(harness, fixture, waiting, {
        command: `echo ${"x".repeat(194)}\u{1F600} done`,
        description: "Echo a long line",
        id: "task-echo",
      });
      finishTurn(harness, waiting.thread.id);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      const text = requestTexts(harness, waiting.thread.id).at(-1);
      expect(text).toContain(`\`echo ${"x".repeat(194)}…\``);
      expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
    });
  });

  it("wakes an idle thread whose background command the daemon stopped as it shut down, once", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture);
      seedBackgroundCommand(harness, fixture, waiting, {
        command: "gh pr checks 7131 --watch",
        description: "Wait for CI",
        id: "task-ci",
      });
      finishTurn(harness, waiting.thread.id);
      settleBackgroundCommand(harness, fixture, waiting, {
        description: "Wait for CI",
        id: "task-ci",
        ownerStopped: true,
      });

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(requestTexts(harness, waiting.thread.id).at(-1)).toBe(
        [
          "[bb system]",
          "",
          "bb restarted and may have stopped this background work: `gh pr checks 7131 --watch` (Wait for CI). The user didn't stop it. Check whether it's still running and how far it got, then restart it only if that is safe.",
        ].join("\n"),
      );

      await finishTurnAndDrain(harness, waiting.thread.id);
      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(turnRequests(harness, waiting.thread.id)).toHaveLength(2);
      expect(queue(harness, waiting.thread.id)).toEqual([]);
    });
  });

  it("leaves an idle thread alone when its background command was stopped by the agent or the user", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture);
      seedBackgroundCommand(harness, fixture, waiting, {
        command: "pnpm dev",
        description: "Dev server",
        id: "task-dev",
      });
      settleBackgroundCommand(harness, fixture, waiting, {
        description: "Dev server",
        id: "task-dev",
        ownerStopped: false,
      });
      finishTurn(harness, waiting.thread.id);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(queue(harness, waiting.thread.id)).toEqual([]);
      expect(turnRequests(harness, waiting.thread.id)).toHaveLength(1);
    });
  });

  it("lists several stopped background jobs one per line, naming at most ten", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture);
      for (let index = 1; index <= 12; index += 1) {
        seedBackgroundCommand(harness, fixture, waiting, {
          command: `./job-${index}.sh`,
          description: `Job ${index}`,
          id: `task-${index}`,
        });
      }
      finishTurn(harness, waiting.thread.id);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(requestTexts(harness, waiting.thread.id).at(-1)).toBe(
        [
          "[bb system]",
          "",
          "bb restarted and may have stopped this background work:",
          ...Array.from(
            { length: 10 },
            (_, index) => `- \`./job-${index + 1}.sh\` (Job ${index + 1})`,
          ),
          "- and 2 more",
          "",
          "The user didn't stop them. Check whether each is still running and how far it got, then restart each only if that is safe.",
        ].join("\n"),
      );
    });
  });

  it("leaves an idle thread whose background command the restart stopped alone while the experiment is off", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedHostWithProject(harness);
      const waiting = seedRunningThread(harness, fixture);
      seedBackgroundCommand(harness, fixture, waiting, {
        command: "./migrate.sh",
        description: "Run database migration",
        id: "task-migrate",
      });
      finishTurn(harness, waiting.thread.id);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(threadStatus(harness, waiting.thread.id)).toBe("idle");
      expect(queue(harness, waiting.thread.id)).toEqual([]);
      expect(turnRequests(harness, waiting.thread.id)).toHaveLength(1);
    });
  });

  it("names the command a cut turn was running and the background work the restart stopped", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const running = seedRunningThread(harness, fixture);
      seedBackgroundCommand(harness, fixture, running, {
        command: "pnpm dev",
        description: "Start the dev server",
        id: "task-dev",
      });
      seedNextEvent(harness, fixture, {
        providerThreadId: running.providerThreadId,
        threadId: running.thread.id,
        turnId: running.turnId,
        type: "item/started",
        data: commandItem({
          command: "pnpm db:migrate",
          id: "foreground-migrate",
          status: "pending",
        }),
      });

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(requestTexts(harness, running.thread.id).at(-1)).toBe(
        [
          "[bb system]",
          "",
          "bb restarted while you were running `pnpm db:migrate`. The restart cut it off, not the user, even if your history says the user rejected it. Check what it finished, then continue the task, rerunning it only if that is safe. It also stopped this background work: `pnpm dev` (Start the dev server). Check how far it got, and restart it only if that is safe.",
        ].join("\n"),
      );
    });
  });

  it("stops resuming a turn after three restarts in a row cut it off", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const { requestId, thread } = seedRunningThread(harness, fixture);

      for (const attempt of [2, 3, 4]) {
        await restartDaemon(harness, fixture);
        await sweepPastResume(harness);
        expect(lastTurnRequest(harness, thread.id)).toMatchObject({
          retryOfRequestId: requestId,
          retryAttempt: attempt,
        });
        expect(threadStatus(harness, thread.id)).toBe("active");
      }

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(threadStatus(harness, thread.id)).toBe("error");
      expect(queue(harness, thread.id)).toEqual([]);
      expect(turnRequests(harness, thread.id)).toHaveLength(4);
      expect(interruptionErrorDetails(harness, thread.id).at(-1)).toBe(
        "Please retry the thread to continue.",
      );
    });
  });

  it("leaves cut threads in error while the experiment is off", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedHostWithProject(harness);
      const first = seedRunningThread(harness, fixture);

      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(threadStatus(harness, first.thread.id)).toBe("error");
      expect(queue(harness, first.thread.id)).toEqual([]);
      expect(requestTexts(harness, first.thread.id)).toEqual(["Do the thing"]);
      expect(interruptionErrorDetails(harness, first.thread.id)).toEqual([
        "Please retry the thread to continue.",
      ]);

      continueAfterRestarts(harness, true);
      const second = seedRunningThread(harness, fixture);
      await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(requestTexts(harness, first.thread.id)).toEqual(["Do the thing"]);
      expect(requestTexts(harness, second.thread.id)).toEqual([
        "Do the thing",
        RESUMED_WHILE_WORKING,
      ]);
    });
  });

  it("tells the parent nothing when a child resumes, and tells it when the child finishes", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const parent = seedThread(harness.deps, {
        environmentId: fixture.environment.id,
        projectId: fixture.project.id,
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: fixture.environment.id,
        inputText: "Delegate the work",
        providerThreadId: `provider-${parent.id}`,
        threadId: parent.id,
      });
      const child = seedRunningThread(harness, fixture, {
        parentThreadId: parent.id,
      });

      const sessionId = await restartDaemon(harness, fixture);
      await sweepPastResume(harness);

      expect(threadStatus(harness, child.thread.id)).toBe("active");
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(queue(harness, parent.id)).toEqual([]);
      expect(
        turnRequests(harness, parent.id).map((request) => request.initiator),
      ).toEqual(["user"]);

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: fixture.host.id }),
        body: JSON.stringify({
          sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: child.thread.id,
              event: {
                type: "turn/started",
                threadId: child.thread.id,
                providerThreadId: child.providerThreadId,
                scope: turnScope("resumed-turn"),
              },
            },
            {
              threadId: child.thread.id,
              event: {
                type: "turn/completed",
                threadId: child.thread.id,
                providerThreadId: child.providerThreadId,
                scope: turnScope("resumed-turn"),
                status: "completed",
              },
            },
          ]),
        }),
      });
      expect(response.status).toBe(200);

      await vi.waitFor(
        () =>
          expect(
            turnRequests(harness, parent.id).map(
              (request) => request.initiator,
            ),
          ).toEqual(["user", "system"]),
        { timeout: 10_000 },
      );
    });
  });
});

describe("holding sends while bb restarts to update", () => {
  function seedIdleThread(harness: TestAppHarness, fixture: HostFixture) {
    const seeded = seedRunningThread(harness, fixture);
    moveThreadStatus(harness.deps, {
      move: "run.succeeded",
      threadId: seeded.thread.id,
    });
    return seeded;
  }

  function waits(harness: TestAppHarness, threadId: string) {
    return queue(harness, threadId).map((row) => row.waitingOn?.kind ?? null);
  }

  it("holds a send while the restart is pending and sends it at once when the update is called off", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedHostWithProject(harness);
      const { thread } = seedIdleThread(harness, fixture);
      const sendHold = createAppUpdateSendHold(harness.deps);

      sendHold.hold();
      await sendMessage(harness, {
        mode: "auto",
        text: "Held follow-up",
        threadId: thread.id,
      });

      expect(requestTexts(harness, thread.id)).toEqual(["Do the thing"]);
      expect(waits(harness, thread.id)).toEqual(["app-update"]);

      sendHold.release();

      await vi.waitFor(() =>
        expect(requestTexts(harness, thread.id)).toEqual([
          "Do the thing",
          "Held follow-up",
        ]),
      );
      expect(queue(harness, thread.id)).toEqual([]);
    });
  });

  it("sends held messages after the restart, behind the resume, in order", async () => {
    await withTestHarness(async (harness) => {
      continueAfterRestarts(harness, true);
      const fixture = seedHostWithProject(harness);
      const running = seedRunningThread(harness, fixture);
      const idle = seedIdleThread(harness, fixture);

      createAppUpdateSendHold(harness.deps).hold();
      await sendMessage(harness, {
        mode: "auto",
        text: "First follow-up",
        threadId: running.thread.id,
      });
      await sendMessage(harness, {
        mode: "queue-if-active",
        text: "Second follow-up",
        threadId: running.thread.id,
      });
      await sendMessage(harness, {
        mode: "auto",
        text: "Idle follow-up",
        threadId: idle.thread.id,
      });
      expect(waits(harness, running.thread.id)).toEqual([
        "app-update",
        "app-update",
      ]);
      expect(waits(harness, idle.thread.id)).toEqual(["app-update"]);

      handleDaemonSocketClosed(harness.deps, {
        sessionId: fixture.session.id,
      });
      releaseSendsHeldAcrossRestart(harness.deps);
      await vi.waitFor(() =>
        expect([
          ...waits(harness, running.thread.id),
          ...waits(harness, idle.thread.id),
        ]).not.toContain("app-update"),
      );
      await restartDaemon(harness, fixture);

      expect(requestTexts(harness, idle.thread.id)).toEqual([
        "Do the thing",
        "Idle follow-up",
      ]);
      expect(
        queue(harness, running.thread.id).map((row) => row.payload.kind),
      ).toEqual(["retry", "inline", "inline"]);

      await sweepPastResume(harness);
      await finishTurnAndDrain(harness, running.thread.id);
      await finishTurnAndDrain(harness, running.thread.id);

      expect(requestTexts(harness, running.thread.id)).toEqual([
        "Do the thing",
        RESUMED_WHILE_WORKING,
        "First follow-up",
        "Second follow-up",
      ]);
      expect(queue(harness, running.thread.id)).toEqual([]);
    });
  });
});
