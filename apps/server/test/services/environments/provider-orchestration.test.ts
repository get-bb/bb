import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { appendThreadProvisioningEvent } from "../../../src/services/threads/thread-events.js";
import { requestThreadStopForCurrentState } from "../../../src/services/threads/thread-lifecycle.js";
import {
  resolveThreadEnvironmentPlacement,
  prepareProviderEnvironment,
} from "../../../src/services/threads/thread-environment-placement.js";
import { createGitCheckoutInspector } from "../../../src/services/environments/provider-availability.js";
import { withEnvironmentCleanupSlot } from "../../../src/services/environments/cleanup-concurrency.js";
import { reportEnvironmentHookProgress } from "../../../src/services/environments/environment-hooks.js";
import { registerHostRpcResponder } from "../../helpers/host-rpc.js";
import { registerTestHostRpcCapture } from "../../helpers/commands.js";
import { recordProvisionedEnvironmentWorkspace } from "@bb/db/internal-environment-lifecycle";
import { createThreadFromRequest } from "../../../src/services/threads/thread-create.js";
import {
  encodeClientTurnRequestIdNumber,
  systemThreadProvisioningEventDataSchema,
} from "@bb/domain";
import { requireThreadCommandEnvironment } from "../../../src/services/threads/thread-command-environment.js";
import { ensureThreadProvisionEnvironmentReady } from "../../../src/services/threads/thread-provisioning-environment.js";
import {
  saveThreadProvisionContext,
  createThreadStartup,
} from "../../../src/services/threads/thread-startup-store.js";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { handleUpdateEnvironmentDirectoryToolCall } from "../../../src/services/threads/thread-environment-directory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setPathPluginPreserver } from "../../../src/services/plugins/path-plugin-preservation.js";
import { eq } from "drizzle-orm";
import {
  claimEnvironmentPath,
  createEnvironment,
  environments,
  environmentHookOperations,
  hostDaemonSessions,
  getEnvironment,
  getPreparingEnvironment,
  getThread,
  getProject,
  reserveEnvironment,
  updatePreparingEnvironment,
  threads,
  updateThread,
} from "@bb/db";
import type { JsonValue } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import {
  validatePluginEnvironmentProviderDeclaration,
  type PluginEnvironmentProviderV1Declaration,
} from "@get-bb/plugin-sdk/internal/host-policy";
import {
  markProviderEnvironmentAttached,
  cancelProviderEnvironmentCreation,
  sweepProviderEnvironment,
  sweepProviderLifecycles,
  type ThreadProviderOperationContext,
} from "../../../src/services/environments/environment-engine.js";
import { toEnvironmentResponse } from "../../../src/services/environments/environment-response.js";
import { setPluginEnvironmentProviderBridge } from "../../../src/services/plugins/plugin-environment-provider-registry.js";
import {
  advanceProjectDeletion,
  beginProjectDeletion,
} from "../../../src/services/projects/project-deletion.js";
import {
  runPeriodicSweeps,
  runEnvironmentProvisioningSweep,
} from "../../../src/services/system/periodic-sweeps.js";
import { toThreadResponseFromThread } from "../../../src/services/threads/thread-runtime-display.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedTurnStarted,
} from "../../helpers/seed.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import { runThreadPurges } from "../../helpers/thread-purges.js";
import { listEvents } from "@bb/db/testing";

function setup(
  harness: TestAppHarness,
  overrides: Partial<PluginEnvironmentProviderV1Declaration> = {},
) {
  const { host, session } = seedHostSession(harness.deps, { id: "host_test" });
  const { project, source } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/project",
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    status: "starting",
  });
  const record = {
    pluginId: "test",
    provider: validatePluginEnvironmentProviderDeclaration({
      id: "test-provider",
      displayName: "Test",
      description: "Prepare a workspace for this thread.",
      icon: "Folder",
      create: async () => ({
        status: "created",
        path: `/tmp/${thread.id}`,
        ownsPath: true,
      }),
      remove: async () => ({ status: "removed" }),
      ...overrides,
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
  const context: ThreadProviderOperationContext = {
    thread: toThreadResponseFromThread(harness.deps, { thread }),
    project,
    host: makeHost({ id: host.id, name: host.name }),
    machine: { type: "existing", hostId: host.id },
    projectCheckout: null,
    gitRemote: null,
    inputs: null,
    branchName: async () => "bb/test",
    previous: null,
  };
  let lastEnvironmentId: string | null = null;
  const row = () => {
    const attachedId = getThread(harness.db, thread.id)?.environmentId;
    const value =
      getPreparingEnvironment(harness.db, thread.id) ??
      (attachedId
        ? getEnvironment(harness.db, attachedId)
        : lastEnvironmentId === null
          ? null
          : getEnvironment(harness.db, lastEnvironmentId));
    if (value === null) throw new Error("Missing preparing environment");
    lastEnvironmentId = value.id;
    return value;
  };
  const ask = () => prepareProviderEnvironment(harness.deps, record, context);
  const settled = async () =>
    expect.poll(() => row().status).not.toBe("creating");
  const attach = () => {
    const prepared = row();
    if (prepared.hostId === null || prepared.path === null) {
      throw new Error("Environment is not ready");
    }
    const environment = getEnvironment(harness.db, prepared.id)!;
    harness.db
      .update(environments)
      .set({ status: "ready" })
      .where(eq(environments.id, environment.id))
      .run();
    markProviderEnvironmentAttached(harness.db, thread.id, environment.id);
    recordProvisionedEnvironmentWorkspace(
      harness.db,
      harness.hub,
      environment.id,
      {
        path: prepared.path,
        isGitRepo: false,
        isWorktree: false,
        branchName: null,
        defaultBranch: null,
      },
    );
    return environment.id;
  };
  return {
    ask,
    attach,
    context,
    host,
    session,
    record,
    row,
    settled,
    source,
    thread,
  };
}

function saveProviderStartup(
  harness: TestAppHarness,
  fixture: ReturnType<typeof setup>,
) {
  const context = createThreadStartup({
    initiator: "user",
    clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
    environmentIntent: {
      type: "provider",
      environmentProviderId: fixture.record.provider.id,
      machine: fixture.context.machine,
      inputs: null,
      selectionResolved: true,
    },
    execution: {
      model: "gpt-5",
      serviceTier: "default",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      source: "client/turn/requested",
    },
    fork: null,
    input: [],
    titleProvided: true,
    seedWithoutRun: false,
  });
  context.state.provisionEventSequence = appendThreadProvisioningEvent(
    harness.deps,
    {
      threadId: fixture.thread.id,
      environmentId: null,
      provisioningId: context.state.provisioningId,
      status: "active",
      entries: [
        {
          type: "step",
          key: "workspace-started",
          text: "Preparing workspace",
          status: "started",
        },
      ],
    },
  );
  saveThreadProvisionContext({
    db: harness.db,
    replace: true,
    threadId: fixture.thread.id,
    context,
  });
}

function pendingUntilAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new Error("Environment creation aborted")),
      { once: true },
    );
  });
}

afterEach(() => {
  vi.useRealTimers();
  setPluginEnvironmentProviderBridge(undefined);
});

describe("core environment orchestration", () => {
  it("limits cleanup globally and per host, and releases slots after failures", async () =>
    withTestHarness(async (harness) => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const activeHosts = new Set<string>();
      const started: string[] = [];
      let maximum = 0;
      const pending = ["a", "a", "b", "c", "d", "e"].map((hostId) =>
        withEnvironmentCleanupSlot(harness.db, hostId, async () => {
          expect(activeHosts.has(hostId)).toBe(false);
          activeHosts.add(hostId);
          started.push(hostId);
          maximum = Math.max(maximum, activeHosts.size);
          await gate;
          activeHosts.delete(hostId);
          if (hostId === "b") throw new Error("cleanup failed");
        }).catch((error: unknown) => {
          expect(error).toBeInstanceOf(Error);
          expect(String(error)).toContain("cleanup failed");
        }),
      );
      try {
        await expect.poll(() => started.length).toBe(4);
        expect(started).toEqual(["a", "b", "c", "d"]);
      } finally {
        release();
        await Promise.all(pending);
      }
      expect(started).toHaveLength(6);
      expect(maximum).toBe(4);
      expect(activeHosts.size).toBe(0);
    }));

  it("refuses a foreign path before setup and never hands it to cleanup", async () =>
    withTestHarness(async (harness) => {
      const hooks = vi.fn(async () => {});
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, {
        create: async () => ({
          status: "created",
          path: "/tmp/foreign/work",
          ownsPath: true,
        }),
        remove,
      });
      const foreign = seedProjectWithSource(harness.deps, {
        hostId: fixture.host.id,
        path: "/tmp/foreign",
      });
      createEnvironment(harness.db, harness.hub, {
        projectId: foreign.project.id,
        hostId: fixture.host.id,
        path: "/tmp/foreign",
        status: "ready",
        providerOwnsPath: true,
      });
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHook: hooks,
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.row()).toMatchObject({
        status: "error",
      });
      await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
      expect(hooks).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(fixture.row().teardownStatus).toBe("removed");
    }));

  it.each(["preparing environment", "attached environment"])(
    "preserves the original plugin owner of a %s",
    async (kind) =>
      withTestHarness(async (harness) => {
        const fixture = setup(harness, { policy: { retireGraceMs: 0 } });
        fixture.ask();
        await fixture.settled();
        const environmentId =
          kind === "attached environment" ? fixture.attach() : null;
        const provider = fixture.record.provider;
        if (provider.apiVersion !== 1) throw new Error("Expected version 1");
        const create = vi.fn(provider.create);
        const remove = vi.fn(async () => ({ status: "removed" as const }));
        const replacement = {
          ...fixture.record,
          pluginId: "replacement",
          provider: { ...provider, create, remove },
        };
        setPluginEnvironmentProviderBridge({
          listEnvironmentProviders: () => [replacement],
          getEnvironmentProvider: () => replacement,
          invokeProvider: async (_id, _label, run) => ({
            ok: true,
            value: await run(),
          }),
          decisionTimeoutMs: 10_000,
        });
        if (environmentId === null) {
          expect(
            prepareProviderEnvironment(
              harness.deps,
              replacement,
              fixture.context,
            ),
          ).toMatchObject({ action: "reject" });
          await expect(
            cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
          ).rejects.toThrow(
            "The environment provider belongs to a different plugin or has no recorded owner. Automatic removal is blocked.",
          );
        } else {
          await sweepProviderEnvironment(harness.deps, environmentId);
          expect(
            getEnvironment(harness.db, environmentId)?.teardownStatus,
          ).not.toBe("removed");
        }
        expect(create).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
      }),
  );

  it("persists verbose progress without broadcasting configuration changes", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async ({ report }) => {
          for (let i = 0; i < 50; i += 1) report.log(`line ${i}\n`);
          return { status: "created", path: "/tmp/progress", ownsPath: false };
        },
      });
      const notify = vi.spyOn(harness.hub, "notifySystem");
      fixture.ask();
      await fixture.settled();
      expect(fixture.row().pendingLog).toContain("line 49");
      expect(
        notify.mock.calls.some(([changes]) =>
          changes.includes("config-changed"),
        ),
      ).toBe(false);
      notify.mockRestore();
    }));

  it("claim then terminal create failure never runs teardown in the original checkout", async () =>
    withTestHarness(async (harness) => {
      const hooks = vi.fn();
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, {
        create: async (context) => {
          expect(await context.experimental_claimPath("/tmp/project")).toBe(
            true,
          );
          return {
            status: "failed",

            message: "checkout create failed",
          };
        },
        remove,
      });
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHook: hooks,
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.row().providerOwnsPath).toBe(false);
      await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
      expect(remove).toHaveBeenCalledOnce();
      expect(hooks).not.toHaveBeenCalled();
      expect(fixture.row().claimPath).toBeNull();
    }));

  it("finalizes a workspace path already claimed by the same launch", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async (context) => {
          expect(await context.experimental_claimPath("/tmp/project")).toBe(
            true,
          );
          context.report.log("Checkout prepared");
          return { status: "created", path: "/tmp/project", ownsPath: false };
        },
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.row().path).toBe("/tmp/project");
      expect(["provisioning", "ready"]).toContain(fixture.row().status);
    }));

  it.each([true, false])(
    "runs teardown only for ownsPath=%s, in provider order",
    async (ownsPath) =>
      withTestHarness(async (harness) => {
        const order: string[] = [];
        const fixture = setup(harness, {
          policy: { retireGraceMs: 0 },
          create: async () => {
            order.push("create");
            return { status: "created", path: "/tmp/hooks", ownsPath };
          },
          remove: async () => {
            order.push("remove");
            return { status: "removed" };
          },
        });
        registerTestHostRpcCapture(harness.deps, {
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          onEnvironmentHook: async (command) => {
            expect(command.timeoutMs).toBe(15 * 60 * 1000);
            expect(command.path).toBe("/tmp/hooks");
            order.push(command.kind);
          },
        });
        fixture.ask();
        await fixture.settled();
        expect(fixture.row().status).toBe("provisioning");
        const environmentId = fixture.attach();
        await sweepProviderEnvironment(harness.deps, environmentId);
        expect(getEnvironment(harness.db, environmentId)?.teardownStatus).toBe(
          "removed",
        );
        expect(order).toEqual(
          ownsPath ? ["create", "teardown", "remove"] : ["create", "remove"],
        );
      }),
  );

  it("reports teardown transport failure and still removes the environment", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, { policy: { retireGraceMs: 0 }, remove });
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHook: async (command) => {
          if (command.kind === "teardown")
            throw new Error("teardown unavailable");
        },
      });
      const warn = vi.fn();
      harness.deps.logger = { ...harness.deps.logger, warn };
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(remove).toHaveBeenCalledOnce();
      expect(getEnvironment(harness.db, environmentId)?.teardownStatus).toBe(
        "removed",
      );
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ error: "teardown unavailable" }),
        "Environment teardown hook failed; continuing removal",
      );
    }));

  it("logs what the provider reports while removing an environment", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        policy: { retireGraceMs: 0 },
        remove: async (context) => {
          context.report.step("Removing worktree");
          context.report.log("Kept branch bb/work because it has commits");
          return { status: "removed" };
        },
      });
      const info = vi.fn();
      harness.deps.logger = { ...harness.deps.logger, info };
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(
        info.mock.calls.filter(
          ([, message]) => message === "Environment removal",
        ),
      ).toEqual([
        [{ environmentId, text: "Removing worktree" }, "Environment removal"],
        [
          {
            environmentId,
            text: "Kept branch bb/work because it has commits",
          },
          "Environment removal",
        ],
      ]);
    }));

  it("copies a path plugin out of a workspace before removing it", async () =>
    withTestHarness(async (harness) => {
      const workspace = await mkdtemp(join(tmpdir(), "bb-env-plugin-"));
      try {
        const pluginDir = join(workspace, "bb-plugin-inworkspace");
        await mkdir(pluginDir);
        await writeFile(
          join(pluginDir, "package.json"),
          JSON.stringify({
            name: "bb-plugin-inworkspace",
            version: "0.1.0",
            bb: {
              name: "In workspace",
              description: "Installed from a workspace.",
              branding: { icon: "Zap" },
              server: "./server.ts",
            },
          }),
        );
        await writeFile(
          join(pluginDir, "server.ts"),
          "export default function plugin() {}\n",
        );
        const remove = vi.fn(async () => {
          await rm(workspace, { recursive: true, force: true });
          return { status: "removed" as const };
        });
        const fixture = setup(harness, {
          policy: { retireGraceMs: 0 },
          create: async () => ({
            status: "created",
            path: workspace,
            ownsPath: true,
          }),
          remove,
        });
        registerTestHostRpcCapture(harness.deps, {
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          onEnvironmentHook: async () => {},
        });
        fixture.ask();
        await fixture.settled();
        const environmentId = fixture.attach();
        const preserved = join(
          harness.deps.config.dataDir,
          "plugins",
          "inworkspace",
          "preserved-source",
        );
        const installed = await harness.pluginService.installPath(pluginDir);
        expect(installed.sourceNotice).toBe(
          `Installed from a bb-managed workspace. When bb removes that workspace, it copies this plugin to ${preserved} and runs it from there.`,
        );

        await sweepProviderEnvironment(harness.deps, environmentId);

        expect(remove).toHaveBeenCalledOnce();
        expect(
          harness.pluginService.list().find((p) => p.id === "inworkspace"),
        ).toMatchObject({
          source: `path:${preserved}`,
          status: "running",
          sourceNotice: null,
        });
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    }));

  it("keeps a workspace when plugins inside it cannot be copied out", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, { policy: { retireGraceMs: 0 }, remove });
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHook: async () => {},
      });
      const preserved: string[] = [];
      setPathPluginPreserver(harness.db, async (directory) => {
        preserved.push(directory);
        throw new Error("disk full");
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();

      await sweepProviderEnvironment(harness.deps, environmentId);

      expect(preserved).toEqual([`/tmp/${fixture.thread.id}`]);
      expect(remove).not.toHaveBeenCalled();
      expect(getEnvironment(harness.db, environmentId)).toMatchObject({
        teardownStatus: "failed",
        teardownMessage: "disk full",
      });
    }));

  it("forwards teardown hook output only from the hook host while the hook runs", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, { policy: { retireGraceMs: 0 } });
      const teardownOperationIds: string[] = [];
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHook: async (command) => {
          if (command.kind !== "teardown") return;
          teardownOperationIds.push(command.operationId);
          reportEnvironmentHookProgress(harness.deps, "host_foreign", {
            type: "environment.hook.progress",
            operationId: command.operationId,
            entry: {
              type: "output",
              key: "fixture",
              text: "foreign output",
              status: null,
              startedAt: null,
              metadata: null,
            },
          });
          reportEnvironmentHookProgress(harness.deps, fixture.host.id, {
            type: "environment.hook.progress",
            operationId: command.operationId,
            entry: {
              type: "step",
              key: "fixture",
              startedAt: null,
              metadata: null,
              text: "Running teardown",
              status: "started",
            },
          });
          reportEnvironmentHookProgress(harness.deps, fixture.host.id, {
            type: "environment.hook.progress",
            operationId: command.operationId,
            entry: {
              type: "output",
              key: "fixture",
              text: "hook output",
              status: null,
              startedAt: null,
              metadata: null,
            },
          });
        },
      });
      const warn = vi.fn();
      harness.deps.logger = { ...harness.deps.logger, warn };
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(teardownOperationIds).toHaveLength(1);
      for (const operationId of teardownOperationIds) {
        reportEnvironmentHookProgress(harness.deps, fixture.host.id, {
          type: "environment.hook.progress",
          operationId,
          entry: {
            type: "output",
            key: "fixture",
            text: "late output",
            status: null,
            startedAt: null,
            metadata: null,
          },
        });
      }
      expect(
        warn.mock.calls.filter(
          ([, message]) => message === "Environment teardown hook",
        ),
      ).toEqual([
        [{ environmentId, text: "hook output\n" }, "Environment teardown hook"],
      ]);
    }));

  it.each(["new reuse", "reuse", "directory", "restored dispatch"])(
    "refuses %s admission while another environment preparation owns the checkout",
    async (admission) =>
      withTestHarness(async (harness) => {
        const fixture = setup(harness, {
          create: async (context) => {
            await context.experimental_claimPath("/tmp/project");
            return { status: "created", path: "/tmp/project", ownsPath: false };
          },
        });
        fixture.ask();
        await fixture.settled();
        const target = getEnvironment(harness.db, fixture.row().id)!;
        harness.db
          .update(environments)
          .set({ status: "ready" })
          .where(eq(environments.id, target.id))
          .run();
        const current = createEnvironment(harness.db, harness.hub, {
          projectId: fixture.context.project.id,
          hostId: fixture.host.id,
          path: "/tmp/other",
          status: "ready",
          providerOwnsPath: false,
        });
        const thread = seedThread(harness.deps, {
          projectId: fixture.context.project.id,
          status: "starting",
          environmentId:
            admission === "restored dispatch" ? target.id : current.id,
        });
        const busy =
          "Cannot checkout branch while another thread is using this workspace";
        if (admission === "new reuse") {
          await expect(
            createThreadFromRequest(harness.deps, {
              environment: { type: "reuse", environmentId: target.id },
              input: [{ type: "text", text: "Start", mentions: [] }],
              origin: "app",
              projectId: fixture.context.project.id,
              providerId: "codex",
              model: "gpt-5",
              startedOnBehalfOf: null,
            }),
          ).rejects.toThrow(busy);
        } else if (admission === "directory") {
          seedTurnStarted(harness.deps, {
            environmentId: current.id,
            providerThreadId: "provider_admission",
            sequence: 1,
            threadId: thread.id,
            turnId: "turn_admission",
          });
          const result = await handleUpdateEnvironmentDirectoryToolCall(
            harness.deps,
            {
              currentEnvironment: current,
              thread,
              turnId: "turn_admission",
              input: { path: target.path },
            },
          );
          expect(result).toMatchObject({
            success: false,
            contentItems: [{ type: "inputText", text: busy }],
          });
        } else if (admission === "restored dispatch") {
          await expect(
            requireThreadCommandEnvironment(harness.deps, { thread }),
          ).rejects.toThrow(busy);
          await expect(
            requireThreadCommandEnvironment(harness.deps, {
              thread: { ...fixture.thread, environmentId: target.id },
            }),
          ).resolves.toMatchObject({ id: target.id });
        } else {
          const context = createThreadStartup({
            initiator: "user",
            clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
            environmentIntent: { type: "reuse", environmentId: target.id },
            execution: {
              model: "gpt-5",
              serviceTier: "default",
              reasoningLevel: "medium",
              permissionMode: "accept-edits",
              source: "client/turn/requested",
            },
            fork: null,
            input: [],
            titleProvided: true,
            seedWithoutRun: false,
          });
          saveThreadProvisionContext({
            db: harness.db,
            replace: true,
            threadId: thread.id,
            context,
          });
          await expect(
            ensureThreadProvisionEnvironmentReady(harness.deps, {
              thread,
              context,
            }),
          ).rejects.toThrow(busy);
        }
      }),
  );

  it("retains a failed claim through cleanup and releases it only after removal", async () =>
    withTestHarness(async (harness) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = setup(harness, {
        create: async (context) => {
          await context.experimental_claimPath("/tmp/project");
          return {
            status: "failed",

            message: "provision failed",
          };
        },
        remove: async () => {
          await gate;
          return { status: "removed" };
        },
      });
      fixture.ask();
      await fixture.settled();
      const competitor = seedThread(harness.deps, {
        projectId: fixture.context.project.id,
        status: "starting",
      });
      const second = reserveEnvironment(harness.db, {
        ...fixture.row(),
        environmentProviderInstanceKey: (id) => id,
        ownerThreadId: competitor.id,
        status: "creating" as const,
        path: null,
        claimPath: null,
      });
      let cleanup: Promise<void> | undefined;
      try {
        expect(claimEnvironmentPath(harness.db, second, "/tmp/project")).toBe(
          false,
        );
        cleanup = cancelProviderEnvironmentCreation(
          harness.deps,
          fixture.thread.id,
        );
        expect(claimEnvironmentPath(harness.db, second, "/tmp/project")).toBe(
          false,
        );
      } finally {
        release();
        await cleanup;
      }
      expect(claimEnvironmentPath(harness.db, second, "/tmp/project")).toBe(
        true,
      );
    }));

  it("normalizes trailing slashes on claimed paths", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async (context) => {
          await context.experimental_claimPath("/tmp/project/");
          return { status: "created", path: "/tmp/project/", ownsPath: false };
        },
      });
      fixture.ask();
      await fixture.settled();
      const competitor = seedThread(harness.deps, {
        projectId: fixture.context.project.id,
        status: "starting",
      });
      const second = reserveEnvironment(harness.db, {
        ...fixture.row(),
        environmentProviderInstanceKey: (id) => id,
        ownerThreadId: competitor.id,
        status: "creating" as const,
        path: null,
        claimPath: null,
      });
      expect(claimEnvironmentPath(harness.db, second, "/tmp/project")).toBe(
        false,
      );
      expect(fixture.row().path).toBe("/tmp/project");
    }));

  it("preserves the attached path for live checkout exclusion", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        id: "project-checkout",
        create: async (context) => {
          await context.experimental_claimPath("/tmp/project/");
          return { status: "created", path: "/tmp/project/", ownsPath: false };
        },
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      updateThread(harness.db, harness.hub, fixture.thread.id, {
        environmentId,
      });
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      expect(getEnvironment(harness.db, environmentId)?.path).toBe(
        "/tmp/project",
      );
      const response = await harness.app.request(
        `/api/v1/environments?hostId=${fixture.host.id}&path=%2Ftmp%2Fproject`,
      );
      expect(response.status).toBe(200);
      expect(
        z
          .array(z.object({ id: z.string() }))
          .parse(await response.json())
          .map((row) => row.id),
      ).toContain(environmentId);
      const fake = createFakePluginHost({
        pluginId: "environment-project-checkout",
        sdk: {
          environments: {
            list: async (filters) => {
              if (filters?.hostId === undefined || filters.path === undefined)
                throw new Error("Missing host/path filter");
              const response = await harness.app.request(
                `/api/v1/environments?${new URLSearchParams({ hostId: filters.hostId, path: filters.path })}`,
              );
              expect(response.status).toBe(200);
              return response.json();
            },
          },
          threads: {
            list: async (filters) => {
              if (filters?.environmentId === undefined)
                throw new Error("Missing environment filter");
              const response = await harness.app.request(
                `/api/v1/threads?${new URLSearchParams({ environmentId: filters.environmentId })}`,
              );
              expect(response.status).toBe(200);
              return response.json();
            },
          },
        },
      });
      const module = z
        .object({
          default: z.custom<(bb: BbPluginApi) => Promise<void>>(
            (value) => typeof value === "function",
          ),
        })
        .parse(
          await import(
            new URL(
              "../../../../../plugins/environment-project-checkout/server.ts",
              import.meta.url,
            ).href
          ),
        );
      await module.default(fake.bb);
      const provider =
        fake.harness.registrations.environmentProviders.get("project-checkout");
      if (provider?.apiVersion !== 2 || provider.validate === null)
        throw new Error("Missing checkout provider");
      expect(
        await provider.validate({
          ...fixture.context,
          projectCheckout: { ownsPath: false, path: "/tmp/project" },
          inputs: { branch: { kind: "existing", name: "release" } },
        }),
      ).toEqual({
        action: "refuse",
        message:
          "Cannot checkout branch while another thread is using this workspace",
      });
    }));

  it("reuses a same-project worktree before checkout validation", async () =>
    withTestHarness(async (harness) => {
      const validate = vi.fn(() => ({
        action: "refuse" as const,
        message: "reuse that environment instead",
      }));
      const fixture = setup(harness, { id: "project-checkout", validate });
      fixture.ask();
      await fixture.settled();
      const currentId = fixture.attach();
      const current = getEnvironment(harness.db, currentId)!;
      updateThread(harness.db, harness.hub, fixture.thread.id, {
        environmentId: currentId,
      });
      const target = createEnvironment(harness.db, harness.hub, {
        projectId: fixture.context.project.id,
        hostId: fixture.host.id,
        path: "/tmp/same-project-worktree",
        status: "ready",
        providerOwnsPath: true,
        environmentProvider: {
          environmentProviderId: "git-worktree",
          instanceKey: "worktree",
          selection: fixture.row().environmentProviderSelection!,
        },
      });
      seedTurnStarted(harness.deps, {
        environmentId: currentId,
        providerThreadId: "provider_directory",
        sequence: 1,
        threadId: fixture.thread.id,
        turnId: "turn_directory",
      });
      const result = await handleUpdateEnvironmentDirectoryToolCall(
        harness.deps,
        {
          currentEnvironment: current,
          thread: { ...fixture.thread, environmentId: currentId },
          turnId: "turn_directory",
          input: { path: "/tmp/same-project-worktree" },
        },
      );
      expect(result.success).toBe(true);
      expect(validate).not.toHaveBeenCalled();
      expect(getThread(harness.db, fixture.thread.id)?.environmentId).toBe(
        target.id,
      );
    }));

  it.each(["removal", "cancellation"])(
    "queues same-host %s cleanup and waits for the bounded batch",
    async (kind) =>
      withTestHarness(async (harness) => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const calls: string[] = [];
        const fixture = setup(harness, {
          policy: { retireGraceMs: 0 },
          remove: async ({ pathKey }) => {
            calls.push(pathKey);
            await gate;
            return { status: "removed" };
          },
        });
        fixture.ask();
        await fixture.settled();
        const second = seedThread(harness.deps, {
          projectId: fixture.context.project.id,
          status: "starting",
        });
        reserveEnvironment(harness.db, {
          ...fixture.row(),
          ownerThreadId: second.id,
          environmentProviderInstanceKey: () => second.id,
          path: "/tmp/second",
        });
        if (kind === "removal") {
          fixture.attach();
          const env = getPreparingEnvironment(harness.db, second.id)!;
          harness.db
            .update(environments)
            .set({ status: "ready" })
            .where(eq(environments.id, env.id))
            .run();
          markProviderEnvironmentAttached(harness.db, second.id, env.id);
        } else {
          for (const id of [fixture.thread.id, second.id]) {
            updatePreparingEnvironment(harness.db, {
              ...getPreparingEnvironment(harness.db, id)!,
              status: "error",
              teardownStatus: "running",
              retireAt: Date.now(),
            });
          }
        }
        let enumerated = false;
        const sweep = sweepProviderLifecycles(harness.deps).then(() => {
          enumerated = true;
        });
        try {
          await expect.poll(() => calls.length).toBe(1);
          expect(enumerated).toBe(false);
        } finally {
          release();
          await sweep;
        }
        expect(calls.sort()).toEqual([fixture.thread.id, second.id].sort());
        expect(enumerated).toBe(true);
      }),
  );

  it("runs one long create call and records the ready result", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness);
      expect(fixture.ask()).toMatchObject({
        action: "wait",
        reason: "Preparing Test…",
      });
      await fixture.settled();
      expect(fixture.ask()).toMatchObject({
        action: "ready",
        environment: { path: `/tmp/${fixture.thread.id}` },
      });
      const environmentId = fixture.attach();
      expect(fixture.row()).toMatchObject({
        id: environmentId,
      });
    }));

  it("records the environment's own folders from the create result", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async (context) => ({
          status: "created",
          path: `/tmp/${context.pathKey}`,
          ownsPath: true,
          additionalPaths: [
            { path: "/tmp/siblings/api/", replaces: "/work/api/" },
            { path: "/tmp/siblings/docs" },
          ],
        }),
      });
      fixture.ask();
      await fixture.settled();
      fixture.attach();
      expect(fixture.row()).toMatchObject({
        status: "ready",
        additionalPaths: [
          { path: "/tmp/siblings/api", replaces: "/work/api" },
          { path: "/tmp/siblings/docs", replaces: null },
        ],
      });
    }));

  it("fails a create that replaces a relative project folder", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async (context) => ({
          status: "created",
          path: `/tmp/${context.pathKey}`,
          ownsPath: true,
          additionalPaths: [
            { path: "/tmp/siblings/api", replaces: "work/api" },
          ],
        }),
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.ask()).toMatchObject({
        action: "reject",
        message: expect.stringContaining("must be an absolute path"),
      });
      expect(fixture.row()).toMatchObject({
        status: "error",
      });
    }));

  it("fails a create whose folders overlap its workspace", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async (context) => ({
          status: "created",
          path: `/tmp/${context.pathKey}`,
          ownsPath: true,
          additionalPaths: [{ path: `/tmp/${context.pathKey}/nested` }],
        }),
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.ask()).toMatchObject({
        action: "reject",
        message: expect.stringContaining("is inside the main folder"),
      });
      expect(fixture.row()).toMatchObject({
        status: "error",
        additionalPaths: [],
      });
    }));

  it("re-runs a persisted creating attempt with the same path key", async () =>
    withTestHarness(async (harness) => {
      const calls: Array<{ attempt: number; pathKey: string }> = [];
      const fixture = setup(harness, {
        create: async (context) => {
          calls.push({ attempt: context.attempt, pathKey: context.pathKey });
          return {
            status: "created",
            path: `/tmp/${context.pathKey}`,
            ownsPath: true,
          };
        },
      });
      reserveEnvironment(harness.db, {
        projectId: fixture.context.project.id,
        ownerThreadId: fixture.thread.id,
        environmentProviderId: fixture.record.provider.id,
        environmentProviderPluginId: fixture.record.pluginId,
        attempt: 7,
        status: "creating",
        environmentProviderInstanceKey: () => "durable-path-key",
        hostId: fixture.host.id,
        path: null,
        claimPath: null,
        providerOwnsPath: true,
        mergeBaseBranch: null,
        resource: null,
        statusMessage: "Preparing Test…",
        pendingLog: "",
        environmentProviderSelection: {
          machine: { type: "existing", hostId: fixture.host.id },
          inputs: null,
        },
        teardownStatus: null,
      });

      expect(fixture.ask().action).toBe("wait");
      await fixture.settled();
      expect(calls).toEqual([{ attempt: 7, pathKey: "durable-path-key" }]);
      expect(fixture.row()).toMatchObject({
        attempt: 7,
        environmentProviderInstanceKey: "durable-path-key",
        status: "provisioning",
      });
    }));

  it("persists progress reported from inside create", async () =>
    withTestHarness(async (harness) => {
      let release: () => void = () => {};
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = setup(harness, {
        create: async (context) => {
          context.report.step("Cloning repository");
          context.report.log("clone output");
          await waiting;
          return {
            status: "created",
            path: "/tmp/progress",
            ownsPath: true,
          };
        },
      });
      saveProviderStartup(harness, fixture);
      fixture.ask();
      await expect
        .poll(() => fixture.ask())
        .toMatchObject({ reason: "Cloning repository" });
      expect(fixture.row().pendingLog).toBe("");
      fixture.ask();
      const output = listEvents(harness.db, { threadId: fixture.thread.id })
        .filter((event) => event.type === "system/thread-provisioning")
        .flatMap(
          (event) =>
            systemThreadProvisioningEventDataSchema.parse(
              JSON.parse(event.data),
            ).entries,
        )
        .filter(
          (entry) => entry.type === "output" && entry.text === "clone output",
        );
      expect(output).toHaveLength(1);
      release();
      await fixture.settled();
    }));

  it("aborts create before removing everything under its path key", async () =>
    withTestHarness(async (harness) => {
      const events: string[] = [];
      const fixture = setup(harness, {
        create: async (context) => {
          events.push(`create:${context.pathKey}`);
          context.signal.addEventListener("abort", () => events.push("abort"));
          return pendingUntilAbort(context.signal);
        },
        remove: async (context) => {
          events.push(`remove:${context.pathKey}`);
          expect(context.environment).toBeNull();
          expect(context.path).toBeNull();
          return { status: "removed" };
        },
      });
      fixture.ask();
      await expect.poll(() => events).toHaveLength(1);
      await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
      expect(events).toEqual([
        `create:${fixture.thread.id}`,
        "abort",
        `remove:${fixture.thread.id}`,
      ]);
      expect(fixture.row()).toMatchObject({
        status: "destroyed",
        teardownStatus: "removed",
      });
    }));

  it("waits for an aborted create to stop before removing its path key", async () =>
    withTestHarness(async (harness) => {
      const events: string[] = [];
      let release: () => void = () => {};
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = setup(harness, {
        create: async (context) => {
          events.push("create");
          context.signal.addEventListener("abort", () => events.push("abort"));
          await waiting;
          events.push("create-stopped");
          return {
            status: "created",
            path: `/tmp/${context.pathKey}`,
            ownsPath: true,
          };
        },
        remove: async () => {
          events.push("remove");
          return { status: "removed" };
        },
      });
      fixture.ask();
      await expect.poll(() => events).toEqual(["create"]);
      const cancellation = cancelProviderEnvironmentCreation(
        harness.deps,
        fixture.thread.id,
      );
      await expect.poll(() => events).toEqual(["create", "abort"]);
      release();
      await cancellation;
      expect(events).toEqual(["create", "abort", "create-stopped", "remove"]);
    }));

  it("keeps failed creation terminal and retries explicitly on the same row", async () =>
    withTestHarness(async (harness) => {
      const creates: string[] = [];
      const fixture = setup(harness, {
        policy: { pathKeys: "per-attempt" },
        create: async (context) => {
          creates.push(context.pathKey);
          return { status: "failed", message: "offline" };
        },
      });
      fixture.ask();
      await fixture.settled();
      const previousAttempt = fixture.row();
      const id = previousAttempt.id;
      for (let i = 0; i < 4; i++)
        expect(fixture.ask()).toMatchObject({
          action: "reject",
          message: "offline",
        });
      expect(creates).toHaveLength(1);
      await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
      fixture.ask();
      await fixture.settled();
      expect(
        updatePreparingEnvironment(harness.db, {
          ...previousAttempt,
          status: "provisioning",
        }),
      ).toBe(false);
      expect(fixture.row()).toMatchObject({ id, attempt: 2, status: "error" });
      expect(creates).toEqual([
        `${fixture.thread.id}-1`,
        `${fixture.thread.id}-2`,
      ]);
    }));

  it("round-trips a private resource handle into remove", async () =>
    withTestHarness(async (harness) => {
      const resources: JsonValue[] = [];
      const fixture = setup(harness, {
        create: async () => ({
          status: "created",
          path: "/tmp/resource-test",
          ownsPath: true,
          resource: { secret: "private" },
        }),
        remove: async (context) => {
          resources.push(context.resource);
          return { status: "removed" };
        },
        policy: { retireGraceMs: 0 },
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      expect(
        JSON.stringify(
          toEnvironmentResponse(
            harness.db,
            getEnvironment(harness.db, environmentId)!,
          ),
        ),
      ).not.toContain("private");
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(resources).toEqual([{ secret: "private" }]);
      expect(getEnvironment(harness.db, environmentId)?.resource).toBeNull();
    }));

  it("rejects a resource handle larger than 16 KiB", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        create: async () => ({
          status: "created",
          path: "/tmp/cap",
          ownsPath: true,
          resource: "x".repeat(16_385),
        }),
      });
      fixture.ask();
      await fixture.settled();
      expect(fixture.ask()).toMatchObject({
        action: "reject",
        message: expect.stringContaining("16 KiB"),
      });
    }));

  it("reserves a path until provider removal finishes", async () =>
    withTestHarness(async (harness) => {
      let removes = 0;
      let release: () => void = () => {};
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const path = "/tmp/reserved-until-removed";
      const fixture = setup(harness, {
        policy: { retireGraceMs: 0 },
        create: async () => ({
          status: "created",
          path,
          ownsPath: true,
        }),
        remove: async () => {
          removes += 1;
          await waiting;
          return { status: "removed" };
        },
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      const removal = sweepProviderEnvironment(harness.deps, environmentId);
      await expect.poll(() => removes).toBe(1);
      const competingThread = seedThread(harness.deps, {
        projectId: fixture.context.project.id,
        status: "starting",
      });
      const context = {
        ...fixture.context,
        thread: toThreadResponseFromThread(harness.deps, {
          thread: competingThread,
        }),
      };
      prepareProviderEnvironment(harness.deps, fixture.record, context);
      try {
        await expect
          .poll(
            () =>
              getPreparingEnvironment(harness.db, competingThread.id)?.status,
          )
          .toBe("error");
        expect(
          getPreparingEnvironment(harness.db, competingThread.id)
            ?.statusMessage,
        ).toContain("cleanup is still pending");
      } finally {
        release();
        await removal;
      }
      await cancelProviderEnvironmentCreation(harness.deps, competingThread.id);
      prepareProviderEnvironment(harness.deps, fixture.record, context);
      await expect
        .poll(
          () => getPreparingEnvironment(harness.db, competingThread.id)?.status,
        )
        .toBe("provisioning");
    }));

  it.each(["timer", "explicit"] as const)(
    "retries failed removal through %s",
    async (retry) =>
      withTestHarness(async (harness) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        let removes = 0;
        const fixture = setup(harness, {
          policy: { retireGraceMs: 0 },
          remove: async () => {
            removes += 1;
            return removes === 1
              ? { status: "failed", message: "busy" }
              : { status: "removed" };
          },
        });
        fixture.ask();
        await fixture.settled();
        const environmentId = fixture.attach();
        await sweepProviderEnvironment(harness.deps, environmentId);
        expect(getEnvironment(harness.db, environmentId)).toMatchObject({
          teardownStatus: "failed",
          teardownMessage: "busy",
        });
        await sweepProviderEnvironment(harness.deps, environmentId);
        expect(removes).toBe(1);
        if (retry === "timer") {
          vi.setSystemTime(Date.now() + 60_001);
          await sweepProviderEnvironment(harness.deps, environmentId);
        } else {
          harness.db
            .update(threads)
            .set({ environmentId, status: "idle" })
            .where(eq(threads.id, fixture.thread.id))
            .run();
          const retryRequest = () =>
            harness.app.request(
              `/api/v1/environments/${environmentId}/cleanup`,
              { method: "POST" },
            );
          expect((await retryRequest()).status).toBe(409);
          expect(removes).toBe(1);
          harness.db
            .update(threads)
            .set({ archivedAt: Date.now() })
            .where(eq(threads.id, fixture.thread.id))
            .run();
          const sdk = createBbSdk({
            transport: createHttpTransport({
              baseUrl: "http://localhost",
              runtime: "node",
              fetch: async (input, init) =>
                harness.app.fetch(new Request(input, init)),
            }),
          });
          await expect(
            sdk.environments.experimental_cleanup({ environmentId }),
          ).resolves.toEqual({ ok: true, progress: "in-progress" });
          await expect
            .poll(
              () => getEnvironment(harness.db, environmentId)?.teardownStatus,
            )
            .toBe("removed");
          expect(removes).toBe(2);
          expect((await retryRequest()).status).toBe(200);
          expect(removes).toBe(2);
        }
        expect(getEnvironment(harness.db, environmentId)).toMatchObject({
          status: "destroyed",
          teardownStatus: "removed",
        });
      }),
  );

  it("rejects cleanup of an unmanaged checkout", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness);
      const environment = seedEnvironment(harness.deps, {
        hostId: fixture.host.id,
        projectId: fixture.thread.projectId,
      });
      const response = await harness.app.request(
        `/api/v1/environments/${environment.id}/cleanup`,
        { method: "POST" },
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        message: "Environment is not provider-managed",
      });
      expect(getEnvironment(harness.db, environment.id)?.status).toBe("ready");
    }));

  it("rejects cleanup of a checkout attached by its provider without ownership", async () =>
    withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const path = "/tmp/attached-checkout";
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path,
      });
      const fake = createFakePluginHost({
        pluginId: "environment-project-checkout",
      });
      const module = z
        .object({
          default: z.custom<(bb: BbPluginApi) => Promise<void>>(
            (value) => typeof value === "function",
          ),
        })
        .parse(
          await import(
            new URL(
              "../../../../../plugins/environment-project-checkout/server.ts",
              import.meta.url,
            ).href
          ),
        );
      await module.default(fake.bb);
      const provider =
        fake.harness.registrations.environmentProviders.get("project-checkout");
      if (provider === undefined) throw new Error("Missing checkout provider");
      const record = { pluginId: "environment-project-checkout", provider };
      setPluginEnvironmentProviderBridge({
        listEnvironmentProviders: () => [record],
        getEnvironmentProvider: (id) =>
          id === provider.id ? record : undefined,
        invokeProvider: async (_id, _label, run) => ({
          ok: true,
          value: await run(),
        }),
        decisionTimeoutMs: 10_000,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path,
        providerOwnsPath: false,
        environmentProviderId: provider.id,
        environmentProviderPluginId: record.pluginId,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status: "idle",
        environmentId: environment.id,
      });
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, thread.id))
        .run();
      expect(toEnvironmentResponse(harness.db, environment)).toMatchObject({
        managed: false,
        workspaceProvisionType: "unmanaged",
      });
      const response = await harness.app.request(
        `/api/v1/environments/${environment.id}/cleanup`,
        { method: "POST" },
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        message: "Environment is not provider-managed",
      });
      expect(getEnvironment(harness.db, environment.id)).toMatchObject({
        path,
        status: "ready",
        retireAt: null,
        teardownStatus: null,
      });
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        environment.id,
      );
      expect(fake.harness.experimental_hostRpcCalls).toHaveLength(0);
    }));

  it("keeps retained environments until explicitly asked to clean up", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, { policy: { retireGraceMs: null } });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(getEnvironment(harness.db, environmentId)).toMatchObject({
        retireAt: null,
        teardownStatus: null,
        status: "ready",
      });
      expect(
        (
          await harness.app.request(
            `/api/v1/environments/${environmentId}/cleanup`,
            { method: "POST" },
          )
        ).status,
      ).toBe(200);
      await expect
        .poll(() => getEnvironment(harness.db, environmentId)?.teardownStatus)
        .toBe("removed");
      expect(getEnvironment(harness.db, environmentId)?.status).toBe(
        "destroyed",
      );
    }));

  it("cancels retirement when a live thread returns", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, { policy: { retireGraceMs: 60_000 } });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(
        getEnvironment(harness.db, environmentId)?.retireAt,
      ).not.toBeNull();
      updateThread(harness.db, harness.hub, fixture.thread.id, {
        environmentId,
      });
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(getEnvironment(harness.db, environmentId)?.retireAt).toBeNull();
    }));

  it("waits for an archived runtime to stop before remove", async () =>
    withTestHarness(async (harness) => {
      let removes = 0;
      const fixture = setup(harness, {
        policy: { retireGraceMs: 0 },
        remove: async () => {
          removes += 1;
          return { status: "removed" };
        },
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      harness.db
        .update(threads)
        .set({
          environmentId,
          archivedAt: Date.now(),
          status: "stopping",
        })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(removes).toBe(0);
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      await sweepProviderEnvironment(harness.deps, environmentId);
      expect(removes).toBe(1);
    }));

  it("removes an expired environment through the periodic sweep", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, { policy: { retireGraceMs: 0 } });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      await runPeriodicSweeps({
        ...harness.deps,
        pluginSchedules: harness.pluginService,
        plugins: harness.pluginService,
      });
      expect(getEnvironment(harness.db, environmentId)).toMatchObject({
        status: "destroyed",
        teardownStatus: "removed",
        teardownAttempt: 1,
      });
    }));

  it("retires an expired environment while another host is still removing one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      let releaseRemoval = () => {};
      const removalGate = new Promise<void>((resolve) => {
        releaseRemoval = resolve;
      });
      let slowRemovalStarted = false;
      const fixture = setup(harness, {
        policy: { retireGraceMs: 60_000 },
        remove: async ({ path }) => {
          if (path === "/tmp/slow-retirement") {
            slowRemovalStarted = true;
            await removalGate;
          }
          return { status: "removed" };
        },
      });
      fixture.ask();
      await fixture.settled();
      const environmentId = fixture.attach();
      harness.db
        .update(threads)
        .set({
          environmentId,
          status: "idle",
          archivedAt: Date.now(),
          deletedAt: Date.now(),
        })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      await sweepProviderEnvironment(harness.deps, environmentId);
      const retireAt = getEnvironment(harness.db, environmentId)!.retireAt!;
      const { host } = seedHostSession(harness.deps, {
        id: "host_slow_retirement",
      });
      const slowEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: fixture.context.project.id,
        path: "/tmp/slow-retirement",
        environmentProviderId: fixture.record.provider.id,
        environmentProviderPluginId: fixture.record.pluginId,
      });
      harness.db
        .update(environments)
        .set({ retireAt: Date.now() - 1 })
        .where(eq(environments.id, slowEnvironment.id))
        .run();
      const deps = {
        ...harness.deps,
        pluginSchedules: harness.pluginService,
        plugins: harness.pluginService,
      };
      const firstSweep = runPeriodicSweeps(deps);
      try {
        await expect.poll(() => slowRemovalStarted).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        vi.setSystemTime(retireAt + 1);
        await runPeriodicSweeps(deps);
        await expect
          .poll(() => getEnvironment(harness.db, environmentId)?.status, {
            timeout: 1_000,
          })
          .toBe("destroyed");
        expect(getEnvironment(harness.db, slowEnvironment.id)).toMatchObject({
          teardownStatus: "running",
        });
      } finally {
        releaseRemoval();
        await firstSweep;
        await expect
          .poll(() => getEnvironment(harness.db, slowEnvironment.id)?.status)
          .toBe("destroyed");
      }
    });
  });

  it.each([
    { retireGraceMs: 0, ownsPath: true },
    { retireGraceMs: null, ownsPath: true },
    { retireGraceMs: null, ownsPath: false },
  ])(
    "allows provider source cleanup during project deletion with grace $retireGraceMs and ownsPath $ownsPath",
    async ({ retireGraceMs, ownsPath }) =>
      withTestHarness(async (harness) => {
        let cleanupStatus = 0;
        const fixture = setup(harness, {
          policy: { retireGraceMs },
          create: async () => ({
            status: "created",
            path: "/tmp/project-cleanup",
            ownsPath,
          }),
          remove: async (context) => {
            const projectId = context.environment?.projectId;
            if (projectId === undefined) throw new Error("Missing project");
            const response = await harness.app.request(
              `/api/v1/projects/${projectId}/sources/${fixture.source.id}`,
              { method: "DELETE" },
            );
            cleanupStatus = response.status;
            return response.ok
              ? { status: "removed" }
              : { status: "failed", message: await response.text() };
          },
        });
        fixture.ask();
        await fixture.settled();
        const environmentId = fixture.attach();
        harness.db
          .update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, fixture.thread.id))
          .run();
        beginProjectDeletion(harness.deps, {
          projectId: fixture.context.project.id,
        });
        await runThreadPurges(harness.deps);
        await advanceProjectDeletion(harness.deps, {
          projectId: fixture.context.project.id,
        });
        expect(
          cleanupStatus,
          JSON.stringify(getEnvironment(harness.db, environmentId)),
        ).toBe(200);
        expect(getEnvironment(harness.db, environmentId)).toBeNull();
        expect(getProject(harness.db, fixture.context.project.id)).toBeNull();
      }),
  );
});

it("keeps one environment identity from provider creation through removal", async () => {
  await withTestHarness(async (harness) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fixture = setup(harness, {
      policy: { retireGraceMs: 0 },
      create: async (context) => {
        await gate;
        return {
          status: "created",
          path: `/tmp/${context.pathKey}`,
          ownsPath: true,
          resource: { checkpoint: "allocated" },
        };
      },
    });
    fixture.ask();
    const reserved = fixture.row().id;
    expect(getEnvironment(harness.db, reserved)?.status).toBe("creating");
    release();
    await fixture.settled();
    expect(fixture.row().id).toBe(reserved);
    expect(fixture.attach()).toBe(reserved);
    expect(
      harness.db
        .select()
        .from(environments)
        .where(eq(environments.projectId, fixture.context.project.id))
        .all(),
    ).toHaveLength(1);
    await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
    expect(getEnvironment(harness.db, reserved)?.resource).toEqual({
      checkpoint: "allocated",
    });
    await sweepProviderEnvironment(harness.deps, reserved);
    expect(getEnvironment(harness.db, reserved)?.status).toBe("destroyed");
  });
});

it("shares one removal operation between cancellation and lifecycle sweeps", async () => {
  await withTestHarness(async (harness) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const remove = vi.fn(async () => {
      await gate;
      return { status: "removed" as const };
    });
    const fixture = setup(harness, { remove });
    fixture.ask();
    await fixture.settled();
    const environmentId = fixture.row().id;
    const cancellation = cancelProviderEnvironmentCreation(
      harness.deps,
      fixture.thread.id,
    );
    await expect.poll(() => remove.mock.calls.length).toBe(1);
    const sweep = sweepProviderEnvironment(harness.deps, environmentId);
    const all = sweepProviderLifecycles(harness.deps);
    try {
      expect(fixture.row().teardownStatus).toBe("running");
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await Promise.all([cancellation, sweep, all]);
    }
    expect(remove).toHaveBeenCalledTimes(1);
    expect(getEnvironment(harness.db, environmentId)).toMatchObject({
      status: "destroyed",
      teardownStatus: "removed",
    });
  });
});

it.each([false, true])(
  "recovers exhausted provider cleanup without an owned workspace (path absent=%s)",
  async (pathAbsent) => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const attempts: number[] = [];
      const fixture = setup(harness, {
        create: async () => ({
          status: "created",
          path: "/tmp/cancel-retry",
          ownsPath: false,
          resource: { allocation: "retained" },
        }),
        remove: async ({ attempt, resource }) => {
          attempts.push(attempt);
          expect(resource).toEqual({ allocation: "retained" });
          return attempts.length <= 5
            ? { status: "failed", message: "temporarily unavailable" }
            : { status: "removed" };
        },
      });
      fixture.ask();
      await fixture.settled();
      await expect(
        cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
      ).rejects.toThrow("temporarily unavailable");
      const failed = fixture.row();
      if (pathAbsent)
        harness.db
          .update(environments)
          .set({ path: null })
          .where(eq(environments.id, failed.id))
          .run();
      expect(failed).toMatchObject({
        status: "error",
        teardownStatus: "failed",
        claimPath: "/tmp/cancel-retry",
        resource: { allocation: "retained" },
      });
      await sweepProviderLifecycles(harness.deps);
      expect(attempts).toEqual([1]);
      for (let attempt = 2; attempt <= 5; attempt++) {
        vi.setSystemTime(fixture.row().retireAt!);
        await sweepProviderLifecycles(harness.deps);
      }
      expect(attempts).toEqual([1, 2, 3, 4, 5]);
      expect(fixture.row().retireAt).toBeNull();
      harness.db
        .update(threads)
        .set({ status: "idle", archivedAt: Date.now() })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      const response = await harness.app.request(
        `/api/v1/environments/${failed.id}/cleanup?recover=true`,
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      expect(attempts).toEqual([1, 2, 3, 4, 5, 1]);
      expect(harness.db.select().from(environmentHookOperations).all()).toEqual(
        [],
      );
      expect(fixture.row()).toMatchObject({
        id: failed.id,
        status: "destroyed",
        teardownStatus: "removed",
        claimPath: null,
        resource: null,
      });
    });
  },
);

it("fails explicit cleanup recovery whose provider removal fails again", async () => {
  await withTestHarness(async (harness) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fixture = setup(harness, {
      create: async () => ({
        status: "created",
        path: "/tmp/recover-fails",
        ownsPath: false,
        resource: { allocation: "retained" },
      }),
      remove: async () => ({
        status: "failed",
        message: "provider still unavailable",
      }),
    });
    fixture.ask();
    await fixture.settled();
    await expect(
      cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
    ).rejects.toThrow("provider still unavailable");
    for (let attempt = 2; attempt <= 5; attempt++) {
      vi.setSystemTime(fixture.row().retireAt!);
      await sweepProviderLifecycles(harness.deps);
    }
    expect(fixture.row().retireAt).toBeNull();
    harness.db
      .update(threads)
      .set({ status: "idle", archivedAt: Date.now() })
      .where(eq(threads.id, fixture.thread.id))
      .run();

    const response = await harness.app.request(
      `/api/v1/environments/${fixture.row().id}/cleanup?recover=true`,
      { method: "POST" },
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: "environment_teardown_failed",
      message: expect.stringContaining("provider still unavailable"),
    });
    expect(fixture.row()).toMatchObject({ teardownStatus: "failed" });
  });
});

it("skips environments blocked on a foreign plugin owner until that plugin provides them again", async () => {
  await withTestHarness(async (harness) => {
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const fixture = setup(harness, {
      policy: { retireGraceMs: 60_000 },
      remove,
    });
    const blockedIds = Array.from(
      { length: 200 },
      (_, index) =>
        seedEnvironment(harness.deps, {
          hostId: fixture.host.id,
          projectId: fixture.context.project.id,
          path: `/tmp/blocked-${index}`,
          environmentProviderId: fixture.record.provider.id,
          environmentProviderPluginId: "previous-owner",
        }).id,
    );
    await sweepProviderLifecycles(harness.deps);
    const blockedRows = () =>
      blockedIds.map((id) => getEnvironment(harness.db, id));
    const blockedBefore = blockedRows();
    expect(
      blockedBefore.every(
        (row) => row?.teardownStatus === "failed" && row.retireAt === null,
      ),
    ).toBe(true);

    const retryable = seedEnvironment(harness.deps, {
      hostId: fixture.host.id,
      projectId: fixture.context.project.id,
      path: "/tmp/retryable",
      status: "error",
      environmentProviderId: fixture.record.provider.id,
      environmentProviderPluginId: fixture.record.pluginId,
    });
    harness.db
      .update(environments)
      .set({
        teardownStatus: "failed",
        teardownMessage: "temporarily unavailable",
        teardownAttempt: 1,
        retireAt: Date.now() - 1,
      })
      .where(eq(environments.id, retryable.id))
      .run();
    const lookups = vi.fn();
    const bridge = (record: typeof fixture.record) => ({
      listEnvironmentProviders: () => [record],
      getEnvironmentProvider: (id: string) => {
        lookups(id);
        return id === record.provider.id ? record : undefined;
      },
      invokeProvider: async <T>(
        _record: typeof record,
        _label: string,
        run: () => Promise<T>,
      ) => ({ ok: true as const, value: await run() }),
      decisionTimeoutMs: 10_000,
    });
    setPluginEnvironmentProviderBridge(bridge(fixture.record));

    await sweepProviderLifecycles(harness.deps);

    expect(remove).toHaveBeenCalledOnce();
    expect(getEnvironment(harness.db, retryable.id)?.teardownStatus).toBe(
      "removed",
    );
    expect(lookups.mock.calls.length).toBeLessThan(10);
    expect(blockedRows()).toEqual(blockedBefore);

    setPluginEnvironmentProviderBridge(
      bridge({ ...fixture.record, pluginId: "previous-owner" }),
    );
    await sweepProviderLifecycles(harness.deps);

    expect(blockedRows().every((row) => row?.retireAt !== null)).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
  });
});

it("prepares a previously removed path without inheriting completed teardown", async () => {
  await withTestHarness(async (harness) => {
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const fixture = setup(harness, { remove });
    fixture.ask();
    await fixture.settled();
    const environmentId = fixture.row().id;
    await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
    fixture.ask();
    await fixture.settled();
    expect(fixture.row()).toMatchObject({
      attempt: 2,
      status: "provisioning",
      teardownStatus: null,
    });
    await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(getEnvironment(harness.db, environmentId)?.teardownStatus).toBe(
      "removed",
    );
    expect(fixture.row().teardownStatus).toBe("removed");
  });
});

it("keeps reserved environments provisioning while a provider creates their workspace", async () => {
  await withTestHarness(async (harness) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fixture = setup(harness, {
      create: async () => {
        await gate;
        return {
          status: "created",
          path: "/tmp/swept-workspace",
          ownsPath: true,
        };
      },
    });
    fixture.ask();
    try {
      await runEnvironmentProvisioningSweep(harness.deps);
      expect(fixture.row()).toMatchObject({
        status: "creating",
      });
    } finally {
      release();
      await fixture.settled();
    }
    await runEnvironmentProvisioningSweep(harness.deps);
    expect(fixture.row()).toMatchObject({
      status: "provisioning",
    });
  });
});

it("keeps a shared workspace ready when its preparing owner cancels before attachment", async () => {
  await withTestHarness(async (harness) => {
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const fixture = setup(harness, {
      locate: () => ({ path: "/tmp/shared-ready", reuse: false }),
      create: async () => ({
        status: "created",
        path: "/tmp/shared-ready",
        ownsPath: false,
      }),
      remove,
    });
    const shared = createEnvironment(harness.db, harness.hub, {
      projectId: fixture.context.project.id,
      hostId: fixture.host.id,
      path: "/tmp/shared-ready",
      status: "ready",
      providerOwnsPath: false,
    });
    const existingThread = seedThread(harness.deps, {
      projectId: fixture.context.project.id,
      environmentId: shared.id,
      status: "idle",
    });
    fixture.ask();
    await expect
      .poll(() => getPreparingEnvironment(harness.db, fixture.thread.id)?.id)
      .toBe(shared.id);
    expect(getEnvironment(harness.db, shared.id)).toMatchObject({
      status: "ready",
      ownerThreadId: fixture.thread.id,
    });
    expect(getThread(harness.db, fixture.thread.id)?.environmentId).toBeNull();
    saveProviderStartup(harness, fixture);
    requestThreadStopForCurrentState(harness.deps, fixture.thread);
    await expect
      .poll(() => getEnvironment(harness.db, shared.id)?.ownerThreadId)
      .toBeNull();
    expect(getEnvironment(harness.db, shared.id)).toMatchObject({
      status: "ready",
      claimPath: null,
      teardownStatus: null,
      retireAt: null,
    });
    expect(getThread(harness.db, existingThread.id)?.environmentId).toBe(
      shared.id,
    );
    expect(getThread(harness.db, fixture.thread.id)?.status).toBe("idle");
    const transcript = listEvents(harness.db, {
      threadId: fixture.thread.id,
    }).filter((event) => event.type === "system/thread-provisioning");
    expect(
      systemThreadProvisioningEventDataSchema.parse(
        JSON.parse(transcript.at(-1)!.data),
      ).status,
    ).toBe("cancelled");
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("existing-path provider selection", () => {
  it.each([true, false])(
    "reuses a recorded path without create and preserves ownership %s",
    async (ownsPath) =>
      withTestHarness(async (harness) => {
        const create =
          vi.fn<PluginEnvironmentProviderV1Declaration["create"]>();
        const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
          async () => ({ status: "removed" }),
        );
        const fixture = setup(harness, {
          locate: () => ({ path: "/tmp/existing/", reuse: true }),
          create,
          remove,
          policy: { retireGraceMs: 0 },
        });
        const existing = seedEnvironment(harness.deps, {
          projectId: fixture.context.project.id,
          hostId: fixture.host.id,
          path: "/tmp/existing",
          providerOwnsPath: ownsPath,
          environmentProviderId: fixture.record.provider.id,
          environmentProviderPluginId: "test",
          environmentProviderInstanceKey: "original-key",
          mergeBaseBranch: "release",
        });
        harness.db
          .update(environments)
          .set({ resource: { original: true } })
          .where(eq(environments.id, existing.id))
          .run();
        const before = getEnvironment(harness.db, existing.id);
        const placement = await resolveThreadEnvironmentPlacement(
          harness.deps,
          {
            inspectGitCheckout: createGitCheckoutInspector(harness.deps),
            projectId: fixture.context.project.id,
            requestedEnvironment: {
              type: "provider",
              environmentProviderId: fixture.record.provider.id,
              machine: { type: "existing", hostId: fixture.host.id },
              inputs: null,
            },
          },
        );
        expect(placement).toEqual({
          environmentId: existing.id,
          environmentIntent: { type: "reuse", environmentId: existing.id },
        });
        expect(create).not.toHaveBeenCalled();
        expect(getEnvironment(harness.db, existing.id)).toEqual(before);
        await sweepProviderEnvironment(harness.deps, existing.id);
        expect(remove).toHaveBeenCalledWith(
          expect.objectContaining({
            path: "/tmp/existing",
            pathKey: "original-key",
            resource: { original: true },
          }),
        );
        expect(getEnvironment(harness.db, existing.id)?.teardownStatus).toBe(
          "removed",
        );
      }),
  );

  it("leaves an unrecorded path to provider creation", async () =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        locate: () => ({ path: "/tmp/unrecorded", reuse: true }),
      });
      const placement = await resolveThreadEnvironmentPlacement(harness.deps, {
        inspectGitCheckout: createGitCheckoutInspector(harness.deps),
        projectId: fixture.context.project.id,
        requestedEnvironment: {
          type: "provider",
          environmentProviderId: fixture.record.provider.id,
          machine: { type: "existing", hostId: fixture.host.id },
          inputs: null,
        },
      });
      expect(placement.environmentId).toBeNull();
      expect(placement.environmentIntent.type).toBe("provider");
    }));

  it.each([
    ["error", "Environment unavailable"],
    ["cleanup", "Environment unavailable"],
    [
      "foreign",
      "Workspace path is a bb-managed workspace owned by another project",
    ],
  ] as const)("refuses an existing path in %s state", async (state, refusal) =>
    withTestHarness(async (harness) => {
      const fixture = setup(harness, {
        locate: () => ({ path: "/tmp/existing", reuse: true }),
      });
      const other =
        state === "foreign"
          ? seedProjectWithSource(harness.deps, {
              hostId: fixture.host.id,
              name: "Other",
            }).project
          : fixture.context.project;
      const existing = seedEnvironment(harness.deps, {
        projectId: other.id,
        hostId: fixture.host.id,
        path: "/tmp/existing",
        status: state === "error" ? "error" : "ready",
        providerOwnsPath: true,
      });
      if (state === "cleanup")
        harness.db
          .update(environments)
          .set({ teardownStatus: "running" })
          .where(eq(environments.id, existing.id))
          .run();
      await expect(
        resolveThreadEnvironmentPlacement(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          projectId: fixture.context.project.id,
          requestedEnvironment: {
            type: "provider",
            environmentProviderId: fixture.record.provider.id,
            machine: { type: "existing", hostId: fixture.host.id },
            inputs: null,
          },
        }),
      ).rejects.toThrow(refusal);
    }),
  );

  it("does not cancel an adopted checkout with a previous selection", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
        async () => ({ status: "removed" }),
      );
      const fixture = setup(harness, {
        locate: () => ({ path: "/tmp/adoption-regression", reuse: false }),
        create: async () => ({
          status: "created",
          path: "/tmp/adoption-regression",
          ownsPath: false,
        }),
        remove,
        policy: { retireGraceMs: null },
      });
      const existing = seedEnvironment(harness.deps, {
        projectId: fixture.context.project.id,
        hostId: fixture.host.id,
        path: "/tmp/adoption-regression",
        status: "ready",
        providerOwnsPath: false,
        environmentProviderId: fixture.record.provider.id,
        environmentProviderPluginId: "test",
        environmentProviderInstanceKey: "original-key",
      });
      harness.db
        .update(environments)
        .set({
          environmentProviderSelection: {
            machine: fixture.context.machine,
            inputs: { branch: { kind: "new", baseBranch: "main" } },
          },
        })
        .where(eq(environments.id, existing.id))
        .run();
      fixture.ask();
      await fixture.settled();
      expect(fixture.row().id).toBe(existing.id);
      const next = fixture.ask();
      await sweepProviderEnvironment(harness.deps, existing.id);
      expect(getEnvironment(harness.db, existing.id)?.status).toBe("ready");
      expect(next.action).toBe("ready");
      expect(remove).not.toHaveBeenCalled();
    }));

  it.each([null, 60_000])(
    "hands a taken-over environment to retirement policy %s when its thread cancels",
    async (retireGraceMs) =>
      withTestHarness(async (harness) => {
        const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
          async () => ({ status: "removed" }),
        );
        const fixture = setup(harness, {
          locate: () => ({ path: "/tmp/taken-over", reuse: false }),
          create: async () => ({
            status: "created",
            path: "/tmp/taken-over",
            ownsPath: false,
          }),
          remove,
          policy: { retireGraceMs },
        });
        const existing = seedEnvironment(harness.deps, {
          projectId: fixture.context.project.id,
          hostId: fixture.host.id,
          path: "/tmp/taken-over",
          status: "ready",
          providerOwnsPath: false,
          environmentProviderId: fixture.record.provider.id,
          environmentProviderPluginId: "test",
          environmentProviderInstanceKey: "original-key",
        });
        fixture.ask();
        await fixture.settled();
        expect(fixture.row().id).toBe(existing.id);
        await cancelProviderEnvironmentCreation(
          harness.deps,
          fixture.thread.id,
        );
        await sweepProviderEnvironment(harness.deps, existing.id);
        const current = getEnvironment(harness.db, existing.id);
        expect(current).toMatchObject({
          status: "ready",
          ownerThreadId: null,
          claimPath: null,
          teardownStatus: null,
        });
        if (retireGraceMs === null) expect(current?.retireAt).toBeNull();
        else expect(current?.retireAt).toBeGreaterThan(Date.now());
        expect(remove).not.toHaveBeenCalled();
      }),
  );

  it("keeps a taken-over environment when creation finishes during cancellation", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
        async () => ({ status: "removed" }),
      );
      let finishCreate: () => void = () => undefined;
      const created = new Promise<void>((resolve) => {
        finishCreate = resolve;
      });
      const create = vi.fn<PluginEnvironmentProviderV1Declaration["create"]>(
        async () => {
          await created;
          return {
            status: "created",
            path: "/tmp/cancelled-takeover",
            ownsPath: false,
          };
        },
      );
      const fixture = setup(harness, {
        create,
        remove,
        policy: { retireGraceMs: null },
      });
      const existing = seedEnvironment(harness.deps, {
        projectId: fixture.context.project.id,
        hostId: fixture.host.id,
        path: "/tmp/cancelled-takeover",
        status: "ready",
        providerOwnsPath: false,
        environmentProviderId: fixture.record.provider.id,
        environmentProviderPluginId: "test",
        environmentProviderInstanceKey: "original-key",
      });
      fixture.ask();
      await expect.poll(() => create.mock.calls.length).toBe(1);
      const cancelled = cancelProviderEnvironmentCreation(
        harness.deps,
        fixture.thread.id,
      );
      finishCreate();
      await cancelled;
      expect(getEnvironment(harness.db, existing.id)).toMatchObject({
        status: "ready",
        ownerThreadId: null,
        teardownStatus: null,
      });
      expect(remove).not.toHaveBeenCalled();
    }));

  it("retires a cancelled thread's own ready environment after the grace period", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
        async () => ({ status: "removed" }),
      );
      const fixture = setup(harness, {
        remove,
        policy: { retireGraceMs: 60_000 },
      });
      fixture.ask();
      await fixture.settled();
      const own = fixture.row();
      harness.db
        .update(environments)
        .set({ status: "ready" })
        .where(eq(environments.id, own.id))
        .run();
      await cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id);
      const released = getEnvironment(harness.db, own.id);
      expect(released).toMatchObject({
        status: "ready",
        ownerThreadId: null,
        teardownStatus: null,
      });
      expect(released?.retireAt).toBeGreaterThan(Date.now());
      expect(remove).not.toHaveBeenCalled();
      harness.db
        .update(environments)
        .set({ retireAt: Date.now() - 1 })
        .where(eq(environments.id, own.id))
        .run();
      await sweepProviderEnvironment(harness.deps, own.id);
      expect(getEnvironment(harness.db, own.id)?.status).toBe("destroyed");
      expect(remove).toHaveBeenCalledTimes(1);
    }));

  it("keeps the existing cleanup metadata when creation races with another attachment", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn<PluginEnvironmentProviderV1Declaration["remove"]>(
        async () => ({ status: "removed" }),
      );
      const fixture = setup(harness, {
        locate: () => ({ path: "/tmp/existing", reuse: false }),
        create: async () => ({
          status: "created",
          path: "/tmp/existing",
          ownsPath: false,
          resource: { adopted: true },
        }),
        remove,
        policy: { retireGraceMs: 0 },
      });
      const existing = seedEnvironment(harness.deps, {
        projectId: fixture.context.project.id,
        hostId: fixture.host.id,
        path: "/tmp/existing",
        providerOwnsPath: true,
        environmentProviderId: fixture.record.provider.id,
        environmentProviderPluginId: "test",
        environmentProviderInstanceKey: "original-key",
        mergeBaseBranch: "release",
      });
      harness.db
        .update(environments)
        .set({ resource: { original: true } })
        .where(eq(environments.id, existing.id))
        .run();
      fixture.ask();
      await fixture.settled();
      expect(fixture.row()).toMatchObject({
        id: existing.id,
        providerOwnsPath: true,
        resource: { original: true },
        mergeBaseBranch: "release",
        environmentProviderInstanceKey: "original-key",
        environmentProviderSelection: existing.environmentProviderSelection,
      });
      fixture.attach();
      await sweepProviderEnvironment(harness.deps, existing.id);
      expect(remove).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/tmp/existing",
          pathKey: "original-key",
          resource: { original: true },
        }),
      );
    }));
});

describe("worktree adoption cleanup", () => {
  it.each([true, false])(
    "retains the real worktree provider cleanup behavior for owned=%s",
    async (owned) =>
      withTestHarness(async (harness) => {
        const fixture = setup(harness);
        const fake = createFakePluginHost({
          pluginId: "environment-git-worktree",
          experimental_callHostRpc: async ({ method }) => {
            if (method !== "remove")
              throw new Error(`Unexpected host operation: ${method}`);
            return { status: "removed" };
          },
        });
        const module = z
          .object({
            default: z.custom<(bb: BbPluginApi) => Promise<void>>(
              (value) => typeof value === "function",
            ),
          })
          .parse(
            await import(
              new URL(
                "../../../../../plugins/environment-git-worktree/server.ts",
                import.meta.url,
              ).href
            ),
          );
        await module.default(fake.bb);
        const provider =
          fake.harness.registrations.environmentProviders.get("git-worktree");
        if (provider === undefined)
          throw new Error("Missing worktree provider");
        const record = { pluginId: "environment-git-worktree", provider };
        setPluginEnvironmentProviderBridge({
          listEnvironmentProviders: () => [record],
          getEnvironmentProvider: (id) =>
            id === provider.id ? record : undefined,
          invokeProvider: async (_id, _label, run) => ({
            ok: true,
            value: await run(),
          }),
          decisionTimeoutMs: 10_000,
        });
        const existing = seedEnvironment(harness.deps, {
          projectId: fixture.context.project.id,
          hostId: fixture.host.id,
          path: "/tmp/legacy-worktree",
          providerOwnsPath: owned,
          environmentProviderId: "git-worktree",
          environmentProviderPluginId: record.pluginId,
          environmentProviderInstanceKey: "original-key",
          mergeBaseBranch: "release",
        });
        harness.db
          .update(environments)
          .set({
            resource: owned ? null : { adopted: true },
            retireAt: Date.now() - 1,
          })
          .where(eq(environments.id, existing.id))
          .run();
        const placement = await resolveThreadEnvironmentPlacement(
          harness.deps,
          {
            inspectGitCheckout: createGitCheckoutInspector(harness.deps),
            projectId: fixture.context.project.id,
            requestedEnvironment: {
              type: "provider",
              environmentProviderId: "git-worktree",
              machine: { type: "existing", hostId: fixture.host.id },
              inputs: { kind: "existing", path: existing.path },
            },
          },
        );
        expect(placement.environmentId).toBe(existing.id);
        expect(fake.harness.experimental_hostRpcCalls).toHaveLength(0);
        await sweepProviderEnvironment(harness.deps, existing.id);
        expect(getEnvironment(harness.db, existing.id)?.teardownStatus).toBe(
          "removed",
        );
        expect(fake.harness.experimental_hostRpcCalls).toHaveLength(
          owned ? 1 : 0,
        );
        if (owned)
          expect(fake.harness.experimental_hostRpcCalls[0]).toMatchObject({
            method: "remove",
            input: { path: existing.path, pathKey: "original-key" },
          });
      }),
  );
});

it.each([
  { persisted: false, attached: false },
  { persisted: true, attached: false },
  { persisted: false, attached: true },
  { persisted: true, attached: true },
])(
  "bounds ambiguous setup cleanup retries with %j",
  async ({ persisted, attached }) => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, { remove });
      const cancel = vi.fn(async () => ({ status: "unknown" as const }));
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHookCancel: cancel,
      });
      fixture.ask();
      await fixture.settled();
      const row = fixture.row();
      const hookId = `environment:${row.id}:${row.environmentProviderInstanceKey}:setup`;
      if (persisted)
        harness.db
          .insert(environmentHookOperations)
          .values({
            id: hookId,
            operationId: hookId,
            hostId: fixture.host.id,
            path: row.path!,
            kind: "setup",
            startedAt: Date.now() - 60_000,
          })
          .run();
      if (attached) {
        fixture.attach();
        harness.db
          .update(environments)
          .set({ status: persisted ? "ready" : "error", retireAt: Date.now() })
          .where(eq(environments.id, row.id))
          .run();
        harness.db
          .update(threads)
          .set({ status: "error", archivedAt: Date.now() })
          .where(eq(threads.id, fixture.thread.id))
          .run();
        await sweepProviderEnvironment(harness.deps, row.id);
      } else {
        await expect(
          cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
        ).rejects.toThrow(
          "Environment hook outcome is unknown after interruption. Automatic cleanup is blocked; inspect the workspace before recovering it.",
        );
      }
      for (let attempt = 1; attempt <= 5; attempt++) {
        const failed = fixture.row();
        expect(failed.teardownStatus).toBe("failed");
        expect(failed.teardownAttempt).toBe(attempt);
        expect(cancel).toHaveBeenCalledTimes(attempt);
        await sweepProviderLifecycles(harness.deps);
        expect(cancel).toHaveBeenCalledTimes(attempt);
        if (attempt < 5) {
          expect(failed.retireAt).toBe(
            Date.now() + 60_000 * 2 ** (attempt - 1),
          );
          vi.setSystemTime(failed.retireAt!);
          await sweepProviderLifecycles(harness.deps);
        }
      }
      expect(fixture.row()).toMatchObject({
        retireAt: null,
        teardownMessage: expect.stringContaining("Needs recovery"),
      });
      vi.setSystemTime(Date.now() + 86_400_000);
      await sweepProviderLifecycles(harness.deps);
      expect(cancel).toHaveBeenCalledTimes(5);
      expect(remove).not.toHaveBeenCalled();
      if (persisted)
        expect(
          harness.db
            .select()
            .from(environmentHookOperations)
            .where(eq(environmentHookOperations.id, hookId))
            .get()?.finishedAt,
        ).toBeNull();
      const response = await harness.app.request(
        `/api/v1/environments/${row.id}/cleanup`,
        { method: "POST" },
      );
      expect(response.status).toBe(409);
      expect(await response.text()).toContain("--recover");
    });
  },
);

it.each([false, true])(
  "recovers interrupted cleanup only after a clear process inspection (persisted hook=%s)",
  async (persisted) => {
    await withTestHarness(async (harness) => {
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      const fixture = setup(harness, { remove });
      registerTestHostRpcCapture(harness.deps, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        onEnvironmentHookCancel: async () => ({ status: "unknown" }),
      });
      fixture.ask();
      await fixture.settled();
      const row = fixture.row();
      const hookId = `environment:${row.id}:${row.environmentProviderInstanceKey}:setup`;
      if (persisted)
        harness.db
          .insert(environmentHookOperations)
          .values({
            id: hookId,
            operationId: hookId,
            hostId: fixture.host.id,
            path: row.path!,
            kind: "setup",
            startedAt: Date.now() - 60_000,
          })
          .run();
      await expect(
        cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
      ).rejects.toThrow(
        "Environment hook outcome is unknown after interruption. Automatic cleanup is blocked; inspect the workspace before recovering it.",
      );
      harness.db
        .update(threads)
        .set({ status: "idle", archivedAt: Date.now() })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      const unsupported = registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle: async () => {
          throw new Error("Unsupported RPC reached old daemon");
        },
      });
      for (const protocolVersion of [246, 247, 248]) {
        harness.db
          .update(hostDaemonSessions)
          .set({ protocolVersion })
          .where(eq(hostDaemonSessions.id, fixture.session.id))
          .run();
        const response = await harness.app.request(
          `/api/v1/environments/${row.id}/cleanup?recover=true`,
          { method: "POST" },
        );
        expect(response.status).toBe(409);
        expect(await response.text()).toContain("Update this machine");
        expect(unsupported.requests).toHaveLength(0);
        expect(
          harness.deps.hub.getDaemonSessionIdForHost(fixture.host.id),
        ).toBe(fixture.session.id);
        expect(fixture.row().teardownStatus).toBe("failed");
        expect(remove).not.toHaveBeenCalled();
        expect(
          harness.db
            .select()
            .from(environmentHookOperations)
            .where(eq(environmentHookOperations.id, hookId))
            .get()?.finishedAt ?? null,
        ).toBeNull();
      }
      harness.db
        .update(hostDaemonSessions)
        .set({ protocolVersion: fixture.session.protocolVersion })
        .where(eq(hostDaemonSessions.id, fixture.session.id))
        .run();
      for (const inspection of [
        {
          supported: true,
          active: false,
          pids: [123],
          unreadable: [],
          daemonCgroup: null,
        },
        {
          supported: true,
          active: false,
          pids: [],
          unreadable: [
            {
              pid: 456,
              comm: null,
              cmdline: null,
              cgroup: null,
              startTime: null,
            },
          ],
          daemonCgroup: null,
        },
        {
          supported: true,
          active: true,
          pids: [],
          unreadable: [],
          daemonCgroup: null,
        },
        {
          supported: false,
          active: false,
          pids: [],
          unreadable: [],
          daemonCgroup: null,
        },
        {
          supported: true,
          active: false,
          pids: [],
          unreadable: [],
          daemonCgroup: null,
        },
      ]) {
        let teardownRan = false;
        registerHostRpcResponder(harness, {
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          handle: async ({ command }) => {
            if (command.type === "environment.inspect_cleanup")
              return { ok: true, result: inspection };
            if (command.type === "environment.hook.run") {
              teardownRan = true;
              return { ok: true, result: {} };
            }
            throw new Error(`Unexpected RPC: ${command.type}`);
          },
        });
        const response = await harness.app.request(
          `/api/v1/environments/${row.id}/cleanup?recover=true`,
          { method: "POST" },
        );
        const clear =
          inspection.supported &&
          !inspection.active &&
          inspection.pids.length === 0 &&
          inspection.unreadable.length === 0;
        expect(response.status).toBe(clear ? 200 : 409);
        const hook = harness.db
          .select()
          .from(environmentHookOperations)
          .where(eq(environmentHookOperations.id, hookId))
          .get();
        if (clear) {
          expect(hook?.finishedAt).toEqual(expect.any(Number));
          expect(fixture.row().teardownStatus).toBe("removed");
          expect(remove).toHaveBeenCalledOnce();
          expect(teardownRan).toBe(true);
        } else {
          expect(hook?.finishedAt ?? null).toBeNull();
          expect(fixture.row().teardownStatus).toBe("failed");
          expect(remove).not.toHaveBeenCalled();
        }
      }
    });
  },
);

interface UnreadableProcessFixture {
  pid: number;
  comm: string | null;
  cmdline: string | null;
  cgroup: string | null;
  startTime: string | null;
}

const USER_MANAGER: UnreadableProcessFixture = {
  pid: 456,
  comm: "systemd",
  cmdline: "/usr/lib/systemd/systemd --user",
  cgroup: "/user.slice/user-1000.slice/user@1000.service/init.scope",
  startTime: "4731",
};

const DAEMON_CGROUP = "/system.slice/bb-host-daemon.service";

async function recoverWithUnreadable(
  unreadable: UnreadableProcessFixture[],
  options: {
    query?: string;
    daemonCgroup?: string | null;
    pids?: number[];
  },
) {
  return withTestHarness(async (harness) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const fixture = setup(harness, { remove });
    registerTestHostRpcCapture(harness.deps, {
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      onEnvironmentHookCancel: async () => ({ status: "unknown" }),
    });
    fixture.ask();
    await fixture.settled();
    const row = fixture.row();
    const hookId = `environment:${row.id}:${row.environmentProviderInstanceKey}:setup`;
    harness.db
      .insert(environmentHookOperations)
      .values({
        id: hookId,
        operationId: hookId,
        hostId: fixture.host.id,
        path: row.path!,
        kind: "setup",
        startedAt: Date.now() - 60_000,
      })
      .run();
    await expect(
      cancelProviderEnvironmentCreation(harness.deps, fixture.thread.id),
    ).rejects.toThrow("Automatic cleanup is blocked");
    harness.db
      .update(threads)
      .set({ status: "idle", archivedAt: Date.now() })
      .where(eq(threads.id, fixture.thread.id))
      .run();
    const inspection = {
      supported: true,
      active: false,
      pids: options.pids ?? [],
      unreadable,
      daemonCgroup:
        options.daemonCgroup === undefined
          ? DAEMON_CGROUP
          : options.daemonCgroup,
    };
    registerHostRpcResponder(harness, {
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      handle: async ({ command }) => {
        if (command.type === "environment.inspect_cleanup")
          return { ok: true, result: inspection };
        if (command.type === "environment.hook.run")
          return { ok: true, result: {} };
        throw new Error(`Unexpected RPC: ${command.type}`);
      },
    });
    const response = await harness.app.request(
      `/api/v1/environments/${row.id}/cleanup?recover=true${options.query ?? ""}`,
      { method: "POST" },
    );
    const hook = harness.db
      .select()
      .from(environmentHookOperations)
      .where(eq(environmentHookOperations.id, hookId))
      .get();
    return {
      status: response.status,
      text: await response.text(),
      hook,
      teardownStatus: fixture.row().teardownStatus,
      removed: remove.mock.calls.length,
    };
  });
}

describe("recovery with unreadable same-user processes", () => {
  afterEach(() => vi.useRealTimers());

  it("names each unreadable process with its readable facts and the exact acknowledgement", async () => {
    const result = await recoverWithUnreadable([USER_MANAGER], {});
    expect(result.status).toBe(409);
    expect(result.text).toContain("cannot inspect same-user processes");
    expect(result.text).toContain("456");
    expect(result.text).toContain("systemd");
    expect(result.text).toContain("/usr/lib/systemd/systemd --user");
    expect(result.text).toContain(USER_MANAGER.cgroup!);
    expect(result.text).toContain("4731");
    expect(result.text).toContain("--ignore-unreadable 456@4731");
    expect(result.teardownStatus).toBe("failed");
    expect(result.removed).toBe(0);
    expect(result.hook?.finishedAt ?? null).toBeNull();
  });

  it.each(["456@4731", "456"])(
    "recovers once the named unreadable process %s is acknowledged, and records it",
    async (named) => {
      const result = await recoverWithUnreadable([USER_MANAGER], {
        query: `&ignoreUnreadable=${named}`,
      });
      expect(result.status).toBe(200);
      expect(result.teardownStatus).toBe("removed");
      expect(result.removed).toBe(1);
      expect(result.hook?.finishedAt).toEqual(expect.any(Number));
      expect(result.hook?.error).toContain("456");
      expect(result.hook?.error).toContain("systemd");
      expect(result.hook?.error).toContain("4731");
    },
  );

  it.each([
    ["a changed start time", "&ignoreUnreadable=456@9999", "start time"],
    ["only one of two unreadable pids", "&ignoreUnreadable=456", "457"],
  ])("still refuses %s", async (_name, query, mention) => {
    const result = await recoverWithUnreadable(
      [USER_MANAGER, { ...USER_MANAGER, pid: 457, startTime: "4735" }],
      { query },
    );
    expect(result.status).toBe(409);
    expect(result.text).toContain(mention);
    expect(result.teardownStatus).toBe("failed");
    expect(result.removed).toBe(0);
    expect(result.hook?.finishedAt ?? null).toBeNull();
  });

  it("refuses an acknowledgement that names a pid the inspection did not report as unreadable", async () => {
    const result = await recoverWithUnreadable([USER_MANAGER], {
      query: "&ignoreUnreadable=456,999",
    });
    expect(result.status).toBe(409);
    expect(result.text).toContain("pid 999");
    expect(result.teardownStatus).toBe("failed");
    expect(result.removed).toBe(0);
    expect(result.hook?.finishedAt ?? null).toBeNull();
  });

  it("refuses a pinned acknowledgement when the host reports no start time", async () => {
    const result = await recoverWithUnreadable(
      [{ ...USER_MANAGER, startTime: null }],
      { query: "&ignoreUnreadable=456@4731" },
    );
    expect(result.status).toBe(409);
    expect(result.removed).toBe(0);
  });

  it("never acknowledges away a process that is using the workspace", async () => {
    const result = await recoverWithUnreadable([USER_MANAGER], {
      query: "&ignoreUnreadable=456@4731",
      pids: [123],
    });
    expect(result.status).toBe(409);
    expect(result.text).toContain("workspace processes remain");
    expect(result.removed).toBe(0);
  });

  it.each([
    ["outside the daemon cgroup", USER_MANAGER.cgroup, DAEMON_CGROUP, 200],
    [
      "a sibling that only shares the daemon cgroup prefix",
      `${DAEMON_CGROUP}-other`,
      DAEMON_CGROUP,
      200,
    ],
    ["the daemon cgroup itself", DAEMON_CGROUP, DAEMON_CGROUP, 409],
    [
      "a descendant of the daemon cgroup",
      `${DAEMON_CGROUP}/child`,
      DAEMON_CGROUP,
      409,
    ],
    ["an unreadable cgroup", null, DAEMON_CGROUP, 409],
    ["an unknown daemon cgroup", USER_MANAGER.cgroup, null, 409],
  ])(
    "with the opt-in rule on, treats a process in %s correctly",
    async (_name, cgroup, daemonCgroup, expected) => {
      const result = await recoverWithUnreadable(
        [{ ...USER_MANAGER, cgroup }],
        { query: "&unreadableOutsideDaemonCgroup=true", daemonCgroup },
      );
      expect(result.status).toBe(expected);
      expect(result.removed).toBe(expected === 200 ? 1 : 0);
      if (expected === 200) expect(result.hook?.error).toContain("456");
    },
  );

  it("leaves the cgroup rule off by default", async () => {
    const result = await recoverWithUnreadable([USER_MANAGER], {});
    expect(result.status).toBe(409);
  });

  it.each([
    ["without recover", "/cleanup?ignoreUnreadable=456"],
    [
      "a malformed acknowledgement",
      "/cleanup?recover=true&ignoreUnreadable=abc",
    ],
    ["an empty pid", "/cleanup?recover=true&ignoreUnreadable=456,,"],
    ["a duplicate pid", "/cleanup?recover=true&ignoreUnreadable=456,456@1"],
    [
      "the cgroup rule without recover",
      "/cleanup?unreadableOutsideDaemonCgroup=true",
    ],
  ])("rejects %s as an invalid request", async (_name, suffix) => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        `/api/v1/environments/env-missing${suffix}`,
        { method: "POST" },
      );
      expect(response.status).toBe(400);
    });
  });
});

it("withdraws a requested removal once its thread is unarchived", async () => {
  await withTestHarness(async (harness) => {
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const fixture = setup(harness, { remove });
    fixture.ask();
    await fixture.settled();
    const environmentId = fixture.attach();
    harness.db
      .update(threads)
      .set({ environmentId, status: "idle" })
      .where(eq(threads.id, fixture.thread.id))
      .run();
    for (const [method, path] of [
      ["POST", `/api/v1/threads/${fixture.thread.id}/archive-all`],
      ["DELETE", `/api/v1/environments/${environmentId}`],
      ["POST", `/api/v1/threads/${fixture.thread.id}/unarchive`],
    ] as const)
      expect((await harness.app.request(path, { method })).status).toBe(200);
    expect(getEnvironment(harness.db, environmentId)?.teardownStatus).toBe(
      "running",
    );

    await sweepProviderEnvironment(harness.deps, environmentId);

    expect(getEnvironment(harness.db, environmentId)).toMatchObject({
      status: "ready",
      teardownStatus: null,
      retireAt: null,
      path: `/tmp/${fixture.thread.id}`,
    });
    expect(remove).not.toHaveBeenCalled();
  });
});

it("records the removed workspace when its thread is unarchived during removal", async () => {
  await withTestHarness(async (harness) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const remove = vi.fn(async () => {
      await gate;
      return { status: "removed" as const };
    });
    const fixture = setup(harness, {
      policy: { retireGraceMs: 0 },
      remove,
      restore: async () => ({
        status: "created",
        path: "/tmp/restored",
        ownsPath: true,
      }),
    });
    fixture.ask();
    await fixture.settled();
    const environmentId = fixture.attach();
    harness.db
      .update(threads)
      .set({ environmentId, status: "idle" })
      .where(eq(threads.id, fixture.thread.id))
      .run();
    const archive = await harness.app.request(
      `/api/v1/threads/${fixture.thread.id}/archive-all`,
      { method: "POST" },
    );
    expect(archive.status).toBe(200);
    await expect.poll(() => remove.mock.calls.length).toBe(1);
    const unarchive = await harness.app.request(
      `/api/v1/threads/${fixture.thread.id}/unarchive`,
      { method: "POST" },
    );
    expect(unarchive.status).toBe(200);
    release();
    await expect
      .poll(() => getEnvironment(harness.db, environmentId)?.teardownStatus)
      .toBe("removed");

    expect(getEnvironment(harness.db, environmentId)).toMatchObject({
      status: "destroyed",
      path: null,
    });
    const thread = getThread(harness.db, fixture.thread.id)!;
    expect(thread.archivedAt).toBeNull();
    expect(
      toThreadResponseFromThread(harness.deps, { thread })
        .canRestoreEnvironment,
    ).toBe(true);
  });
});
