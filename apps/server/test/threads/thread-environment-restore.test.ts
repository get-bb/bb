import {
  linkThreadEnvironment,
  getEnvironment,
  getThread,
  environments,
  updateHost,
} from "@bb/db";
import { apiErrorSchema, threadResponseSchema } from "@bb/server-contract";
import { validatePluginEnvironmentProviderDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sweepProviderEnvironment } from "../../src/services/environments/environment-engine.js";
import { advanceThreadProvisioning } from "../../src/services/threads/thread-provisioning.js";
import { clearAllThreadProvisionSchedules } from "../../src/services/threads/thread-startup-store.js";
import { setPluginEnvironmentProviderBridge } from "../../src/services/plugins/plugin-environment-provider-registry.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  ThreadEnvironments,
  ThreadRestoration,
} from "@get-bb/plugin/thread-work";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  withTestHarness,
  startTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const PROVIDER_ID = "test-worktree";
const BRANCH_NAME = "bb/important-work";

function registerProvider(
  options: { pluginId?: string; restorable?: boolean } = {},
) {
  const createCalls: string[] = [];
  const restoreCalls: (string | null)[] = [];
  const created = {
    status: "created" as const,
    path: "/tmp/restored-worktree",
    ownsPath: true,
  };
  const record = {
    pluginId: options.pluginId ?? "test",
    provider: validatePluginEnvironmentProviderDeclaration({
      id: PROVIDER_ID,
      displayName: "Worktree",
      description: "Create an isolated Git worktree for your changes.",
      icon: "Folder",
      policy: { retireGraceMs: 0, pathKeys: "per-attempt" },
      create: async (context) => {
        createCalls.push(context.suggestedBranchName);
        return created;
      },
      ...(options.restorable === false
        ? {}
        : {
            restore: async (context) => {
              restoreCalls.push(context.previous.environment.branchName);
              return {
                ...created,
                additionalPaths: [{ path: "/tmp/restored-sibling" }],
              };
            },
          }),
      remove: async () => ({ status: "removed" }),
    }),
  };
  setPluginEnvironmentProviderBridge({
    listEnvironmentProviders: () => [record],
    getEnvironmentProvider: (id) =>
      id === record.provider.id ? record : undefined,
    invokeProvider: async (_id, _label, run) => ({
      ok: true,
      value: await run(),
    }),
    decisionTimeoutMs: 10_000,
  });
  return { createCalls, restoreCalls, record };
}

function seedDestroyableThread(
  harness: TestAppHarness,
  options: { ranTurn?: boolean } = {},
) {
  const { host } = seedHostSession(harness.deps, { id: "host_restore" });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/project",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/worktree",
    environmentProviderId: PROVIDER_ID,
    environmentProviderPluginId: "test",
    providerOwnsPath: true,
    branchName: BRANCH_NAME,
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });
  if (options.ranTurn !== false) {
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: "prov-1",
      threadId: thread.id,
    });
  }
  return { environment, host, project, thread };
}

async function archiveAndDestroy(
  harness: TestAppHarness,
  args: { environmentId: string; threadId: string },
): Promise<void> {
  const archived = await harness.app.request(
    `/api/v1/threads/${args.threadId}/archive-all`,
    { method: "POST" },
  );
  expect(archived.status).toBe(200);
  await sweepProviderEnvironment(harness.deps, args.environmentId);
  expect(
    harness.db
      .select()
      .from(environments)
      .where(eq(environments.id, args.environmentId))
      .get()?.status,
  ).toBe("destroyed");
}

async function restore(
  harness: TestAppHarness,
  threadId: string,
): Promise<Response> {
  return harness.app.request(
    `/api/v1/threads/${threadId}/restore-environment`,
    {
      method: "POST",
    },
  );
}

async function unarchive(
  harness: TestAppHarness,
  threadId: string,
): Promise<Response> {
  return harness.app.request(`/api/v1/threads/${threadId}/unarchive`, {
    method: "POST",
  });
}

afterEach(() => {
  setPluginEnvironmentProviderBridge(undefined);
});

it("keeps work links distinct from the run environment and preserves their original owner", async () => {
  const server = await startTestServer();
  try {
    const {
      thread,
      host,
      environment: run,
      project,
    } = seedThreadFixture(server);
    const threadId = thread.id;
    const another = seedThread(server.deps, { projectId: project.id });
    const extra = seedEnvironment(server.deps, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/extra",
    });
    const environmentId = extra.id;
    const made = seedEnvironment(server.deps, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/made",
    });
    linkThreadEnvironment(server.db, {
      threadId,
      environmentId: made.id,
      origin: "made",
    });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "work-links",
      ThreadEnvironments,
      (c) => c.attach(threadId, environmentId),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("restoreEnvironment");
    const legacy =
      server.pluginService.getApi("work-links")!.sdk.threads
        .experimental_environments;
    await expect(client.list(threadId, AbortSignal.abort())).rejects.toThrow();
    await expect(client.attach(threadId, run.id)).rejects.toMatchObject({
      status: 409,
    });
    await expect(client.attach(threadId, "missing")).rejects.toMatchObject({
      status: 404,
    });
    expect(await client.attach(threadId, made.id)).toMatchObject({
      environments: [{ environmentId: made.id, origin: "made" }],
    });
    const held = seedEnvironment(server.deps, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/held",
    });
    server.db
      .update(environments)
      .set({ heldBy: "plugin:holder" })
      .where(eq(environments.id, held.id))
      .run();
    await expect(client.attach(threadId, held.id)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      legacy.attach({ threadId, environmentId: held.id }),
    ).rejects.toMatchObject({ status: 409 });
    const notify = vi.spyOn(server.hub, "notifyThread");
    const current = await client.attach(threadId, environmentId);
    expect(current.environments).toHaveLength(2);
    expect(current.environments).toContainEqual({
      environmentId,
      origin: "attached",
      linkedAt: expect.any(Number),
    });
    expect(await legacy.attach({ threadId, environmentId })).toEqual(current);
    expect(await client.list(threadId)).toEqual(
      await legacy.list({ threadId }),
    );
    expect(
      (await legacy.attach({ threadId: another.id, environmentId }))
        .environments,
    ).toHaveLength(1);
    expect(
      (await client.detach(threadId, environmentId)).environments,
    ).toMatchObject([{ origin: "made" }]);
    expect(await legacy.detach({ threadId, environmentId })).toEqual(
      await client.list(threadId),
    );
    expect(
      notify.mock.calls.filter(
        ([id, changes]) =>
          id === threadId && changes.includes("environment-changed"),
      ),
    ).toHaveLength(2);
    expect(await client.list(another.id)).toMatchObject({
      environments: [{ environmentId }],
    });
    expect(getThread(server.db, threadId)?.environmentId).toBe(run.id);
    await server.pluginService.setEnabled("work-links", false);
    expect(() => client.detach(another.id, environmentId)).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("restores a destroyed workspace once without submitting a turn through an installed grant", async () => {
  const server = await startTestServer();
  try {
    const { thread, environment } = seedDestroyableThread(server);
    const threadId = thread.id;
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "restore-work",
      ThreadRestoration,
      (c) => c.restoreEnvironment(threadId),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("attach");
    const { createCalls, restoreCalls } = registerProvider();
    const legacy = server.pluginService.getApi("restore-work")!.sdk.threads;
    await expect(client.restoreEnvironment(threadId)).rejects.toMatchObject({
      status: 409,
    });
    await expect(legacy.restoreEnvironment({ threadId })).rejects.toMatchObject(
      { status: 409 },
    );
    await archiveAndDestroy(server, {
      environmentId: environment.id,
      threadId,
    });
    await expect(client.restoreEnvironment(threadId)).rejects.toMatchObject({
      status: 409,
      code: "thread_not_writable",
    });
    expect(restoreCalls).toHaveLength(0);
    await legacy.unarchive({ threadId });
    const requests = () =>
      listEvents(server.db, { threadId })
        .filter((e) => e.type === "client/turn/requested")
        .map((e) => e.data);
    const before = requests();
    const started = await client.restoreEnvironment(threadId);
    expect(started.status).toBe("starting");
    expect(started.environmentId).toBe(environment.id);
    await expect.poll(() => restoreCalls).toEqual([BRANCH_NAME]);
    const replacement = (await legacy.get({ threadId })).environmentId;
    if (!replacement || replacement === environment.id)
      throw Error("Expected a replacement environment");
    await expect
      .poll(() => getEnvironment(server.db, replacement)?.additionalPaths)
      .toEqual([{ path: "/tmp/restored-sibling", replaces: null }]);
    clearAllThreadProvisionSchedules();
    server.db
      .update(environments)
      .set({ status: "ready" })
      .where(eq(environments.id, replacement))
      .run();
    await advanceThreadProvisioning(server.deps, { threadId });
    expect(await legacy.get({ threadId })).toMatchObject({
      status: "idle",
      environmentId: replacement,
      canRestoreEnvironment: false,
    });
    expect(restoreCalls).toEqual([BRANCH_NAME]);
    expect(createCalls).toEqual([]);
    expect(requests()).toEqual(before);
  } finally {
    clearAllThreadProvisionSchedules();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("POST /threads/:id/restore-environment (#1710)", () => {
  it("asks the provider to restore the destroyed environment without starting a turn", async () => {
    await withTestHarness(async (harness) => {
      const { createCalls, restoreCalls } = registerProvider();
      const { environment, thread } = seedDestroyableThread(harness);
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      expect((await unarchive(harness, thread.id)).status).toBe(200);

      const countTurnRequests = () =>
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "client/turn/requested",
        ).length;
      const turnRequestsBefore = countTurnRequests();
      const response = await restore(harness, thread.id);
      expect(response.status, await response.clone().text()).toBe(200);
      const body = threadResponseSchema.parse(await readJson(response));
      expect(body.status).toBe("starting");

      await expect.poll(() => restoreCalls).toEqual([BRANCH_NAME]);
      expect(createCalls).toHaveLength(0);

      const restored = getThread(harness.db, thread.id);
      expect(restored?.environmentId).not.toBe(environment.id);
      expect(
        getEnvironment(harness.db, restored?.environmentId ?? ""),
      ).toMatchObject({
        environmentProviderId: PROVIDER_ID,
        hostId: environment.hostId,
        statusMessage: "Restoring Worktree…",
      });
      expect(countTurnRequests()).toBe(turnRequestsBefore);
      await expect
        .poll(
          () =>
            getEnvironment(harness.db, restored?.environmentId ?? "")
              ?.additionalPaths,
        )
        .toEqual([{ path: "/tmp/restored-sibling", replaces: null }]);

      clearAllThreadProvisionSchedules();
      harness.db
        .update(environments)
        .set({ status: "ready" })
        .where(eq(environments.id, restored?.environmentId ?? ""))
        .run();
      await advanceThreadProvisioning(harness.deps, { threadId: thread.id });

      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      const provisioning = listEvents(harness.db, {
        threadId: thread.id,
      }).filter((event) => event.type === "system/thread-provisioning");
      expect(JSON.parse(provisioning.at(-1)?.data ?? "null")).toMatchObject({
        status: "completed",
      });
      expect(countTurnRequests()).toBe(turnRequestsBefore);
    });
  });

  it("restores a thread whose turn settings no longer resolve", async () => {
    await withTestHarness(async (harness) => {
      const { restoreCalls } = registerProvider();
      const { environment, thread } = seedDestroyableThread(harness, {
        ranTurn: false,
      });
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      await unarchive(harness, thread.id);

      const response = await restore(harness, thread.id);
      expect(response.status, await response.clone().text()).toBe(200);
      await expect.poll(() => restoreCalls.length).toBe(1);
    });
  });

  it("refuses when the environment provider does not restore environments", async () => {
    await withTestHarness(async (harness) => {
      const { createCalls } = registerProvider({ restorable: false });
      const { environment, thread } = seedDestroyableThread(harness);
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      await unarchive(harness, thread.id);

      expect(
        threadResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/threads/${thread.id}`),
          ),
        ).canRestoreEnvironment,
      ).toBe(false);
      const response = await restore(harness, thread.id);
      expect(response.status).toBe(409);
      expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
        code: "thread_environment_unavailable",
      });
      expect(createCalls).toHaveLength(0);
    });
  });

  it("refuses a send until the destroyed environment is restored", async () => {
    await withTestHarness(async (harness) => {
      const { createCalls, restoreCalls } = registerProvider();
      const { environment, thread } = seedDestroyableThread(harness);
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      await unarchive(harness, thread.id);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "start",
            input: [{ type: "text", text: "Keep going" }],
          }),
        },
      );
      expect(response.status, await response.clone().text()).toBe(409);
      expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
        code: "thread_environment_unavailable",
        details: { reason: "destroyed" },
      });
      expect(getThread(harness.db, thread.id)).toMatchObject({
        environmentId: environment.id,
        status: "idle",
      });
      expect(createCalls).toHaveLength(0);
      expect(restoreCalls).toHaveLength(0);
    });
  });

  it("reports the thread as restorable only once it is unarchived", async () => {
    await withTestHarness(async (harness) => {
      registerProvider();
      const { environment, thread } = seedDestroyableThread(harness);
      expect(
        threadResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/threads/${thread.id}`),
          ),
        ).canRestoreEnvironment,
      ).toBe(false);

      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      expect(
        threadResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/threads/${thread.id}`),
          ),
        ).canRestoreEnvironment,
      ).toBe(false);

      await unarchive(harness, thread.id);
      expect(
        threadResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/threads/${thread.id}`),
          ),
        ).canRestoreEnvironment,
      ).toBe(true);
    });
  });

  it("refuses an archived thread, which must be unarchived first", async () => {
    await withTestHarness(async (harness) => {
      const { createCalls } = registerProvider();
      const { environment, thread } = seedDestroyableThread(harness);
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });

      const response = await restore(harness, thread.id);
      expect(response.status).toBe(409);
      expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
        code: "thread_not_writable",
        details: { reason: "archived" },
      });
      expect(createCalls).toHaveLength(0);
    });
  });

  it("refuses a thread whose workspace is still there", async () => {
    await withTestHarness(async (harness) => {
      registerProvider();
      const { thread } = seedDestroyableThread(harness);

      const response = await restore(harness, thread.id);
      expect(response.status).toBe(409);
      expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("refuses when the environment provider that built the workspace is gone", async () => {
    await withTestHarness(async (harness) => {
      registerProvider();
      const { environment, thread } = seedDestroyableThread(harness);
      await archiveAndDestroy(harness, {
        environmentId: environment.id,
        threadId: thread.id,
      });
      await unarchive(harness, thread.id);
      setPluginEnvironmentProviderBridge(undefined);

      expect(
        threadResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/threads/${thread.id}`),
          ),
        ).canRestoreEnvironment,
      ).toBe(false);
      const response = await restore(harness, thread.id);
      expect(response.status).toBe(409);
      expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
        code: "thread_environment_unavailable",
        details: { reason: "destroyed" },
      });
    });
  });

  it.each<[string, Parameters<typeof updateHost>[3]]>([
    ["being removed", { phase: "removing" }],
    ["removed", { phase: "destroyed" }],
    ["deleted", { destroyedAt: 1 }],
  ])(
    "refuses when the machine the workspace stood on is %s",
    async (_label, hostUpdate) => {
      await withTestHarness(async (harness) => {
        registerProvider();
        const { environment, thread } = seedDestroyableThread(harness);
        await archiveAndDestroy(harness, {
          environmentId: environment.id,
          threadId: thread.id,
        });
        await unarchive(harness, thread.id);
        updateHost(harness.db, harness.hub, environment.hostId, hostUpdate);

        expect(
          threadResponseSchema.parse(
            await readJson(
              await harness.app.request(`/api/v1/threads/${thread.id}`),
            ),
          ).canRestoreEnvironment,
        ).toBe(false);
        const response = await restore(harness, thread.id);
        expect(response.status).toBe(409);
        expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
          code: "thread_environment_unavailable",
        });
      });
    },
  );
});
