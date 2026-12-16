import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  claimQueuedThreadMessageGroup,
  environments,
  queuedThreadMessages,
  threads,
  getLatestThreadSequence,
  getThread,
  listQueuedThreadMessages,
  setThreadExecutionOverride,
} from "@bb/db";
import { threadSchema, type ThreadQueuedMessage } from "@bb/domain";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices, type ServiceClient } from "@get-bb/plugin";
import { Threads } from "@get-bb/plugin/threads";
import { definePlugin } from "@get-bb/plugin/server";
import { TurnLifecycle } from "@get-bb/plugin/lifecycle";
import {
  installServiceEntry,
  installServiceReader,
} from "../helpers/service-reader.js";
import { ThreadEvents } from "@get-bb/plugin/thread-events";
import { ThreadDelivery } from "@get-bb/plugin/thread-delivery";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { sendQueuedMessageNow } from "../../src/services/threads/queued-messages.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { readThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { buildTurnFailedEvent } from "../../src/services/threads/turn-failed.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  forgetQueuedCommand,
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const WORKSPACE_PATH = "/tmp/turn-failed-project";

const threadFailedTurnBody = z.object({
  failedTurn: z
    .object({
      turnRequestId: z.string(),
      inputAccepted: z.boolean(),
      retryQueued: z.boolean(),
    })
    .nullable(),
});

type MessageDispatchRegistration = PluginHookRegistration<"message.dispatch">;

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

function installHooks(
  handlers: Partial<{ "message.dispatch": MessageDispatchRegistration[] }>,
): void {
  const registry: HookRegistry = {
    "message.dispatch": handlers["message.dispatch"] ?? [],
    "thread.delete_finalize": [],
  };
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
    isLoadingPlugins: () => false,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setPluginHookProvider(undefined);
  setPluginThreadEventEmitter(undefined);
});

function recordTurnFailedAnnouncements(): string[] {
  const announced: string[] = [];
  setPluginThreadEventEmitter({
    emitThreadEvents: () => {},
    emitTerminalInput: () => {},
    emitHostDeleted: () => {},
    emitEnvironmentRemoved: () => {},
    emitThreadCreated: () => {},
    emitThreadActive: () => {},
    emitThreadIdle: () => {},
    emitThreadFailed: () => {},
    emitThreadArchived: () => {},
    emitThreadDeleted: () => {},
    emitThreadRead: () => {},
    emitInteractionPending: () => {},
    emitMessageQueued: () => {},
    emitMessageDispatched: () => {},
    emitMessageCancelled: () => {},
    emitThreadUnarchived: () => {},
    emitThreadParentChanged: () => {},
    emitTurnFailed: (threadId) => announced.push(threadId),
  });
  return announced;
}

function seedFailableThread(harness: TestAppHarness, hostId: string) {
  const { host } = seedHostSession(harness.deps, { id: hostId });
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
    status: "active",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    inputText: "Do the thing",
    providerThreadId: `provider-${hostId}`,
    threadId: thread.id,
  });
  return {
    environment,
    host,
    project,
    thread,
    requestId: lastTurnRequest(harness, thread.id).requestId,
  };
}

interface StoredTurnRequest {
  execution: { model: string };
  initiator: string;
  input: { text: string; visibility?: string }[];
  requestId: string;
  retryAttempt?: number;
  retryOfRequestId?: string;
}

function turnRequestData(event: { data: string }): StoredTurnRequest {
  return JSON.parse(event.data) as StoredTurnRequest;
}

function lastTurnRequest(
  harness: TestAppHarness,
  threadId: string,
): StoredTurnRequest {
  const events = turnRequests(harness, threadId);
  const last = events[events.length - 1];
  if (last === undefined) throw new Error("expected a turn request");
  return turnRequestData(last);
}

function seedRateLimitFailure(
  harness: TestAppHarness,
  args: {
    environmentId: string;
    threadId: string;
    resetsAtMs: number;
    category?: string;
  },
) {
  const providerThreadId = "provider-session";
  seedEvent(harness.deps, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    providerThreadId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: args.threadId }) + 1,
    type: "provider/rateLimits/updated",
    scope: { kind: "thread" },
    data: {
      providerThreadId,
      rateLimits: {
        providerId: "codex",
        status: "blocked",
        kind: "subscription-window",
        windows: [
          {
            providerKey: "primary",
            label: "Current session",
            status: "blocked",
            resetsAtMs: args.resetsAtMs,
          },
        ],
        reachedReason: "rate_limit_reached",
        overageStatus: null,
        overageReason: null,
      },
    },
  });
  seedEvent(harness.deps, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    providerThreadId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: args.threadId }) + 1,
    type: "provider/error",
    scope: { kind: "thread" },
    data: {
      providerThreadId,
      message: "Usage limit reached",
      errorInfo: {
        category: args.category ?? "rate-limit",
        providerCode: "usage_limit_reached",
        httpStatusCode: 429,
      },
    },
  });
}

function seedInputAccepted(
  harness: TestAppHarness,
  args: { environmentId: string; threadId: string; requestId: string },
) {
  const providerThreadId = "provider-session";
  seedEvent(harness.deps, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    providerThreadId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: args.threadId }) + 1,
    type: "turn/input/accepted",
    scope: { kind: "turn", turnId: "turn-1" },
    data: {
      providerThreadId,
      clientRequestId: args.requestId,
    },
  });
}

function seedDoorRejection(
  harness: TestAppHarness,
  args: {
    environmentId: string;
    threadId: string;
    requestId: string;
    reason: string;
  },
) {
  seedEvent(harness.deps, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    sequence:
      getLatestThreadSequence(harness.db, { threadId: args.threadId }) + 1,
    type: "client/turn/rejected",
    scope: { kind: "thread" },
    data: {
      requestId: args.requestId,
      reason: args.reason,
      message: "Command turn.submit failed",
    },
  });
}

function failThread(harness: TestAppHarness, threadId: string): void {
  moveThreadStatus(harness.deps, { move: "run.failed", threadId });
}

function turnRequests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId }).filter(
    (event) => event.type === "client/turn/requested",
  );
}

function queuedRows(
  harness: TestAppHarness,
  threadId: string,
): ThreadQueuedMessage[] {
  return listQueuedThreadMessages(harness.db, threadId)
    .map(toThreadQueuedMessage)
    .filter((entry) => entry.waitingOn !== null);
}

function onlyQueuedRow(
  harness: TestAppHarness,
  threadId: string,
): ThreadQueuedMessage {
  const rows = queuedRows(harness, threadId);
  if (rows.length !== 1 || rows[0] === undefined) {
    throw new Error(`expected exactly one queued row, found ${rows.length}`);
  }
  return rows[0];
}

function requireThread(harness: TestAppHarness, threadId: string) {
  const thread = getThread(harness.db, threadId);
  if (thread === null) throw new Error("expected a thread");
  return thread;
}

async function sweepPastResume(harness: TestAppHarness): Promise<void> {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: Date.now() + 120_000,
  });
}

async function sendUserMessage(
  harness: TestAppHarness,
  threadId: string,
  text: string,
): Promise<void> {
  const delivery = await attemptDispatch(harness.deps, {
    senderUserId: null,
    systemNotice: null,
    thread: requireThread(harness, threadId),
    payload: {
      mode: "queue-if-active",
      input: [{ type: "text", text, mentions: [] }],
    },
    source: { kind: "inline" },
    queuePayload: { kind: "inline" },
    pluginSubmission: null,
    origin: null,
    originPluginId: null,
    startedOnBehalfOf: null,
    trigger: "user",
  });
  expect(delivery.kind).toBe("dispatched");
}

async function failAndRetry(
  harness: TestAppHarness,
  args: {
    environmentId: string;
    threadId: string;
    accepted: boolean;
    sendAt: number;
  },
) {
  const { requestId } = lastTurnRequest(harness, args.threadId);
  if (args.accepted) {
    seedInputAccepted(harness, {
      environmentId: args.environmentId,
      threadId: args.threadId,
      requestId,
    });
  }
  seedRateLimitFailure(harness, {
    environmentId: args.environmentId,
    threadId: args.threadId,
    resetsAtMs: args.sendAt,
  });
  failThread(harness, args.threadId);
  return retryFailedTurn(harness.deps, {
    thread: requireThread(harness, args.threadId),
    request: {
      turnRequestId: requestId,
      sendAt: args.sendAt,
      reason: "Rate limited",
    },
  });
}

async function drainRecoveries(
  harness: TestAppHarness,
  threadId: string,
): Promise<number> {
  const before = turnRequests(harness, threadId).length;
  while (
    queuedRows(harness, threadId).some(
      (row) => row.waitingOn?.kind !== "superseded",
    )
  ) {
    await sweepPastResume(harness);
    moveThreadStatus(harness.deps, { move: "run.succeeded", threadId });
    await runQueuedMessageDispatch(harness.deps, {
      kind: "thread-ready",
      threadId,
    });
  }
  return turnRequests(harness, threadId).length - before;
}

describe("the turn.failed announcement", () => {
  it("carries the failed turn's ids and the provider's failure facts", async () => {
    await withTestHarness(async (harness) => {
      const announced = vi.fn();
      await installServiceEntry(
        harness,
        "failed-turn",
        definePlugin({
          inject: [TurnLifecycle],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("threads");
            ctx.on("threads/turns/failed", (value) => {
              announced(value);
            });
          },
        }),
      );
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-ctx",
      );
      const resetsAtMs = Date.now() + 3_600_000;
      seedRateLimitFailure(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        resetsAtMs,
      });

      failThread(harness, thread.id);

      const event = buildTurnFailedEvent(harness.db, thread.id);
      if (event === null) throw new Error("expected a turn.failed payload");
      await vi.waitFor(() =>
        expect(announced).toHaveBeenCalledExactlyOnceWith(event),
      );
      expect(event.threadId).toBe(thread.id);
      expect(event.requestId).toBe(requestId);
      expect(event.attemptNumber).toBe(1);
      expect(event.errorInfo).toEqual({
        category: "rate-limit",
        providerCode: "usage_limit_reached",
        httpStatusCode: 429,
      });
      expect(event.rateLimits?.windows[0]?.resetsAtMs).toBe(resetsAtMs);
    });
  });

  it("labels a typed door rejection and reports the input as never accepted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-door",
      );
      seedDoorRejection(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId,
        reason: "rate_limited",
      });
      failThread(harness, thread.id);

      const event = buildTurnFailedEvent(harness.db, thread.id);
      expect(event?.errorInfo).toEqual({
        category: "rate-limit",
        providerCode: null,
        httpStatusCode: null,
      });
      expect(event?.turnId).toBeNull();
      expect(event?.inputAccepted).toBe(false);

      const unmapped = seedFailableThread(harness, "host-door-unmapped");
      seedDoorRejection(harness, {
        environmentId: unmapped.environment.id,
        threadId: unmapped.thread.id,
        requestId: unmapped.requestId,
        reason: "stale_turn",
      });
      failThread(harness, unmapped.thread.id);
      expect(
        buildTurnFailedEvent(harness.db, unmapped.thread.id)?.errorInfo,
      ).toBeNull();

      const timedOut = seedFailableThread(harness, "host-door-timeout");
      seedDoorRejection(harness, {
        environmentId: timedOut.environment.id,
        threadId: timedOut.thread.id,
        requestId: timedOut.requestId,
        reason: "provider_timeout",
      });
      failThread(harness, timedOut.thread.id);
      expect(
        buildTurnFailedEvent(harness.db, timedOut.thread.id)?.errorInfo,
      ).toEqual({
        category: "connection-failed",
        providerCode: null,
        httpStatusCode: null,
      });
    });
  });

  it("reports acceptance when the provider took the input before failing", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-accepted",
      );
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId,
      });
      seedRateLimitFailure(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        resetsAtMs: Date.now() + 3_600_000,
      });
      failThread(harness, thread.id);

      expect(buildTurnFailedEvent(harness.db, thread.id)?.inputAccepted).toBe(
        true,
      );
    });
  });

  it("is announced for a failure and for nothing else", async () => {
    await withTestHarness(async (harness) => {
      const announced = recordTurnFailedAnnouncements();
      const succeeding = seedFailableThread(harness, "host-ok").thread;
      const failing = seedFailableThread(harness, "host-not-ok").thread;

      moveThreadStatus(harness.deps, {
        move: "run.succeeded",
        threadId: succeeding.id,
      });
      expect(announced).toEqual([]);

      failThread(harness, failing.id);
      expect(announced).toEqual([failing.id]);
    });
  });
});

describe("retrying a failed turn", () => {
  it("queues a by-reference row on the clock and re-submits the original turn", async () => {
    await withTestHarness(async (harness) => {
      const sendAt = Date.now() + 60_000;
      const { requestId, thread } = seedFailableThread(harness, "host-retry");
      failThread(harness, thread.id);

      const result = await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: requestId, sendAt, reason: "Rate limited" },
      });

      expect(result).toMatchObject({
        delivery: "queued",
        turnRequestId: requestId,
        attempt: 2,
      });
      const queued = onlyQueuedRow(harness, thread.id);
      expect(queued.payload).toEqual({
        kind: "retry",
        retryOfTurnRequestId: requestId,
        attempt: 2,
        reason: "Rate limited",
      });
      expect(queued.waitingOn).toEqual({ kind: "time" });
      expect(queued.sendAt).toBe(sendAt);

      await sweepPastResume(harness);

      const requests = turnRequests(harness, thread.id);
      expect(requests).toHaveLength(2);
      const retryRequest = requests[1];
      if (retryRequest === undefined) throw new Error("expected a retry turn");
      const data = turnRequestData(retryRequest);

      expect(data.retryOfRequestId).toBe(requestId);
      expect(data.retryAttempt).toBe(2);
      expect(data.input[0]?.text).toBe("Do the thing");
      expect(data.execution.model).toBe("gpt-5");
      expect(data.initiator).toBe("system");
      expect(data.input[0]?.visibility).toBe("agent-only");
      const userRequests = turnRequests(harness, thread.id).filter(
        (event) => turnRequestData(event).initiator === "user",
      );
      expect(userRequests).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("moves a waiting retry earlier in place, keeping its attempt", async () => {
    await withTestHarness(async (harness) => {
      const sendAt = Date.now() + 3_600_000;
      const { requestId, thread } = seedFailableThread(
        harness,
        "host-retry-move",
      );
      failThread(harness, thread.id);
      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: requestId, sendAt, reason: "Rate limited" },
      });
      const queued = onlyQueuedRow(harness, thread.id);
      const earlier = Date.now() + 60_000;

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queued.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedUpdatedAt: queued.updatedAt,
            sendAt: earlier,
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        id: queued.id,
        payload: queued.payload,
        sendAt: earlier,
      });

      await sweepPastResume(harness);

      const data = lastTurnRequest(harness, thread.id);
      expect(data.retryOfRequestId).toBe(requestId);
      expect(data.retryAttempt).toBe(2);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("continues an accepted turn instead of re-asking it", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-continue",
      );
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId,
      });
      failThread(harness, thread.id);

      const result = await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: {
          turnRequestId: requestId,
          sendAt: null,
          reason: "Rate limited",
        },
      });
      expect(result.delivery).toBe("sent");

      const requests = turnRequests(harness, thread.id);
      expect(requests).toHaveLength(2);
      const retryRequest = requests[1];
      if (retryRequest === undefined) throw new Error("expected a retry turn");
      const data = turnRequestData(retryRequest);
      expect(data.retryOfRequestId).toBe(requestId);
      expect(data.retryAttempt).toBe(2);
      expect(data.input).toHaveLength(1);
      expect(data.input[0]?.text).toBe("Please continue.");
      expect(data.input[0]?.visibility).toBe("agent-only");
    });
  });

  it("dispatches immediately when no instant is named", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedFailableThread(harness, "host-retry-now");
      failThread(harness, thread.id);

      const result = await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: null, sendAt: null, reason: "Retry" },
      });

      expect(result.delivery).toBe("sent");
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(turnRequests(harness, thread.id)).toHaveLength(2);
    });
  });

  it("replays the failed attempt's execution instead of re-resolving today's", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(harness, "host-exec");
      failThread(harness, thread.id);
      setThreadExecutionOverride(harness.db, {
        threadId: thread.id,
        modelOverride: "gpt-6-pro",
        reasoningLevelOverride: "max",
      });

      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: requestId, sendAt: null, reason: "Retry" },
      });

      const requests = turnRequests(harness, thread.id);
      const retryRequest = requests[1];
      if (retryRequest === undefined) throw new Error("expected a retry turn");
      expect(turnRequestData(retryRequest).execution.model).toBe("gpt-5");
      expect(requireThread(harness, thread.id).modelOverride).toBe("gpt-6-pro");
      expect(requireThread(harness, thread.id).reasoningLevelOverride).toBe(
        "max",
      );
    });
  });

  it("refuses the second of two concurrent retries of one failure", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(harness, "host-race");
      failThread(harness, thread.id);
      const retry = () =>
        retryFailedTurn(harness.deps, {
          thread: requireThread(harness, thread.id),
          request: {
            turnRequestId: requestId,
            sendAt: Date.now() + 60_000,
            reason: "Rate limited",
          },
        });

      const outcomes = await Promise.allSettled([retry(), retry()]);

      expect(
        outcomes.filter((outcome) => outcome.status === "fulfilled"),
      ).toHaveLength(1);
      const rejected = outcomes.find(
        (outcome) => outcome.status === "rejected",
      );
      expect(
        (rejected as PromiseRejectedResult | undefined)?.reason,
      ).toMatchObject({ body: { code: "retry_already_queued" } });
      expect(queuedRows(harness, thread.id)).toHaveLength(1);
    });
  });

  it("counts a retry's own failure as a later attempt of the same original", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(
        harness,
        "host-attempts",
      );
      failThread(harness, thread.id);
      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: {
          turnRequestId: requestId,
          sendAt: Date.now() + 60_000,
          reason: "Rate limited",
        },
      });
      await sweepPastResume(harness);

      failThread(harness, thread.id);
      const failedAgain = buildTurnFailedEvent(harness.db, thread.id);
      expect(failedAgain?.attemptNumber).toBe(2);
      expect(failedAgain?.requestId).not.toBe(requestId);

      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: {
          turnRequestId: failedAgain?.requestId ?? null,
          sendAt: Date.now() + 60_000,
          reason: "Rate limited",
        },
      });
      expect(onlyQueuedRow(harness, thread.id).payload).toEqual({
        kind: "retry",
        retryOfTurnRequestId: requestId,
        attempt: 3,
        reason: "Rate limited",
      });
    });
  });

  it("still passes the dispatch hook when the retry comes back", async () => {
    await withTestHarness(async (harness) => {
      let dispatchCalls = 0;
      installHooks({
        "message.dispatch": [
          {
            pluginId: "concurrency-limit",
            handler: (context) => {
              dispatchCalls += 1;
              if (context.queuedMessages.length === 0) {
                return { action: "proceed" };
              }
              expect(context.queuedMessages[0]?.payload.kind).toBe("retry");
              return { action: "wait", reason: "At capacity" };
            },
          },
        ],
      });
      const { thread } = seedFailableThread(harness, "host-limit");
      failThread(harness, thread.id);
      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: {
          turnRequestId: null,
          sendAt: Date.now() + 60_000,
          reason: "Rate limited",
        },
      });

      await sweepPastResume(harness);

      expect(dispatchCalls).toBe(2);
      expect(turnRequests(harness, thread.id)).toHaveLength(1);
      const requeued = onlyQueuedRow(harness, thread.id);
      expect(requeued.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "concurrency-limit",
        reason: "At capacity",
      });
      expect(requeued.sendAt).toBeNull();
      expect(requeued.payload.kind).toBe("retry");
    });
  });

  it("leaves one waiting retry after later accepted failures", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedFailableThread(harness, "host-join");
      const failure = (sendAt: number) =>
        failAndRetry(harness, {
          environmentId: environment.id,
          threadId: thread.id,
          accepted: true,
          sendAt,
        });
      await failure(Date.now() + 3_600_000);
      await sendUserMessage(harness, thread.id, "Also check the tests");
      await failure(Date.now() + 1_800_000);
      await sendUserMessage(harness, thread.id, "And the docs");
      const latestSendAt = Date.now() + 60_000;
      const lastRequestId = lastTurnRequest(harness, thread.id).requestId;
      const last = await failure(latestSendAt);

      const waiting = onlyQueuedRow(harness, thread.id);
      expect(last).toEqual({
        ok: true,
        delivery: "queued",
        turnRequestId: lastRequestId,
        attempt: 2,
        queuedMessageId: waiting.id,
        waitingOn: { kind: "time" },
        sendAt: latestSendAt,
      });
      expect(waiting.sendAt).toBe(latestSendAt);
      expect(await drainRecoveries(harness, thread.id)).toBe(1);
    });
  });

  it("keeps a separate retry for every input the provider never accepted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedFailableThread(
        harness,
        "host-unaccepted",
      );
      const sendAt = Date.now() + 60_000;
      const failure = () =>
        failAndRetry(harness, {
          environmentId: environment.id,
          threadId: thread.id,
          accepted: false,
          sendAt,
        });
      await failure();
      await sendUserMessage(harness, thread.id, "Also check the tests");
      await failure();

      expect(
        queuedRows(harness, thread.id).map((row) => ({
          text: row.content[0],
          waitingOn: row.waitingOn?.kind,
        })),
      ).toEqual([
        {
          text: expect.objectContaining({ text: "Do the thing" }),
          waitingOn: "superseded",
        },
        {
          text: expect.objectContaining({ text: "Also check the tests" }),
          waitingOn: "time",
        },
      ]);
      expect(await drainRecoveries(harness, thread.id)).toBe(1);
    });
  });

  it("gives an accepted failure its own retry when the thread's only retry is Not sent", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-join-not-sent",
      );
      await failAndRetry(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        accepted: false,
        sendAt: Date.now() + 3_600_000,
      });
      await sendUserMessage(harness, thread.id, "Also check the tests");
      const laterRequestId = lastTurnRequest(harness, thread.id).requestId;
      const sendAt = Date.now() + 60_000;
      const later = await failAndRetry(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        accepted: true,
        sendAt,
      });

      expect(later).toMatchObject({
        delivery: "queued",
        turnRequestId: laterRequestId,
        waitingOn: { kind: "time" },
        sendAt,
      });
      expect(
        queuedRows(harness, thread.id).map((row) => ({
          retryOf:
            row.payload.kind === "retry"
              ? row.payload.retryOfTurnRequestId
              : null,
          waitingOn: row.waitingOn?.kind,
        })),
      ).toEqual([
        { retryOf: requestId, waitingOn: "superseded" },
        { retryOf: laterRequestId, waitingOn: "time" },
      ]);
    });
  });

  it("refuses a thread that has not failed, a turn that is not the failed one, and a second live retry", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(harness, "host-refuse");
      const retry = (turnRequestId: string | null) =>
        retryFailedTurn(harness.deps, {
          thread: requireThread(harness, thread.id),
          request: {
            turnRequestId,
            sendAt: Date.now() + 60_000,
            reason: "Retry",
          },
        });

      await expect(retry(null)).rejects.toMatchObject({
        body: { code: "no_failed_turn" },
      });

      failThread(harness, thread.id);
      await expect(retry("creq_2222222222")).rejects.toMatchObject({
        body: { code: "no_failed_turn" },
      });

      await retry(requestId);
      await expect(retry(requestId)).rejects.toMatchObject({
        body: { code: "retry_already_queued" },
      });
      expect(queuedRows(harness, thread.id)).toHaveLength(1);

      const claimed = claimQueuedThreadMessageGroup(
        harness.db,
        harness.deps.hub,
        onlyQueuedRow(harness, thread.id).id,
        { kind: "explicit-send" },
      );
      expect(claimed).toHaveLength(1);
      await expect(retry(requestId)).rejects.toMatchObject({
        body: { code: "retry_already_queued" },
      });
    });
  });

  it("reports the failed turn on the thread exactly while a retry would be accepted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-failed-turn",
      );
      const failedTurn = async () => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}`,
        );
        expect(response.status).toBe(200);
        return threadFailedTurnBody.parse(await response.json()).failedTurn;
      };
      const retry = () =>
        harness.app.request(`/api/v1/threads/${thread.id}/retry`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sendAt: Date.now() + 60_000 }),
        });

      expect(await failedTurn()).toBeNull();

      failThread(harness, thread.id);
      expect(await failedTurn()).toEqual({
        turnRequestId: requestId,
        inputAccepted: false,
        retryQueued: false,
      });

      expect((await retry()).status).toBe(200);
      expect(await failedTurn()).toEqual({
        turnRequestId: requestId,
        inputAccepted: false,
        retryQueued: true,
      });
      expect((await retry()).status).toBe(409);

      harness.db
        .delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.threadId, thread.id))
        .run();
      await sendUserMessage(harness, thread.id, "Now the next thing");
      const later = lastTurnRequest(harness, thread.id).requestId;
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId: later,
      });
      failThread(harness, thread.id);
      expect(await failedTurn()).toEqual({
        turnRequestId: later,
        inputAccepted: true,
        retryQueued: false,
      });

      harness.db
        .update(threads)
        .set({ failureKind: "provisioning" })
        .where(eq(threads.id, thread.id))
        .run();
      expect(await failedTurn()).toBeNull();
      const refused = await retry();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: "no_failed_turn" });
    });
  });

  it("re-sends a never-started turn once however many times it is retried", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedFailableThread(harness, "host-repeat");
      for (let attempt = 2; attempt <= 6; attempt += 1) {
        failThread(harness, thread.id);
        await retryFailedTurn(harness.deps, {
          thread: requireThread(harness, thread.id),
          request: { turnRequestId: null, sendAt: null, reason: "Retry" },
        });
        expect(lastTurnRequest(harness, thread.id)).toMatchObject({
          retryAttempt: attempt,
          input: [{ text: "Do the thing", visibility: "agent-only" }],
        });
      }
    });
  });

  it("counts and re-sends a retry once when it has to reprovision the workspace", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-reprovision",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: WORKSPACE_PATH,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: WORKSPACE_PATH,
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Do the thing",
        providerThreadId: "provider-reprovision",
        threadId: thread.id,
      });
      failThread(harness, thread.id);
      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: null, sendAt: null, reason: "Retry" },
      });
      harness.db
        .update(environments)
        .set({ status: "error" })
        .where(eq(environments.id, environment.id))
        .run();
      failThread(harness, thread.id);

      await retryFailedTurn(harness.deps, {
        thread: requireThread(harness, thread.id),
        request: { turnRequestId: null, sendAt: null, reason: "Retry" },
      });

      const resent = [{ text: "Do the thing", visibility: "agent-only" }];
      expect(requireThread(harness, thread.id).status).toBe("starting");
      expect(lastTurnRequest(harness, thread.id)).toMatchObject({
        retryAttempt: 3,
        input: resent,
      });
      expect(
        readThreadProvisionContext(harness.db, thread.id)?.request.input,
      ).toMatchObject(resent);
    });
  });
});

function liveQueue(harness: TestAppHarness, threadId: string) {
  return listQueuedThreadMessages(harness.db, threadId).map(
    toThreadQueuedMessage,
  );
}

function requestTexts(harness: TestAppHarness, threadId: string): string[] {
  return turnRequests(harness, threadId).map(
    (event) => turnRequestData(event).input[0]?.text ?? "",
  );
}

async function scheduleRetry(
  harness: TestAppHarness,
  args: { threadId: string; requestId: string },
): Promise<void> {
  await retryFailedTurn(harness.deps, {
    thread: requireThread(harness, args.threadId),
    request: {
      turnRequestId: args.requestId,
      sendAt: Date.now() + 60_000,
      reason: "Rate limited",
    },
  });
}

async function sendNewMessage(
  harness: TestAppHarness,
  args: { threadId: string; text: string; sendAt?: number },
): Promise<void> {
  await acceptThreadSendRequest(harness.deps, {
    senderUserId: null,
    payload: {
      input: textInput(args.text),
      mode: "auto",
      ...(args.sendAt === undefined ? {} : { sendAt: args.sendAt }),
    },
    thread: requireThread(harness, args.threadId),
  });
}

describe("a queued retry", () => {
  it("is kept as Not sent when a newer message overtakes input the provider never accepted", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(
        harness,
        "host-superseded",
      );
      failThread(harness, thread.id);
      await scheduleRetry(harness, { threadId: thread.id, requestId });

      await sendNewMessage(harness, {
        threadId: thread.id,
        text: "Do something else",
      });

      const notSent = onlyQueuedRow(harness, thread.id);
      expect(notSent.payload.kind).toBe("retry");
      expect(notSent.waitingOn).toEqual({ kind: "superseded" });
      expect(notSent.sendAt).toBeNull();

      await sweepPastResume(harness);
      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Do something else",
      ]);

      moveThreadStatus(harness.deps, {
        move: "run.succeeded",
        threadId: thread.id,
      });
      await sendQueuedMessageNow(harness.deps, {
        mode: "auto",
        queuedMessageId: notSent.id,
        threadId: thread.id,
      });

      const requests = turnRequests(harness, thread.id);
      expect(requests).toHaveLength(3);
      expect(turnRequestData(requests[2]!)).toMatchObject({
        retryOfRequestId: requestId,
        input: [expect.objectContaining({ text: "Do the thing" })],
      });
      expect(liveQueue(harness, thread.id)).toEqual([]);
    });
  });

  it("is dropped when a newer message overtakes a turn the provider accepted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-dropped",
      );
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId,
      });
      failThread(harness, thread.id);
      await scheduleRetry(harness, { threadId: thread.id, requestId });

      await sendNewMessage(harness, {
        threadId: thread.id,
        text: "Do something else",
      });

      expect(liveQueue(harness, thread.id)).toEqual([]);
      await sweepPastResume(harness);
      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Do something else",
      ]);
    });
  });

  it("leaves no continue waiting beside a newer accepted failure's notice", async () => {
    await withTestHarness(async (harness) => {
      const { environment, requestId, thread } = seedFailableThread(
        harness,
        "host-notice-overtaken",
      );
      const failedTurn = async () => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}`,
        );
        expect(response.status).toBe(200);
        return threadFailedTurnBody.parse(await response.json()).failedTurn;
      };
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId,
      });
      failThread(harness, thread.id);
      await scheduleRetry(harness, { threadId: thread.id, requestId });
      expect(await failedTurn()).toMatchObject({ retryQueued: true });

      await sendNewMessage(harness, {
        threadId: thread.id,
        text: "Do something else",
      });
      const later = lastTurnRequest(harness, thread.id).requestId;
      seedInputAccepted(harness, {
        environmentId: environment.id,
        threadId: thread.id,
        requestId: later,
      });
      failThread(harness, thread.id);

      expect(liveQueue(harness, thread.id)).toEqual([]);
      expect(await failedTurn()).toEqual({
        turnRequestId: later,
        inputAccepted: true,
        retryQueued: false,
      });

      await scheduleRetry(harness, { threadId: thread.id, requestId: later });
      expect(await failedTurn()).toMatchObject({ retryQueued: true });
      expect(onlyQueuedRow(harness, thread.id).payload).toMatchObject({
        kind: "retry",
        retryOfTurnRequestId: later,
      });

      await sweepPastResume(harness);
      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Do something else",
        "Please continue.",
      ]);
    });
  });

  it("does not hold back messages once it is Not sent", async () => {
    await withTestHarness(async (harness) => {
      const { requestId, thread } = seedFailableThread(
        harness,
        "host-not-blocking",
      );
      failThread(harness, thread.id);
      await scheduleRetry(harness, { threadId: thread.id, requestId });
      await sendNewMessage(harness, {
        threadId: thread.id,
        text: "Do something else",
      });
      await sendNewMessage(harness, {
        threadId: thread.id,
        text: "Then this",
      });
      const [notSent, queued] = liveQueue(harness, thread.id);
      expect(notSent?.waitingOn).toEqual({ kind: "superseded" });
      expect(queued?.payload.kind).toBe("inline");

      moveThreadStatus(harness.deps, {
        move: "run.succeeded",
        threadId: thread.id,
      });
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });

      expect(requestTexts(harness, thread.id)).toEqual([
        "Do the thing",
        "Do something else",
        "Then this",
      ]);
    });
  });
});

it("preserves complete execution provenance, schedules attributed input and retries a failed request once", async () => {
  const server = await startTestServer();
  try {
    const { thread, environment, requestId } = seedFailableThread(
      server,
      "host-turn-delivery",
    );
    const threadId = thread.id;
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: observer } = await installServiceReader(
      server,
      "retry-observer",
      ThreadEvents,
      (c) => c.wait(threadId),
    );
    const pluginId = "turn-delivery";
    const { client, refused } = await installServiceReader(
      server,
      pluginId,
      ThreadDelivery,
      (c) => c.retry(threadId),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("edit");
    const legacy = server.pluginService.getApi(pluginId)!.sdk.threads;
    const defaults = await client.defaults(threadId);
    expect(defaults).toEqual(
      await legacy.defaultExecutionOptions({ threadId }),
    );
    expect(defaults?.source).toBeTruthy();
    await expect(
      client.defaults(threadId, AbortSignal.abort()),
    ).rejects.toThrow();
    const sendAt = Date.now() + 3_600_000;
    seedRateLimitFailure(server, {
      threadId,
      environmentId: environment.id,
      resetsAtMs: sendAt,
    });
    failThread(server, threadId);
    await expect(
      observer.wait(threadId, { timeoutMs: 0 }),
    ).rejects.toMatchObject({
      name: "ThreadWaitUnreachableError",
      currentStatus: "error",
    });
    const retry = vi.spyOn(legacy, "retry");
    await expect(
      Reflect.apply(client.retry, null, [threadId, { threadId: "other" }]),
    ).rejects.toThrow();
    await expect(
      client.retry(threadId, { turnRequestId: "invalid" }),
    ).rejects.toThrow();
    expect(retry).not.toHaveBeenCalled();
    const planned = await client.retry(threadId, {
      sendAt,
      reason: "Wait for capacity",
    });
    const row = onlyQueuedRow(server, threadId);
    expect(planned).toEqual({
      ok: true,
      delivery: "queued",
      turnRequestId: requestId,
      attempt: 2,
      queuedMessageId: row.id,
      sendAt,
      waitingOn: { kind: "time" },
    });
    expect(retry).toHaveBeenCalledTimes(1);
    await expect(
      observer.wait(threadId, { timeoutMs: 0 }),
    ).rejects.toMatchObject({
      name: "ThreadWaitTimeoutError",
      message: expect.stringContaining(new Date(sendAt).toISOString()),
    });
    await legacy.queuedMessages.delete({ threadId, queuedMessageId: row.id });
    const immediate = await client.retry(threadId);
    expect(immediate).toMatchObject({
      delivery: "sent",
      turnRequestId: requestId,
      attempt: 2,
    });
    expect(retry).toHaveBeenCalledTimes(2);
    expect(turnRequests(server, threadId)).toHaveLength(2);
    const send = vi.spyOn(legacy, "send");
    const input = {
      mode: "queue-if-active" as const,
      input: [{ type: "text" as const, text: "Follow-up" }],
      sendAt,
    };
    await expect(
      Reflect.apply(client.send, null, [
        threadId,
        { ...input, originPluginId: "other" },
      ]),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    const pending = await client.send(threadId, input);
    expect(pending.delivery).toBe("queued");
    if (pending.delivery !== "queued")
      throw Error("Expected a scheduled message");
    expect(pending.queuedMessage).toMatchObject({
      threadId,
      sendAt,
      originPluginId: pluginId,
      content: [{ type: "text", text: "Follow-up" }],
    });
    expect(await legacy.queuedMessages.list({ threadId })).toEqual([
      pending.queuedMessage,
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(turnRequests(server, threadId)).toHaveLength(2);
    await server.pluginService.setEnabled(pluginId, false);
    expect(() => client.send(threadId, input)).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("delivers projected failures and runs by-reference retries under the installed caller", async () => {
  const server = await startTestServer();
  const plugins = server.pluginService;
  const dir = await mkdtemp(
    path.join(server.config.dataDir, "bb-retry-reader-"),
  );
  const state: {
    failures: unknown[];
    refused?: unknown;
    client?: ServiceClient<typeof Threads>;
  } = { failures: [] };
  vi.stubGlobal("__retryReader", state);
  try {
    plugins.bindSdk({ baseUrl: server.baseUrl });
    const pkg = {
      name: "bb-plugin-retry-reader",
      version: "1.0.0",
      type: "module",
      bb: {
        name: "Retry Reader",
        description: "Retry fixture",
        branding: { icon: "Zap" },
        server: "./dist/server.js",
      },
    };
    await writeFile(path.join(dir, "package.json"), JSON.stringify(pkg));
    const serverEntry = path.join(dir, "server.mjs");
    const serviceManifest = describeServices({ inject: [Threads] });
    await writeFile(
      serverEntry,
      `
      export const services=${JSON.stringify(serviceManifest)};
      export async function apply(ctx){
        const state=globalThis.__retryReader;
        const threads=ctx.get("threads");
        try{await threads.listQueuedRetries()}catch(error){state.refused=String(error)}
        ctx.on("threads","turnFailed",e=>{state.failures.push(e)});
        ctx.effect(()=>{state.client=threads});
      }
    `,
    );
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected a workspace toolchain");
      },
    });
    await buildPluginServer(dir, "0.9.0", toolchain, {
      serviceManifest,
      validatedConfig: {
        serverEntry,
        packageName: pkg.name,
        pluginVersion: pkg.version,
      },
    });
    const row = await plugins.installPath(dir);
    expect(row.status, row.statusDetail ?? row.id).toBe("running");
    expect(state.refused).toContain("active plugin");
    const client = state.client;
    if (!client) throw Error("Expected a committed reader");
    const { requestId, thread, environment } = seedFailableThread(
      server,
      "host-retry-reader",
    );
    const id = thread.id;
    const sendAt = Date.now() + 3_600_000;
    seedRateLimitFailure(server, {
      threadId: id,
      environmentId: environment.id,
      resetsAtMs: sendAt,
    });
    failThread(server, id);
    await vi.waitFor(
      () =>
        expect(state.failures).toEqual([
          {
            threadId: id,
            requestId,
            attemptNumber: 1,
            errorInfo: { category: "rate-limit", httpStatusCode: 429 },
            rateLimits: {
              kind: "subscription-window",
              status: "blocked",
              windows: [{ status: "blocked", resetsAtMs: sendAt }],
            },
          },
        ]),
      { timeout: 5000 },
    );
    expect(await client.lifecycle("not-installed")).toBeNull();
    expect(await client.lifecycle(id)).toEqual({
      status: "error",
      archivedAt: null,
      deletedAt: null,
    });
    const actualModel = lastTurnRequest(server, id).execution.model;
    expect(await client.latestRequestModel(id, { requestId })).toBe(
      actualModel,
    );
    expect(
      await client.latestRequestModel(id, { requestId: "wrong" }),
    ).toBeNull();
    await expect(
      Reflect.apply(client.latestRequestModel, null, [
        id,
        { requestId, threadId: id },
      ]),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(client.latestRequestModel, null, [
        id,
        { requestId },
        "extra",
      ]),
    ).rejects.toThrow();
    expect(await client.latestRequest(id)).toEqual({ requestId });
    await expect(
      Reflect.apply(client.latestRequest, null, [
        id,
        { types: ["provider/error"] },
      ]),
    ).rejects.toThrow();
    const input = { turnRequestId: requestId, sendAt, reason: "Rate limited" };
    await expect(
      Reflect.apply(client.retry, null, [id, { ...input, threadId: "other" }]),
    ).rejects.toThrow();
    await expect(client.retry(id, { ...input, sendAt: -1 })).rejects.toThrow();
    await expect(
      client.retry(id, { ...input, turnRequestId: crypto.randomUUID() }),
    ).rejects.toThrow();
    expect(queuedRows(server, id)).toEqual([]);
    const receipt = await client.retry(id, input);
    const queued = onlyQueuedRow(server, id);
    expect(receipt).toEqual({
      ok: true,
      delivery: "queued",
      turnRequestId: requestId,
      attempt: 2,
      queuedMessageId: queued.id,
      sendAt,
    });
    const list = [
      { id: queued.id, threadId: id, sendAt, reason: input.reason },
    ];
    expect(await client.listQueuedRetries()).toEqual(list);
    expect(await client.queuedRetries(id)).toEqual(list);
    expect(await client.queuedRetries("another")).toEqual([]);
    await expect(
      Reflect.apply(client.cancelQueued, null, [id, queued.id, "extra"]),
    ).rejects.toThrow();
    await expect(client.cancelQueued(id, queued.id)).resolves.toBeNull();
    expect(queuedRows(server, id)).toEqual([]);
    await client.retry(id, input);
    const pending = onlyQueuedRow(server, id);
    expect(await client.sendQueued(id, pending.id)).toEqual({
      delivery: "sent",
    });
    expect(queuedRows(server, id)).toEqual([]);
    expect(turnRequests(server, id)).toHaveLength(2);
    expect(lastTurnRequest(server, id)).toMatchObject({
      retryOfRequestId: requestId,
      retryAttempt: 2,
    });
    await sendNewMessage(server, {
      threadId: id,
      text: "Scheduled separately",
      sendAt,
    });
    expect(await client.latestRequest(id)).toEqual({
      requestId: lastTurnRequest(server, id).requestId,
      retryOfRequestId: requestId,
    });
    expect(await client.latestRequestModel(id, { requestId })).toBeNull();
    const inline = onlyQueuedRow(server, id);
    expect(inline.payload.kind).toBe("inline");
    expect(await client.listQueuedRetries()).toEqual([]);
    expect(await client.queuedRetries(id)).toEqual([]);
    await client.cancelQueued(id, inline.id);
    expect(queuedRows(server, id)).toEqual([]);
    await plugins.setEnabled(row.id, false);
    expect(() => client.latestRequestModel(id, { requestId })).toThrow();
    expect(() => client.cancelQueued(id, pending.id)).toThrow();
    failThread(server, id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.failures).toHaveLength(1);
    expect(turnRequests(server, id)).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("pooled provider retry integration", () => {
  it("queues a durable retry for a pool 429 without a provider quota event", async () => {
    await withTestHarness(async (harness) => {
      const { thread, environment, host, requestId } = seedFailableThread(
        harness,
        "host-pooled-retry",
      );
      const poolModule = await import(
        new URL(
          "../../../../plugins/account-pool/src/server.ts",
          import.meta.url,
        ).href
      );
      const createAccountPoolPlugin: (options: {
        now: () => number;
        env: NodeJS.ProcessEnv;
        fetch: typeof fetch;
      }) => Parameters<typeof testFactory>[0] =
        poolModule.createAccountPoolPlugin;
      const retryModule = await import(
        new URL("../../../../plugins/provider-retry/server.ts", import.meta.url)
          .href
      );
      const providerRetryPlugin = testFactory(retryModule.default);
      const retryAvailabilityMethod = "provider-retry.v1.availability";
      const retryAvailabilitySchema = z.object({
        kind: z.literal("blocked"),
        retryAt: z.number(),
      });
      const now = Date.now();
      const resetAt = now + 3_600_000;
      const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-retry-"));
      const pool = createFakePluginHost({
        pluginId: "account-pool",
        dataDir,
        sdk: {
          hosts: { list: async () => [host] },
          plugins: { list: async () => ({ plugins: [] }) },
          system: { providerStates: async () => ({ providers: [] }) },
          threads: {
            events: {
              list: async () => [{ data: lastTurnRequest(harness, thread.id) }],
            },
          },
        },
      });
      const retry = createFakePluginHost({
        pluginId: "provider-retry",
        sdk: {
          plugins: {
            experimental_discoverRpc: async () => [
              {
                pluginId: "account-pool",
                displayName: "Account Pooler",
                method: retryAvailabilityMethod,
              },
            ],
            callRpc: async ({ method, input }) =>
              retryAvailabilitySchema.parse(
                await pool.harness.behavior.callRpc(method, input),
              ),
          },
          threads: {
            retry: async (request) =>
              retryFailedTurn(harness.deps, {
                thread: requireThread(harness, request.threadId),
                request: {
                  turnRequestId: request.turnRequestId ?? null,
                  sendAt: request.sendAt ?? null,
                  reason: request.reason ?? "Rate limited",
                },
              }),
          },
        },
      });
      try {
        const poolEntry = createAccountPoolPlugin({
          now: () => now,
          env: {},
          fetch: async () =>
            Response.json(
              {},
              {
                status: 429,
                headers: {
                  "anthropic-ratelimit-unified-5h-status": "rejected",
                  "anthropic-ratelimit-unified-5h-reset": String(
                    resetAt / 1000,
                  ),
                },
              },
            ),
        });
        await testFactory(poolEntry)(pool.bb);
        await pool.harness.behavior.callRpc("account.add", {
          provider: "claude",
          apiKey: "test-account",
          label: null,
          priority: 1,
        });
        pool.harness.behavior.runService("hub");
        const entries = await pool.harness.behavior.resolveProviderEnv(
          "claude-code",
          { threadId: thread.id, projectId: thread.projectId, hostId: host.id },
        );
        const token = entries.find(
          (entry) => entry.name === "ANTHROPIC_AUTH_TOKEN",
        )?.value;
        if (typeof token !== "string") throw new Error("Expected a pool token");
        const response = await pool.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          {
            headers: { authorization: `Bearer ${token}` },
            body: JSON.stringify({ model: "claude-opus-4-1", messages: [] }),
          },
        );
        expect(response.status).toBe(429);
        await response.text();
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          sequence:
            getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
          type: "provider/error",
          scope: { kind: "thread" },
          data: {
            providerThreadId: "provider-session",
            message: "No Account Pooler account is currently eligible.",
            errorInfo: {
              category: "rate-limit",
              providerCode: null,
              httpStatusCode: 429,
            },
          },
        });
        failThread(harness, thread.id);
        const failed = buildTurnFailedEvent(harness.db, thread.id);
        if (failed === null) throw new Error("Expected a failed turn");
        expect(failed.rateLimits).toBeNull();
        await providerRetryPlugin(retry.bb);
        expect(
          (await retry.harness.behavior.emitThreadEvent("turn.failed", failed))
            .errors,
        ).toEqual([]);
        const queued = listQueuedThreadMessages(harness.db, thread.id);
        expect(queued).toHaveLength(1);
        const row = queued[0]!;
        expect(row.sendAt).toBeGreaterThanOrEqual(resetAt + 15_000);
        expect(row.sendAt).toBeLessThan(resetAt + 45_000);
        expect(toThreadQueuedMessage(row).payload).toMatchObject({
          kind: "retry",
          retryOfTurnRequestId: requestId,
          attempt: 2,
        });
      } finally {
        await retry.harness.dispose();
        await pool.harness.dispose();
        await rm(dataDir, { recursive: true, force: true });
      }
    });
  });

  it.each([
    {
      name: "retries a thread.start failure coded as provider_timeout",
      errorCode: "provider_timeout",
      shouldRetry: true,
    },
    {
      name: "declines a generic command_failed thread.start failure",
      errorCode: "command_failed",
      shouldRetry: false,
    },
  ])("$name", async ({ errorCode, shouldRetry }) => {
    const scratchDir = await mkdtemp(
      path.join(tmpdir(), "bb-thread-start-timeout-"),
    );
    try {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps, {
          id: `host-start-${errorCode}`,
        });
        const { project } = seedProjectWithSource(harness.deps, {
          path: scratchDir,
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          projectId: project.id,
          hostId: host.id,
          path: scratchDir,
        });
        const text = "First prompt";
        const response = await harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId: "pi",
            model: "default",
            input: [{ type: "text", text }],
            environment: { type: "reuse", environmentId: environment.id },
          }),
        });
        expect(response.status).toBe(201);
        const { id: threadId } = threadSchema.parse(await response.json());
        const isThreadStart = ({
          command,
        }: Awaited<ReturnType<typeof waitForQueuedCommand>>) =>
          command.type === "thread.start" && command.threadId === threadId;
        const start = await waitForQueuedCommand(harness, isThreadStart);
        if (start.command.type !== "thread.start") {
          throw new Error("Expected thread.start");
        }
        await reportQueuedCommandError(harness, start, {
          errorCode,
          errorMessage: "unclassified prose",
        });
        expect(getThread(harness.db, threadId)?.status).toBe("error");
        expect(
          listEvents(harness.db, { threadId })
            .filter((event) => event.type === "client/turn/rejected")
            .map((row) => JSON.parse(row.data)),
        ).toContainEqual({
          requestId: start.command.requestId,
          reason: errorCode,
          message: "unclassified prose",
        });
        const failure = buildTurnFailedEvent(harness.db, threadId);
        if (failure === null) {
          throw new Error("Expected a turn.failed payload");
        }
        expect(failure).toMatchObject({
          requestId: start.command.requestId,
          inputAccepted: false,
          errorInfo: shouldRetry
            ? {
                category: "connection-failed",
                providerCode: null,
                httpStatusCode: null,
              }
            : null,
        });

        const retry = createFakePluginHost({
          pluginId: "provider-retry",
          sdk: {
            threads: {
              retry: async (request) => {
                const thread = getThread(harness.db, request.threadId);
                if (thread === null) {
                  throw new Error("Retry must target the same thread");
                }
                return retryFailedTurn(harness.deps, {
                  thread,
                  request: {
                    turnRequestId: request.turnRequestId ?? null,
                    sendAt: request.sendAt ?? null,
                    reason: request.reason ?? "Retry",
                  },
                });
              },
            },
          },
        });
        try {
          const { default: retryEntry } = (await import(
            new URL(
              "../../../../plugins/provider-retry/server.ts",
              import.meta.url,
            ).href
          )) as { default: Parameters<typeof testFactory>[0] };
          await testFactory(retryEntry)(retry.bb);
          const result = await retry.harness.behavior.emitThreadEvent(
            "turn.failed",
            failure,
          );
          expect(result.errors).toEqual([]);
          const diagnostic = await retry.harness.behavior.callRpc(
            "decision.get",
            { threadId },
          );
          expect(diagnostic).toMatchObject({
            requestId: start.command.requestId,
            availability: { kind: "not-routed" },
            decision: shouldRetry
              ? { kind: "retry", reason: "Provider unavailable" }
              : { kind: "decline", reason: "not-retryable" },
          });
          const queued = listQueuedThreadMessages(harness.db, threadId);
          if (!shouldRetry) {
            expect(queued).toEqual([]);
            return;
          }
          expect(queued).toHaveLength(1);
          const [row] = queued;
          if (row?.sendAt == null) {
            throw new Error("Expected a scheduled retry");
          }
          expect(toThreadQueuedMessage(row).payload).toMatchObject({
            kind: "retry",
            retryOfTurnRequestId: start.command.requestId,
            attempt: 2,
          });
          await runQueuedMessageDispatch(harness.deps, {
            kind: "time-reached",
            now: row.sendAt + 1,
          });
          const restarted = await waitForQueuedCommand(harness, isThreadStart);
          try {
            expect(restarted.command).toMatchObject({
              type: "thread.start",
              threadId,
              input: [{ type: "text", text }],
            });
          } finally {
            forgetQueuedCommand(restarted);
          }
        } finally {
          await retry.harness.dispose();
        }
      });
    } finally {
      await rm(scratchDir, { recursive: true, force: true });
    }
  });
});
