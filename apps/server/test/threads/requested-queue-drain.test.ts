import {
  claimNextQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  listQueuedThreadMessages,
  setQueuedThreadMessageFailureReason,
  setQueuedThreadMessageGroupBoundary,
} from "@bb/db";
import { turnRequestEventDataSchema } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import {
  requestQueuedMessageDispatch,
  runQueuedMessageDispatch,
} from "../../src/services/threads/queued-message-dispatch.js";
import { runStartupRecoverySweep } from "../../src/services/system/periodic-sweeps.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

function runTimeWake(harness: TestAppHarness, now: number): Promise<void> {
  return runQueuedMessageDispatch(harness.deps, { kind: "time-reached", now });
}

function runPluginWake(harness: TestAppHarness): Promise<void> {
  return runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
}

function requestPluginWake(harness: TestAppHarness): void {
  requestQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
}

const WORKSPACE_PATH = "/tmp/requested-drain-project";

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

function installHooks(registry: HookRegistry): void {
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: async (_pluginId, _label, run) => ({
      ok: true,
      value: await run(),
    }),
    decisionTimeoutMs: 10_000,
    isLoadingPlugins: () => false,
  });
}

afterEach(() => {
  setPluginHookProvider(undefined);
  vi.useRealTimers();
});

function seedRunnableThread(
  harness: TestAppHarness,
  args: { hostId: string; status: "idle" | "active" },
) {
  const { host } = seedHostSession(harness.deps, { id: args.hostId });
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
  return { environment, project, thread };
}

function turnRequests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId }).filter(
    (event) => event.type === "client/turn/requested",
  );
}

async function stopThread(harness: TestAppHarness, threadId: string) {
  const response = harness.app.request(`/api/v1/threads/${threadId}/stop`, {
    method: "POST",
  });
  const stop = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.stop" && command.threadId === threadId,
  );
  await reportQueuedCommandSuccess(harness, stop, {
    providerCheckpointId: null,
  });
  expect((await response).status).toBe(200);
}

describe("the requested queue drain", () => {
  it.each([
    { finish: "save", sentText: "SAVED EDIT" },
    { finish: "cancel", sentText: "ORIGINAL" },
  ] as const)(
    "holds a queued message through turn completion while it is edited, then sends it on $finish",
    async ({ finish, sentText }) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-edit-hold-${finish}`,
          status: "active",
        });
        const edited = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("ORIGINAL"),
          waitingOn: { kind: "thread-busy" },
        });
        const behind = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("BEHIND"),
          waitingOn: { kind: "thread-busy" },
        });
        const editHoldPath = `/api/v1/threads/${thread.id}/queued-messages/${edited.id}/edit-hold`;
        const holdResponse = await harness.app.request(editHoldPath, {
          method: "POST",
        });
        expect(holdResponse.status).toBe(200);
        const turnsBefore = turnRequests(harness, thread.id).length;

        moveThreadStatus(harness.deps, {
          move: "run.succeeded",
          threadId: thread.id,
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: thread.id,
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "idle-recovery",
          now: Date.now(),
        });

        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
        expect(
          listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
        ).toEqual([edited.id, behind.id]);

        const finishResponse =
          finish === "save"
            ? await harness.app.request(
                `/api/v1/threads/${thread.id}/queued-messages/${edited.id}`,
                {
                  method: "PATCH",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    expectedUpdatedAt: edited.updatedAt,
                    input: textInput("SAVED EDIT"),
                  }),
                },
              )
            : await harness.app.request(editHoldPath, { method: "DELETE" });
        expect(finishResponse.status).toBe(200);

        await vi.waitFor(() => {
          expect(turnRequests(harness, thread.id)).toHaveLength(
            turnsBefore + 1,
          );
        });
        expect(turnRequests(harness, thread.id).at(-1)?.data).toContain(
          sentText,
        );
        expect(
          listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
        ).toEqual([behind.id]);
      });
    },
  );

  it("keeps child interruption details when an offline parent notice dispatches", async () => {
    await withTestHarness(async (harness) => {
      const { thread, environment } = seedRunnableThread(harness, {
        hostId: "host-child-outcome-notice",
        status: "idle",
      });
      createQueuedThreadMessage(harness.db, harness.deps.hub, {
        senderUserId: null,
        threadId: thread.id,
        content: textInput(
          "Child was interrupted because its host connection was lost.",
        ),
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
        senderThreadId: null,
        waitingOn: { kind: "host-offline", hostName: "Test Host" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: {
          kind: "child-interrupted",
          subject: {
            kind: "thread",
            threadId: "thr_child",
            threadName: "Worker child",
            outcomes: [
              {
                threadId: "thr_child",
                status: "interrupted",
                interruption: {
                  reason: "host-daemon-restarted",
                  cause: "host-connection-lost",
                },
              },
            ],
          },
        },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "host-connected",
        hostId: environment.hostId,
      });

      const requests = turnRequests(harness, thread.id)
        .map((event) =>
          turnRequestEventDataSchema.parse(JSON.parse(event.data)),
        )
        .filter((event) => event.initiator === "system");
      expect(requests).toHaveLength(1);
      expect(requests[0]?.systemMessageSubject).toMatchObject({
        outcomes: [
          {
            threadId: "thr_child",
            status: "interrupted",
            interruption: {
              reason: "host-daemon-restarted",
              cause: "host-connection-lost",
            },
          },
        ],
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(0);
    });
  });

  it("preserves user, agent, and system senders in queue API responses", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-queue-senders",
        status: "active",
      });
      const user = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("User follow-up"),
      });
      const agent = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Agent follow-up"),
        senderThreadId: "thr_sender",
      });
      const system = createQueuedThreadMessage(harness.db, harness.deps.hub, {
        senderUserId: null,
        threadId: thread.id,
        content: textInput("System notice"),
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
        senderThreadId: null,
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: { kind: "unlabeled", subject: null },
      });
      for (const path of [
        `/api/v1/threads/${thread.id}/queued-messages`,
        "/api/v1/queued-messages",
      ]) {
        const response = await harness.app.request(path);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: user.id,
              initiator: "user",
              senderThreadId: null,
            }),
            expect.objectContaining({
              id: agent.id,
              initiator: "agent",
              senderThreadId: "thr_sender",
            }),
            expect.objectContaining({
              id: system.id,
              initiator: "system",
              senderThreadId: null,
            }),
          ]),
        );
      }
    });
  });

  it("does not dispatch a scheduled group tail while its lead is postponed", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers();
      let attempts = 0;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () =>
              ++attempts === 1
                ? ({ action: "wait", reason: "At capacity" } as const)
                : { action: "proceed" },
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-scheduled-group",
        status: "idle",
      });
      const lead = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("lead"),
        waitingOn: { kind: "time" },
        sendAt: Date.now() - 2_000,
      });
      const tail = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("tail"),
        waitingOn: { kind: "time" },
        sendAt: Date.now() - 1_000,
      });
      setQueuedThreadMessageGroupBoundary({
        db: harness.db,
        notifier: harness.deps.hub,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: [lead.id, tail.id],
        groupBoundaryQueuedMessageId: tail.id,
      });

      await runTimeWake(harness, Date.now());
      vi.advanceTimersByTime(1_001);
      await runTimeWake(harness, Date.now());

      expect(attempts).toBe(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(2);
    });
  });

  it("drains a group after its mixed plugin and timer waits clear", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers();
      let released = false;
      let attempts = 0;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () => {
              attempts += 1;
              return released
                ? ({ action: "proceed" } as const)
                : ({ action: "wait", reason: "At capacity" } as const);
            },
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-mixed-group",
        status: "idle",
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("plugin-held lead"), mode: "auto" },
        thread,
      });
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("scheduled tail"),
        waitingOn: { kind: "time" },
        sendAt: Date.now() + 1_000,
      });
      const queued = listQueuedThreadMessages(harness.db, thread.id);
      setQueuedThreadMessageGroupBoundary({
        db: harness.db,
        notifier: harness.deps.hub,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: queued.map((row) => row.id),
        groupBoundaryQueuedMessageId: queued[1]!.id,
      });
      const turnsBefore = turnRequests(harness, thread.id).length;

      released = true;
      await runPluginWake(harness);

      expect(attempts).toBe(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(2);

      vi.advanceTimersByTime(1_000);
      await runTimeWake(harness, Date.now());

      expect(attempts).toBe(2);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(0);
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
    });
  });

  it.each(["plugin-first", "thread-first"] as const)(
    "drains a plugin and thread-busy group when %s clears",
    async (first) => {
      await withTestHarness(async (harness) => {
        vi.useFakeTimers();
        let released = first === "plugin-first";
        let attempts = 0;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () => {
                attempts += 1;
                return released
                  ? ({ action: "proceed" } as const)
                  : ({ action: "wait", reason: "At capacity" } as const);
              },
            },
          ],
        });
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-plugin-thread-${first}`,
          status: "active",
        });
        const pluginHeld = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("plugin-held lead"),
          waitingOn: {
            kind: "plugin",
            pluginId: "limiter",
            reason: "At capacity",
          },
        });
        const threadBusy = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("thread-busy tail"),
          waitingOn: { kind: "thread-busy" },
        });
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.deps.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [pluginHeld.id, threadBusy.id],
          groupBoundaryQueuedMessageId: threadBusy.id,
        });
        const turnsBefore = turnRequests(harness, thread.id).length;

        if (first === "plugin-first") {
          await runPluginWake(harness);
          expect(attempts).toBe(0);
          expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(
            2,
          );
        }

        moveThreadStatus(harness.deps, {
          move: "run.succeeded",
          threadId: thread.id,
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: thread.id,
        });

        if (first === "thread-first") {
          expect(attempts).toBe(1);
          expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(
            2,
          );
          await runQueuedMessageDispatch(harness.deps, {
            kind: "thread-ready",
            threadId: thread.id,
          });
          expect(attempts).toBe(1);
          released = true;
          vi.advanceTimersByTime(1_001);
          await runPluginWake(harness);
        }

        expect(attempts).toBe(first === "plugin-first" ? 1 : 2);
        expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(0);
        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      });
    },
  );

  it.each(["scheduled", "plugin"] as const)(
    "dispatches independently %s work after a manual stop",
    async (kind) => {
      await withTestHarness(async (harness) => {
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () => ({ action: "proceed" }) as const,
            },
          ],
        });
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-stopped-${kind}`,
          status: "active",
        });
        seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput(`${kind} work`),
          waitingOn:
            kind === "scheduled"
              ? { kind: "time" }
              : { kind: "plugin", pluginId: "limiter", reason: "held" },
          sendAt: kind === "scheduled" ? Date.now() - 1_000 : null,
        });
        const turnsBefore = turnRequests(harness, thread.id).length;
        await stopThread(harness, thread.id);

        if (kind === "scheduled") {
          await runTimeWake(harness, Date.now());
        } else {
          await runPluginWake(harness);
        }

        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      });
    },
  );

  it.each(["stopping", "stopped"])(
    "keeps ordinary work paused when a dispatch hook returns a wait while %s",
    async (phase) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedRunnableThread(harness, {
          hostId: "host-stop-crosses-wait",
          status: "active",
        });
        const threadId = thread.id;
        const ordinary = seedQueuedMessage(harness.deps, {
          threadId,
          content: textInput("Work queued before Stop"),
          waitingOn: { kind: "turn-starting" },
        });
        const turnsBefore = turnRequests(harness, threadId).length;
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: async () => {
                entered.resolve();
                await release.promise;
                return { action: "wait", reason: "At capacity" } as const;
              },
            },
          ],
        });
        const draining = runQueuedMessageDispatch(harness.deps, {
          kind: "turn-started",
          threadId,
        });
        await entered.promise;
        const response = harness.app.request(
          `/api/v1/threads/${threadId}/stop`,
          { method: "POST" },
        );
        const stop = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" && command.threadId === threadId,
        );
        if (phase === "stopping") {
          release.resolve();
          await draining;
        }
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });
        expect((await response).status).toBe(200);
        if (phase === "stopped") {
          release.resolve();
          await draining;
        }
        setPluginHookProvider(undefined);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 1_001);
        await runPluginWake(harness);

        expect(turnRequests(harness, threadId)).toHaveLength(turnsBefore);
        expect(listQueuedThreadMessages(harness.db, threadId)).toMatchObject([
          { id: ordinary.id, waitingOn: ordinary.waitingOn },
        ]);
      });
    },
  );

  it("resumes host-offline work without releasing ordinary work paused by Stop", async () => {
    await withTestHarness(async (harness) => {
      const { thread, environment } = seedRunnableThread(harness, {
        hostId: "host-stopped-offline",
        status: "active",
      });
      const ordinary = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Work queued before Stop"),
        waitingOn: { kind: "thread-busy" },
      });
      await stopThread(harness, thread.id);
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Follow-up waiting for the machine"),
        waitingOn: { kind: "host-offline", hostName: "Test Host" },
      });
      const turnsBefore = turnRequests(harness, thread.id).length;

      await runQueuedMessageDispatch(harness.deps, {
        kind: "host-connected",
        hostId: environment.hostId,
      });

      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { id: ordinary.id },
      ]);
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
    });
  });

  it.each(["scheduled", "plugin"] as const)(
    "does not dispatch a %s group containing a failed row",
    async (drain) => {
      await withTestHarness(async (harness) => {
        let attempts = 0;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () => {
                attempts += 1;
                return { action: "wait", reason: "At capacity" } as const;
              },
            },
          ],
        });
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-failed-${drain}-group`,
          status: "idle",
        });
        const waitingOn =
          drain === "scheduled"
            ? ({ kind: "time" } as const)
            : ({
                kind: "plugin",
                pluginId: "limiter",
                reason: "At capacity",
              } as const);
        const sendAt = drain === "scheduled" ? Date.now() - 1_000 : null;
        const lead = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("lead"),
          waitingOn,
          sendAt,
        });
        const failed = seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("failed"),
          waitingOn,
          sendAt,
        });
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.deps.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [lead.id, failed.id],
          groupBoundaryQueuedMessageId: failed.id,
        });
        setQueuedThreadMessageFailureReason(harness.db, harness.deps.hub, {
          id: failed.id,
          threadId: thread.id,
          failureReason: "Terminal failure",
          now: Date.now(),
          retryDelaysMs: [],
        });

        if (drain === "scheduled") await runTimeWake(harness, Date.now());
        else await runPluginWake(harness);

        expect(attempts).toBe(0);
        expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(2);
      });
    },
  );

  it("leaves rows on core waits alone", async () => {
    await withTestHarness(async (harness) => {
      const seen: string[] = [];
      const registry: HookRegistry = {
        "message.dispatch": [],
        "thread.delete_finalize": [],
      };
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-core-wait",
        status: "active",
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("after this turn"),
          mode: "queue-if-active",
        },
        thread,
      });
      const queued = listQueuedThreadMessages(harness.db, thread.id);
      expect(queued).toHaveLength(1);

      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: (context) => {
          seen.push(context.thread.id);
          return { action: "proceed" } as const;
        },
      });
      installHooks(registry);
      await runPluginWake(harness);

      expect(seen).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
    });
  });

  it("honours the re-queue pacing so a plugin that stays full is not re-asked in a loop", async () => {
    await withTestHarness(async (harness) => {
      let passes = 0;
      const registry: HookRegistry = {
        "message.dispatch": [],
        "thread.delete_finalize": [],
      };
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => {
          passes += 1;
          return { action: "wait", reason: "still full" } as const;
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-freed-pacing",
        status: "idle",
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("held work"), mode: "auto" },
        thread,
      });
      expect(passes).toBe(1);

      await runPluginWake(harness);
      expect(passes).toBe(2);
      await runPluginWake(harness);
      expect(passes).toBe(2);
    });
  });

  it("walks the queued rows in queue order", async () => {
    await withTestHarness(async (harness) => {
      let admit = false;
      const seen: string[] = [];
      const registry: HookRegistry = {
        "message.dispatch": [],
        "thread.delete_finalize": [],
      };
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: (context) => {
          seen.push(context.thread.id);
          return admit
            ? ({ action: "proceed" } as const)
            : ({ action: "wait", reason: "full" } as const);
        },
      });
      installHooks(registry);
      const first = seedRunnableThread(harness, {
        hostId: "host-order-first",
        status: "idle",
      }).thread;
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("first in"), mode: "auto" },
        thread: first,
      });
      const second = seedRunnableThread(harness, {
        hostId: "host-order-second",
        status: "idle",
      }).thread;
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("second in"), mode: "auto" },
        thread: second,
      });

      seen.length = 0;
      admit = true;
      await runPluginWake(harness);

      expect(seen).toEqual([first.id, second.id]);
      expect(listQueuedThreadMessages(harness.db, first.id)).toHaveLength(0);
      expect(listQueuedThreadMessages(harness.db, second.id)).toHaveLength(0);
    });
  });
});

describe("requesting a drain", () => {
  it("schedules one batch when unregistering a plugin releases multiple threads", async () => {
    await withTestHarness(async (harness) => {
      const threads = ["host-unregister-a", "host-unregister-b"].map(
        (hostId) =>
          seedRunnableThread(harness, { hostId, status: "idle" }).thread,
      );
      for (const thread of threads) {
        seedQueuedMessage(harness.deps, {
          content: textInput("released by plugin removal"),
          threadId: thread.id,
          waitingOn: {
            kind: "plugin",
            pluginId: "removed-plugin",
            reason: "Held for testing",
          },
        });
      }

      vi.useFakeTimers();
      try {
        requestQueuedMessageDispatch(harness.deps, {
          kind: "plugin-unregistered",
          pluginId: "removed-plugin",
        });
        expect(vi.getTimerCount()).toBe(1);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }

      await vi.waitFor(() => {
        for (const thread of threads) {
          expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
        }
      });
    });
  });

  it("coalesces a burst of requests into one walk", async () => {
    await withTestHarness(async (harness) => {
      let passes = 0;
      const registry: HookRegistry = {
        "message.dispatch": [],
        "thread.delete_finalize": [],
      };
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => {
          passes += 1;
          return { action: "wait", reason: "full" } as const;
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-burst",
        status: "idle",
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("held work"), mode: "auto" },
        thread,
      });
      expect(passes).toBe(1);

      vi.useFakeTimers();
      try {
        requestPluginWake(harness);
        requestPluginWake(harness);
        requestPluginWake(harness);
        expect(vi.getTimerCount()).toBe(1);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }
      expect(passes).toBe(2);

      vi.useFakeTimers();
      try {
        requestPluginWake(harness);
        expect(vi.getTimerCount()).toBe(1);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("scopes coalescing to one server instance", async () => {
    await withTestHarness(async (first) => {
      await withTestHarness(async (second) => {
        vi.useFakeTimers();
        try {
          requestPluginWake(first);
          requestPluginWake(first);
          requestPluginWake(second);
          expect(vi.getTimerCount()).toBe(2);
          await vi.runAllTimersAsync();
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
});

describe("queue recovery", () => {
  it("releases only waits held by missing plugins", async () => {
    await withTestHarness(async (harness) => {
      const missing = seedRunnableThread(harness, {
        hostId: "host-missing-plugin",
        status: "idle",
      }).thread;
      const loaded = seedRunnableThread(harness, {
        hostId: "host-loaded-plugin",
        status: "idle",
      }).thread;
      const pending = seedRunnableThread(harness, {
        hostId: "host-pending-plugin",
        status: "idle",
      }).thread;
      seedQueuedMessage(harness.deps, {
        content: textInput("missing plugin work"),
        threadId: missing.id,
        waitingOn: {
          kind: "plugin",
          pluginId: "missing",
          reason: "held",
        },
      });
      seedQueuedMessage(harness.deps, {
        content: textInput("loaded plugin work"),
        threadId: loaded.id,
        waitingOn: {
          kind: "plugin",
          pluginId: "loaded",
          reason: "held",
        },
      });
      seedQueuedMessage(harness.deps, {
        content: textInput("pending plugin work"),
        threadId: pending.id,
        waitingOn: {
          kind: "plugin",
          pluginId: "pending",
          reason: "held",
        },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "orphaned-plugin-recovery",
        plugins: {
          isPluginExpectedToRun: (pluginId) => pluginId !== "missing",
        },
      });

      expect(listQueuedThreadMessages(harness.db, missing.id)).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, loaded.id)).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, pending.id)).toHaveLength(1);
    });
  });

  it("releases a claim left by a killed server at startup so the message is listed and sent", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-orphaned-claim",
        status: "idle",
      });
      const queued = seedQueuedMessage(harness.deps, {
        content: textInput("ORPHANED CLAIM"),
        threadId: thread.id,
      });
      expect(
        claimNextQueuedThreadMessageGroup(
          harness.db,
          harness.deps.hub,
          thread.id,
          () => true,
        ),
      ).toHaveLength(1);
      const listedIds = async () => {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/queued-messages`,
        );
        const rows: { id: string }[] = await response.json();
        return rows.map((row) => row.id);
      };
      const turnsBefore = turnRequests(harness, thread.id).length;
      expect(await listedIds()).toEqual([]);

      await runStartupRecoverySweep(harness.deps);

      expect(await listedIds()).toEqual([queued.id]);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      const turns = turnRequests(harness, thread.id);
      expect(turns).toHaveLength(turnsBefore + 1);
      expect(turns.at(-1)?.data).toContain("ORPHANED CLAIM");
      expect(await listedIds()).toEqual([]);
    });
  });
});

describe("a thread-ready wake during a running drain", () => {
  it("drains a message queued while the previous drain was finishing", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-drain-rerun",
        status: "idle",
      });
      let wokeDuringDrain = false;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: (context) => {
              const held = context.input.text === "held by the plugin";
              if (held && !wokeDuringDrain) {
                wokeDuringDrain = true;
                seedQueuedMessage(harness.deps, {
                  threadId: thread.id,
                  content: textInput("queued during the drain"),
                });
                void runQueuedMessageDispatch(harness.deps, {
                  kind: "thread-ready",
                  threadId: thread.id,
                });
              }
              return held
                ? ({ action: "wait", reason: "full" } as const)
                : ({ action: "proceed" } as const);
            },
          },
        ],
      });
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("held by the plugin"),
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });

      expect(wokeDuringDrain).toBe(true);
      expect(
        turnRequests(harness, thread.id).map(
          (event) =>
            turnRequestEventDataSchema.parse(JSON.parse(event.data)).input,
        ),
      ).toContainEqual(textInput("queued during the drain"));
    });
  });
});

describe("a targeted attempt that holds its claim while the turn completes", () => {
  it("drains the rest of the queue when the attempt does not start a turn", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-claim-held",
        status: "active",
      });
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: async (context) => {
              if (context.input.text !== "scheduled") {
                return { action: "proceed" } as const;
              }
              moveThreadStatus(harness.deps, {
                move: "run.succeeded",
                threadId: thread.id,
              });
              await new Promise((resolve) => setImmediate(resolve));
              return { action: "wait", reason: "full" } as const;
            },
          },
        ],
      });
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("scheduled"),
        waitingOn: { kind: "time" },
        sendAt: Date.now() - 1,
      });
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("queued behind"),
        waitingOn: { kind: "thread-busy" },
      });

      await runTimeWake(harness, Date.now());

      await vi.waitFor(() => {
        expect(
          turnRequests(harness, thread.id).map(
            (event) =>
              turnRequestEventDataSchema.parse(JSON.parse(event.data)).input,
          ),
        ).toContainEqual(textInput("queued behind"));
      });
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) =>
          JSON.parse(row.content),
        ),
      ).toEqual([textInput("scheduled")]);
    });
  });
});
