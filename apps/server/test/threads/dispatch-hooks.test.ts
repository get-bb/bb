import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { createNodeBbSdk } from "@bb/sdk";
import { z } from "zod";
import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
import { MessagePolicy } from "@get-bb/plugin/dispatch";
import { installServiceEntry } from "../helpers/service-reader.js";
import capacity from "../fixtures/dispatch-capacity.js";
import {
  createQueuedThreadMessage,
  getThread,
  listQueuedThreadMessages,
  listQueuedThreadMessagesForApi,
  listRunningThreads,
  setQueuedThreadMessageGroupBoundary,
  getOwnerUserId,
} from "@bb/db";
import {
  projectSchema,
  turnRequestEventDataSchema,
  type StartedOnBehalfOf,
  type ThreadQueuedMessage,
} from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import type {
  MessageDispatchHookContext,
  PluginHookName,
} from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/errors.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import {
  createAutomaticQueuedMessageGroupEligibility,
  createQueuedMessageForThread,
  sendNextQueuedMessageIfPresent,
  sendQueuedMessage,
} from "../../src/services/threads/queued-messages.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { moveThreadStatus } from "../helpers/thread-status.js";
import { createClientTurnRequestId } from "../../src/services/threads/thread-events.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  listQueuedThreadCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const WORKSPACE_PATH = "/tmp/dispatch-hooks-project";

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

function emptyRegistry(): HookRegistry {
  return { "message.dispatch": [], "thread.delete_finalize": [] };
}

function installHooks(
  registry: HookRegistry,
  options: { decisionTimeoutMs?: number } = {},
): void {
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: options.decisionTimeoutMs ?? 10_000,
    isLoadingPlugins: () => false,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setPluginHookProvider(undefined);
  vi.useRealTimers();
});

function seedDispatchFixture(harness: TestAppHarness, hostId: string) {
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
  return { environment, host, project };
}

function createHookedThread(
  harness: TestAppHarness,
  args: {
    hostId: string;
    projectId: string;
    origin?: "app" | "cli" | "sdk";
    model?: string;
    workspacePath?: string;
  },
) {
  return createThreadFromRequest(harness.deps, {
    createdByUserId: getOwnerUserId(harness.db),
    environment: {
      type: "host",
      hostId: args.hostId,
      workspace: {
        type: "unmanaged",
        path: args.workspacePath ?? WORKSPACE_PATH,
      },
    },
    input: textInput("Do the thing"),
    origin: args.origin ?? "app",
    projectId: args.projectId,
    providerId: "codex",
    ...(args.model !== undefined ? { model: args.model } : {}),
    startedOnBehalfOf: null,
  });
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

function seedRunnableThread(
  harness: TestAppHarness,
  args: { hostId: string; status: "idle" | "active" },
) {
  const { environment, project } = seedDispatchFixture(harness, args.hostId);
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

async function expectApiError(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected the operation to fail");
}

async function installCapacity(harness: TestAppHarness, id: string) {
  const dir = join(harness.config.dataDir, "fixtures", "bb-plugin-" + id);
  const packageName = "bb-plugin-" + id;
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: packageName,
      version: "1.0.0",
      type: "module",
      bb: {
        name: id,
        description: "Capacity policy",
        branding: { icon: "Zap" },
        server: "./dist/server.js",
      },
    }),
  );
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected a workspace toolchain");
    },
  });
  const author = fileURLToPath(
    new URL("../../../../packages/plugin/src/", import.meta.url),
  );
  await buildPluginServer(dir, "0.9.0", toolchain, {
    validatedConfig: {
      serverEntry: fileURLToPath(
        new URL("../fixtures/dispatch-capacity.ts", import.meta.url),
      ),
      packageName,
      pluginVersion: "1.0.0",
    },
    serviceManifest: capacity.services,
    runtimeImports: {
      "@get-bb/plugin/server": { path: join(author, "server.ts") },
      "@get-bb/plugin/threads": { path: join(author, "threads.ts") },
    },
  });
  const row = await harness.pluginService.installPath(dir);
  expect(row.status, row.statusDetail ?? id).toBe("running");
}

describe("installed Threads contract at the dispatch checkpoint", () => {
  it("keeps the installed Concurrency Limit wait first and honors a later service rejection", async () => {
    const server = await startTestServer({ seedFirstPartyProviders: false });
    try {
      const plugins = server.pluginService;
      plugins.bindSdk({ baseUrl: server.baseUrl });
      const limits = await plugins.installOfficialPlugin("concurrency-limit");
      await createNodeBbSdk({ baseUrl: server.baseUrl }).plugins.callRpc({
        pluginId: limits.id,
        method: "setConfiguration",
        input: { globalLimit: 0, hostOverrides: [] },
        outputSchema: z.unknown(),
      });
      await installCapacity(server, "secondary");
      const { thread } = seedRunnableThread(server, {
        hostId: "host-mixed-capacity",
        status: "idle",
      });
      const held = await acceptThreadSendRequest(server.deps, {
        senderUserId: null,
        payload: { input: textInput("wait for both"), mode: "auto" },
        thread,
      });
      expect(held.delivery).toBe("queued");
      expect(onlyQueuedRow(server, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: limits.id,
        reason:
          "0 of 0 running on all hosts (also waiting on secondary: Capacity 0/0)",
      });
      await plugins.updateSettings("secondary", { policy: "reject" });
      const other = seedRunnableThread(server, {
        hostId: "host-mixed-refusal",
        status: "idle",
      });
      const failure = await expectApiError(() =>
        acceptThreadSendRequest(server.deps, {
          senderUserId: null,
          payload: { input: textInput("refused"), mode: "auto" },
          thread: other.thread,
        }),
      );
      expect(failure.body).toMatchObject({
        code: "dispatch_rejected",
        details: { pluginId: "secondary" },
      });
      expect(queuedRows(server, other.thread.id)).toEqual([]);
      expect(queuedRows(server, thread.id)).toHaveLength(1);
    } finally {
      await server.pluginService.stop();
      await server.close();
    }
  });

  it("combines waits on one card, passes ownership and wakes the real queue when settings change", async () => {
    await withTestHarness(async (harness) => {
      await installCapacity(harness, "limit");
      await installCapacity(harness, "other");
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-capacity-live",
        status: "idle",
      });
      vi.useFakeTimers({ toFake: ["Date"] });
      const turnsBefore = turnRequests(harness, thread.id).length;
      const submit = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("capacity check"), mode: "auto" },
        thread,
      });
      expect(submit.delivery).toBe("queued");
      const row = onlyQueuedRow(harness, thread.id);
      expect(row.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limit",
        reason: "Capacity 0/0 (also waiting on other: Capacity 0/0)",
      });
      vi.advanceTimersByTime(1001);
      expect(
        await harness.pluginService.updateSettings("limit", { max: 1 }),
      ).toMatchObject({ ok: true });
      await vi.waitFor(() =>
        expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
          id: row.id,
          waitingOn: {
            kind: "plugin",
            pluginId: "other",
            reason: "Capacity 0/0",
          },
        }),
      );
      vi.advanceTimersByTime(1001);
      expect(
        await harness.pluginService.updateSettings("other", { max: 1 }),
      ).toMatchObject({ ok: true });
      const delivery = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(delivery.command).toMatchObject({
        input: textInput("capacity check"),
      });
      expect(queuedRows(harness, thread.id)).toEqual([]);
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
    });
  });

  it("reads the same host pool as core and wakes one held send on thread idle", async () => {
    await withTestHarness(async (harness) => {
      await installCapacity(harness, "pool");
      await harness.pluginService.updateSettings("pool", { max: 1 });
      const { thread, environment, project } = seedRunnableThread(harness, {
        hostId: "host-idle-capacity",
        status: "idle",
      });
      const busy = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        threadId: busy.id,
        providerThreadId: "provider-busy",
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        threadId: busy.id,
        providerThreadId: "provider-busy",
        turnId: "busy-turn",
      });
      vi.useFakeTimers({ toFake: ["Date"] });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("after idle"), mode: "auto" },
        thread,
      });
      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "pool",
        reason: "Capacity 1/1",
      });
      vi.advanceTimersByTime(1001);
      expect(
        moveThreadStatus(harness.deps, {
          move: "run.succeeded",
          threadId: busy.id,
        }).applied,
      ).toBe(true);
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(queuedRows(harness, thread.id)).toEqual([]);
    });
  });

  it("stops before an invalid later answer on rejection, then fails the invalid attempt closed", async () => {
    await withTestHarness(async (harness) => {
      await installCapacity(harness, "deny");
      await installCapacity(harness, "invalid");
      await harness.pluginService.updateSettings("deny", { policy: "reject" });
      await harness.pluginService.updateSettings("invalid", {
        policy: "invalid",
      });
      const { host, project } = seedDispatchFixture(
        harness,
        "host-capacity-reject",
      );
      const send = () =>
        createHookedThread(harness, { hostId: host.id, projectId: project.id });
      const denied = await expectApiError(send);
      expect(denied.status).toBe(409);
      expect(denied.body).toMatchObject({
        code: "dispatch_rejected",
        message: "Not now",
        details: { pluginId: "deny" },
      });
      await harness.pluginService.setEnabled("deny", false);
      const failed = await expectApiError(send);
      expect(failed.body.details).toMatchObject({ pluginId: "invalid" });
      expect(listQueuedThreadMessagesForApi(harness.db, {})).toEqual([]);
    });
  });
});

describe("installed message policy", () => {
  it.each(["before", "after"])(
    "does not apply a policy replaced %s its decision during the pass",
    async (order) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedRunnableThread(harness, {
          hostId: "host-change-policy",
          status: "idle",
        });
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        const seen = vi.fn();
        let block = false;
        const install = () =>
          installServiceEntry(
            harness,
            "changing",
            definePlugin({
              inject: [MessagePolicy],
              apply(ctx) {
                ctx.on("threads/dispatch/beforeDispatch", () => {
                  seen();
                  return block
                    ? { action: "reject", message: "Blocked" }
                    : { action: "proceed" };
                });
              },
            }),
          );
        if (order === "after") await install();
        await installServiceEntry(
          harness,
          "slow-policy",
          definePlugin({
            inject: [MessagePolicy],
            apply(ctx) {
              ctx.on("threads/dispatch/beforeDispatch", async () => {
                entered.resolve();
                await release.promise;
                return { action: "proceed" };
              });
            },
          }),
        );
        if (order === "before") await install();
        const before = turnRequests(harness, thread.id).length;
        const send = () =>
          acceptThreadSendRequest(harness.deps, {
            senderUserId: null,
            thread,
            payload: { input: textInput("must not run"), mode: "auto" },
          });
        const response = send().catch((error: unknown) => error);
        try {
          await entered.promise;
          block = true;
          expect((await harness.pluginService.reload("changing")).ok).toBe(
            true,
          );
        } finally {
          release.resolve();
        }
        expect(await response).toMatchObject({
          status: 502,
          body: {
            code: "dispatch_hook_failed",
            details: { pluginId: "changing" },
          },
        });
        expect(seen).toHaveBeenCalledTimes(order === "after" ? 1 : 0);
        expect((await expectApiError(send)).body).toMatchObject({
          code: "dispatch_rejected",
          message: "Blocked",
        });
        expect(turnRequests(harness, thread.id)).toHaveLength(before);
        expect(queuedRows(harness, thread.id)).toEqual([]);
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toEqual([]);
      });
    },
  );
  it("rejects a cold start before allocation and fails closed on an invalid reply", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedDispatchFixture(harness, "host-full-cold");
      const later = vi.fn();
      const seen = vi.fn();
      let refuse = true;
      await installServiceEntry(
        harness,
        "cold-policy",
        definePlugin({
          inject: [MessagePolicy],
          apply(ctx) {
            ctx.on("threads/dispatch/beforeDispatch", (attempt) => {
              seen(attempt);
              if (refuse) return { action: "reject", message: "Start refused" };
              return JSON.parse(
                '{"action":"wait","reason":"bad","recheckAt":-1}',
              );
            });
          },
        }),
      );
      await installServiceEntry(
        harness,
        "later-policy",
        definePlugin({
          inject: [MessagePolicy],
          apply(ctx) {
            ctx.on("threads/dispatch/beforeDispatch", () => {
              later();
              return { action: "proceed" };
            });
          },
        }),
      );
      const start = () =>
        createHookedThread(harness, {
          hostId: host.id,
          projectId: project.id,
          workspacePath: "/tmp/dispatch-hooks-other",
          model: "requested-model",
          origin: "cli",
        });
      const rejection = await expectApiError(start);
      expect(rejection.status).toBe(409);
      expect(rejection.body).toMatchObject({
        message: "Start refused",
        details: { pluginId: "cold-policy" },
      });
      expect(seen).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          thread: expect.objectContaining({ status: "pending" }),
          environment: null,
          host: expect.objectContaining({ id: host.id }),
          origin: "cli",
          attempt: "start-turn",
          requestedExecution: expect.objectContaining({
            model: "requested-model",
          }),
          input: { text: "Do the thing", blocks: textInput("Do the thing") },
          submission: null,
          queuedMessages: [],
        }),
      );
      refuse = false;
      const invalid = await expectApiError(start);
      expect(invalid.body.details).toMatchObject({ pluginId: "cold-policy" });
      expect(seen).toHaveBeenCalledTimes(2);
      for (const [context] of seen.mock.calls)
        expect(
          listQueuedThreadCommands(harness, "thread.start", context.thread.id),
        ).toEqual([]);
      expect(later).not.toHaveBeenCalled();
      expect(listQueuedThreadMessagesForApi(harness.db, {})).toEqual([]);
    });
  });
  it("sees a steer as a join, not a new slot or a queued submission", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-policy-join",
        status: "active",
      });
      const listener = vi.fn();
      await installServiceEntry(
        harness,
        "join-policy",
        definePlugin({
          inject: [MessagePolicy],
          apply(ctx) {
            ctx.on("threads/dispatch/beforeDispatch", (attempt) => {
              listener(attempt);
              return { action: "reject", message: "No steering" };
            });
          },
        }),
      );
      const error = await expectApiError(() =>
        acceptThreadSendRequest(harness.deps, {
          thread,
          senderUserId: null,
          payload: { input: textInput("please stop"), mode: "steer" },
        }),
      );
      expect(error.status).toBe(409);
      expect(error.body).toMatchObject({
        code: "dispatch_rejected",
        details: { pluginId: "join-policy" },
      });
      expect(listener).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          attempt: "join-turn",
          input: { text: "please stop", blocks: textInput("please stop") },
          submission: null,
          queuedMessages: [],
        }),
      );
      expect(queuedRows(harness, thread.id)).toEqual([]);
    });
  });
  it("keeps submission and content scoped to the input policy, then rechecks a durable wait once", async () => {
    await withTestHarness(async (harness) => {
      const plugins = harness.pluginService;
      const { thread, project, environment } = seedRunnableThread(harness, {
        hostId: "host-submit-policy",
        status: "idle",
      });
      const legacy = vi.fn();
      const detail = vi.fn();
      const narrow = vi.fn();
      let proceed = false;
      let wake!: () => Promise<null>;
      const input = textInput("keep as draft");
      const pluginSubmission = {
        pluginId: "policy-fixture",
        data: { kind: "draft", tags: ["one", "two"] },
      };
      const turnsBefore = turnRequests(harness, thread.id).length;
      await installServiceEntry(
        harness,
        "pool-snapshot",
        definePlugin({
          inject: [Threads],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("threadsDispatch");
            expect(() =>
              Reflect.apply(ctx.on, ctx, [
                "threads/dispatch/beforeDispatch",
                detail,
              ]),
            ).toThrow("Undeclared");
            ctx.on("threads/beforeDispatch", (attempt) => {
              narrow(attempt);
              return { action: "proceed" };
            });
          },
        }),
      );
      await installServiceEntry(
        harness,
        "policy-fixture",
        definePlugin({
          inject: [MessagePolicy],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("threads");
            expect(ctx).not.toHaveProperty("threadsDelivery");
            wake = ctx.threadsDispatch.recheckQueue;
            ctx.on("threads/dispatch/beforeDispatch", (attempt) => {
              detail(structuredClone(attempt));
              const { submission, queuedMessages } = attempt;
              const draft =
                submission?.pluginId === ctx.pluginId &&
                submission.data !== null &&
                typeof submission.data === "object" &&
                "kind" in submission.data &&
                submission.data.kind === "draft";
              const wait = queuedMessages[0]?.waitingOn;
              if (
                submission &&
                typeof submission.data === "object" &&
                submission.data !== null
              )
                Reflect.set(submission.data, "kind", "edited");
              attempt.input.blocks.length = 0;
              if (
                !proceed &&
                (draft ||
                  (wait?.kind === "plugin" && wait.pluginId === ctx.pluginId))
              )
                return { action: "wait", reason: "Draft" };
              return { action: "proceed" };
            });
          },
        }),
      );
      vi.stubGlobal("__originalDispatch", (ctx: MessageDispatchHookContext) => {
        legacy(structuredClone(ctx));
        return { action: "proceed" };
      });
      const dir = join(harness.config.dataDir, "bb-plugin-dispatch-observer");
      await mkdir(dir);
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "bb-plugin-dispatch-observer",
          version: "1.0.0",
          bb: {
            name: "Observer",
            description: "Dispatch test",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(
        join(dir, "server.ts"),
        'export default bb=>bb.experimental_hooks.on("message.dispatch",globalThis.__originalDispatch)',
      );
      const row = await plugins.installPath(dir);
      expect(row.status, row.statusDetail ?? "V1").toBe("running");
      vi.useFakeTimers({ toFake: ["Date"] });
      const receipt = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        thread,
        payload: { mode: "auto", input, pluginSubmission },
      });
      expect(receipt.delivery).toBe("queued");
      const waiting = onlyQueuedRow(harness, thread.id);
      expect(waiting.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "policy-fixture",
        reason: "Draft",
      });
      expect(narrow).toHaveBeenCalledExactlyOnceWith({
        thread: { id: thread.id, status: "idle" },
        host: { id: environment.hostId, name: expect.any(String) },
        attempt: "start-turn",
      });
      expect(detail).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          thread: expect.objectContaining({ id: thread.id }),
          environment: expect.objectContaining({ id: environment.id }),
          project: expect.objectContaining({ id: project.id }),
          input: { text: "keep as draft", blocks: input },
          submission: pluginSubmission,
          queuedMessages: [],
        }),
      );
      expect(pluginSubmission.data.kind).toBe("draft");
      vi.advanceTimersByTime(1001);
      await wake();
      await vi.waitFor(() => expect(legacy).toHaveBeenCalledTimes(2));
      expect(detail.mock.calls[1]![0]).toMatchObject({
        submission: null,
        queuedMessages: [
          { id: waiting.id, content: input, waitingOn: waiting.waitingOn },
        ],
      });
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
      proceed = true;
      vi.advanceTimersByTime(1001);
      await wake();
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(detail).toHaveBeenCalledTimes(3);
      expect(legacy).toHaveBeenCalledTimes(3);
      for (const [index, [context]] of legacy.mock.calls.entries()) {
        const {
          experimental_submission: submission,
          queuedMessage: _one,
          startedOnBehalfOf: _why,
          ...rest
        } = context;
        expect(rest.project).toMatchObject({
          deletedAt: null,
          sortKey: expect.any(String),
        });
        expect(detail.mock.calls[index]?.[0]).toEqual({
          ...rest,
          project: projectSchema.parse(rest.project),
          submission,
        });
      }
      expect(queuedRows(harness, thread.id)).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      await plugins.setEnabled("policy-fixture", false);
      await expect(Promise.resolve().then(wake)).rejects.toThrow();
    });
  });
});
describe("message.dispatch hook context", () => {
  it("passes plugin submission data through a new thread's first dispatch", async () => {
    await withTestHarness(async (harness) => {
      const seen: unknown[] = [];
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "drafts",
            handler: (context) => {
              seen.push(context.experimental_submission);
              return { action: "proceed" };
            },
          },
        ],
      });
      const { host, project } = seedDispatchFixture(
        harness,
        "host-new-thread-submission",
      );
      const pluginSubmission = {
        pluginId: "drafts",
        data: { kind: "draft" },
      };

      await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: WORKSPACE_PATH },
        },
        input: textInput("new thread draft"),
        origin: "app",
        pluginSubmission,
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      });

      expect(seen).toEqual([pluginSubmission]);
    });
  });

  it("applies plugin policy before a future schedule", async () => {
    await withTestHarness(async (harness) => {
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "drafts",
            handler: () => ({ action: "wait", reason: "Draft" }),
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-plugin-before-time",
        status: "idle",
      });

      const sendAt = Date.now() + 60_000;
      const response = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("scheduled draft"),
          mode: "auto",
          sendAt,
        },
        thread,
      });

      expect(response.delivery).toBe("queued");
      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "drafts",
        reason: "Draft",
      });
      expect(onlyQueuedRow(harness, thread.id).sendAt).toBe(sendAt);
    });
  });

  it("hands the hook the start intent's host before an environment exists", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedDispatchFixture(harness, "host-intent");
      const seen: { environment: unknown; hostId: string | null }[] = [];
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limits",
            handler: (context) => {
              seen.push({
                environment: context.environment,
                hostId: context.host?.id ?? null,
              });
              return { action: "wait", reason: "Inspecting" };
            },
          },
        ],
      });

      const thread = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: "/tmp/dispatch-hooks-cold" },
        },
        input: textInput("Do the thing"),
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      });

      expect(seen).toEqual([{ environment: null, hostId: host.id }]);
      expect(queuedRows(harness, thread.id)).toHaveLength(1);
    });
  });
});

describe("pending admission races", () => {
  it("re-decides a first message that lost the admission instead of calling it sent", async () => {
    await withTestHarness(async (harness) => {
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => ({ action: "wait", reason: "at capacity" }) as const,
      });
      installHooks(registry);
      const { host, project } = seedDispatchFixture(harness, "host-race");
      const created = await createHookedThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });
      setPluginHookProvider(undefined);
      const stale = getThread(harness.db, created.id);
      if (!stale) throw new Error("expected the pending thread");
      expect(stale.status).toBe("pending");
      const attempt = (text: string) =>
        attemptDispatch(harness.deps, {
          senderUserId: null,
          systemNotice: null,
          thread: stale,
          payload: { input: textInput(text), mode: "start" },
          source: { kind: "inline" },
          queuePayload: { kind: "inline" },
          pluginSubmission: null,
          origin: null,
          originPluginId: null,
          startedOnBehalfOf: null,
          trigger: "user",
        });

      expect((await attempt("Winner")).kind).toBe("dispatched");
      const loser = await attempt("Loser");

      expect(loser.kind).toBe("queued");
      if (loser.kind !== "queued") throw new Error("expected a queued outcome");
      expect(loser.entry.waitingOn).toEqual({ kind: "provisioning" });
      expect(
        loser.entry.content.flatMap((block) =>
          block.type === "text" ? [block.text] : [],
        ),
      ).toEqual(["Loser"]);
    });
  });
});

describe("thread status races under a send", () => {
  it("queues a send whose thread changes twice under it, then drains it", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedRunnableThread(harness, {
        hostId: "host-status-flap",
        status: "idle",
      });
      let passes = 0;
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => {
          passes += 1;
          if (passes === 1) {
            moveThreadStatus(harness.deps, {
              move: "run.started",
              threadId: thread.id,
            });
            seedTurnStarted(harness.deps, {
              environmentId: environment.id,
              providerThreadId: "provider-host-status-flap",
              threadId: thread.id,
              turnId: "turn-host-status-flap",
            });
          }
          if (passes === 2) {
            moveThreadStatus(harness.deps, {
              move: "run.succeeded",
              threadId: thread.id,
            });
          }
          return { action: "proceed" } as const;
        },
      });
      installHooks(registry);

      const response = await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("keep me"), mode: "auto" },
        thread,
      });

      expect(passes).toBe(2);
      expect(response.delivery).toBe("queued");
      if (response.delivery !== "queued") throw new Error("expected queued");
      expect(response.queuedMessage.waitingOn).toEqual({
        kind: "thread-busy",
      });
      const submit = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(submit.command).toMatchObject({
        input: textInput("keep me"),
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });
});

describe("message.dispatch hook composition", () => {
  it("runs every handler in install order and freezes the resolved tuple", async () => {
    await withTestHarness(async (harness) => {
      const seen: string[] = [];
      let secondSawModel: string | null = null;
      const registry = emptyRegistry();
      registry["message.dispatch"].push(
        {
          pluginId: "first",
          handler: () => {
            seen.push("first");
            return { action: "proceed" } as const;
          },
        },
        {
          pluginId: "second",
          handler: (context) => {
            seen.push("second");
            secondSawModel = context.requestedExecution.model;
            return { action: "wait", reason: "checking" } as const;
          },
        },
      );
      installHooks(registry);
      const { host, project } = seedDispatchFixture(harness, "host-hook-order");

      const thread = await createHookedThread(harness, {
        hostId: host.id,
        projectId: project.id,
        model: "requested-model",
      });

      expect(seen).toEqual(["first", "second"]);
      expect(secondSawModel).toBe("requested-model");
      expect(onlyQueuedRow(harness, thread.id).model).toBe("requested-model");
    });
  });

  it("skips a listener detached by an earlier decision in the same pass", async () => {
    await withTestHarness(async (harness) => {
      const registry = emptyRegistry();
      let detached = false;
      registry["message.dispatch"].push(
        {
          pluginId: "first",
          handler: async () => {
            await Promise.resolve();
            detached = true;
            return { action: "wait", reason: "first" };
          },
        },
        {
          pluginId: "second",
          detached: () => detached,
          handler: () => ({ action: "reject", message: "detached" }),
        },
      );
      installHooks(registry);
      const { host, project } = seedDispatchFixture(
        harness,
        "host-hook-detached",
      );
      const thread = await createHookedThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });
      expect(onlyQueuedRow(harness, thread.id).waitingOn).toMatchObject({
        pluginId: "first",
        reason: "first",
      });
    });
  });

  it("names every waiter on the reason when a pass collects several", async () => {
    await withTestHarness(async (harness) => {
      const registry = emptyRegistry();
      registry["message.dispatch"].push(
        {
          pluginId: "limiter",
          handler: () => ({ action: "wait", reason: "at capacity" }) as const,
        },
        {
          pluginId: "quiet-hours",
          handler: () => ({ action: "wait", reason: "after hours" }) as const,
        },
      );
      installHooks(registry);
      const { host, project } = seedDispatchFixture(harness, "host-hook-multi");

      const thread = await createHookedThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });

      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limiter",
        reason: "at capacity (also waiting on quiet-hours: after hours)",
      });
    });
  });

  it("short-circuits the pass on reject with a 409 naming the plugin", async () => {
    await withTestHarness(async (harness) => {
      let laterHandlerRan = false;
      const registry = emptyRegistry();
      registry["message.dispatch"].push(
        {
          pluginId: "dlp",
          handler: () =>
            ({ action: "reject", message: "Contains a secret" }) as const,
        },
        {
          pluginId: "never",
          handler: () => {
            laterHandlerRan = true;
            return { action: "proceed" } as const;
          },
        },
      );
      installHooks(registry);
      const { host, project } = seedDispatchFixture(
        harness,
        "host-hook-reject",
      );

      const error = await expectApiError(() =>
        createHookedThread(harness, { hostId: host.id, projectId: project.id }),
      );

      expect(error.status).toBe(409);
      expect(error.body.code).toBe("dispatch_rejected");
      expect(error.body.message).toBe("Contains a secret");
      expect(error.body.details).toEqual({ pluginId: "dlp" });
      expect(laterHandlerRan).toBe(false);
      expect(listQueuedThreadMessagesForApi(harness.db, {})).toEqual([]);
    });
  });

  it("runs one pass at a time so a counting handler never sees itself interleaved", async () => {
    await withTestHarness(async (harness) => {
      let inFlight = 0;
      let maxInFlight = 0;
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight -= 1;
          return { action: "wait", reason: "counting" } as const;
        },
      });
      installHooks(registry);
      const { host, project } = seedDispatchFixture(harness, "host-hook-lock");

      await Promise.all([
        createHookedThread(harness, { hostId: host.id, projectId: project.id }),
        createHookedThread(harness, { hostId: host.id, projectId: project.id }),
      ]);

      expect(maxInFlight).toBe(1);
    });
  });
});

describe("message.dispatch hook admission visibility", () => {
  it("commits a cleared first dispatch before the lock releases, so the next pass sees it", async () => {
    await withTestHarness(async (harness) => {
      const seen: string[][] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: async () => {
          const running = listRunningThreads(harness.db);
          seen.push(running.map((row) => row.id));
          return running.length >= 1
            ? ({
                action: "wait",
                reason: "1 of 1 running on all hosts",
              } as const)
            : ({ action: "proceed" } as const);
        },
      });
      installHooks(registry);
      const { host, project } = seedDispatchFixture(harness, "host-admission");

      const created = await Promise.all([
        createHookedThread(harness, { hostId: host.id, projectId: project.id }),
        createHookedThread(harness, { hostId: host.id, projectId: project.id }),
      ]);

      expect(seen).toHaveLength(2);
      expect(seen[0]).toEqual([]);
      expect(seen[1]).toHaveLength(1);

      const admittedId = seen[1]![0]!;
      const queued = created.find((thread) => thread.id !== admittedId)!;
      expect(created.map((thread) => thread.id)).toContain(admittedId);
      expect(getThread(harness.db, admittedId)?.status).not.toBe("pending");
      expect(getThread(harness.db, queued.id)?.status).toBe("pending");
      expect(onlyQueuedRow(harness, queued.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limiter",
        reason: "1 of 1 running on all hosts",
      });
    });
  });

  it("shows a warm follow-up's admission only after its send lands, not inside the pass", async () => {
    await withTestHarness(async (harness) => {
      const seen: string[][] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => {
          seen.push(listRunningThreads(harness.db).map((row) => row.id));
          return { action: "proceed" } as const;
        },
      });
      installHooks(registry);
      const { environment, thread } = seedRunnableThread(harness, {
        hostId: "host-warm-admission",
        status: "idle",
      });

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("first follow-up"), mode: "auto" },
        thread,
      });
      expect(seen).toEqual([[]]);
      expect(listRunningThreads(harness.db).map((row) => row.id)).toEqual([
        thread.id,
      ]);
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-host-warm-admission",
        threadId: thread.id,
        turnId: "turn-host-warm-admission",
      });

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("a steer"), mode: "steer" },
        thread: getThread(harness.db, thread.id)!,
      });
      expect(seen[1]).toEqual([thread.id]);
    });
  });
});

describe("dispatch hooks and the no-hook path", () => {
  it("leaves creation unchanged when no plugin answers the hook", async () => {
    await withTestHarness(async (harness) => {
      installHooks(emptyRegistry());
      const { host, project } = seedDispatchFixture(harness, "host-hook-none");

      const thread = await createHookedThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });

      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      const types = listEvents(harness.db, { threadId: thread.id }).map(
        (event) => event.type,
      );
      expect(types).toContain("client/turn/requested");
    });
  });

  it("hooks a steer into a live turn like any other dispatch", async () => {
    await withTestHarness(async (harness) => {
      const attempts: string[] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: (context) => {
          attempts.push(context.attempt);
          return {
            action: "reject",
            message: "no steering right now",
          } as const;
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-hook-steer",
        status: "active",
      });

      const error = await expectApiError(() =>
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input: textInput("actually, stop"), mode: "steer" },
          thread,
        }),
      );

      expect(error.status).toBe(409);
      expect(error.body.code).toBe("dispatch_rejected");
      expect(attempts).toEqual(["join-turn"]);
    });
  });
});

describe("message.dispatch hook message author", () => {
  function recordAuthors(queuedMessages: ThreadQueuedMessage[][] = []) {
    const seen: { initiator: string; senderThreadId: string | null }[] = [];
    const registry = emptyRegistry();
    registry["message.dispatch"].push({
      pluginId: "limiter",
      handler: (context) => {
        queuedMessages.push(context.queuedMessages);
        seen.push({
          initiator: context.initiator,
          senderThreadId: context.senderThreadId,
        });
        return { action: "wait", reason: "held" } as const;
      },
    });
    installHooks(registry);
    return seen;
  }

  it("reads a message a user typed as user with no sender", async () => {
    await withTestHarness(async (harness) => {
      const seen = recordAuthors();
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-author-user",
        status: "idle",
      });

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("typed by hand"), mode: "auto" },
        thread,
      });

      expect(seen).toEqual([{ initiator: "user", senderThreadId: null }]);
    });
  });

  it("reads a retry of a failed turn as system", async () => {
    await withTestHarness(async (harness) => {
      const queuedMessages: ThreadQueuedMessage[][] = [];
      const seen = recordAuthors(queuedMessages);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-author-retry",
        status: "idle",
      });
      const originalRequestId = createClientTurnRequestId();

      await attemptDispatch(harness.deps, {
        senderUserId: null,
        systemNotice: null,
        thread,
        payload: { input: textInput("retried work"), mode: "auto" },
        source: { kind: "inline" },
        queuePayload: {
          kind: "retry",
          retryOfTurnRequestId: originalRequestId,
          attempt: 2,
          reason: "Rate limited",
        },
        pluginSubmission: null,
        retryOf: { requestId: originalRequestId, attempt: 2 },
        origin: null,
        originPluginId: null,
        startedOnBehalfOf: null,
        trigger: "user",
      });

      const queued = onlyQueuedRow(harness, thread.id);
      expect(queued).toMatchObject({
        initiator: "system",
        senderThreadId: null,
      });
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      expect(seen).toEqual([
        { initiator: "system", senderThreadId: null },
        { initiator: "system", senderThreadId: null },
      ]);
      expect(queuedMessages).toEqual([
        [],
        [
          expect.objectContaining({
            id: queued.id,
            initiator: "system",
            senderThreadId: null,
          }),
        ],
      ]);
    });
  });

  it("reports the same author on a drained re-attempt as on the first", async () => {
    await withTestHarness(async (harness) => {
      const seen = recordAuthors();
      const { environment, project, thread } = seedRunnableThread(harness, {
        hostId: "host-author-drain",
        status: "idle",
      });
      const sender = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("sent by an agent"),
          mode: "auto",
          senderThreadId: sender.id,
        },
        thread,
      });
      onlyQueuedRow(harness, thread.id);

      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(seen).toEqual([
        { initiator: "agent", senderThreadId: sender.id },
        { initiator: "agent", senderThreadId: sender.id },
      ]);
    });
  });

  it.each(["agent", "system"] as const)(
    "preserves a %s requester in the queued thread-start and hook",
    async (initiator) => {
      await withTestHarness(async (harness) => {
        const queuedMessages: ThreadQueuedMessage[][] = [];
        const seen = recordAuthors(queuedMessages);
        const { environment, project } = seedDispatchFixture(
          harness,
          "host-author-spawn",
        );
        const source = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
        });
        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId: "provider-author-spawn-source",
          threadId: source.id,
        });
        seedTurnStarted(harness.deps, {
          environmentId: environment.id,
          threadId: source.id,
          turnId: "turn-author-spawn-source",
          providerThreadId: "provider-author-spawn-source",
        });

        const spawned = await createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: {
            type: "host",
            hostId: "host-author-spawn",
            workspace: { type: "unmanaged", path: WORKSPACE_PATH },
          },
          input: textInput("spawned work"),
          origin: "sdk",
          originKind: "fork",
          projectId: project.id,
          providerId: "codex",
          sourceThreadId: source.id,
          startedOnBehalfOf: { initiator, senderThreadId: source.id },
        });
        const queued = onlyQueuedRow(harness, spawned.id);
        expect(queued).toMatchObject({ initiator, senderThreadId: source.id });

        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });

        expect(queuedMessages).toEqual([
          [],
          [
            expect.objectContaining({
              id: queued.id,
              initiator,
              senderThreadId: source.id,
            }),
          ],
        ]);
        expect(seen).toEqual([
          { initiator, senderThreadId: source.id },
          { initiator, senderThreadId: source.id },
        ]);
      });
    },
  );

  it("reports the same origin on a drained re-attempt as on the first", async () => {
    await withTestHarness(async (harness) => {
      const seen: { origin: string | null; originPluginId: string | null }[] =
        [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: (context) => {
          seen.push({
            origin: context.origin,
            originPluginId: context.originPluginId,
          });
          return { action: "wait", reason: "held" } as const;
        },
      });
      installHooks(registry);
      const { host, project } = seedDispatchFixture(
        harness,
        "host-origin-drain",
      );

      const thread = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: WORKSPACE_PATH },
        },
        input: textInput("queued by a plugin"),
        origin: "plugin",
        originPluginId: "drafts",
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      });
      onlyQueuedRow(harness, thread.id);

      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(seen).toEqual([
        { origin: "plugin", originPluginId: "drafts" },
        { origin: "plugin", originPluginId: "drafts" },
      ]);
    });
  });

  it("leaves a drained follow-up send with no origin", async () => {
    await withTestHarness(async (harness) => {
      const seen: (string | null)[] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: (context) => {
          seen.push(context.origin);
          return { action: "wait", reason: "held" } as const;
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-origin-send",
        status: "idle",
      });

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("a follow-up"), mode: "auto" },
        thread,
      });
      onlyQueuedRow(harness, thread.id);

      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(seen).toEqual([null, null]);
    });
  });

  it("still emits startedOnBehalfOf for a handler built against an older SDK", async () => {
    await withTestHarness(async (harness) => {
      const seen: (StartedOnBehalfOf | null)[] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "legacy",
        handler: (context) => {
          const olderContext = context as MessageDispatchHookContext & {
            startedOnBehalfOf: StartedOnBehalfOf | null;
          };
          seen.push(olderContext.startedOnBehalfOf);
          return { action: "wait", reason: "held" } as const;
        },
      });
      installHooks(registry);
      const { environment, project, thread } = seedRunnableThread(harness, {
        hostId: "host-legacy-behalf",
        status: "idle",
      });
      const sender = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });

      await attemptDispatch(harness.deps, {
        senderUserId: null,
        systemNotice: null,
        thread,
        payload: { input: textInput("spawned work"), mode: "auto" },
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: null,
        origin: "sdk",
        originPluginId: null,
        startedOnBehalfOf: { initiator: "agent", senderThreadId: sender.id },
        trigger: "user",
      });

      expect(seen).toEqual([{ initiator: "agent", senderThreadId: sender.id }]);
    });
  });
});

describe("message.dispatch grouped authors", () => {
  it.each([
    {
      name: "human messages",
      authors: ["user", "user"],
      sharedSender: false,
      initiator: "user",
      sender: "none",
      origins: [null, null],
      pluginIds: [null, null],
      origin: null,
      originPluginId: null,
    },
    {
      name: "one agent",
      authors: ["agent", "agent"],
      sharedSender: true,
      initiator: "agent",
      sender: "shared",
      origins: ["plugin", "plugin"],
      pluginIds: ["drafts", "drafts"],
      origin: "plugin",
      originPluginId: "drafts",
    },
    {
      name: "different agents",
      authors: ["agent", "agent"],
      sharedSender: false,
      initiator: "agent",
      sender: "mixed",
      origins: ["plugin", "plugin"],
      pluginIds: ["drafts", "automations"],
      origin: "plugin",
      originPluginId: "mixed",
    },
    {
      name: "agent then human",
      authors: ["agent", "user"],
      sharedSender: false,
      initiator: "mixed",
      sender: "mixed",
      origins: ["plugin", null],
      pluginIds: ["drafts", null],
      origin: "mixed",
      originPluginId: "mixed",
    },
    {
      name: "human then agent",
      authors: ["user", "agent"],
      sharedSender: false,
      initiator: "mixed",
      sender: "mixed",
      origins: ["app", "cli"],
      pluginIds: [null, null],
      origin: "mixed",
      originPluginId: null,
    },
    {
      name: "agent and system requesters",
      authors: ["agent", "system"],
      sharedSender: true,
      initiator: "mixed",
      sender: "shared",
      origins: [null, "plugin"],
      pluginIds: [null, "drafts"],
      origin: "mixed",
      originPluginId: "mixed",
    },
  ] as const)(
    "summarizes $name with origins $origins and plugins $pluginIds without splitting the group",
    async ({
      authors,
      sharedSender,
      initiator,
      sender,
      origins,
      pluginIds,
      origin,
      originPluginId,
    }) => {
      await withTestHarness(async (harness) => {
        const { environment, project, thread } = seedRunnableThread(harness, {
          hostId: "host-grouped-authors",
          status: "idle",
        });
        const senders = [0, 1].map(() =>
          seedThread(harness.deps, {
            environmentId: environment.id,
            projectId: project.id,
          }),
        );
        const senderThreadId =
          sender === "shared"
            ? senders[0]!.id
            : sender === "mixed"
              ? "mixed"
              : null;
        const seen: MessageDispatchHookContext[] = [];
        let proceed = false;
        const registry = emptyRegistry();
        registry["message.dispatch"].push({
          pluginId: "limiter",
          handler: (context) => {
            seen.push(context);
            return proceed
              ? ({ action: "proceed" } as const)
              : ({ action: "wait", reason: "held" } as const);
          },
        });
        const snapshots = vi.fn();
        await installServiceEntry(
          harness,
          "group-reader",
          definePlugin({
            inject: [MessagePolicy],
            apply(ctx) {
              ctx.on("threads/dispatch/beforeDispatch", (context) => {
                snapshots(context);
                return { action: "proceed" };
              });
            },
          }),
        );
        registry["message.dispatch"].push(
          ...harness.pluginService.hooks.listHooks("message.dispatch"),
        );
        installHooks(registry);
        const rows = authors.map((author, index) =>
          createQueuedThreadMessage(harness.db, harness.deps.hub, {
            senderUserId: null,
            threadId: thread.id,
            content: textInput(`message ${index + 1}`),
            senderThreadId: null,
            origin: origins[index]!,
            originPluginId: pluginIds[index]!,
            requestedBy:
              author === "user"
                ? null
                : {
                    initiator: author,
                    senderThreadId: senders[sharedSender ? 0 : index]!.id,
                  },
            model: "requested-model",
            reasoningLevel: "medium",
            permissionMode: "auto",
            serviceTier: "default",
            payload: { kind: "inline" },
            waitingOn: { kind: "thread-busy" },
            sendAt: null,
            systemNotice: null,
          }),
        );
        const ids = rows.map((row) => row.id);
        expect(
          setQueuedThreadMessageGroupBoundary({
            db: harness.db,
            notifier: harness.deps.hub,
            threadId: thread.id,
            expectedGroupedPrefixQueuedMessageIds: ids,
            groupBoundaryQueuedMessageId: rows[1]!.id,
          }).kind,
        ).toBe("updated");

        const turnsBefore = turnRequests(harness, thread.id).length;
        expect(
          await sendNextQueuedMessageIfPresent(harness.deps, {
            threadId: thread.id,
          }),
        ).toBe(true);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
          initiator,
          senderThreadId,
          origin,
          originPluginId,
          queuedMessages: rows.map((row, index) => ({
            id: row.id,
            origin: origins[index],
            originPluginId: pluginIds[index],
            content: textInput(`message ${index + 1}`),
            initiator: authors[index],
            senderThreadId:
              authors[index] === "user"
                ? null
                : senders[sharedSender ? 0 : index]!.id,
          })),
        });
        expect(seen[0]?.input.text).toContain("message 1");
        expect(seen[0]?.input.text).toContain("message 2");
        expect(Reflect.get(seen[0]!, "queuedMessage")).toEqual(
          seen[0]?.queuedMessages[0],
        );
        expect(
          listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
        ).toEqual(ids);
        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);

        proceed = true;
        await sendQueuedMessage(harness.deps, {
          threadId: thread.id,
          queuedMessageId: rows[0]!.id,
          mode: "auto",
          claimPolicy: {
            kind: "automatic",
            isGroupEligible: createAutomaticQueuedMessageGroupEligibility(
              harness.deps,
              { now: Date.now(), retryingFailure: false, thread },
            ),
            retryingFailure: false,
          },
        });
        expect(seen).toHaveLength(2);
        expect(seen[1]).toMatchObject({
          initiator,
          senderThreadId,
          origin,
          originPluginId,
          queuedMessages: ids.map((id) => ({ id })),
        });
        expect(snapshots).toHaveBeenCalledTimes(2);
        for (const [index, context] of seen.entries()) {
          const value = snapshots.mock.calls[index]![0];
          expect(value).toMatchObject({
            initiator,
            senderThreadId,
            origin,
            originPluginId,
            submission: null,
            input: context.input,
          });
          expect(value.queuedMessages).toEqual(context.queuedMessages);
          expect(value).not.toHaveProperty("queuedMessage");
          expect(value).not.toHaveProperty("startedOnBehalfOf");
        }
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      });
    },
  );
});

describe("message.dispatch hooks on the queue drain", () => {
  it("keeps a plugin's submitted message held by that plugin while an earlier plugin also waits", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-wait-ownership",
        status: "idle",
      });
      let limiterFull = true;
      const registry = emptyRegistry();
      registry["message.dispatch"].push(
        {
          pluginId: "limiter",
          handler: () =>
            limiterFull
              ? ({ action: "wait", reason: "Capacity" } as const)
              : ({ action: "proceed" } as const),
        },
        {
          pluginId: "drafts",
          handler: (context) => {
            const heldBy = context.queuedMessages[0]?.waitingOn;
            const ownsMessage =
              context.experimental_submission?.pluginId === "drafts" ||
              (heldBy?.kind === "plugin" && heldBy.pluginId === "drafts");
            return ownsMessage
              ? ({ action: "wait", reason: "Draft" } as const)
              : ({ action: "proceed" } as const);
          },
        },
      );
      installHooks(registry);
      const turnsBefore = turnRequests(harness, thread.id).length;

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("unfinished draft"),
          mode: "auto",
          pluginSubmission: { pluginId: "drafts", data: {} },
        },
        thread,
      });
      const queued = onlyQueuedRow(harness, thread.id);
      expect(queued.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "drafts",
        reason: "Draft (also waiting on limiter: Capacity)",
      });
      expect(
        listQueuedThreadMessagesForApi(harness.db, {
          waitHolder: "plugin:drafts",
        }).map((row) => row.id),
      ).toEqual([queued.id]);

      vi.advanceTimersByTime(1_001);
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual(
        queued.waitingOn,
      );

      limiterFull = false;
      vi.advanceTimersByTime(1_001);
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "drafts",
        reason: "Draft",
      });
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
    });
  });

  it("hands a held row to the next waiting plugin when its holder stops waiting", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-wait-handoff",
        status: "idle",
      });
      const registry = emptyRegistry();
      registry["message.dispatch"].push(
        {
          pluginId: "limiter",
          handler: () => ({ action: "wait", reason: "Capacity" }) as const,
        },
        {
          pluginId: "drafts",
          handler: () => ({ action: "proceed" }) as const,
        },
      );
      installHooks(registry);
      createQueuedThreadMessage(harness.db, harness.deps.hub, {
        senderUserId: null,
        threadId: thread.id,
        content: textInput("released draft"),
        senderThreadId: null,
        model: "test-model",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
        payload: { kind: "inline" },
        waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" },
        sendAt: null,
        systemNotice: null,
      });

      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(onlyQueuedRow(harness, thread.id).waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limiter",
        reason: "Capacity",
      });
    });
  });

  it("uses the durable plugin wait after submission data expires", async () => {
    await withTestHarness(async (harness) => {
      const seen: unknown[] = [];
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "drafts",
        handler: (context) => {
          seen.push(context.experimental_submission);
          const isDraft =
            context.experimental_submission?.pluginId === "drafts" ||
            context.queuedMessages.some(
              (message) =>
                message.waitingOn?.kind === "plugin" &&
                message.waitingOn.pluginId === "drafts",
            );
          return isDraft
            ? ({ action: "wait", reason: "Draft" } as const)
            : ({ action: "proceed" } as const);
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-plugin-submission",
        status: "idle",
      });
      const pluginSubmission = {
        pluginId: "drafts",
        data: { kind: "draft" },
      };

      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("queued draft"),
          mode: "auto",
          pluginSubmission,
        },
        thread,
      });
      onlyQueuedRow(harness, thread.id);

      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(seen).toEqual([pluginSubmission, null]);
    });
  });

  it("returns the claimed row to the queue instead of consuming it when the pass waits", async () => {
    await withTestHarness(async (harness) => {
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: () => ({ action: "wait", reason: "at capacity" }) as const,
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-hook-drain",
        status: "idle",
      });
      const queued = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("queued work") },
        thread,
      });
      const turnsBefore = turnRequests(harness, thread.id).length;

      const drained = await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: thread.id,
      });

      expect(drained).toBe(true);
      const waiting = onlyQueuedRow(harness, thread.id);
      expect(waiting.id).toBe(queued.id);
      expect(waiting.content).toEqual(textInput("queued work"));
      expect(waiting.waitingOn).toEqual({
        kind: "plugin",
        pluginId: "limiter",
        reason: "at capacity",
      });
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
    });
  });

  it("returns an ordinary row when its hook pass crosses a manual stop", async () => {
    await withTestHarness(async (harness) => {
      const entered = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const registry = emptyRegistry();
      registry["message.dispatch"].push({
        pluginId: "limiter",
        handler: async () => {
          entered.resolve();
          await release.promise;
          return { action: "proceed" } as const;
        },
      });
      installHooks(registry);
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-hook-stop-race",
        status: "idle",
      });
      const queued = await createQueuedMessageForThread(harness.deps, {
        senderUserId: null,
        payload: { input: textInput("stay paused") },
        thread,
      });
      const turnsBefore = turnRequests(harness, thread.id).length;

      const draining = sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: thread.id,
      });
      await entered.promise;
      try {
        moveThreadStatus(harness.deps, {
          move: "run.started",
          threadId: thread.id,
        });
        seedTurnStarted(harness.deps, {
          environmentId: thread.environmentId,
          providerThreadId: "provider-host-hook-stop-race",
          threadId: thread.id,
          turnId: "turn-host-hook-stop-race",
        });
        const stopResponse = harness.app.request(
          `/api/v1/threads/${thread.id}/stop`,
          { method: "POST" },
        );
        const stop = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" && command.threadId === thread.id,
        );
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });
        expect((await stopResponse).status).toBe(200);
      } finally {
        release.resolve();
      }

      await expect(draining).resolves.toBe(false);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { id: queued.id },
      ]);
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
    });
  });
});

describe("a scheduled send held by a plugin wait", () => {
  const SCHEDULED_IN_MS = 60 * 60_000;

  type Release = "recheck" | "plugin-unregistered" | "recheck-due";

  async function release(
    harness: TestAppHarness,
    how: Release,
    recheckAt: number | null,
  ): Promise<void> {
    switch (how) {
      case "recheck-due":
        if (recheckAt === null) throw new Error("recheck-due needs a sendAt");
        vi.setSystemTime(recheckAt + 1);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: recheckAt + 1,
        });
        return;
      case "recheck":
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });
        return;
      case "plugin-unregistered":
        setPluginHookProvider(undefined);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-unregistered",
          pluginId: "limiter",
        });
        return;
    }
  }

  const cases: {
    name: string;
    pluginSendAt: (scheduledAt: number) => number | null;
    how: Release;
  }[] = [
    {
      name: "a capacity wait, released by recheck",
      pluginSendAt: () => null,
      how: "recheck",
    },
    {
      name: "a capacity wait whose plugin is removed",
      pluginSendAt: () => null,
      how: "plugin-unregistered",
    },
    {
      name: "a wait that asks to be re-attempted before the scheduled time",
      pluginSendAt: (scheduledAt) => scheduledAt - SCHEDULED_IN_MS / 2,
      how: "recheck",
    },
    {
      name: "a wait whose own re-ask time comes due before the scheduled time",
      pluginSendAt: (scheduledAt) => scheduledAt - SCHEDULED_IN_MS / 2,
      how: "recheck-due",
    },

    {
      name: "a wait that asks to be re-attempted after the scheduled time",
      pluginSendAt: (scheduledAt) => scheduledAt + SCHEDULED_IN_MS,
      how: "recheck",
    },
  ];

  for (const testCase of cases) {
    it(`does not send before the scheduled time under ${testCase.name}`, async () => {
      await withTestHarness(async (harness) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const scheduledAt = Date.now() + SCHEDULED_IN_MS;
        const pluginSendAt = testCase.pluginSendAt(scheduledAt);
        let atCapacity = true;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () =>
                atCapacity
                  ? {
                      action: "wait",
                      reason: "1 of 1 running",
                      recheckAt: pluginSendAt,
                    }
                  : { action: "proceed" },
            },
          ],
        });
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-scheduled-${cases.indexOf(testCase)}`,
          status: "idle",
        });
        const turnsBefore = turnRequests(harness, thread.id).length;

        const response = await acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: {
            input: textInput("at the scheduled time"),
            mode: "auto",
            sendAt: scheduledAt,
          },
          thread,
        });
        expect(response.delivery).toBe("queued");
        expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
          { sendAt: scheduledAt, recheckAt: pluginSendAt },
        ]);

        vi.setSystemTime(Date.now() + 5_000);
        atCapacity = false;
        await release(harness, testCase.how, pluginSendAt);

        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
        const held = onlyQueuedRow(harness, thread.id);
        expect(held.waitingOn).toEqual({ kind: "time" });
        expect(held.sendAt).toBe(scheduledAt);

        vi.setSystemTime(scheduledAt + 1);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: scheduledAt + 1,
        });

        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
        expect(queuedRows(harness, thread.id)).toEqual([]);
      });
    });
  }

  it.each([
    { timing: "before", offset: -1, how: "plugin-unregistered" },
    { timing: "after", offset: 1, how: "recheck" },
  ] as const)(
    "honors a plugin-held deadline on release $timing the scheduled time",
    async ({ offset, how }) => {
      await withTestHarness(async (harness) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { thread } = seedRunnableThread(harness, {
          hostId: "host-plugin-deadline",
          status: "idle",
        });
        const notBefore = Date.now() + SCHEDULED_IN_MS;
        const recheckAt = notBefore + 60_000;
        let atCapacity = true;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () =>
                atCapacity
                  ? { action: "wait", reason: "At capacity", recheckAt }
                  : { action: "proceed" },
            },
          ],
        });
        const input = textInput("scheduled prompt");
        await acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input, mode: "auto", sendAt: notBefore },
          thread,
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
          { sendAt: notBefore, recheckAt, waitHolder: "plugin:limiter" },
        ]);
        atCapacity = false;
        const turnsBefore = turnRequests(harness, thread.id).length;
        vi.setSystemTime(notBefore + offset);
        await release(harness, how, null);
        if (offset < 0) {
          expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
          expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
            sendAt: notBefore,
            waitingOn: { kind: "time" },
          });

          vi.setSystemTime(notBefore);
          await runQueuedMessageDispatch(harness.deps, {
            kind: "time-reached",
            now: notBefore,
          });
        }

        const requests = turnRequests(harness, thread.id);
        expect(requests).toHaveLength(turnsBefore + 1);
        expect(
          turnRequestEventDataSchema.parse(JSON.parse(requests.at(-1)!.data))
            .input,
        ).toMatchObject(input);
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      });
    },
  );

  it.each(["during a timed hold", "after capacity opens"] as const)(
    "preserves each group member's schedule when the plugin rechecks %s before ungrouping",
    async (timing) => {
      await withTestHarness(async (harness) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { thread } = seedRunnableThread(harness, {
          hostId: "host-plugin-mixed-schedule",
          status: "idle",
        });
        const sendAt = Date.now() + SCHEDULED_IN_MS;
        const timedHold = timing === "during a timed hold";
        const recheckAt = timedHold ? Date.now() + 60_000 : null;
        let atCapacity = true;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () =>
                atCapacity
                  ? { action: "wait", reason: "At capacity", recheckAt }
                  : { action: "proceed" },
            },
          ],
        });
        const unscheduledInput = textInput("not scheduled");
        await acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input: unscheduledInput, mode: "auto" },
          thread,
        });
        await acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input: textInput("scheduled"), mode: "auto", sendAt },
          thread,
        });
        const [unscheduled, scheduled] = queuedRows(harness, thread.id);
        if (unscheduled === undefined || scheduled === undefined)
          throw new Error("Expected two held prompts");

        const setBoundary = async (ids: string[], boundary: string) => {
          const response = await harness.app.request(
            `/api/v1/threads/${thread.id}/queued-messages/group-boundary`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                expectedGroupedPrefixQueuedMessageIds: ids,
                groupBoundaryQueuedMessageId: boundary,
              }),
            },
          );
          expect(response.status).toBe(200);
        };
        await setBoundary([unscheduled.id, scheduled.id], scheduled.id);
        const turnsBefore = turnRequests(harness, thread.id).length;

        atCapacity = timedHold;
        await release(
          harness,
          timedHold ? "recheck-due" : "recheck",
          recheckAt,
        );
        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);

        await setBoundary([unscheduled.id], unscheduled.id);
        if (timedHold) {
          await release(harness, "plugin-unregistered", null);
        } else {
          await runQueuedMessageDispatch(harness.deps, {
            kind: "idle-recovery",
            now: Date.now(),
          });
        }
        const requests = turnRequests(harness, thread.id);
        expect(requests).toHaveLength(turnsBefore + 1);
        expect(
          turnRequestEventDataSchema.parse(JSON.parse(requests.at(-1)!.data))
            .input,
        ).toMatchObject(unscheduledInput);
        expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
          id: scheduled.id,
          sendAt,
          waitingOn: { kind: "time" },
        });
      });
    },
  );

  it("lets explicit Send now override a plugin-held scheduled wait", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-plugin-send-now",
        status: "idle",
      });
      const sendAt = Date.now() + SCHEDULED_IN_MS;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () => ({ action: "wait", reason: "At capacity" }),
          },
        ],
      });
      const scheduledInput = textInput("send me now");
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: { input: scheduledInput, mode: "auto", sendAt },
        thread,
      });
      const row = onlyQueuedRow(harness, thread.id);
      expect(row).toMatchObject({
        sendAt,
        waitingOn: { kind: "plugin", pluginId: "limiter" },
      });

      const turnsBefore = turnRequests(harness, thread.id).length;
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${row.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );
      expect(response.status).toBe(200);
      const requests = turnRequests(harness, thread.id);
      expect(requests).toHaveLength(turnsBefore + 1);
      expect(
        turnRequestEventDataSchema.parse(JSON.parse(requests.at(-1)!.data))
          .input,
      ).toMatchObject(scheduledInput);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("clears the scheduled deadline when explicit Send now is requeued behind a starting turn", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-plugin-send-now-starting",
        status: "idle",
      });
      const sendAt = Date.now() + SCHEDULED_IN_MS;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () => ({ action: "wait", reason: "At capacity" }),
          },
        ],
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("override starting"),
          mode: "auto",
          sendAt,
        },
        thread,
      });
      const row = onlyQueuedRow(harness, thread.id);
      expect(row).toMatchObject({
        sendAt,
        waitingOn: { kind: "plugin", pluginId: "limiter" },
      });

      const moved = moveThreadStatus(harness.deps, {
        move: "run.started",
        threadId: thread.id,
      });
      expect(moved.applied).toBe(true);
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${row.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "steer" }),
        },
      );
      expect(response.status).toBe(200);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        id: row.id,
        sendAt: null,
        waitingOn: { kind: "turn-starting" },
      });
    });
  });

  it("keeps the scheduled time across a re-attempt the plugin still holds", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const scheduledAt = Date.now() + SCHEDULED_IN_MS;
      let atCapacity = true;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () =>
              atCapacity
                ? { action: "wait", reason: "1 of 1 running" }
                : { action: "proceed" },
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-scheduled-held-twice",
        status: "idle",
      });
      const turnsBefore = turnRequests(harness, thread.id).length;
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("still scheduled"),
          mode: "auto",
          sendAt: scheduledAt,
        },
        thread,
      });

      vi.setSystemTime(Date.now() + 5_000);
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        waitingOn: { kind: "plugin", pluginId: "limiter" },
        sendAt: scheduledAt,
      });

      vi.setSystemTime(Date.now() + 5_000);
      atCapacity = false;
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        waitingOn: { kind: "time" },
        sendAt: scheduledAt,
      });
    });
  });

  it("sends once released when the sender clears the scheduled time", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      let atCapacity = true;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () =>
              atCapacity
                ? { action: "wait", reason: "1 of 1 running" }
                : { action: "proceed" },
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-scheduled-cleared",
        status: "idle",
      });
      const turnsBefore = turnRequests(harness, thread.id).length;
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("no longer scheduled"),
          mode: "auto",
          sendAt: Date.now() + SCHEDULED_IN_MS,
        },
        thread,
      });
      const row = onlyQueuedRow(harness, thread.id);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${row.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedUpdatedAt: row.updatedAt,
            sendAt: null,
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        waitingOn: { kind: "plugin", pluginId: "limiter" },
        sendAt: null,
      });
      vi.setSystemTime(Date.now() + 5_000);
      atCapacity = false;
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: thread.id,
      });

      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("keeps the plugin's hold when the sender moves the scheduled time", async () => {
    await withTestHarness(async (harness) => {
      const scheduledAt = Date.now() + SCHEDULED_IN_MS;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () => ({ action: "wait", reason: "1 of 1 running" }),
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-scheduled-moved",
        status: "idle",
      });
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("moved"),
          mode: "auto",
          sendAt: scheduledAt,
        },
        thread,
      });
      const row = onlyQueuedRow(harness, thread.id);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${row.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedUpdatedAt: row.updatedAt,
            sendAt: scheduledAt + SCHEDULED_IN_MS,
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        waitingOn: { kind: "plugin", pluginId: "limiter" },
        sendAt: scheduledAt + SCHEDULED_IN_MS,
      });
    });
  });

  it("leaves a plugin that still holds the row at the scheduled time holding it with no time", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const scheduledAt = Date.now() + SCHEDULED_IN_MS;
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [
          {
            pluginId: "limiter",
            handler: () => ({ action: "wait", reason: "1 of 1 running" }),
          },
        ],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-scheduled-held-past",
        status: "idle",
      });
      const turnsBefore = turnRequests(harness, thread.id).length;
      await acceptThreadSendRequest(harness.deps, {
        senderUserId: null,
        payload: {
          input: textInput("held past its time"),
          mode: "auto",
          sendAt: scheduledAt,
        },
        thread,
      });

      vi.setSystemTime(scheduledAt + 1);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: scheduledAt + 1,
      });

      expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore);
      expect(onlyQueuedRow(harness, thread.id)).toMatchObject({
        waitingOn: { kind: "plugin", pluginId: "limiter" },
        sendAt: null,
      });
    });
  });
});

describe("a wait decision's re-ask time", () => {
  const RECHECK_IN_MS = 10 * 60_000;

  const decisions: {
    name: string;
    wait: (recheckAt: number) => {
      action: "wait";
      reason: string;
      recheckAt?: number;
      sendAt?: number;
    };
  }[] = [
    {
      name: "recheckAt",
      wait: (recheckAt) => ({ action: "wait", reason: "Window", recheckAt }),
    },
    {
      name: "sendAt, the name plugins built before recheckAt use",
      wait: (sendAt) => ({ action: "wait", reason: "Window", sendAt }),
    },
  ];

  for (const decision of decisions) {
    it(`re-asks at the time a wait names with ${decision.name}`, async () => {
      await withTestHarness(async (harness) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const recheckAt = Date.now() + RECHECK_IN_MS;
        const waitDecision = decision.wait(recheckAt);
        let windowOpen = false;
        installHooks({
          "thread.delete_finalize": [],
          "message.dispatch": [
            {
              pluginId: "limiter",
              handler: () =>
                windowOpen ? { action: "proceed" } : waitDecision,
            },
          ],
        });
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-recheck-${decisions.indexOf(decision)}`,
          status: "idle",
        });
        const turnsBefore = turnRequests(harness, thread.id).length;

        await acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input: textInput("after the window"), mode: "auto" },
          thread,
        });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
          { recheckAt, sendAt: null },
        ]);

        windowOpen = true;
        vi.setSystemTime(recheckAt + 1);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: recheckAt + 1,
        });

        expect(turnRequests(harness, thread.id)).toHaveLength(turnsBefore + 1);
        expect(queuedRows(harness, thread.id)).toEqual([]);
      });
    });
  }

  it("fails the attempt when a wait sets both recheckAt and sendAt", async () => {
    await withTestHarness(async (harness) => {
      const recheckAt = Date.now() + RECHECK_IN_MS;
      const ambiguous = {
        action: "wait" as const,
        reason: "Window",
        recheckAt,
        sendAt: recheckAt,
      };
      installHooks({
        "thread.delete_finalize": [],
        "message.dispatch": [{ pluginId: "limiter", handler: () => ambiguous }],
      });
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-recheck-both",
        status: "idle",
      });

      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          payload: { input: textInput("ambiguous"), mode: "auto" },
          thread,
        }),
      ).rejects.toThrow(/sendAt and recheckAt are both set/);
      expect(queuedRows(harness, thread.id)).toEqual([]);
    });
  });
});
