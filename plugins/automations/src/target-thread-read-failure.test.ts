import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createScriptRunScope } from "./script-runner.js";
import {
  testFactory,
  definePlugin,
  type Threads,
} from "@get-bb/plugin-sdk/next";
import entry from "./server.js";
import { createTestService as createAutomationService } from "./test-service.js";

const plugin = testFactory(entry);

const PROJECT_ID = "proj_test";
const THREAD_ID = "thr_target";

async function createHost(
  readThread: () => Promise<unknown> = async () => {
    throw new Error("temporary thread read failure");
  },
) {
  const host = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_fake" }) },
      projects: {
        async get({ projectId }) {
          return {
            id: projectId,
            kind: "standard" as const,
            name: "Test Project",
            gitRemoteUrl: null,
            loadAdditionalFolderInstructions: false,
            createdAt: 1,
            updatedAt: 1,
            deletedAt: null,
            sources: [
              {
                id: `psrc_${projectId}`,
                projectId,
                type: "local_path" as const,
                hostId: "host_fake",
                path: "/test/project",
                isDefault: true,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          };
        },
        async list() {
          return [{ id: PROJECT_ID, name: "Test Project", deletedAt: null }];
        },
      },
      providers: {
        async list() {
          return [
            {
              id: "codex",
              capabilities: {
                permissionModes: ["accept-edits", "auto", "full"],
              },
            },
          ] as never;
        },
      },
      threads: {
        async get() {
          return readThread();
        },
        async send() {
          return { ok: true };
        },
        async spawn() {
          throw new Error("unexpected spawn");
        },
      },
    },
  });
  await plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
  let work: Threads | undefined;
  await testFactory(
    definePlugin({
      inject: ["threads"],
      apply(ctx) {
        work = ctx.threads;
      },
    }),
  )(host.bb);
  if (!work) throw new Error("Missing threads");
  return { ...host, work };
}

function createService(host: Awaited<ReturnType<typeof createHost>>) {
  return createAutomationService({
    threads: host.work,
    bb: host.bb as never,
    db: host.bb.storage.database(),
    pluginDataDir: "/tmp/bb-automations-read-failure-test",
    scriptRuns: createScriptRunScope(),
  });
}

async function createTargetAutomation(
  service: ReturnType<typeof createService>,
  name: string,
) {
  return service.create({
    projectId: PROJECT_ID,
    name,
    enabled: true,
    trigger: {
      triggerType: "once",
      runAt: Date.now() + 60_000,
    },
    execution: {
      mode: "agent",
      prompt: "run the check",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
      targetThreadId: THREAD_ID,
    },
    origin: "human",
  });
}

async function waitForFailedRun(
  service: ReturnType<typeof createService>,
  automationId: string,
) {
  await vi.waitFor(() =>
    expect(
      service.runs({
        projectId: PROJECT_ID,
        automationId,
        limit: 50,
      }).runs[0]?.status,
    ).toBe("failed"),
  );
}

describe("target thread read failures", () => {
  it("keeps all target automations enabled after a temporary read failure", async () => {
    const host = await createHost();
    const service = createService(host);
    const first = await createTargetAutomation(service, "First target");
    const second = await createTargetAutomation(service, "Second target");

    await service.run({
      projectId: PROJECT_ID,
      automationId: first.id,
    });

    await waitForFailedRun(service, first.id);
    const states = await Promise.all([
      service.get({ projectId: PROJECT_ID, automationId: first.id }),
      service.get({ projectId: PROJECT_ID, automationId: second.id }),
    ]);
    expect(states).toMatchObject([
      {
        enabled: true,
        lastError: "temporary thread read failure",
      },
      {
        enabled: true,
        lastError: null,
      },
    ]);

    await host.harness.dispose();
  });

  it.each([
    {
      cause: "a verified missing thread",
      readThread: async () => {
        throw new experimental_BbHttpError({
          status: 404,
          code: null,
          message: "thread not found",
          body: null,
        });
      },
      error: "Target thread thr_target no longer exists",
    },
    {
      cause: "an archived thread",
      readThread: async () => ({
        id: THREAD_ID,
        status: "idle",
        archivedAt: 1,
        deletedAt: null,
      }),
      error: "Target thread thr_target was archived",
    },
  ])(
    "disables target automations with the reason for $cause",
    async ({ readThread, error }) => {
      const host = await createHost(readThread);
      const service = createService(host);
      const first = await createTargetAutomation(service, "First target");
      const second = await createTargetAutomation(service, "Second target");

      await service.run({
        projectId: PROJECT_ID,
        automationId: first.id,
      });

      await waitForFailedRun(service, first.id);
      expect(
        service.runs({
          projectId: PROJECT_ID,
          automationId: first.id,
          limit: 1,
        }).runs[0],
      ).toMatchObject({ status: "failed", threadId: null, error });
      const states = await Promise.all([
        service.get({ projectId: PROJECT_ID, automationId: first.id }),
        service.get({ projectId: PROJECT_ID, automationId: second.id }),
      ]);
      expect(states).toMatchObject([
        { enabled: false, lastError: error },
        { enabled: false, lastError: error },
      ]);

      await host.harness.dispose();
    },
  );
});

describe("target threads whose last turn failed", () => {
  it("starts a new run in the thread and keeps target automations enabled", async () => {
    const host = await createHost(async () => ({
      id: THREAD_ID,
      status: "error",
      archivedAt: null,
      deletedAt: null,
    }));
    const service = createService(host);
    const first = await createTargetAutomation(service, "First target");
    const second = await createTargetAutomation(service, "Second target");

    await service.run({
      projectId: PROJECT_ID,
      automationId: first.id,
    });

    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.send")).toHaveLength(1),
    );
    expect(host.harness.sdk.callsTo("threads.send")[0]?.[0]).toMatchObject({
      threadId: THREAD_ID,
      mode: "steer-if-active",
      input: [
        {
          type: "text",
          text: `[bb automation due:${first.id}]\n\nrun the check`,
        },
      ],
    });
    expect(
      service.runs({
        projectId: PROJECT_ID,
        automationId: first.id,
        limit: 1,
      }).runs[0],
    ).toMatchObject({ status: "running", threadId: THREAD_ID, error: null });
    const states = await Promise.all([
      service.get({ projectId: PROJECT_ID, automationId: first.id }),
      service.get({ projectId: PROJECT_ID, automationId: second.id }),
    ]);
    expect(states).toMatchObject([
      { enabled: true, lastError: null },
      { enabled: true, lastError: null },
    ]);

    await host.harness.dispose();
  });
});
