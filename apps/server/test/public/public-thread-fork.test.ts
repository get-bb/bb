import { availableModelFixture } from "../helpers/available-models.js";
import { seedModelCatalog } from "../helpers/provider-model-catalogs.js";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  createProjectSource,
  createThreadSection,
  ensurePersonalProject,
  getEnvironment,
  getOwnerUserId,
  getThread,
  listQueuedThreadMessages,
  pinThread,
  projectAttachmentThreads,
  threads,
  setQueuedThreadMessageGroupBoundary,
  setThreadExecutionOverride,
} from "@bb/db";
import {
  PERSONAL_PROJECT_ID,
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ClientTurnRequestId,
  type EnvironmentProviderSelection,
  type PromptInput,
} from "@bb/domain";
import {
  sendMessageResponseSchema,
  threadResponseSchema,
  threadTimelineResponseSchema,
} from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { hostDaemonCommandSchema } from "@bb/host-daemon-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { storeAttachment } from "../../src/services/projects/attachments.js";
import { createAppUpdateSendHold } from "../../src/services/system/app-update-send-hold.js";
import * as placement from "../../src/services/threads/thread-environment-placement.js";
import { appendClientTurnEventInTransaction } from "../../src/services/threads/thread-events.js";
import { sendQueuedMessage } from "../../src/services/threads/queued-messages.js";
import { sendThreadMessage } from "../../src/services/threads/thread-send.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import {
  listQueuedCommands,
  listQueuedThreadCommands,
  reportNextEnvironmentAttachSuccess,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { ThreadCreation } from "@get-bb/plugin/thread-creation";
import { installServiceReader } from "../helpers/service-reader.js";
import { listEvents } from "@bb/db/testing";

function seedForkSource(
  harness: TestAppHarness,
  args: {
    branchName?: string;
    environmentProvider?: (host: { id: string }) => {
      environmentProviderId: string;
      selection: EnvironmentProviderSelection;
    };
    model?: string;
    permissionMode?: "accept-edits" | "auto" | "full";
    reasoningLevel?: string;
    serviceTier?: string;
    title?: string | null;
    titleFallback?: string | null;
  } = {},
) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/public-thread-fork",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/public-thread-fork",
    ...(args.branchName === undefined ? {} : { branchName: args.branchName }),
    ...(args.environmentProvider === undefined
      ? {}
      : {
          environmentProviderId:
            args.environmentProvider(host).environmentProviderId,
          environmentProviderSelection:
            args.environmentProvider(host).selection,
        }),
  });
  const sourceThread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    ...(args.title === undefined ? {} : { title: args.title }),
    ...(args.titleFallback === undefined
      ? {}
      : { titleFallback: args.titleFallback }),
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    ...(args.model === undefined ? {} : { model: args.model }),
    permissionMode: args.permissionMode ?? "full",
    providerThreadId: "provider-fork-source",
    ...(args.reasoningLevel === undefined
      ? {}
      : { reasoningLevel: args.reasoningLevel }),
    ...(args.serviceTier === undefined
      ? {}
      : { serviceTier: args.serviceTier }),
    threadId: sourceThread.id,
  });
  seedTurnStarted(harness.deps, {
    environmentId: environment.id,
    providerThreadId: "provider-fork-source",
    sequence: 3,
    threadId: sourceThread.id,
    turnId: "turn-fork-source",
  });
  return { environment, host, project, sourceThread };
}

function seedPersonalDirectoryForkSource(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps);
  ensurePersonalProject(harness.db);
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    path: "/tmp/personal-switched-directory",
    projectId: PERSONAL_PROJECT_ID,
  });
  const sourceThread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: PERSONAL_PROJECT_ID,
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    permissionMode: "full",
    providerThreadId: "provider-personal-directory-source",
    threadId: sourceThread.id,
  });
  seedTurnStarted(harness.deps, {
    environmentId: environment.id,
    providerThreadId: "provider-personal-directory-source",
    sequence: 3,
    threadId: sourceThread.id,
    turnId: "turn-personal-directory-source",
  });
  return { environment, sourceThread };
}

async function postFork(
  harness: TestAppHarness,
  body: Record<string, unknown>,
) {
  return harness.app.request("/api/v1/threads/fork", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createIdleSeededFork(
  harness: TestAppHarness,
  args: {
    providerThreadId: string;
    seed: PromptInput & { visibility: "agent-only" };
  },
) {
  const { sourceThread } = seedForkSource(harness);
  const response = await postFork(harness, {
    sourceThreadId: sourceThread.id,
    agentContextSeed: [args.seed],
  });
  expect(response.status).toBe(201);
  const fork = threadResponseSchema.parse(await readJson(response));
  const start = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === fork.id,
  );
  if (start.command.type !== "thread.start") {
    throw new Error("Expected thread.start");
  }
  expect(start.command.input).toEqual([]);
  await reportQueuedCommandSuccess(harness, start, {
    providerThreadId: args.providerThreadId,
  });
  const thread = getThread(harness.db, fork.id);
  const environment = thread?.environmentId
    ? getEnvironment(harness.db, thread.environmentId)
    : null;
  if (!thread || !environment) {
    throw new Error("Expected fork environment");
  }
  return { environment, fork, sourceThread, start, thread };
}

it("pins caller attribution on new project threads and forks without changing the requested workspace", async () => {
  const server = await startTestServer();
  try {
    const { host, sourceThread, project, environment } = seedForkSource(server);
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const pluginId = "thread-creation";
    const { client, refused } = await installServiceReader(
      server,
      pluginId,
      ThreadCreation,
      (c) => c.fork(sourceThread.id),
    );
    expect(refused).toContain("active plugin");
    const legacy = server.pluginService.getApi(pluginId)!.sdk.threads;
    const spawn = vi.spyOn(legacy, "spawn");
    const fork = vi.spyOn(legacy, "fork");
    const metadata = { layer: "test", labels: ["sample"] };
    const plan = {
      input: [{ type: "text" as const, text: "Scheduled project work" }],
      environment: { type: "reuse" as const, environmentId: environment.id },
      providerId: sourceThread.providerId,
      title: "Preparation",
      pluginMetadata: metadata,
      sendAt: Date.now() + 3_600_000,
    };
    await expect(
      Reflect.apply(client.spawn, null, [
        project.id,
        { ...plan, origin: "app" },
      ]),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(client.spawn, null, [
        project.id,
        { ...plan, projectId: "other" },
      ]),
    ).rejects.toThrow();
    await expect(
      client.spawn(project.id, { ...plan, input: [] }),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(client.fork, null, [
        sourceThread.id,
        { pluginMetadata: { bad: new Date() } },
      ]),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(client.fork, null, [
        sourceThread.id,
        { originPluginId: "other" },
      ]),
    ).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(fork).not.toHaveBeenCalled();
    await expect(
      Reflect.apply(client.spawn, null, [
        project.id,
        {
          ...plan,
          startedOnBehalfOf: {
            initiator: "system",
            senderThreadId: sourceThread.id,
          },
        },
      ]),
    ).rejects.toThrow();
    const created = await client.spawn(project.id, plan);
    expect(created).toMatchObject({
      originPluginId: pluginId,
      projectId: project.id,
      status: "pending",
      title: "Preparation",
      parentThreadId: null,
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(await legacy.getPluginMetadata({ threadId: created.id })).toEqual(
      metadata,
    );
    expect(
      await legacy.queuedMessages.list({ threadId: created.id }),
    ).toMatchObject([{ sendAt: plan.sendAt, originPluginId: pluginId }]);
    const { host: other } = seedHostSession(server.deps, { id: "host-other" });
    createProjectSource(server.db, server.hub, {
      hostId: other.id,
      path: "/tmp/thread-creation-other",
      projectId: project.id,
      type: "local_path",
    });
    const rejected = {
      environment: {
        type: "host" as const,
        hostId: other.id,
        workspace: {
          type: "managed-worktree" as const,
          baseBranch: { kind: "default" as const },
        },
      },
    };
    await expect(client.fork(sourceThread.id, rejected)).rejects.toMatchObject({
      status: 400,
    });
    expect(fork).toHaveBeenCalledTimes(1);
    expect(listQueuedCommands(server, "environment.attach")).toEqual([]);
    const target = seedEnvironment(server.deps, {
      hostId: host.id,
      path: "/tmp/other-checkout",
      projectId: project.id,
    });
    const copy = await client.fork(sourceThread.id, {
      environment: { type: "reuse", environmentId: target.id },
      title: "Follow-up",
      visibility: "hidden",
      pluginMetadata: metadata,
    });
    expect(fork).toHaveBeenCalledTimes(2);
    expect(copy).toMatchObject({
      originPluginId: pluginId,
      originKind: "fork",
      sourceThreadId: sourceThread.id,
      parentThreadId: null,
      environmentId: target.id,
      visibility: "hidden",
      title: "Follow-up",
    });
    expect(await legacy.getPluginMetadata({ threadId: copy.id })).toEqual(
      metadata,
    );
    expect(getThread(server.db, sourceThread.id)?.environmentId).toBe(
      environment.id,
    );
    const legacyCreated = await legacy.spawn({
      projectId: project.id,
      environment: plan.environment,
      providerId: plan.providerId,
      origin: "sdk",
      sendAt: plan.sendAt,
      prompt: "Legacy caller",
    });
    expect(legacyCreated.originPluginId).toBeNull();
    const legacyFork = await legacy.fork({
      sourceThreadId: sourceThread.id,
      visibility: "hidden",
      origin: "sdk",
      environment: { type: "reuse", environmentId: target.id },
    });
    expect(legacyFork).toMatchObject({
      originPluginId: null,
      sourceThreadId: sourceThread.id,
      originKind: "fork",
    });
    await server.pluginService.setEnabled(pluginId, false);
    expect(() => client.spawn(project.id, plan)).toThrow();
    expect(() => client.fork(sourceThread.id)).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("public thread fork route", () => {
  it.each(["delete", "archive"])(
    "rejects a fork when its source is %s during asynchronous setup",
    async (action) => {
      await withTestHarness(async (harness) => {
        const { sourceThread } = seedForkSource(harness);
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        const resolvePlacement = placement.resolveThreadEnvironmentPlacement;
        const spy = vi
          .spyOn(placement, "resolveThreadEnvironmentPlacement")
          .mockImplementationOnce(async (...args) => {
            const result = await resolvePlacement(...args);
            entered.resolve();
            await release.promise;
            return result;
          });
        try {
          const pending = postFork(harness, {
            sourceThreadId: sourceThread.id,
            visibility: "hidden",
            input: textInput("Side chat started while source was live"),
          });
          await entered.promise;
          const response = await harness.app.request(
            `/api/v1/threads/${sourceThread.id}${action === "archive" ? "/archive-all" : ""}`,
            {
              method: action === "archive" ? "POST" : "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ childThreadsConfirmed: true }),
            },
          );
          expect(response.status).toBe(200);
          release.resolve();
          const result = await pending;
          expect(result.status).toBe(400);
          expect(await readJson(result)).toMatchObject({
            code: "invalid_request",
          });
        } finally {
          release.resolve();
          spy.mockRestore();
        }
      });
    },
  );

  it.each(["delete", "archive"])(
    "rejects a fork when its independent lifecycle owner is %s during asynchronous setup",
    async (action) => {
      await withTestHarness(async (harness) => {
        const { sourceThread } = seedForkSource(harness);
        const owner = seedThread(harness.deps, {
          projectId: sourceThread.projectId,
        });
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        const resolvePlacement = placement.resolveThreadEnvironmentPlacement;
        const spy = vi
          .spyOn(placement, "resolveThreadEnvironmentPlacement")
          .mockImplementationOnce(async (...args) => {
            const result = await resolvePlacement(...args);
            entered.resolve();
            await release.promise;
            return result;
          });
        try {
          const pending = postFork(harness, {
            sourceThreadId: sourceThread.id,
            lifecycleOwnerThreadId: owner.id,
            visibility: "hidden",
            input: textInput("Side chat started while source was live"),
          });
          await entered.promise;
          const response = await harness.app.request(
            `/api/v1/threads/${owner.id}${action === "archive" ? "/archive-all" : ""}`,
            {
              method: action === "archive" ? "POST" : "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ childThreadsConfirmed: true }),
            },
          );
          expect(response.status).toBe(200);
          release.resolve();
          const result = await pending;
          expect(result.status).toBe(400);
          expect(await readJson(result)).toMatchObject({
            code: "invalid_request",
          });
        } finally {
          release.resolve();
          spy.mockRestore();
        }
      });
    },
  );

  it("rejects the removed workspace selector", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        workspace: "isolated",
      });

      expect(response.status).toBe(400);
    });
  });

  it("reuses a switched directory from a personal-project source", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sourceThread } =
        seedPersonalDirectoryForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(getThread(harness.db, fork.id)?.environmentId).toBe(
        environment.id,
      );
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(queued.command.fork).toEqual({
        sourceProviderThreadId: "provider-personal-directory-source",
      });
    });
  });

  it("rejects a new environment on another host before provisioning", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, sourceThread } = seedForkSource(harness);
      const { host: otherHost } = seedHostSession(harness.deps, {
        id: "host-other",
        name: "Other Host",
      });
      createProjectSource(harness.db, harness.hub, {
        hostId: otherHost.id,
        path: "/tmp/public-thread-fork-other",
        projectId: project.id,
        type: "local_path",
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        environment: {
          type: "host",
          hostId: otherHost.id,
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "default" },
          },
        },
      });

      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "invalid_request",
        message: `Fork environment must use the source thread's host (${environment.hostId}), not ${otherHost.id}`,
      });
      expect(listQueuedCommands(harness, "environment.attach")).toEqual([]);
    });
  });

  it("reuses a requested environment on the source host", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, sourceThread } = seedForkSource(harness);
      const targetEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/public-thread-fork-target",
        projectId: project.id,
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        environment: {
          type: "reuse",
          environmentId: targetEnvironment.id,
        },
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(getThread(harness.db, fork.id)?.environmentId).toBe(
        targetEnvironment.id,
      );
    });
  });

  it("creates a requested personal environment after a directory switch", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = "/tmp/personal-isolated-fork-workspace";
      const { environment, sourceThread } =
        seedPersonalDirectoryForkSource(harness);
      const provider = installFakePersonalWorkspaceProvider(() => ({
        action: "ready",
        environment: {
          type: "host",
          hostId: environment.hostId,
          path: workspacePath,
        },
      }));

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        environment: {
          type: "host",
          hostId: environment.hostId,
          workspace: { type: "personal" },
        },
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(getThread(harness.db, fork.id)?.environmentId).not.toBe(
        environment.id,
      );
      expect((await provider.waitForProvision()).host?.id).toBe(
        environment.hostId,
      );
      await reportNextEnvironmentAttachSuccess(harness, fork.id);

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      const forkEnvironment = getEnvironment(
        harness.db,
        getThread(harness.db, fork.id)?.environmentId ?? "",
      );
      expect(forkEnvironment?.path).toBe(workspacePath);
      expect(forkEnvironment?.status).toBe("ready");
      expect(start.command.fork).toEqual({
        sourceProviderThreadId: "provider-personal-directory-source",
      });
    });
  });

  it.each([false, true])(
    "creates an idle fork with explicit lifecycle ownership: %s",
    async (owned) => {
      await withTestHarness(async (harness) => {
        const { sourceThread } = seedForkSource(harness);

        const response = await postFork(harness, {
          sourceThreadId: sourceThread.id,
          ...(owned ? { lifecycleOwnerThreadId: sourceThread.id } : {}),
        });

        expect(response.status).toBe(201);
        const fork = threadResponseSchema.parse(await readJson(response));
        expect(fork).toMatchObject({
          lifecycleOwnerThreadId: owned ? sourceThread.id : null,
          originKind: "fork",
          sourceThreadId: sourceThread.id,
          visibility: "visible",
        });
        const queued = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === fork.id,
        );
        if (queued.command.type !== "thread.start") {
          throw new Error("Expected thread.start");
        }
        expect(queued.command.input).toEqual([]);
        expect(queued.command.fork).toEqual({
          sourceProviderThreadId: "provider-fork-source",
        });
      });
    },
  );

  it("queues an idle fork made during an update hold and starts it when the hold lifts", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness);
      const sendHold = createAppUpdateSendHold(harness.deps);
      sendHold.hold();

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(
        listQueuedThreadMessages(harness.db, fork.id)
          .map(toThreadQueuedMessage)
          .map(({ content, waitingOn }) => ({ content, waitingOn })),
      ).toEqual([{ content: [], waitingOn: { kind: "app-update" } }]);

      sendHold.release();

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(start.command.input).toEqual([]);
      expect(start.command.fork).toEqual({
        sourceProviderThreadId: "provider-fork-source",
      });
      expect(listQueuedThreadMessages(harness.db, fork.id)).toEqual([]);
    });
  });

  it("starts a held idle fork with a message grouped behind it as one first turn", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness);
      const sendHold = createAppUpdateSendHold(harness.deps);
      sendHold.hold();
      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });
      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const [emptyStart] = listQueuedThreadMessages(harness.db, fork.id);
      const followUp = seedQueuedMessage(harness.deps, {
        threadId: fork.id,
        content: textInput("Follow up on the fork"),
        senderUserId: getOwnerUserId(harness.db),
      });
      expect(
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.hub,
          threadId: fork.id,
          expectedGroupedPrefixQueuedMessageIds: [emptyStart!.id, followUp.id],
          groupBoundaryQueuedMessageId: followUp.id,
        }).kind,
      ).toBe("updated");

      sendHold.release();

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(start.command.input).toEqual(textInput("Follow up on the fork"));
      expect(start.command.inputGroups).toBeUndefined();
      expect(listQueuedThreadMessages(harness.db, fork.id)).toEqual([]);
    });
  });

  it.each([
    { source: { title: "(1) foo" }, expected: "(2) foo" },
    {
      source: { title: "", titleFallback: "fix the flaky test" },
      expected: "(1) fix the flaky test",
    },
  ])(
    "numbers a visible fork after its source title: $expected",
    async ({ source, expected }) => {
      await withTestHarness(async (harness) => {
        const { sourceThread } = seedForkSource(harness, source);

        const response = await postFork(harness, {
          sourceThreadId: sourceThread.id,
        });

        expect(response.status).toBe(201);
        const fork = threadResponseSchema.parse(await readJson(response));
        expect(fork.title).toBe(expected);
        expect(getThread(harness.db, fork.id)?.title).toBe(expected);
      });
    },
  );

  it("keeps prompt-derived titling for a fork created with a first message", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness, { title: "foo" });

      const fork = threadResponseSchema.parse(
        await readJson(
          await postFork(harness, {
            sourceThreadId: sourceThread.id,
            input: textInput("Try the other approach"),
          }),
        ),
      );

      expect(fork.title).toBeNull();
      expect(fork.titleFallback).toBe("Try the other approach");
    });
  });

  it("keeps an explicit fork title and leaves hidden forks untitled", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness, { title: "foo" });

      const titled = threadResponseSchema.parse(
        await readJson(
          await postFork(harness, {
            sourceThreadId: sourceThread.id,
            title: "Chosen title",
          }),
        ),
      );
      const hidden = threadResponseSchema.parse(
        await readJson(
          await postFork(harness, {
            sourceThreadId: sourceThread.id,
            visibility: "hidden",
          }),
        ),
      );

      expect(titled.title).toBe("Chosen title");
      expect(hidden.title).toBeNull();
    });
  });

  it("runs optional input from the requested fork point", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sourceThread } = seedForkSource(harness);
      seedEvent(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-fork-source",
        sequence: 4,
        threadId: sourceThread.id,
        type: "turn/completed",
        scope: turnScope("turn-fork-source"),
        data: {
          providerThreadId: "provider-fork-source",
          status: "completed",
          providerCheckpointId: "checkpoint-fork-source",
        },
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-later-source",
        sequence: 8,
        threadId: sourceThread.id,
        turnId: "turn-later-source",
      });
      const input = [
        { type: "text" as const, text: "Continue here", mentions: [] },
      ];

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 3,
        input,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(queued.command.input).toEqual(input);
      expect(queued.command.fork).toEqual({
        sourceProviderThreadId: "provider-fork-source",
        sourceProviderCheckpointId: "checkpoint-fork-source",
      });
    });
  });

  it("keeps the fork when a failed fork start is retried or messaged", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness);
      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });
      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const failedStart = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (failedStart.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      const forkDescriptor = failedStart.command.fork;
      expect(forkDescriptor).toEqual({
        sourceProviderThreadId: "provider-fork-source",
      });
      await reportQueuedCommandError(harness, failedStart, {
        errorCode: "provider_error",
        errorMessage: "Session provider-fork-source not found",
      });
      await vi.waitFor(() =>
        expect(getThread(harness.db, fork.id)?.status).toBe("error"),
      );

      const retry = await harness.app.request(
        `/api/v1/threads/${fork.id}/retry`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(retry.status).toBe(200);
      const retriedStart = await waitForQueuedCommandAfter(
        harness,
        failedStart.row.cursor,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      expect(retriedStart.command).toMatchObject({
        fork: forkDescriptor,
        input: [],
      });
      expect(
        hostDaemonCommandSchema.safeParse(retriedStart.command).success,
      ).toBe(true);
      await reportQueuedCommandError(harness, retriedStart, {
        errorCode: "provider_error",
        errorMessage: "Session provider-fork-source not found",
      });
      await vi.waitFor(() =>
        expect(getThread(harness.db, fork.id)?.status).toBe("error"),
      );

      const send = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "start",
            input: textInput("Continue the fork"),
          }),
        },
      );
      expect(send.status).toBe(200);
      const sentStart = await waitForQueuedCommandAfter(
        harness,
        retriedStart.row.cursor,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      expect(sentStart.command).toMatchObject({
        fork: forkDescriptor,
        input: textInput("Continue the fork"),
      });
    });
  });

  it("dispatches a message queued before an idle fork is accepted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sourceThread } = seedForkSource(harness);
      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });
      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(fork.environmentId).toBe(environment.id);
      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      expect(start.command).toMatchObject({
        fork: { sourceProviderThreadId: "provider-fork-source" },
        input: [],
      });
      expect(getThread(harness.db, fork.id)?.status).toBe("starting");

      const input = textInput("Continue after fork startup");
      const send = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input, mode: "auto" }),
        },
      );
      expect(send.status).toBe(200);
      expect(
        sendMessageResponseSchema.parse(await readJson(send)),
      ).toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "provisioning" } },
      });

      await reportQueuedCommandSuccess(harness, start, {
        providerThreadId: "provider-idle-fork",
      });

      await vi.waitFor(() => {
        const thread = getThread(harness.db, fork.id);
        const waits = listQueuedThreadMessages(harness.db, fork.id).map(
          (message) => message.waitingOn,
        );
        expect(
          listQueuedThreadCommands(harness, "turn.submit", fork.id),
          `fork is ${thread?.status}; queue waits: ${waits.join(", ")}`,
        ).toMatchObject([{ input }]);
      });
    });
  });

  it("persists an agent-only seed while keeping an idle fork input empty", async () => {
    await withTestHarness(async (harness) => {
      const seed = {
        type: "text" as const,
        text: "Replying to the selected earlier message",
        mentions: [],
        visibility: "agent-only" as const,
      };
      const { fork, sourceThread, start } = await createIdleSeededFork(
        harness,
        {
          seed,
          providerThreadId: "provider-seeded-fork",
        },
      );
      const requested = listEvents(harness.db, { threadId: fork.id }).find(
        (event) => event.type === "client/turn/requested",
      );
      expect(requested).toBeDefined();
      const requestData = turnRequestEventDataSchema.parse(
        JSON.parse(requested?.data ?? "null"),
      );
      expect(requestData).toMatchObject({
        initiator: "agent",
        input: [seed],
        senderThreadId: sourceThread.id,
      });
      const firstInput = textInput("Explain the selected message");
      const sendResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: firstInput,
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(sendResponse.status).toBe(200);
      const firstTurn = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (firstTurn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      expect(firstTurn.command.input).toEqual([seed, ...firstInput]);

      const requests = listEvents(harness.db, { threadId: fork.id }).filter(
        (event) => event.type === "client/turn/requested",
      );
      expect(requests).toHaveLength(2);
      expect(
        turnRequestEventDataSchema.parse(
          JSON.parse(requests[1]?.data ?? "null"),
        ).input,
      ).toEqual([seed, ...firstInput]);

      await reportQueuedCommandError(harness, firstTurn, {
        errorCode: "provider_error",
        errorMessage: "First real turn failed",
      });
      const secondInput = textInput("Try again");
      const secondResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: secondInput,
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(secondResponse.status).toBe(200);
      const secondTurn = await waitForQueuedCommandAfter(
        harness,
        firstTurn.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (secondTurn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      expect(secondTurn.command.input).toEqual([seed, ...secondInput]);
    });
  });

  it("does not defer the seed to later accepted sends", async () => {
    await withTestHarness(async (harness) => {
      const seed = {
        type: "text" as const,
        text: "Replying to the selected earlier message",
        mentions: [],
        visibility: "agent-only" as const,
      };
      const { fork, start } = await createIdleSeededFork(harness, {
        seed,
        providerThreadId: "provider-started-seeded-fork",
      });
      const firstInput = textInput("Explain the selected message");
      const firstResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: firstInput,
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(firstResponse.status).toBe(200);
      const firstTurn = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (firstTurn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      const lastSequence =
        listEvents(harness.db, { threadId: fork.id }).at(-1)?.sequence ?? 0;
      seedTurnStarted(harness.deps, {
        environmentId: fork.environmentId,
        providerThreadId: "provider-started-seeded-fork",
        sequence: lastSequence + 1,
        threadId: fork.id,
        turnId: "turn-started-seeded-fork",
      });
      const rapidInput = textInput("Rapid follow-up");
      const rapidResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: rapidInput,
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(rapidResponse.status).toBe(200);
      const rapidTurn = await waitForQueuedCommandAfter(
        harness,
        firstTurn.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      expect(rapidTurn.command).toMatchObject({ input: rapidInput });
      await reportQueuedCommandError(harness, firstTurn, {
        errorCode: "provider_error",
        errorMessage: "Provider turn failed after starting",
      });

      const secondInput = textInput("Try again");
      const secondResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: secondInput,
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(secondResponse.status).toBe(200);
      const secondTurn = await waitForQueuedCommandAfter(
        harness,
        rapidTurn.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (secondTurn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      expect(secondTurn.command.input).toEqual(secondInput);
    });
  });

  it("prepends the deferred seed to flat and grouped first-turn input", async () => {
    await withTestHarness(async (harness) => {
      const seed = {
        type: "text" as const,
        text: "Reply anchor",
        mentions: [],
        visibility: "agent-only" as const,
      };
      const { environment, fork, start, thread } = await createIdleSeededFork(
        harness,
        {
          seed,
          providerThreadId: "provider-grouped-seeded-fork",
        },
      );
      const inputGroups = [textInput("First group"), textInput("Second group")];

      await sendThreadMessage(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        environment,
        payload: {
          input: [],
          inputGroups,
          mode: "start",
          permissionMode: "full",
        },
        thread,
        trigger: "user",
      });

      const turn = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (turn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      const expectedGroups = [[seed, ...inputGroups[0]!], inputGroups[1]!];
      expect(turn.command.inputGroups).toEqual(expectedGroups);
      expect(turn.command.input).toEqual([
        ...expectedGroups[0],
        { type: "text", text: "\n\n", mentions: [] },
        ...expectedGroups[1],
      ]);
      const request = listEvents(harness.db, { threadId: fork.id })
        .filter((event) => event.type === "client/turn/requested")
        .at(-1);
      const requestData = turnRequestEventDataSchema.parse(
        JSON.parse(request?.data ?? "null"),
      );
      expect(requestData.inputGroups).toEqual(expectedGroups);
      expect(requestData.input).toEqual(turn.command.input);
    });
  });

  it("prepends the deferred seed when an idle provider sends queued input", async () => {
    await withTestHarness(async (harness) => {
      const seed = {
        type: "text" as const,
        text: "Queued reply anchor",
        mentions: [],
        visibility: "agent-only" as const,
      };
      const { fork, start } = await createIdleSeededFork(harness, {
        seed,
        providerThreadId: "provider-queued-seeded-fork",
      });
      const first = seedQueuedMessage(harness.deps, {
        threadId: fork.id,
        content: textInput("First queued group"),
      });
      const second = seedQueuedMessage(harness.deps, {
        threadId: fork.id,
        content: textInput("Second queued group"),
      });
      expect(
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.hub,
          threadId: fork.id,
          expectedGroupedPrefixQueuedMessageIds: [first.id, second.id],
          groupBoundaryQueuedMessageId: second.id,
        }).kind,
      ).toBe("updated");

      await sendQueuedMessage(harness.deps, {
        claimPolicy: {
          kind: "automatic",
          isGroupEligible: () => true,
          retryingFailure: false,
        },
        threadId: fork.id,
        queuedMessageId: first.id,
        mode: "auto",
      });

      const turn = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      if (turn.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit");
      }
      expect(turn.command.inputGroups?.[0]).toEqual([
        seed,
        ...textInput("First queued group"),
      ]);
      expect(turn.command.input[0]).toEqual(seed);
      const request = listEvents(harness.db, { threadId: fork.id })
        .filter((event) => event.type === "client/turn/requested")
        .at(-1);
      const requestData = turnRequestEventDataSchema.parse(
        JSON.parse(request?.data ?? "null"),
      );
      expect(requestData.input).toEqual(turn.command.input);
      expect(requestData.inputGroups).toEqual(turn.command.inputGroups);
    });
  });

  it("rejects a stale prepared seed when another first turn wins the transaction", async () => {
    await withTestHarness(async (harness) => {
      const seed = {
        type: "text" as const,
        text: "Concurrent reply anchor",
        mentions: [],
        visibility: "agent-only" as const,
      };
      const { environment, fork, thread } = await createIdleSeededFork(
        harness,
        {
          seed,
          providerThreadId: "provider-concurrent-seeded-fork",
        },
      );

      await expect(
        sendThreadMessage(harness.deps, {
          senderUserId: null,
          originPluginId: null,
          beforeAppendInTransaction: ({ tx }) => {
            appendClientTurnEventInTransaction(tx, {
              senderUserId: null,
              originPluginId: null,
              environmentId: thread.environmentId,
              execution: {
                model: "gpt-5",
                permissionMode: "full",
                reasoningLevel: "medium",
                serviceTier: "default",
                source: "client/turn/requested",
              },
              initiator: "user",
              input: textInput("Winning concurrent turn"),
              requestMethod: "turn/start",
              senderThreadId: null,
              source: "tell",
              target: { kind: "new-turn" },
              threadId: thread.id,
              type: "client/turn/requested",
            });
          },
          environment,
          payload: {
            input: textInput("Losing concurrent turn"),
            mode: "start",
            permissionMode: "full",
          },
          thread,
          trigger: "user",
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", fork.id),
      ).toHaveLength(0);
    });
  });

  it("inherits the source thread effective permission mode by default", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness, {
        permissionMode: "accept-edits",
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(queued.command.options.permissionMode).toBe("accept-edits");
    });
  });

  it("inherits the source's recorded model, reasoning level, and service tier", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread, host } = seedForkSource(harness, {
        model: "gpt-5-mini",
        reasoningLevel: "high",
        serviceTier: "fast",
      });

      await seedModelCatalog(harness, {
        hostId: host.id,
        providerId: sourceThread.providerId,
        models: [
          availableModelFixture({
            model: "gpt-5-mini",
            reasoningLevels: ["high"],
          }),
        ],
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(queued.command.options).toMatchObject({
        model: "gpt-5-mini",
        reasoningLevel: "high",
        serviceTier: "fast",
      });
    });
  });

  it("uses the source's current model and reasoning choice over its last turn's", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread, host } = seedForkSource(harness, {
        model: "gpt-5-mini",
        reasoningLevel: "high",
      });
      await seedModelCatalog(harness, {
        hostId: host.id,
        providerId: sourceThread.providerId,
        models: [
          availableModelFixture({
            model: "gpt-5-mini",
            reasoningLevels: ["high", "low"],
          }),
          availableModelFixture({
            model: "gpt-5",
            reasoningLevels: ["high", "low"],
          }),
        ],
      });
      setThreadExecutionOverride(harness.db, {
        threadId: sourceThread.id,
        modelOverride: "gpt-5",
        reasoningLevelOverride: "low",
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(queued.command.options).toMatchObject({
        model: "gpt-5",
        reasoningLevel: "low",
      });
    });
  });

  it("places a visible fork in the source's section and pins it when the source is pinned, but not a hidden one", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedForkSource(harness);
      const section = createThreadSection(harness.db, harness.deps.hub, {
        name: "Forks",
      });
      if (section.status !== "created") {
        throw new Error("Expected section fixture to be created");
      }
      harness.db
        .update(threads)
        .set({ sectionId: section.section.id })
        .where(eq(threads.id, sourceThread.id))
        .run();
      pinThread(harness.db, harness.deps.hub, { threadId: sourceThread.id });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      expect(fork.sectionId).toBe(section.section.id);
      expect(fork.pinnedAt).not.toBeNull();

      const hiddenResponse = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        visibility: "hidden",
      });
      expect(hiddenResponse.status).toBe(201);
      const hiddenFork = threadResponseSchema.parse(
        await readJson(hiddenResponse),
      );
      expect(hiddenFork.sectionId).toBeNull();
      expect(hiddenFork.pinnedAt).toBeNull();
    });
  });

  it("forks an ACP provider that declares it and uses the returned child session", async () => {
    await withTestHarness({}, async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const sourceThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        providerId: "acp-opencode",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        model: "acp-default",
        providerThreadId: "provider-acp-source",
        threadId: sourceThread.id,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-acp-source",
        sequence: 3,
        threadId: sourceThread.id,
        turnId: "turn-acp-source",
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );
      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }
      expect(start.command).toMatchObject({
        providerId: "acp-opencode",
        bridgeLaunch: {
          providerOptions: {
            acpLaunchSpec: { command: "opencode", args: ["acp"] },
          },
        },
        fork: {
          sourceProviderThreadId: "provider-acp-source",
        },
      });

      await reportQueuedCommandSuccess(harness, start, {
        providerThreadId: "provider-acp-child",
      });
      expect(
        listEvents(harness.db, { threadId: fork.id }).some(
          (event) => event.providerThreadId === "provider-acp-child",
        ),
      ).toBe(true);

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${fork.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Continue the fork" }],
            mode: "auto",
            permissionMode: "full",
          }),
        },
      );
      expect(sendResponse.status).toBe(200);
      const turn = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === fork.id,
      );
      expect(turn.command).toMatchObject({
        resumeContext: { providerThreadId: "provider-acp-child" },
      });
    });
  });
});

const HISTORY_PROVIDER_THREAD_ID = "provider-history-source";

function seedHistoryUserRequest(
  harness: TestAppHarness,
  args: {
    environmentId: string;
    requestId: ClientTurnRequestId;
    sequence: number;
    text: string;
    threadId: string;
  },
): void {
  seedEvent(harness.deps, {
    environmentId: args.environmentId,
    sequence: args.sequence,
    threadId: args.threadId,
    type: "client/turn/requested",
    scope: threadScope(),
    data: {
      direction: "outbound",
      requestId: args.requestId,
      input: [{ type: "text", text: args.text }],
      target: { kind: "new-turn" },
      execution: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
        source: "client/turn/requested",
      },
      initiator: "user",
      senderThreadId: null,
      request: { method: "turn/start", params: {} },
      source: "tell",
    },
  });
}

function seedConversationForkSource(
  harness: TestAppHarness,
  args: { providerId?: string; runningThirdTurn?: boolean } = {},
) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/public-thread-fork-history",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/public-thread-fork-history",
  });
  const sourceThread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    ...(args.providerId === undefined ? {} : { providerId: args.providerId }),
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    inputText: "Reply only with ok.",
    permissionMode: "full",
    providerThreadId: HISTORY_PROVIDER_THREAD_ID,
    threadId: sourceThread.id,
  });
  const base = {
    environmentId: environment.id,
    providerThreadId: HISTORY_PROVIDER_THREAD_ID,
    threadId: sourceThread.id,
  };
  const firstRequestId = encodeClientTurnRequestIdNumber({ value: 1 });
  const secondRequestId = encodeClientTurnRequestIdNumber({ value: 2 });
  const thirdRequestId = encodeClientTurnRequestIdNumber({ value: 3 });
  seedTurnStarted(harness.deps, { ...base, sequence: 3, turnId: "turn-1" });
  seedEvent(harness.deps, {
    ...base,
    sequence: 4,
    type: "turn/input/accepted",
    scope: turnScope("turn-1"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      clientRequestId: firstRequestId,
    },
  });
  seedEvent(harness.deps, {
    ...base,
    createdAt: 1_000,
    sequence: 5,
    type: "item/completed",
    scope: turnScope("turn-1"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      item: { type: "agentMessage", id: "msg-1", text: "ok" },
    },
  });
  seedHistoryUserRequest(harness, {
    ...base,
    requestId: secondRequestId,
    sequence: 6,
    text: "Reply only with the word second.",
  });
  seedEvent(harness.deps, {
    ...base,
    sequence: 7,
    type: "turn/completed",
    scope: turnScope("turn-1"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      status: "completed",
      providerCheckpointId: "checkpoint-after-turn-1",
    },
  });
  seedTurnStarted(harness.deps, { ...base, sequence: 8, turnId: "turn-2" });
  seedEvent(harness.deps, {
    ...base,
    sequence: 9,
    type: "turn/input/accepted",
    scope: turnScope("turn-2"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      clientRequestId: secondRequestId,
    },
  });
  seedEvent(harness.deps, {
    ...base,
    sequence: 10,
    type: "item/completed",
    scope: turnScope("turn-2"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      item: { type: "agentMessage", id: "msg-2", text: "second" },
    },
  });
  seedEvent(harness.deps, {
    ...base,
    sequence: 11,
    type: "turn/completed",
    scope: turnScope("turn-2"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      status: "completed",
      providerCheckpointId: "checkpoint-after-turn-2",
    },
  });
  if (args.runningThirdTurn === false) {
    return { environment, sourceThread };
  }
  seedHistoryUserRequest(harness, {
    ...base,
    requestId: thirdRequestId,
    sequence: 12,
    text: "Reply only with the word third.",
  });
  seedTurnStarted(harness.deps, { ...base, sequence: 13, turnId: "turn-3" });
  seedEvent(harness.deps, {
    ...base,
    sequence: 14,
    type: "turn/input/accepted",
    scope: turnScope("turn-3"),
    data: {
      providerThreadId: HISTORY_PROVIDER_THREAD_ID,
      clientRequestId: thirdRequestId,
    },
  });
  return { environment, sourceThread };
}

async function readConversationTexts(
  harness: TestAppHarness,
  threadId: string,
): Promise<string[]> {
  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/timeline`,
  );
  expect(response.status).toBe(200);
  const timeline = threadTimelineResponseSchema.parse(await readJson(response));
  return timeline.rows.flatMap((row) =>
    row.kind === "conversation" ? [row.text] : [],
  );
}

async function waitForForkStart(harness: TestAppHarness, forkId: string) {
  const queued = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === forkId,
  );
  if (queued.command.type !== "thread.start") {
    throw new Error("Expected thread.start");
  }
  return queued.command;
}

describe("fork branch point and inherited history", () => {
  function referenceAttachmentInHistory(
    harness: TestAppHarness,
    threadId: string,
    path: string,
  ) {
    harness.db.$client
      .prepare(
        "UPDATE events SET data = json_set(data, '$.input[#]', json(?)) WHERE thread_id = ? AND type = 'client/turn/requested'",
      )
      .run(JSON.stringify({ type: "localFile", path }), threadId);
  }

  function forkAttachmentInputPaths(harness: TestAppHarness, forkId: string) {
    return listEvents(harness.db, { threadId: forkId })
      .filter((event) => event.type === "client/turn/requested")
      .flatMap((event) =>
        turnRequestEventDataSchema
          .parse(JSON.parse(event.data))
          .input.flatMap((entry) =>
            entry.type === "localFile" ? [entry.path] : [],
          ),
      );
  }

  it("takes ownership of attachments referenced by imported history", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);
      const attachment = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        sourceThread.projectId,
        new File(["legacy fork attachment"], "legacy.txt"),
      );
      referenceAttachmentInHistory(harness, sourceThread.id, attachment.path);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });
      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      await waitForForkStart(harness, fork.id);
      harness.db.delete(threads).where(eq(threads.id, sourceThread.id)).run();
      expect(
        harness.db
          .select({ threadId: projectAttachmentThreads.threadId })
          .from(projectAttachmentThreads)
          .all(),
      ).toEqual([{ threadId: fork.id }]);
      expect(forkAttachmentInputPaths(harness, fork.id)).toContain(
        attachment.path,
      );
    });
  });

  it("forks history whose attachment bytes are gone from disk", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);
      const attachment = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        sourceThread.projectId,
        new File(["deleted fork attachment"], "deleted.txt"),
      );
      referenceAttachmentInHistory(harness, sourceThread.id, attachment.path);
      await rm(
        join(
          harness.config.dataDir,
          "attachments",
          sourceThread.projectId,
          attachment.path,
        ),
      );

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });
      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      await waitForForkStart(harness, fork.id);
      expect(forkAttachmentInputPaths(harness, fork.id)).toContain(
        attachment.path,
      );
    });
  });

  it("clones through the anchor turn's checkpoint and inherits its conversation", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
        sourceProviderCheckpointId: "checkpoint-after-turn-1",
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
      ]);

      const forkEvents = listEvents(harness.db, { threadId: fork.id });
      const inherited = forkEvents.filter((event) => event.sequence <= 5);
      expect(inherited.map((event) => event.type)).toEqual([
        "client/turn/requested",
        "turn/started",
        "turn/input/accepted",
        "item/completed",
        "turn/completed",
      ]);
      expect(inherited.every((event) => event.providerThreadId === null)).toBe(
        true,
      );
      expect(inherited[3]?.createdAt).toBe(1_000);
      expect(
        forkEvents.filter((event) => event.type === "thread/identity"),
      ).toHaveLength(0);
      expect(forkEvents.at(5)?.type).toBe("client/turn/requested");
    });
  });

  it("anchors a user message before its own turn", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 6,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork?.sourceProviderCheckpointId).toBe(
        "checkpoint-after-turn-1",
      );
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
      ]);
    });
  });

  it("clones the tip of an idle source and inherits every completed turn", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness, {
        runningThirdTurn: false,
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
        "Reply only with the word second.",
        "second",
      ]);
    });
  });

  it("branches a mid-turn source at its last completed turn's checkpoint", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
        sourceProviderCheckpointId: "checkpoint-after-turn-2",
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
        "Reply only with the word second.",
        "second",
      ]);
      expect(
        listEvents(harness.db, { threadId: fork.id }).some(
          (event) => event.turnId === "turn-3",
        ),
      ).toBe(false);
    });
  });

  it("keeps a hidden fork's timeline free of inherited history", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
        visibility: "hidden",
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
        sourceProviderCheckpointId: "checkpoint-after-turn-1",
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([]);
      expect(
        listEvents(harness.db, { threadId: fork.id }).map(
          (event) => event.type,
        ),
      ).not.toContain("item/completed");
    });
  });

  it("refuses to fork a turn recorded under another thread's provider session", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sourceThread } = seedConversationForkSource(harness);
      const owner = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: sourceThread.projectId,
      });
      seedEvent(harness.deps, {
        threadId: owner.id,
        environmentId: environment.id,
        providerThreadId: HISTORY_PROVIDER_THREAD_ID,
        createdAt: 1,
        sequence: 1,
        type: "thread/identity",
        scope: threadScope(),
        data: {},
      });

      const anchored = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });
      expect(anchored.status).toBe(400);
      expect(await readJson(anchored)).toMatchObject({
        code: "fork_source_session_unavailable",
        message:
          "Cannot fork at sequence 5: the turn containing it is recorded under another thread's provider session",
      });

      const tip = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });
      expect(tip.status).toBe(400);
      expect(await readJson(tip)).toMatchObject({
        code: "fork_source_session_unavailable",
        message:
          "Cannot fork: the source thread's only provider session belongs to another thread",
      });
      expect(listQueuedCommands(harness, "thread.start")).toHaveLength(0);
    });
  });

  it("refuses to fork a source whose session another thread announced in the same millisecond", async () => {
    await withTestHarness(async (harness) => {
      const { environment, sourceThread } = seedConversationForkSource(harness);
      const sourceIdentity = listEvents(harness.db, {
        threadId: sourceThread.id,
      }).find((event) => event.type === "thread/identity");
      if (sourceIdentity === undefined) {
        throw new Error("Expected the source thread's identity event");
      }
      const other = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: sourceThread.projectId,
      });
      seedEvent(harness.deps, {
        threadId: other.id,
        environmentId: environment.id,
        providerThreadId: HISTORY_PROVIDER_THREAD_ID,
        createdAt: sourceIdentity.createdAt,
        sequence: 1,
        type: "thread/identity",
        scope: threadScope(),
        data: {},
      });

      const anchored = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });
      expect(anchored.status).toBe(400);
      expect(await readJson(anchored)).toMatchObject({
        code: "fork_source_session_unavailable",
        message:
          "Cannot fork at sequence 5: the turn containing it is recorded under a provider session another thread announced at the same moment",
      });

      const tip = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });
      expect(tip.status).toBe(400);
      expect(await readJson(tip)).toMatchObject({
        code: "fork_source_session_unavailable",
        message:
          "Cannot fork: another thread announced the source thread's provider session at the same moment, so bb cannot tell whose it is",
      });
      expect(listQueuedCommands(harness, "thread.start")).toHaveLength(0);
    });
  });

  it("rejects an anchor inside a running turn or before the first turn", async () => {
    await withTestHarness(async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness);

      const running = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 14,
      });
      expect(running.status).toBe(400);
      expect(await readJson(running)).toMatchObject({
        code: "fork_source_turn_incomplete",
        message:
          "Cannot fork at sequence 14: the turn containing it has not completed",
      });

      const beforeFirstTurn = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 2,
      });
      expect(beforeFirstTurn.status).toBe(400);
      expect(await readJson(beforeFirstTurn)).toMatchObject({
        code: "fork_source_session_unavailable",
        message:
          "Cannot fork at sequence 2: no turn has started at or before it",
      });
    });
  });

  it("refuses a Side chat reply inside a running turn instead of forking an older checkpoint", async () => {
    const server = await startTestServer();
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const entry = await server.pluginService.install("builtin:side-chat", {
        kind: "root",
      });
      expect(entry.status, entry.statusDetail ?? undefined).toBe("running");
      const { environment, sourceThread } = seedConversationForkSource(server);
      const base = {
        environmentId: environment.id,
        providerThreadId: HISTORY_PROVIDER_THREAD_ID,
        threadId: sourceThread.id,
      };
      const anchorText = "A progress note from the running turn.";
      seedEvent(server.deps, {
        ...base,
        sequence: 15,
        type: "item/completed",
        scope: turnScope("turn-3"),
        data: {
          providerThreadId: HISTORY_PROVIDER_THREAD_ID,
          item: { type: "agentMessage", id: "msg-3", text: anchorText },
        },
      });
      const createSideChat = () =>
        server.app.request("/api/v1/plugins/side-chat/rpc/createSideChat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sourceThreadId: sourceThread.id,
            sourceSeqEnd: 15,
            anchorText,
          }),
        });

      const running = await createSideChat();
      const runningBody = await readJson(running);
      expect(running.status, JSON.stringify(runningBody)).not.toBe(200);
      expect(JSON.stringify(runningBody)).toContain(
        "the turn containing it has not completed",
      );
      expect(listQueuedCommands(server, "thread.start")).toHaveLength(0);

      seedEvent(server.deps, {
        ...base,
        sequence: 16,
        type: "turn/completed",
        scope: turnScope("turn-3"),
        data: {
          providerThreadId: HISTORY_PROVIDER_THREAD_ID,
          status: "completed",
          providerCheckpointId: "checkpoint-after-turn-3",
        },
      });
      const completed = await createSideChat();
      const completedBody = await readJson(completed);
      expect(completed.status, JSON.stringify(completedBody)).toBe(200);
      const { result } = z
        .object({ result: z.object({ threadId: z.string() }) })
        .parse(completedBody);
      const start = await waitForForkStart(server, result.threadId);
      expect(start.fork?.sourceProviderCheckpointId).toBe(
        "checkpoint-after-turn-3",
      );
    } finally {
      await server.pluginService.stop();
      await server.close();
    }
  });

  const TIP_ONLY_PROVIDER_ID = "acp-opencode";

  it("clones the tip of a mid-turn source when the provider cannot branch at a checkpoint", async () => {
    await withTestHarness({}, async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness, {
        providerId: TIP_ONLY_PROVIDER_ID,
      });

      const response = await postFork(harness, {
        sourceThreadId: sourceThread.id,
      });

      expect(response.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(response));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
        "Reply only with the word second.",
        "second",
      ]);
    });
  });

  it("lets a tip-only provider fork at its latest turn but not earlier", async () => {
    await withTestHarness({}, async (harness) => {
      const { sourceThread } = seedConversationForkSource(harness, {
        providerId: TIP_ONLY_PROVIDER_ID,
        runningThirdTurn: false,
      });

      const earlier = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 5,
      });
      expect(earlier.status).toBe(400);
      expect(await readJson(earlier)).toMatchObject({
        code: "fork_source_session_unavailable",
        message: `Provider ${TIP_ONLY_PROVIDER_ID} can only fork at the end of a session, not from an earlier point in it`,
      });

      const tip = await postFork(harness, {
        sourceThreadId: sourceThread.id,
        sourceSeqEnd: 10,
      });
      expect(tip.status).toBe(201);
      const fork = threadResponseSchema.parse(await readJson(tip));
      const start = await waitForForkStart(harness, fork.id);
      expect(start.fork).toEqual({
        sourceProviderThreadId: HISTORY_PROVIDER_THREAD_ID,
      });
      expect(await readConversationTexts(harness, fork.id)).toEqual([
        "Reply only with ok.",
        "ok",
        "Reply only with the word second.",
        "second",
      ]);
    });
  });
});
