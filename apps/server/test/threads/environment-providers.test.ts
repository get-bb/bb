import {
  prepareProviderEnvironment,
  resolveProviderOperationContext,
} from "../../src/services/threads/thread-environment-placement.js";
import { cancelProviderEnvironmentCreation } from "../../src/services/environments/environment-engine.js";
import { sweepProviderMachine } from "../../src/services/machines/provider-orchestration.js";
import { stopThreadForCurrentState } from "../../src/services/threads/thread-lifecycle.js";
import { createDeferredPromise } from "@bb/test-helpers";
import { resolveGitCheckoutAvailability } from "../../src/services/environments/provider-availability.js";
import { invalidateEnvironmentProviderMachineAvailability } from "../../src/services/environments/provider-machine-availability.js";
import {
  providerOperations,
  type TestEnvironmentProviderContext,
  type TestProviderDecision,
} from "../helpers/provider-decisions.js";
import {
  countThreads,
  createEnvironment,
  createProjectSource,
  environmentHookOperations,
  ensurePersonalProject,
  environments,
  getEnvironment,
  getHost,
  getNonDestroyedHostByLaunchKey,
  getPreparingEnvironment,
  getThread,
  getThreadStartupContext,
  listEnvironments,
  listProjectSourcesByProjectIds,
  setProjectGitRemoteUrlIfMissing,
  updateHost,
  threads,
  getOwnerUserId,
} from "@bb/db";
import { PERSONAL_PROJECT_ID, type JsonValue } from "@bb/domain";
import type {
  PluginDispatchEnvironmentIntent,
  PluginEnvironmentValidateDecision,
  PluginHookName,
} from "@get-bb/plugin-sdk";
import type { PluginMachineProviderCreateContext } from "@get-bb/plugin-sdk/machine-provider";
import {
  validatePluginEnvironmentProviderDeclaration,
  validatePluginMachineProviderDeclaration,
  type PluginEnvironmentProviderV1Declaration,
  type PluginEnvironmentProviderV1ValidateContext,
} from "@get-bb/plugin-sdk/internal/host-policy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvironmentProviders } from "@get-bb/plugin/environment-providers";
import { definePlugin } from "@get-bb/plugin/server";
import { installServiceEntry } from "../helpers/service-reader.js";
import * as v from "valibot";
import { z } from "zod";
import { ApiError } from "../../src/errors.js";
import { eq } from "drizzle-orm";
import { reportEnvironmentHookProgress } from "../../src/services/environments/environment-hooks.js";
import {
  listEnvironmentProviders,
  setPluginEnvironmentProviderBridge,
  type PluginEnvironmentCompositionRecord,
  type PluginEnvironmentProviderRecord,
} from "../../src/services/plugins/plugin-environment-provider-registry.js";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import { advanceThreadProvisioning } from "../../src/services/threads/thread-provisioning.js";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import {
  recheckEnvironmentProviderCreations,
  scheduleEnvironmentProvisioning,
  scheduledEnvironmentProviderAskCount,
} from "../../src/services/threads/thread-environment-providers.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import {
  listThreadProvisionSchedules,
  clearAllThreadProvisionSchedules,
  getThreadProvisionContext,
} from "../../src/services/threads/thread-startup-store.js";
import {
  registerTestHostRpcCapture,
  listQueuedCommands,
  listQueuedThreadCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { installFakeGitWorktreeProvider } from "../helpers/environment-provider.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const WORKSPACE_PATH = "/tmp/environment-providers-project";
const PLUGIN_ID = "sandbox";
const PROVIDER_ID = "container";

interface FakeTarget {
  id?: string;
  remove?: PluginEnvironmentProviderV1Declaration["remove"];
  provision: (
    context: TestEnvironmentProviderContext,
  ) => TestProviderDecision | Promise<TestProviderDecision>;
  requiresProjectCheckout?: boolean;
  requiresGitCheckout?: boolean;
  requiresGitRemote?: boolean;
  requiresProjectless?: boolean;
  inputs?: z.ZodType;
  validate?: (
    context: PluginEnvironmentProviderV1ValidateContext,
  ) =>
    | PluginEnvironmentValidateDecision
    | Promise<PluginEnvironmentValidateDecision>;
  availability?: PluginEnvironmentProviderV1Declaration["availability"];
  locate?: PluginEnvironmentProviderV1Declaration["locate"];
}

const CONTAINER_INPUTS = z.object({
  image: z.string().min(1),
  cpus: z.number().int().positive().default(2),
});

function installTargets(
  fakes: FakeTarget[],
  compositions: PluginEnvironmentCompositionRecord[] = [],
): void {
  const records: PluginEnvironmentProviderRecord[] = fakes.map((fake) => ({
    pluginId: PLUGIN_ID,
    provider: validatePluginEnvironmentProviderDeclaration({
      id: fake.id ?? PROVIDER_ID,
      displayName: "Fake container",
      description: "Prepare a workspace for this thread.",
      icon: "Folder",
      requires: {
        projectCheckout: fake.requiresProjectCheckout ?? false,
        gitCheckout: fake.requiresGitCheckout ?? false,
        gitRemote: fake.requiresGitRemote ?? false,
        projectless: fake.requiresProjectless ?? false,
      },
      ...(fake.inputs === undefined ? {} : { inputs: fake.inputs }),
      ...(fake.validate === undefined ? {} : { validate: fake.validate }),
      ...(fake.availability === undefined
        ? {}
        : { availability: fake.availability }),
      ...(fake.locate === undefined ? {} : { locate: fake.locate }),
      ...providerOperations(fake.provision),
      ...(fake.remove === undefined ? {} : { remove: fake.remove }),
    }),
  }));
  setPluginEnvironmentProviderBridge({
    listEnvironmentCompositions: () => compositions,
    listEnvironmentProviders: () => records,
    getEnvironmentProvider: (id) =>
      records.find((record) => record.provider.id === id),
    invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
}

function installTarget(fake: FakeTarget | null): void {
  installTargets(fake === null ? [] : [fake]);
}

function installEnvironmentIntentProbe(): PluginDispatchEnvironmentIntent[] {
  const environmentIntents: PluginDispatchEnvironmentIntent[] = [];
  const registry: {
    [K in PluginHookName]: PluginHookRegistration<K>[];
  } = { "message.dispatch": [], "thread.delete_finalize": [] };
  registry["message.dispatch"].push({
    pluginId: "observer",
    handler: (context) => {
      if (context.environmentIntent !== null)
        environmentIntents.push(context.environmentIntent);
      return { action: "proceed" } as const;
    },
  });
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: async (_pluginId, _label, run) => ({
      ok: true,
      value: await run(),
    }),
    decisionTimeoutMs: 10_000,
    isLoadingPlugins: () => false,
  });
  return environmentIntents;
}

afterEach(() => {
  clearAllThreadProvisionSchedules();
  setPluginEnvironmentProviderBridge(undefined);
  setPluginMachineProviderBridge(undefined);
  setPluginHookProvider(undefined);
});

function seedTargetFixture(
  harness: TestAppHarness,
  hostId: string,
  args: { environmentProviderId?: string } = {},
) {
  const { host, session } = seedHostSession(harness.deps, { id: hostId });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: WORKSPACE_PATH,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: WORKSPACE_PATH,
    ...(args.environmentProviderId === undefined
      ? {}
      : {
          environmentProviderId: args.environmentProviderId,
          environmentProviderPluginId: PLUGIN_ID,
        }),
  });
  return { environment, host, project, session };
}

describe("machine and environment provider composition", () => {
  function installCompositionMachine(
    create: (
      context: PluginMachineProviderCreateContext,
    ) => Promise<
      | { status: "created"; name: string; resource: Record<string, never> }
      | { status: "failed"; message: string }
    >,
    inputs?: z.ZodType,
  ): void {
    const machine = {
      pluginId: "cloud",
      provider: validatePluginMachineProviderDeclaration({
        description: "Provision a test machine.",
        icon: "Terminal",
        id: "test-machine",
        displayName: "Test machine",
        ...(inputs === undefined ? {} : { inputs }),
        create,
        reconcileCleanup: async () => ({ status: "removed" as const }),
        remove: async () => ({ status: "removed" as const }),
      }),
    };
    setPluginMachineProviderBridge({
      listMachineProviders: () => [machine],
      getMachineProvider: (id) =>
        id === machine.provider.id ? machine : undefined,
      invokeProvider: async (_pluginId, _label, run) => ({
        ok: true,
        value: await run(),
      }),
      decisionTimeoutMs: 10_000,
    });
    installTargets(
      [
        {
          id: "project-checkout",
          requiresProjectCheckout: true,
          provision: () => ({ action: "wait", reason: "Waiting" }),
        },
      ],
      [
        {
          pluginId: "cloud",
          composition: {
            id: "test-sandbox",
            displayName: "Test sandbox",
            description: "Prepare a workspace for this thread.",
            icon: "Cloud",
            machineProviderId: "test-machine",
            environmentProviderId: "project-checkout",
          },
        },
      ],
    );
  }

  it("shows a machine bootstrap failure in the provisioning transcript", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "composition-bootstrap-failure",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        "https://example.test/project.git",
      );
      const message =
        "Machine bootstrap command failed:\nbb-machine-install: 9: node: not found\nbb-machine-install: 9: curl: not found";
      installCompositionMachine(async ({ report }) => {
        report.step("Bootstrapping machine");
        report.log("bb-machine-install: 9: node: not found\n");
        report.log("bb-machine-install: 9: curl: not found\n");
        return { status: "failed", message };
      });

      const thread = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "provider",
          environmentProviderId: "test-sandbox",
          inputs: null,
        },
        projectId: project.id,
        input: textInput("Create it"),
        origin: "app",
        providerId: "codex",
        model: "requested-model",
        startedOnBehalfOf: null,
      });

      await expect
        .poll(() => getThread(harness.db, thread.id)?.status, {
          timeout: 5_000,
        })
        .toBe("error");
      const entries = provisioningEvents(harness, thread.id).flatMap(
        (event) => event.entries,
      );
      expect(entries).toContainEqual(
        expect.objectContaining({
          key: expect.stringMatching(/^provider-step-1-/u),
          text: "Bootstrapping machine",
        }),
      );
      expect(entries).toContainEqual(
        expect.objectContaining({
          key: expect.stringMatching(/^provider-output-1-/u),
          text: `${message}\n`,
        }),
      );
      expect(provisioningEvents(harness, thread.id).at(-1)?.status).toBe(
        "failed",
      );
    });
  });

  it("validates composition machine inputs and passes the parsed value to create", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "composition-inputs",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        "https://example.test/project.git",
      );
      const create = vi.fn(
        async (_context: PluginMachineProviderCreateContext) => ({
          status: "failed" as const,
          message: "Observed inputs",
        }),
      );
      installCompositionMachine(
        create,
        z.object({ imageId: z.string().trim().min(1) }),
      );

      await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "provider",
          environmentProviderId: "test-sandbox",
          machine: {
            type: "new",
            machineProviderId: "test-machine",
            inputs: { imageId: "  im-custom  " },
          },
          inputs: null,
        },
        projectId: project.id,
        input: textInput("Create it"),
        origin: "app",
        providerId: "codex",
        model: "requested-model",
        startedOnBehalfOf: null,
      });
      await expect
        .poll(() => create.mock.calls[0]?.[0].inputs)
        .toEqual({ imageId: "im-custom" });
    });
  });

  it("refuses a composition request with the wrong machine provider before allocating", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "composition-wrong",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        "https://example.test/project.git",
      );
      const create = vi.fn(async () => ({
        status: "created" as const,
        name: "Test machine",
        resource: {},
      }));
      installCompositionMachine(create);

      await expect(
        createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: {
            type: "provider",
            environmentProviderId: "test-sandbox",
            machine: {
              type: "new",
              machineProviderId: "other-machine",
              inputs: null,
            },
            inputs: null,
          },
          projectId: project.id,
          input: textInput("Do not allocate"),
          origin: "app",
          providerId: "codex",
          model: "requested-model",
          startedOnBehalfOf: null,
        }),
      ).rejects.toThrow("must select that provider");
      expect(create).not.toHaveBeenCalled();
    });
  });

  it("creates the environment before its machine and cleans up after machine failure", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "composition-environment-first",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        "https://example.test/project.git",
      );
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const machine = {
        pluginId: "cloud",
        provider: validatePluginMachineProviderDeclaration({
          description: "Provision a test machine.",
          icon: "Terminal",
          id: "test-machine",
          displayName: "Test machine",
          create: async ({ report }: PluginMachineProviderCreateContext) => {
            report.step("Booting cloud machine");
            report.log("Allocating VM\n");
            started.resolve();
            await release.promise;
            return {
              status: "failed" as const,
              message: "Cloud quota exceeded",
            };
          },
          reconcileCleanup: async () => ({ status: "removed" }),
          remove: async () => ({ status: "removed" }),
        }),
      };
      setPluginMachineProviderBridge({
        listMachineProviders: () => [machine],
        getMachineProvider: (id) =>
          id === machine.provider.id ? machine : undefined,
        invokeProvider: async (_pluginId, _label, run) => ({
          ok: true,
          value: await run(),
        }),
        decisionTimeoutMs: 10_000,
      });
      installTargets(
        [
          {
            id: "project-checkout",
            requiresProjectCheckout: true,
            provision: () => {
              throw new Error(
                "Environment provider started before the machine",
              );
            },
          },
        ],
        [
          {
            pluginId: "cloud",
            composition: {
              id: "test-sandbox",
              displayName: "Test sandbox",
              description: "Prepare a workspace for this thread.",
              icon: "Cloud",
              machineProviderId: "test-machine",
              environmentProviderId: "project-checkout",
            },
          },
        ],
      );

      const thread = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "provider",
          environmentProviderId: "test-sandbox",
          inputs: null,
        },
        projectId: project.id,
        input: textInput("Create it"),
        origin: "app",
        providerId: "codex",
        model: "requested-model",
        startedOnBehalfOf: null,
      });

      await started.promise;
      await expect
        .poll(() => getPreparingEnvironment(harness.db, thread.id))
        .toMatchObject({
          status: "creating",
          statusMessage: "Booting cloud machine",
        });
      expect(blockEntries(harness, thread.id)).toContainEqual([
        "output",
        expect.stringContaining("Allocating VM"),
      ]);
      const machineHost = getNonDestroyedHostByLaunchKey(harness.db, thread.id);
      expect(machineHost).toMatchObject({
        phase: "creating",
        statusMessage: "Booting cloud machine",
      });
      const environment = getPreparingEnvironment(harness.db, thread.id);
      expect(environment?.hostId).toBe(machineHost?.id);
      if (environment === null)
        throw new Error("Missing preparing environment");
      const destroyed = createDeferredPromise<void>();
      const socket = {
        close() {},
        send() {
          if (
            getEnvironment(harness.db, environment.id)?.status === "destroyed"
          )
            destroyed.resolve();
        },
      };
      harness.hub.subscribe(socket, {
        kind: "environment-detail",
        environmentId: environment.id,
      });
      try {
        release.resolve();
        await destroyed.promise;
        expect(getPreparingEnvironment(harness.db, thread.id)).toMatchObject({
          status: "destroyed",
          statusMessage: "Cloud quota exceeded",
        });
      } finally {
        harness.hub.unregisterClient(socket);
      }
    });
  });
});

function createTargetThread(
  harness: TestAppHarness,
  args: {
    projectId: string;
    inputs?: JsonValue | null;
    hostId?: string | null;
    model?: string | undefined;
    environmentProviderId?: string;
  },
) {
  const model = "model" in args ? args.model : "requested-model";
  const source =
    listProjectSourcesByProjectIds(harness.db, [args.projectId]).find(
      (projectSource) => projectSource.isDefault,
    ) ?? null;
  const sourceHostId = source?.type === "local_path" ? source.hostId : null;
  const hostId = args.hostId ?? sourceHostId ?? "host-1";
  return createThreadFromRequest(harness.deps, {
    createdByUserId: getOwnerUserId(harness.db),
    environment: {
      type: "provider",
      environmentProviderId: args.environmentProviderId ?? PROVIDER_ID,
      machine: { type: "existing", hostId },
      inputs: args.inputs ?? null,
    },
    input: textInput("Do the thing"),
    origin: "app",
    projectId: args.projectId,
    providerId: "codex",
    ...(model !== undefined ? { model } : {}),
    startedOnBehalfOf: null,
  });
}

function provisioningEvents(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "system/thread-provisioning")
    .map(
      (event) =>
        JSON.parse(event.data) as {
          status: string;
          environmentId: string | null;
          entries: Array<{ type: string; key: string; text: string }>;
        },
    );
}

function blockEntries(harness: TestAppHarness, threadId: string) {
  return provisioningEvents(harness, threadId).flatMap((event) =>
    event.entries.map((entry) => [entry.type, entry.text] as const),
  );
}

const locateWorkspace = () => ({ path: WORKSPACE_PATH, reuse: false });

function readyAt(host: { id: string }): TestProviderDecision {
  return {
    action: "ready",
    environment: {
      type: "host",
      hostId: host.id,
      path: WORKSPACE_PATH,
    },
  };
}

describe("shared machine preparation retention", () => {
  it.each([
    ["archive", false],
    ["delete-project", false],
    ["archive", true],
    ["delete-project", true],
  ] as const)(
    "retains unfinished work during %s (scheduled: %s)",
    async (action, scheduled) => {
      await withTestHarness(async (harness) => {
        const { host, project, environment } = seedTargetFixture(
          harness,
          "shared-machine",
        );
        const owner = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const otherProject = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        }).project;
        const remove = vi.fn(async () => ({ status: "removed" as const }));
        const machine = {
          pluginId: "cloud",
          provider: validatePluginMachineProviderDeclaration({
            id: "test-machine",
            displayName: "Test machine",
            description: "Test machine",
            icon: "Terminal",
            ephemeral: true,
            create: async () => {
              throw new Error("Unexpected machine allocation");
            },
            reconcileCleanup: async () => ({ status: "removed" }),
            remove,
          }),
        };
        setPluginMachineProviderBridge({
          listMachineProviders: () => [machine],
          getMachineProvider: (id) =>
            id === machine.provider.id ? machine : undefined,
          invokeProvider: async (_pluginId, _label, run) => ({
            ok: true,
            value: await run(),
          }),
          decisionTimeoutMs: 10000,
        });
        updateHost(harness.db, harness.hub, host.id, {
          type: "ephemeral",
          machineProviderId: machine.provider.id,
          launchKey: owner.id,
          resource: {},
        });
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        installTarget({
          provision: async () => {
            entered.resolve();
            await release.promise;
            return { action: "reject", message: "Setup failed" };
          },
        });
        let nextThreadId: string | null = null;
        try {
          const next = await createThreadFromRequest(harness.deps, {
            createdByUserId: getOwnerUserId(harness.db),
            projectId: otherProject.id,
            environment: {
              type: "provider",
              environmentProviderId: PROVIDER_ID,
              machine: { type: "existing", hostId: host.id },
              inputs: null,
            },
            input: textInput("Prepare shared workspace"),
            providerId: "codex",
            model: "requested-model",
            origin: "app",
            startedOnBehalfOf: null,
            ...(scheduled ? { sendAt: Date.now() + 60000 } : {}),
          });
          nextThreadId = next.id;
          if (!scheduled) await entered.promise;
          expect(getThread(harness.db, next.id)).toMatchObject({
            environmentId: null,
            status: scheduled ? "pending" : "starting",
          });
          const response = await harness.app.request(
            action === "archive"
              ? `/api/v1/threads/${owner.id}/archive-all`
              : `/api/v1/projects/${project.id}`,
            { method: action === "archive" ? "POST" : "DELETE" },
          );
          expect(response.status).toBe(200);
          await sweepProviderMachine(harness.deps, host.id);
          expect(remove).not.toHaveBeenCalled();
          expect(getHost(harness.db, host.id)?.phase).toBe("active");
          if (scheduled) {
            const cancelled = await harness.app.request(
              `/api/v1/threads/${next.id}/archive-all`,
              { method: "POST" },
            );
            expect(cancelled.status).toBe(200);
          } else {
            expect(getPreparingEnvironment(harness.db, next.id)?.status).toBe(
              "creating",
            );
            release.resolve();
            await expect
              .poll(() => getThread(harness.db, next.id)?.status)
              .toBe("error");
            await expect
              .poll(
                () =>
                  getPreparingEnvironment(harness.db, next.id)?.teardownStatus,
              )
              .toBe("removed");
          }
          await sweepProviderMachine(harness.deps, host.id);
          expect(remove).toHaveBeenCalledTimes(1);
          expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
        } finally {
          release.resolve();
          if (nextThreadId !== null)
            await cancelProviderEnvironmentCreation(harness.deps, nextThreadId);
        }
      });
    },
  );

  it("rechecks removal after resolving a preparation context", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedTargetFixture(
        harness,
        "removing-before-reservation",
      );
      const provision = vi.fn(() => readyAt(host));
      installTarget({ provision });
      const record = listEnvironmentProviders()[0];
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status: "starting",
      });
      const context = await resolveProviderOperationContext(
        harness.deps,
        thread,
        {
          type: "provider",
          environmentProviderId: PROVIDER_ID,
          machine: { type: "existing", hostId: host.id },
          inputs: null,
          selectionResolved: true,
        },
        record,
      );
      if (context === null) throw new Error("Missing preparation context");
      updateHost(harness.db, harness.hub, host.id, { phase: "removing" });
      expect(() =>
        prepareProviderEnvironment(harness.deps, record, context),
      ).toThrow(/remov/i);
      expect(getPreparingEnvironment(harness.db, thread.id)).toBeNull();
      expect(provision).not.toHaveBeenCalled();
    });
  });

  it("rejects a stale selection when removal wins during validation", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedTargetFixture(
        harness,
        "removing-after-validation",
      );
      const entered = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const provision = vi.fn(() => readyAt(host));
      installTarget({
        provision,
        validate: async () => {
          entered.resolve();
          await release.promise;
          return { action: "accept" };
        },
      });
      const creating = createTargetThread(harness, {
        hostId: host.id,
        projectId: project.id,
      });
      const rejected = expect(creating).rejects.toThrow(/remov/i);
      try {
        await entered.promise;
        updateHost(harness.db, harness.hub, host.id, { phase: "removing" });
      } finally {
        release.resolve();
      }
      await rejected;
      expect(provision).not.toHaveBeenCalled();
      expect(
        listEnvironments(harness.db, { hostId: host.id }).filter(
          (row) => row.ownerThreadId !== null,
        ),
      ).toEqual([]);
    });
  });
});

describe("environment providers are asked inside provisioning", () => {
  it("refuses placement on a machine being removed", async () => {
    await withTestHarness(async (harness) => {
      installTarget({ provision: () => ({ action: "wait", reason: "…" }) });
      const { host, project } = seedTargetFixture(
        harness,
        "host-being-removed",
      );
      updateHost(harness.db, harness.hub, host.id, { phase: "removing" });

      await expect(
        createTargetThread(harness, {
          projectId: project.id,
          hostId: host.id,
        }),
      ).rejects.toThrow("Machine removal has begun");
    });
  });

  it("shares a projectless parent's personal workspace when no environment flags are supplied", async () => {
    await withTestHarness(async (harness) => {
      installTargets([
        {
          id: "personal-workspace",
          provision: () => ({
            action: "wait",
            reason: "Preparing personal workspace",
          }),
          requiresProjectless: true,
        },
      ]);
      const { host } = seedHostSession(harness.deps, {
        id: "host-projectless-child",
      });
      seedPrimaryHost(harness.deps, host.id);
      ensurePersonalProject(harness.db);
      const parentEnvironment = createEnvironment(harness.db, harness.hub, {
        providerOwnsPath: true,
        hostId: host.id,
        projectId: PERSONAL_PROJECT_ID,
        path: "/tmp/projectless-parent",
        status: "ready",
        environmentProvider: {
          environmentProviderId: "personal-workspace",
          instanceKey: null,
          selection: {
            machine: { type: "existing", hostId: host.id },
            inputs: null,
          },
        },
      });
      const parent = seedThread(harness.deps, {
        environmentId: parentEnvironment.id,
        projectId: PERSONAL_PROJECT_ID,
        status: "idle",
      });

      const child = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: { type: "project-default" },
        input: textInput("Do the thing"),
        origin: "cli",
        parentThreadId: parent.id,
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        model: "requested-model",
        startedOnBehalfOf: null,
      });

      expect(
        getThreadProvisionContext(harness.db, child.id)?.request
          .environmentIntent,
      ).toEqual({
        type: "reuse",
        environmentId: parentEnvironment.id,
      });
    });
  });

  it.each([
    { type: "project-default" as const },
    {
      type: "host" as const,
      workspace: { type: "personal" as const },
    },
    {
      type: "provider" as const,
      environmentProviderId: "personal-workspace",
      machine: {
        type: "existing" as const,
        hostId: "host-attached-personal-parent",
      },
      inputs: null,
    },
  ])(
    "shares an attached-directory parent's environment with a $type child",
    async (environment) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps, {
          id: "host-attached-personal-parent",
        });
        seedPrimaryHost(harness.deps, host.id);
        ensurePersonalProject(harness.db);
        const attachedEnvironment = createEnvironment(harness.db, harness.hub, {
          hostId: host.id,
          projectId: PERSONAL_PROJECT_ID,
          path: "/tmp/attached-personal-parent",
          providerOwnsPath: false,
          status: "ready",
          environmentProvider: null,
        });
        const parent = seedThread(harness.deps, {
          environmentId: attachedEnvironment.id,
          projectId: PERSONAL_PROJECT_ID,
          status: "idle",
        });

        const child = await createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment,
          input: textInput("Start child"),
          origin: "cli",
          parentThreadId: parent.id,
          projectId: PERSONAL_PROJECT_ID,
          providerId: "codex",
          model: "requested-model",
          startedOnBehalfOf: null,
        });

        expect(getThread(harness.db, child.id)).toMatchObject({
          environmentId: attachedEnvironment.id,
          parentThreadId: parent.id,
        });
      });
    },
  );

  it("rejects a standard project thread that reuses a personal workspace", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-standard-reuses-personal",
      });
      ensurePersonalProject(harness.db);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const personalWorkspace = createEnvironment(harness.db, harness.hub, {
        hostId: host.id,
        projectId: PERSONAL_PROJECT_ID,
        path: "/tmp/personal-workspace-reused-by-standard",
        providerOwnsPath: true,
        status: "ready",
        environmentProvider: {
          environmentProviderId: "personal-workspace",
          instanceKey: null,
          selection: {
            machine: { type: "existing", hostId: host.id },
            inputs: null,
          },
        },
      });

      await expect(
        createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: { type: "reuse", environmentId: personalWorkspace.id },
          input: textInput("Reuse a personal workspace"),
          origin: "cli",
          projectId: project.id,
          providerId: "codex",
          model: "requested-model",
          startedOnBehalfOf: null,
        }),
      ).rejects.toMatchObject({
        body: { message: "Environment belongs to a different project" },
        status: 409,
      });
    });
  });

  it("opens the workspace-setup block and parks the thread starting on a wait", async () => {
    await withTestHarness(async (harness) => {
      const contexts: TestEnvironmentProviderContext[] = [];
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: (context) => {
          contexts.push(context);
          return { action: "wait", reason: "Starting container…" };
        },
      });
      const { project } = seedTargetFixture(harness, "host-target-wait");
      const created = await createTargetThread(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });

      await vi.waitFor(() => {
        expect(blockEntries(harness, created.id)).toContainEqual([
          "step",
          "Starting container…",
        ]);
      });
      const thread = getThread(harness.db, created.id);
      expect(thread?.status).toBe("starting");
      expect(thread?.environmentId).toBeNull();
      expect(contexts.length).toBeGreaterThanOrEqual(1);
      expect(contexts[0]?.thread.id).toBe(created.id);
      expect(contexts[0]?.inputs).toEqual({ image: "img", cpus: 2 });
      const entries = blockEntries(harness, created.id);
      expect(entries[0]).toEqual(["step", "Preparing Fake container…"]);
      expect(
        provisioningEvents(harness, created.id).every(
          (event) => event.status === "active",
        ),
      ).toBe(true);
      expect(scheduledEnvironmentProviderAskCount()).toBe(1);
    });
  });

  it("passes transformed inputs to create without parsing them twice", async () => {
    await withTestHarness(async (harness) => {
      const inputs: JsonValue[] = [];
      installTarget({
        inputs: z.string().transform(Number),
        provision: (context) => {
          inputs.push(context.inputs);
          return { action: "wait", reason: "Starting container…" };
        },
      });
      const { project } = seedTargetFixture(
        harness,
        "host-target-transformed-inputs",
      );
      await createTargetThread(harness, {
        projectId: project.id,
        inputs: "2",
      });

      await expect.poll(() => inputs.length).toBeGreaterThan(0);
      expect(new Set(inputs)).toEqual(new Set([2]));
    });
  });

  it("attaches the provisioning environment before provider-owned setup completes", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-provider-setup",
      );
      const producedPath = "/tmp/environment-providers-owned-setup";
      const hooks: Array<{ kind: string; path: string }> = [];
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        onEnvironmentHook: async (command) => {
          hooks.push({ kind: command.kind, path: command.path });
          reportEnvironmentHookProgress(harness.deps, host.id, {
            type: "environment.hook.progress",
            operationId: command.operationId,
            entry: {
              type: "step",
              key: "setup-started",
              text: "Running .bb-env-setup.sh",
              status: "started",
              startedAt: 1,
              metadata: null,
            },
          });
        },
      });
      installTarget({
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            mergeBaseBranch: "origin/main",
            ownsPath: true,
            path: producedPath,
          },
        }),
      });

      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) => candidate.command.type === "environment.attach",
      );
      if (queued.command.type !== "environment.attach") {
        throw new Error("Expected environment.attach command");
      }
      const environmentId = queued.command.environmentId;

      const thread = getThread(harness.db, created.id);
      expect(thread?.environmentId).toBe(environmentId);
      expect(getEnvironment(harness.db, environmentId)).toMatchObject({
        hostId: host.id,
        mergeBaseBranch: "origin/main",
        path: producedPath,
        providerOwnsPath: true,
        status: "provisioning",
      });
      expect(queued.command).toMatchObject({ path: producedPath });
      expect(hooks).toEqual([{ kind: "setup", path: producedPath }]);
      expect(
        provisioningEvents(harness, created.id).flatMap((event) =>
          event.entries.map((entry) => entry.key),
        ),
      ).toContain("setup-started");

      await reportQueuedCommandSuccess(harness, queued, {
        branchName: "feature/provider-setup",
        defaultBranch: "main",
        isGitRepo: true,
        isWorktree: true,
        path: producedPath,
      });
      await vi.waitFor(() => {
        expect(getEnvironment(harness.db, environmentId)?.status).toBe("ready");
      });
    });
  });

  it("keeps the attached environment for diagnosis when provider-owned setup fails", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-provider-setup-failure",
      );
      const producedPath = "/tmp/environment-providers-setup-failure";
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        onEnvironmentHook: async () => {
          throw new Error(".bb-env-setup.sh failed with exit code 7");
        },
      });
      installTarget({
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: producedPath,
          },
        }),
      });

      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() =>
        expect(getThread(harness.db, created.id)?.status).toBe("error"),
      );
      const environmentId = getThread(harness.db, created.id)?.environmentId;
      if (environmentId == null) throw new Error("Expected an environment");
      expect(
        harness.db
          .select()
          .from(environmentHookOperations)
          .where(
            eq(
              environmentHookOperations.id,
              `environment:${environmentId}:${getEnvironment(harness.db, environmentId)?.environmentProviderInstanceKey}:setup`,
            ),
          )
          .get(),
      ).toMatchObject({
        finishedAt: expect.any(Number),
        error: ".bb-env-setup.sh failed with exit code 7",
      });
      expect(listQueuedCommands(harness, "environment.attach")).toEqual([]);
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)).toMatchObject({
          environmentId,
          status: "error",
        });
        expect(getEnvironment(harness.db, environmentId)).toMatchObject({
          path: producedPath,
          status: "error",
        });
      });
    });
  });

  it("attaches a ready answer through placement and tells the hook the environment intent", async () => {
    await withTestHarness(async (harness) => {
      const environmentIntents = installEnvironmentIntentProbe();
      const { environment, host, project, session } = seedTargetFixture(
        harness,
        "host-target-ready",
        { environmentProviderId: PROVIDER_ID },
      );
      let ownerThreadId: string | null = null;
      const refreshAssignments: Array<{
        preparationAttached: boolean;
        thread: string | null;
      }> = [];
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        onInspectGitCheckout: () => {
          if (ownerThreadId === null) return;
          refreshAssignments.push({
            preparationAttached:
              getPreparingEnvironment(harness.db, ownerThreadId) === null,
            thread: getThread(harness.db, ownerThreadId)?.environmentId ?? null,
          });
        },
      });
      installTarget({
        locate: locateWorkspace,
        inputs: CONTAINER_INPUTS,
        provision: (context) => {
          ownerThreadId = context.thread.id;
          return readyAt(host);
        },
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
        inputs: { image: "img", cpus: 4 },
      });

      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.environmentId).toBe(
          environment.id,
        );
      });
      expect(refreshAssignments).toEqual([
        { preparationAttached: false, thread: null },
      ]);
      expect(getPreparingEnvironment(harness.db, created.id)).toBeNull();
      expect(getThread(harness.db, created.id)?.environmentId).toBe(
        environment.id,
      );
      expect(getThread(harness.db, created.id)?.status).toBe("starting");
      expect(environmentIntents).toEqual([
        {
          kind: "provider",
          environmentProviderId: PROVIDER_ID,
          machine: { type: "existing", hostId: host.id },
          inputs: { image: "img", cpus: 4 },
        },
      ]);
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
    });
  });

  it("re-asks on recheck and streams steps and output into the block", async () => {
    await withTestHarness(async (harness) => {
      let ask = 0;
      const cloning = createDeferredPromise<void>();
      const ready = createDeferredPromise<void>();
      const { environment, host, project } = seedTargetFixture(
        harness,
        "host-target-recheck",
        { environmentProviderId: PROVIDER_ID },
      );
      installTarget({
        locate: locateWorkspace,
        provision: async () => {
          ask += 1;
          if (ask === 1) {
            return { action: "wait", reason: "Starting container…" };
          }
          if (ask === 2) {
            await cloning.promise;
            return {
              action: "wait",
              reason: "Cloning repository…",
              log: "cloned 100 objects",
            };
          }
          await ready.promise;
          return { ...readyAt(host), log: "scripts/setup.sh: done" };
        },
      });
      try {
        const created = await createTargetThread(harness, {
          projectId: project.id,
        });
        await vi.waitFor(() => {
          expect(blockEntries(harness, created.id)).toContainEqual([
            "step",
            "Starting container…",
          ]);
        });

        cloning.resolve();
        recheckEnvironmentProviderCreations(harness.deps, PLUGIN_ID);
        await vi.waitFor(() => {
          expect(blockEntries(harness, created.id)).toContainEqual([
            "output",
            "cloned 100 objects",
          ]);
        });
        ready.resolve();
        recheckEnvironmentProviderCreations(harness.deps, PLUGIN_ID);
        await vi.waitFor(() => {
          expect(getThread(harness.db, created.id)?.environmentId).toBe(
            environment.id,
          );
        });

        const entries = blockEntries(harness, created.id);
        const targetEntries = entries.filter(
          ([, text]) =>
            text.includes("container") ||
            text.includes("repository") ||
            text.includes("cloned") ||
            text.includes("setup.sh"),
        );
        expect(targetEntries).toEqual([
          ["step", "Preparing Fake container…"],
          ["step", "Preparing Fake container…"],
          ["step", "Starting container…"],
          ["output", "cloned 100 objects"],
          ["step", "Starting container…"],
          ["step", "Cloning repository…"],
          ["output", "scripts/setup.sh: done"],
          ["step", "Cloning repository…"],
        ]);
        expect(scheduledEnvironmentProviderAskCount()).toBe(0);
      } finally {
        cloning.resolve();
        ready.resolve();
      }
    });
  });

  it("preserves a creation recheck that overlaps an in-flight provisioning advance", async () => {
    await withTestHarness(async (harness) => {
      const createReady = createDeferredPromise<void>();
      const firstAdvanceFinished = createDeferredPromise<void>();
      const releaseFirstAdvance = createDeferredPromise<void>();
      const { environment, host, project } = seedTargetFixture(
        harness,
        "host-target-overlapping-recheck",
        { environmentProviderId: PROVIDER_ID },
      );
      installTarget({
        locate: locateWorkspace,
        provision: async () => {
          await createReady.promise;
          return readyAt(host);
        },
      });

      let pendingAdvance: Promise<void> | null = null;
      let coalescedAdvanceCount = 0;
      harness.deps.lifecycleDedupers.threadProvisionAdvance = {
        run(_threadId, task) {
          if (pendingAdvance !== null) {
            coalescedAdvanceCount += 1;
            return pendingAdvance;
          }
          const started = (async () => {
            await task();
            firstAdvanceFinished.resolve();
            await releaseFirstAdvance.promise;
          })();
          pendingAdvance = started.finally(() => {
            pendingAdvance = null;
          });
          return pendingAdvance;
        },
      };

      try {
        const created = await createTargetThread(harness, {
          projectId: project.id,
        });
        await firstAdvanceFinished.promise;
        createReady.resolve();
        await vi.waitFor(() => {
          expect(getThread(harness.db, created.id)?.environmentId).toBe(
            environment.id,
          );
        });
        await vi.waitFor(() => {
          expect(coalescedAdvanceCount).toBeGreaterThan(0);
        });
        releaseFirstAdvance.resolve();
        await vi.waitFor(() => {
          expect(getThread(harness.db, created.id)?.environmentId).toBe(
            environment.id,
          );
        });
      } finally {
        createReady.resolve();
        releaseFirstAdvance.resolve();
      }
    });
  });

  it("refuses a host answer naming a path another provider's row holds", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-foreign-path",
      );
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
      });
      const foreign = seedEnvironment(harness.deps, {
        environmentProviderId: "git-worktree",
        hostId: host.id,
        path: "/tmp/environment-providers-foreign",
        projectId: project.id,
      });
      installTarget({
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/environment-providers-foreign",
          },
        }),
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.status).toBe("error");
      });
      const error = listEvents(harness.db, { threadId: created.id }).find(
        (event) => event.type === "system/error",
      );
      const detail = (JSON.parse(error?.data ?? "null") as { detail: string })
        .detail;
      expect(detail).toContain(`"${PROVIDER_ID}" environment provider`);
      expect(detail).toContain('"git-worktree" environment provider');
      expect(
        getEnvironment(harness.db, foreign.id)?.environmentProviderId,
      ).toBe("git-worktree");
      expect(getThread(harness.db, created.id)?.environmentId).toBeNull();
    });
  });

  it("refreshes a reused host row branch while preserving its provider cleanup identity", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-refresh-branch",
      );
      const attached = seedEnvironment(harness.deps, {
        branchName: "main",
        environmentProviderId: PROVIDER_ID,
        environmentProviderPluginId: PLUGIN_ID,
        environmentProviderInstanceKey: "old-instance",
        environmentProviderSelection: {
          machine: { type: "existing", hostId: "old-host" },
          inputs: { stale: true },
        },
        hostId: host.id,
        path: "/tmp/environment-providers-refresh-branch",
        projectId: project.id,
      });
      const inspected: string[] = [];
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        gitCheckoutInspectionResult: {
          checkout: {
            kind: "branch",
            branchName: "release",
            headSha: "def456",
          },
        },
        onInspectGitCheckout: (command) => {
          inspected.push(`${command.type} ${command.path}`);
        },
        onInspectGitSource: (command) => {
          inspected.push(`${command.type} ${command.path}`);
        },
      });
      installTarget({
        locate: () => ({
          path: "/tmp/environment-providers-refresh-branch",
          reuse: false,
        }),
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/environment-providers-refresh-branch",
          },
        }),
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(getEnvironment(harness.db, attached.id)?.branchName).toBe(
          "release",
        );
      });
      expect(getThread(harness.db, created.id)?.environmentId).toBe(
        attached.id,
      );
      expect(inspected).toEqual([
        "host.inspect_git_checkout /tmp/environment-providers-refresh-branch",
      ]);
      expect(getEnvironment(harness.db, attached.id)).toMatchObject({
        defaultBranch: attached.defaultBranch,
        environmentProviderInstanceKey: attached.environmentProviderInstanceKey,
        environmentProviderSelection: attached.environmentProviderSelection,
      });
    });
  });

  it.each([
    ["records a reported base", "origin/dev", "origin/dev"],
    ["clears the base when the provider reports none", null, null],
    ["keeps the base when the provider omits it", undefined, "origin/old"],
  ] as const)(
    "on a reused host row it %s",
    async (_label, reported, expected) => {
      await withTestHarness(async (harness) => {
        const { host, project, session } = seedTargetFixture(
          harness,
          "host-target-reused-merge-base",
        );
        const path = "/tmp/environment-providers-reused-merge-base";
        const attached = seedEnvironment(harness.deps, {
          branchName: "main",
          mergeBaseBranch: "origin/old",
          environmentProviderId: PROVIDER_ID,
          environmentProviderPluginId: PLUGIN_ID,
          hostId: host.id,
          path,
          projectId: project.id,
        });
        registerTestHostRpcCapture(harness, {
          hostId: host.id,
          sessionId: session.id,
          gitCheckoutInspectionResult: {
            checkout: {
              kind: "branch",
              branchName: "bb/next-thread",
              headSha: "def456",
            },
          },
        });
        installTarget({
          locate: () => ({ path, reuse: false }),
          provision: () => ({
            action: "ready",
            environment: {
              type: "host",
              hostId: host.id,
              path,
              ...(reported === undefined ? {} : { mergeBaseBranch: reported }),
            },
          }),
        });
        const created = await createTargetThread(harness, {
          projectId: project.id,
        });
        await vi.waitFor(() => {
          expect(getEnvironment(harness.db, attached.id)?.branchName).toBe(
            "bb/next-thread",
          );
        });
        expect(getThread(harness.db, created.id)?.environmentId).toBe(
          attached.id,
        );
        expect(getEnvironment(harness.db, attached.id)?.mergeBaseBranch).toBe(
          expected,
        );
      });
    },
  );

  it("fails the thread with the plugin named when provision throws", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        provision: () => {
          throw new Error("docker daemon unreachable");
        },
      });
      const { project } = seedTargetFixture(harness, "host-target-throw");
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.status).toBe("error");
      });
      const error = listEvents(harness.db, { threadId: created.id }).find(
        (event) => event.type === "system/error",
      );
      const detail = (JSON.parse(error?.data ?? "null") as { detail: string })
        .detail;
      expect(detail).toContain(PLUGIN_ID);
      expect(detail).toContain("docker daemon unreachable");
      expect(provisioningEvents(harness, created.id).at(-1)?.status).toBe(
        "failed",
      );
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
    });
  });

  it("retries provider creation on the next send after failure before a row attaches", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, project } = seedTargetFixture(
        harness,
        "host-target-retry-pre-row",
        { environmentProviderId: PROVIDER_ID },
      );
      installTarget({
        provision: () => {
          throw new Error("temporary creation failure");
        },
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.status).toBe("error");
      });

      const asks: string[] = [];
      installTarget({
        locate: locateWorkspace,
        provision: (context) => {
          asks.push(context.thread.id);
          return readyAt(host);
        },
      });
      const failedThread = getThread(harness.db, created.id);
      expect(failedThread).not.toBeNull();
      if (failedThread === null) return;

      const outcome = await attemptDispatch(harness.deps, {
        senderUserId: null,
        systemNotice: null,
        thread: failedThread,
        payload: { input: textInput("Retry the task"), mode: "start" },
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: null,
        origin: null,
        originPluginId: null,
        startedOnBehalfOf: null,
        trigger: "user",
      });

      expect(outcome.kind).toBe("dispatched");
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.environmentId).toBe(
          environment.id,
        );
      });
      expect(asks).toEqual([created.id]);
      expect(getThread(harness.db, created.id)?.status).toBe("starting");
    });
  });

  it("fails the thread with the target's message when it rejects", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        provision: () => ({
          action: "reject",
          message: "Choose a container image.",
        }),
      });
      const { project } = seedTargetFixture(harness, "host-target-reject");
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(getThread(harness.db, created.id)?.status).toBe("error");
      });
      const error = listEvents(harness.db, { threadId: created.id }).find(
        (event) => event.type === "system/error",
      );
      expect(
        (JSON.parse(error?.data ?? "null") as { detail: string }).detail,
      ).toBe("Choose a container image.");
    });
  });

  it("rejects an unknown environment provider at create", async () => {
    await withTestHarness(async (harness) => {
      installTarget(null);
      const { project } = seedTargetFixture(harness, "host-target-missing");
      const failed = await createTargetThread(harness, {
        projectId: project.id,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(ApiError);
      expect((failed as ApiError).status).toBe(400);
      expect((failed as ApiError).body.code).toBe("invalid_request");
      expect((failed as ApiError).message).toBe("unknown environment provider");
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
    });
  });

  it("refuses a checkout provider that needs no git on a machine without the project", async () => {
    await withTestHarness(async (harness) => {
      installTargets([
        {
          provision: () => ({ action: "wait", reason: "…" }),
          requiresProjectCheckout: true,
        },
      ]);
      const { project } = seedTargetFixture(harness, "host-target-checkout");
      const { host: bare } = seedHostSession(harness.deps, {
        id: "host-target-bare",
      });
      const failed = await createTargetThread(harness, {
        projectId: project.id,
        hostId: bare.id,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(ApiError);
      expect((failed as ApiError).body.code).toBe("invalid_request");
      expect((failed as ApiError).message).toContain("No project source");
    });
  });

  it("refuses a projectless-only provider for a thread in a project", async () => {
    await withTestHarness(async (harness) => {
      installTargets([
        {
          provision: () => ({ action: "wait", reason: "…" }),
          requiresProjectless: true,
        },
      ]);
      const { project } = seedTargetFixture(harness, "host-target-projectless");
      const failed = await createTargetThread(harness, {
        projectId: project.id,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(ApiError);
      expect((failed as ApiError).body.code).toBe("invalid_request");
      expect((failed as ApiError).message).toContain("no project");
    });
  });

  it("refuses a git-remote provider without a remote when validate is absent", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        requiresGitRemote: true,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(harness, "host-target-no-remote");
      const failed = await createTargetThread(harness, {
        projectId: project.id,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(ApiError);
      if (!(failed instanceof ApiError)) {
        throw new Error("expected provider selection to be rejected");
      }
      expect(failed.body.code).toBe("environment_provider_rejected");
      expect(failed.message).toContain("has no git remote");
    });
  });

  it("applies git-checkout availability eligibility to explicit selection", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        requiresGitCheckout: true,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-unusable-git-checkout",
      );
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        gitCheckoutInspectionResult: {
          checkout: { kind: "unborn", branchName: "main" },
        },
      });
      const failed = await createTargetThread(harness, {
        projectId: project.id,
        hostId: host.id,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(ApiError);
      if (!(failed instanceof ApiError)) {
        throw new Error("expected provider selection to be rejected");
      }
      expect(failed.body.code).toBe("environment_provider_rejected");
      expect(failed.message).toContain("no usable git branch");
    });
  });
});

describe("provider validate at create time", () => {
  it("shares concurrent Git inspections for the same host and path", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-inspection-dedupe",
      });
      const inspect = vi.fn();
      registerTestHostRpcCapture(harness.deps, {
        hostId: host.id,
        sessionId: session.id,
        onInspectGitCheckout: inspect,
      });
      const args = { hostId: host.id, path: WORKSPACE_PATH };
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          resolveGitCheckoutAvailability(harness.deps, args),
        ),
      );
      expect(results).toHaveLength(6);
      expect(inspect).toHaveBeenCalledOnce();
      await resolveGitCheckoutAvailability(harness.deps, args);
      expect(inspect).toHaveBeenCalledTimes(2);
    });
  });

  it("rejects a missing implicit default before creating a thread", async () => {
    await withTestHarness(async (harness) => {
      installTargets([]);
      const { host, project } = seedTargetFixture(
        harness,
        "host-disabled-default",
      );
      seedPrimaryHost(harness.deps, host.id);
      const before = harness.db.$client
        .prepare("select count(*) as count from threads")
        .get();
      await expect(
        createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: { type: "project-default" },
          input: textInput("test"),
          origin: "cli",
          projectId: project.id,
          providerId: "codex",
          model: "requested-model",
          startedOnBehalfOf: null,
        }),
      ).rejects.toThrow("default environment provider");
      expect(
        harness.db.$client
          .prepare("select count(*) as count from threads")
          .get(),
      ).toEqual(before);
    });
  });

  async function createFailure(
    harness: TestAppHarness,
    args: Parameters<typeof createTargetThread>[1],
  ): Promise<ApiError> {
    const failed = await createTargetThread(harness, args).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(ApiError);
    return failed as ApiError;
  }

  it("checks only the selected provider's availability before creating rows", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => ({
        status: "setup-required" as const,
        message: "Add sandbox credentials",
      }));
      const validate = vi.fn(() => ({ action: "accept" as const }));
      installTarget({
        availability,
        validate,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project } = seedTargetFixture(
        harness,
        "host-target-availability-refuse",
      );
      const threadsBefore = harness.db.$client
        .prepare("select count(*) as count from threads")
        .get();
      const environmentsBefore = listEnvironments(harness.db, {}).length;

      const failed = await createFailure(harness, {
        projectId: project.id,
        hostId: host.id,
      });
      expect(failed.status).toBe(409);
      expect(failed.body.code).toBe("environment_provider_rejected");
      expect(failed.message).toBe("Add sandbox credentials");
      expect(availability).toHaveBeenCalledOnce();
      expect(availability).toHaveBeenCalledWith(
        expect.objectContaining({
          project: expect.objectContaining({ id: project.id }),
          host: expect.objectContaining({ id: host.id }),
        }),
      );
      expect(validate).not.toHaveBeenCalled();
      expect(
        harness.db.$client
          .prepare("select count(*) as count from threads")
          .get(),
      ).toEqual(threadsBefore);
      expect(listEnvironments(harness.db, {})).toHaveLength(environmentsBefore);
    });
  });

  it("reports availability hook failures as provider failures", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        availability: () => {
          throw new Error("credential service failed");
        },
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(
        harness,
        "host-target-availability-error",
      );
      const failed = await createFailure(harness, { projectId: project.id });
      expect(failed.status).toBe(502);
      expect(failed.body.code).toBe("environment_provider_failed");
      expect(failed.message).toContain(`Plugin "${PLUGIN_ID}"`);
      expect(failed.message).toContain("credential service failed");
    });
  });

  it("refuses the request with the provider's message before any thread or row exists", async () => {
    await withTestHarness(async (harness) => {
      const asks: TestEnvironmentProviderContext[] = [];
      installTarget({
        validate: () => ({
          action: "refuse",
          message: "No room left on this machine",
        }),
        provision: (context) => {
          asks.push(context);
          return { action: "wait", reason: "…" };
        },
      });
      const { host, project } = seedTargetFixture(
        harness,
        "host-target-validate-refuse",
      );
      const before = listEnvironments(harness.db, {}).length;

      const failed = await createFailure(harness, {
        projectId: project.id,
        hostId: host.id,
      });
      expect(failed.status).toBe(409);
      expect(failed.body.code).toBe("environment_provider_rejected");
      expect(failed.message).toBe("No room left on this machine");
      expect(listEnvironments(harness.db, {})).toHaveLength(before);
      expect(asks).toHaveLength(0);
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
    });
  });

  it("hands validate the parsed inputs and the machine's checkout, then proceeds on accept", async () => {
    await withTestHarness(async (harness) => {
      const seen: PluginEnvironmentProviderV1ValidateContext[] = [];
      installTarget({
        requiresProjectCheckout: true,
        inputs: CONTAINER_INPUTS,
        validate: (context) => {
          seen.push(context);
          return seen.length === 1
            ? { action: "accept" }
            : { action: "refuse", message: "Validation ran after insertion" };
        },
        provision: () => ({ action: "wait", reason: "Creating…" }),
      });
      const { host, project } = seedTargetFixture(
        harness,
        "host-target-validate-accept",
      );
      const created = await createTargetThread(harness, {
        projectId: project.id,
        hostId: host.id,
        inputs: { image: "ubuntu" },
      });
      expect(getThread(harness.db, created.id)?.status).toBe("starting");
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        host: { id: host.id },
        project: { id: project.id },
        projectCheckout: { path: WORKSPACE_PATH },
        gitRemote: null,
        inputs: { image: "ubuntu", cpus: 2 },
      });
    });
  });

  it("fails the request with the plugin named when validate answers a shape core cannot read", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        validate: () =>
          ({ action: "maybe" }) as unknown as PluginEnvironmentValidateDecision,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(
        harness,
        "host-target-validate-shape",
      );
      const failed = await createFailure(harness, { projectId: project.id });
      expect(failed.status).toBe(502);
      expect(failed.body.code).toBe("environment_provider_failed");
      expect(failed.message).toContain(`plugin "${PLUGIN_ID}"`);
      expect(failed.message).toContain('{ action: "accept" }');
    });
  });

  it("fails the request, not the server, when validate throws", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        validate: () => {
          throw new Error("validator exploded");
        },
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(
        harness,
        "host-target-validate-throw",
      );
      const failed = await createFailure(harness, { projectId: project.id });
      expect(failed.status).toBe(502);
      expect(failed.body.code).toBe("environment_provider_failed");
      expect(failed.message).toContain(`plugin "${PLUGIN_ID}"`);
      expect(failed.message).toContain("validator exploded");
    });
  });
});

describe("provider inputs are parsed at create time", () => {
  async function createFailure(
    harness: TestAppHarness,
    args: Parameters<typeof createTargetThread>[1],
  ): Promise<ApiError> {
    const failed = await createTargetThread(harness, args).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(ApiError);
    return failed as ApiError;
  }

  it("refuses malformed inputs with the provider and the issues named, before any row exists", async () => {
    await withTestHarness(async (harness) => {
      const asks: TestEnvironmentProviderContext[] = [];
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: (context) => {
          asks.push(context);
          return { action: "wait", reason: "…" };
        },
      });
      const { project } = seedTargetFixture(harness, "host-target-bad-inputs");
      const before = listEnvironments(harness.db, {}).length;

      const failed = await createFailure(harness, {
        projectId: project.id,
        inputs: { image: "", cpus: "many" },
      });
      expect(failed.status).toBe(400);
      expect(failed.body.code).toBe("invalid_request");
      expect(failed.message).toContain(`"${PROVIDER_ID}"`);
      expect(failed.message).toContain("image:");
      expect(failed.message).toContain("cpus:");
      expect(listEnvironments(harness.db, {})).toHaveLength(before);
      expect(asks).toHaveLength(0);
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
    });
  });

  it("refuses a provider with inputs when the request carries none", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(harness, "host-target-no-inputs");
      const failed = await createFailure(harness, { projectId: project.id });
      expect(failed.status).toBe(400);
      expect(failed.body.code).toBe("invalid_request");
      expect(failed.message).toContain("needs inputs");
    });
  });

  it("refuses inputs for a provider that declares none", async () => {
    await withTestHarness(async (harness) => {
      installTarget({ provision: () => ({ action: "wait", reason: "…" }) });
      const { project } = seedTargetFixture(
        harness,
        "host-target-unexpected-inputs",
      );
      const failed = await createFailure(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });
      expect(failed.status).toBe(400);
      expect(failed.body.code).toBe("invalid_request");
      expect(failed.message).toContain("takes no inputs");
    });
  });

  it("fails the request, not the server, when the schema throws", async () => {
    await withTestHarness(async (harness) => {
      installTarget({
        inputs: z.object({ image: z.string() }).transform(() => {
          throw new Error("registry unreachable");
        }),
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(harness, "host-target-throwing");
      const failed = await createFailure(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });
      expect(failed.status).toBe(502);
      expect(failed.body.code).toBe("environment_provider_failed");
      expect(failed.message).toContain(PLUGIN_ID);
      expect(failed.message).toContain("registry unreachable");
    });
  });

  it("lists each provider's requires and inputs as JSON Schema", async () => {
    await withTestHarness(async (harness) => {
      installTargets([
        {
          inputs: CONTAINER_INPUTS,
          provision: () => ({ action: "wait", reason: "…" }),
        },
        {
          id: "plain",
          provision: () => ({ action: "wait", reason: "…" }),
        },
      ]);
      const response = await harness.app.request(
        "/api/v1/system/environment-providers",
      );
      expect(response.status).toBe(200);
      const body = (await readJson(response)) as {
        providers: Array<{
          id: string;
          requires: Record<string, boolean>;
          inputs: JsonValue | null;
        }>;
      };
      expect(body.providers).toEqual([
        {
          machineProviderId: null,
          id: PROVIDER_ID,
          displayName: "Fake container",
          description: "Prepare a workspace for this thread.",
          icon: "Folder",
          logoUrl: null,
          pluginId: PLUGIN_ID,
          requires: {
            projectCheckout: false,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: expect.objectContaining({
            type: "object",
            properties: expect.objectContaining({
              image: expect.objectContaining({ type: "string" }),
              cpus: expect.objectContaining({ type: "integer", default: 2 }),
            }),
            required: ["image"],
          }),
          acceptsEmptyInputs: false,
          machineAvailability: {},
          availability: null,
        },
        {
          machineProviderId: null,
          id: "plain",
          displayName: "Fake container",
          description: "Prepare a workspace for this thread.",
          icon: "Folder",
          logoUrl: null,
          pluginId: PLUGIN_ID,
          requires: {
            projectCheckout: false,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: null,
          acceptsEmptyInputs: true,
          machineAvailability: {},
          availability: null,
        },
      ]);
    });
  });
});

describe("environment provider listing", () => {
  async function listProviders(harness: TestAppHarness, query: string) {
    const response = await harness.app.request(
      `/api/v1/system/environment-providers?${query}`,
    );
    return (await readJson(response)) as {
      providers: Array<{
        id: string;
        availability: unknown;
        machineAvailability: Record<string, unknown>;
      }>;
    };
  }

  it("filters project and projectless providers structurally and probes only the matches", async () => {
    await withTestHarness(async (harness) => {
      const availabilityChecks: string[] = [];
      installTargets([
        {
          id: "project-only",
          availability: () => {
            availabilityChecks.push("project-only");
            return { status: "available" };
          },
          provision: () => ({ action: "wait", reason: "…" }),
        },
        {
          id: "projectless-only",
          requiresProjectless: true,
          availability: () => {
            availabilityChecks.push("projectless-only");
            return { status: "available" };
          },
          provision: () => ({ action: "wait", reason: "…" }),
        },
      ]);
      const { project } = seedTargetFixture(
        harness,
        "host-provider-structural-filter",
      );
      ensurePersonalProject(harness.db);

      const projectBody = await listProviders(
        harness,
        `projectId=${project.id}`,
      );
      expect(projectBody.providers.map((provider) => provider.id)).toEqual([
        "project-only",
      ]);
      await vi.waitFor(() =>
        expect(availabilityChecks).toEqual(["project-only"]),
      );

      const projectlessBody = await listProviders(
        harness,
        `projectId=${PERSONAL_PROJECT_ID}`,
      );
      expect(projectlessBody.providers.map((provider) => provider.id)).toEqual([
        "projectless-only",
      ]);
      await vi.waitFor(() =>
        expect(availabilityChecks).toEqual([
          "project-only",
          "projectless-only",
        ]),
      );
    });
  });

  it("lists Project checkout and Worktree first, then providers by display name and id", async () => {
    await withTestHarness(async (harness) => {
      installTargets([
        { id: "zulu", provision: () => ({ action: "wait", reason: "…" }) },
        {
          id: "personal-workspace",
          provision: () => ({ action: "wait", reason: "…" }),
        },
        {
          id: "project-checkout",
          provision: () => ({ action: "wait", reason: "…" }),
        },
        { id: "alpha", provision: () => ({ action: "wait", reason: "…" }) },
        {
          id: "git-worktree",
          provision: () => ({ action: "wait", reason: "…" }),
        },
      ]);

      const response = await harness.app.request(
        "/api/v1/system/environment-providers",
      );
      const body = (await readJson(response)) as {
        providers: Array<{ id: string; machineAvailability: unknown }>;
      };
      expect(body.providers.map((provider) => provider.id)).toEqual([
        "project-checkout",
        "git-worktree",
        "alpha",
        "personal-workspace",
        "zulu",
      ]);
      expect(body.providers[0]?.machineAvailability).toEqual({});
    });
  });

  it("answers null first, then serves the background availability and notifies clients", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => ({
        status: "setup-required" as const,
        message: "Add sandbox credentials",
      }));
      installTarget({
        availability,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project } = seedTargetFixture(
        harness,
        "host-provider-availability",
      );
      const notifySystem = vi.spyOn(harness.hub, "notifySystem");

      const first = await listProviders(harness, `projectId=${project.id}`);
      expect(first.providers[0]?.availability).toBeNull();
      expect(first.providers[0]?.machineAvailability).toEqual({
        [host.id]: null,
      });

      await vi.waitFor(() =>
        expect(notifySystem).toHaveBeenCalledWith([
          "environment-availability-changed",
        ]),
      );
      expect(availability).toHaveBeenCalledTimes(1);

      const scoped = await listProviders(
        harness,
        `projectId=${project.id}&hostId=${host.id}`,
      );
      expect(scoped.providers[0]?.availability).toEqual({
        status: "setup-required",
        message: "Add sandbox credentials",
      });
      expect(scoped.providers[0]?.machineAvailability).toEqual({
        [host.id]: {
          status: "setup-required",
          message: "Add sandbox credentials",
        },
      });
      await listProviders(harness, `projectId=${project.id}`);
      expect(availability).toHaveBeenCalledTimes(1);
      expect(
        notifySystem.mock.calls.filter(([changes]) =>
          changes.includes("environment-availability-changed"),
        ),
      ).toHaveLength(1);
    });
  });

  it("checks availability afresh for every thread creation", async () => {
    await withTestHarness(async (harness) => {
      let checks = 0;
      installTarget({
        availability: () => {
          checks += 1;
          return {
            status: "setup-required",
            message: "Add sandbox credentials",
          };
        },
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { project } = seedTargetFixture(
        harness,
        "host-provider-availability-fresh",
      );
      await createTargetThread(harness, { projectId: project.id }).catch(
        () => undefined,
      );
      await createTargetThread(harness, { projectId: project.id }).catch(
        () => undefined,
      );
      expect(checks).toBe(2);
    });
  });

  it.each(["gitRemote", "host"])(
    "omits providers with unmet %s requirements without checking availability",
    async (requirement) => {
      await withTestHarness(async (harness) => {
        const availability = vi.fn(() => ({
          status: "setup-required" as const,
          message: "Configure credentials",
        }));
        installTarget({
          requiresGitRemote: requirement === "gitRemote",
          availability,
          provision: () => ({ action: "wait", reason: "…" }),
        });
        const { host, project, session } = seedTargetFixture(
          harness,
          "host-filter-requirements",
        );
        registerTestHostRpcCapture(harness, {
          hostId: host.id,
          sessionId: session.id,
          gitCheckoutInspectionResult: {
            checkout: { kind: "unknown", reason: "not a git repository" },
          },
        });
        const hostId = requirement === "host" ? "missing-host" : host.id;
        const body = await readJson(
          await harness.app.request(
            `/api/v1/system/environment-providers?projectId=${project.id}&hostId=${hostId}`,
          ),
        );
        expect(body).toEqual({ providers: [] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(availability).not.toHaveBeenCalled();
      });
    },
  );

  it("inspects Git in the background for a git-checkout provider and reports a missing branch", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => ({
        status: "available" as const,
      }));
      installTarget({
        requiresGitCheckout: true,
        availability,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-filter-git-checkout",
      );
      const inspect = vi.fn();
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
        onInspectGitCheckout: inspect,
        gitCheckoutInspectionResult: {
          checkout: { kind: "unknown", reason: "not a git repository" },
        },
      });
      const first = await listProviders(
        harness,
        `projectId=${project.id}&hostId=${host.id}`,
      );
      expect(first.providers.map((provider) => provider.id)).toEqual([
        PROVIDER_ID,
      ]);
      expect(first.providers[0]?.availability).toBeNull();

      await vi.waitFor(async () => {
        const later = await listProviders(
          harness,
          `projectId=${project.id}&hostId=${host.id}`,
        );
        expect(later.providers[0]?.availability).toEqual({
          status: "unavailable",
          message: "This project checkout has no usable git branch.",
        });
      });
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(availability).not.toHaveBeenCalled();
    });
  });

  it("does not probe a disconnected machine", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => ({ status: "available" as const }));
      installTarget({
        availability,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const host = seedHost(harness.deps, { id: "host-offline" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: WORKSPACE_PATH,
      });

      const body = await listProviders(
        harness,
        `projectId=${project.id}&hostId=${host.id}`,
      );
      expect(body.providers[0]?.machineAvailability).toEqual({
        [host.id]: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(availability).not.toHaveBeenCalled();
    });
  });

  it("rechecks installed providers, validates parsed inputs before allocation and revokes the old generation", async () => {
    await withTestHarness(async (harness) => {
      const service = harness.pluginService;
      const providers = service.environmentProviders;
      setPluginEnvironmentProviderBridge(providers);
      const owner = "local-target";
      const { host, project } = seedTargetFixture(
        harness,
        "host-target-service",
      );
      const path = "projectId=" + project.id + "&hostId=" + host.id;
      let recheck!: () => Promise<void>;
      let bad = false;
      let ready = false;
      let probe!: Parameters<
        NonNullable<PluginEnvironmentProviderRecord["provider"]["availability"]>
      >[0];
      const probes = vi.fn();
      const started = vi.fn();
      const removed = vi.fn();
      let running!: AbortSignal;
      const metadata = {
        id: PROVIDER_ID,
        icon: "Folder",
        displayName: "Remote",
        description: "A test provider.",
      };
      try {
        await installServiceEntry(
          harness,
          owner,
          definePlugin({
            inject: [EnvironmentProviders],
            async apply(ctx) {
              expect(ctx).not.toHaveProperty("environmentsRemoval");
              const offers = ctx.environmentsProviders;
              await expect(offers.recheck()).rejects.toThrow(
                /active environment provider/,
              );
              expect(() =>
                offers.register({
                  ...metadata,
                  ...{ apiVersion: 1 },
                  async create() {
                    return { status: "failed", message: "no" };
                  },
                  async remove() {
                    return { status: "removed" };
                  },
                }),
              ).toThrow(/concrete/);
              offers.register({
                ...metadata,
                requires: { projectCheckout: true },
                inputs: v.strictObject({ size: v.optional(v.number(), 2) }),
                availability(context) {
                  probe = context;
                  probes(context.host.id);
                  return ready
                    ? { status: "available" }
                    : { status: "setup-required", message: "Not ready" };
                },
                validate({ projectCheckout, inputs }) {
                  expect(projectCheckout.path).toBe(WORKSPACE_PATH);
                  return inputs.size === 2
                    ? { action: "accept" }
                    : { action: "refuse", message: "Size not available" };
                },
                locate({ inputs }) {
                  return {
                    path: "/tmp/test-container-" + inputs.size,
                    reuse: false,
                  };
                },
                async create({ inputs, pathKey, report, signal }) {
                  started(inputs.size, pathKey);
                  running = signal;
                  report.step("Provider running");
                  await new Promise<void>((done) =>
                    signal.addEventListener("abort", () => done(), {
                      once: true,
                    }),
                  );
                  return { status: "failed", message: "stopped" };
                },
                async remove({ pathKey }) {
                  removed(pathKey);
                  return { status: "removed" };
                },
              });
              offers.compose({
                ...metadata,
                id: "paired",
                environmentProviderId: PROVIDER_ID,
                machineProviderId: "machine-fixture",
              });
              if (bad) throw Error("rollback requested");
              recheck = () => offers.recheck();
            },
          }),
        );
        const current = providers.getEnvironmentProvider(PROVIDER_ID)!;
        expect(current.provider.apiVersion).toBe(2);
        expect(current.provider.inputsJsonSchema).toMatchObject({
          properties: { size: { type: "number", default: 2 } },
        });
        expect(providers.listEnvironmentCompositions?.()).toMatchObject([
          {
            pluginId: owner,
            composition: { id: "paired", environmentProviderId: PROVIDER_ID },
          },
        ]);
        const availability = async () =>
          (await listProviders(harness, path)).providers.find(
            (p) => p.id === PROVIDER_ID,
          )?.availability;
        await expect
          .poll(availability)
          .toMatchObject({ status: "setup-required" });
        ready = true;
        expect(await availability()).toMatchObject({
          status: "setup-required",
        });
        expect(probes).toHaveBeenCalledTimes(1);
        await recheck();
        await expect.poll(availability).toMatchObject({ status: "available" });
        expect(probes).toHaveBeenCalledTimes(2);
        const count = countThreads(harness.db, { projectId: project.id }).total;
        await expect(
          createTargetThread(harness, {
            projectId: project.id,
            inputs: { size: 8 },
          }),
        ).rejects.toThrow(/Size not available/);
        expect(countThreads(harness.db, { projectId: project.id }).total).toBe(
          count,
        );
        expect(started).not.toHaveBeenCalled();
        const thread = await createTargetThread(harness, {
          projectId: project.id,
          inputs: {},
        });
        await vi.waitFor(() =>
          expect(started).toHaveBeenCalledExactlyOnceWith(2, thread.id),
        );
        expect(running.aborted).toBe(false);
        expect(blockEntries(harness, thread.id)).toContainEqual([
          "step",
          "Provider running",
        ]);
        scheduleEnvironmentProvisioning(
          harness.deps,
          thread.id,
          Date.now() + 60000,
        );
        const scheduled = () =>
          listThreadProvisionSchedules().find(
            (item) => item.threadId === thread.id,
          )?.timer;
        const before = scheduled();
        expect(before).toBeDefined();
        await recheck();
        expect(scheduled()).not.toBe(before);
        bad = true;
        expect(await service.reload(owner)).toMatchObject({
          ok: false,
          error: expect.stringContaining("rollback requested"),
        });
        expect(providers.getEnvironmentProvider(PROVIDER_ID)?.provider).toBe(
          current.provider,
        );
        expect(running.aborted).toBe(false);
        const stop = await harness.app.request(
          "/api/v1/threads/" + thread.id + "/stop",
          { method: "POST" },
        );
        expect(stop.status).toBe(200);
        await vi.waitFor(() =>
          expect(removed).toHaveBeenCalledExactlyOnceWith(thread.id),
        );
        expect(started).toHaveBeenCalledTimes(1);
        expect(running.aborted).toBe(true);
        bad = false;
        const old = recheck;
        expect(await service.reload(owner)).toMatchObject({ ok: true });
        await expect(
          current.provider.inputs!["~standard"].validate({}),
        ).rejects.toThrow();
        await expect(async () => old()).rejects.toThrow();
        await expect(async () =>
          current.provider.availability!(probe),
        ).rejects.toThrow();
        expect(
          providers.getEnvironmentProvider(PROVIDER_ID)?.provider,
        ).not.toBe(current.provider);
        await service.setEnabled(owner, false);
        expect(providers.getEnvironmentProvider(PROVIDER_ID)).toBeUndefined();
        expect(providers.listEnvironmentCompositions?.()).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("probes again after a plugin recheck invalidates the cache", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => ({ status: "available" as const }));
      installTarget({
        availability,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project } = seedTargetFixture(harness, "host-recheck");
      const path = `projectId=${project.id}&hostId=${host.id}`;

      await listProviders(harness, path);
      await vi.waitFor(async () => {
        const later = await listProviders(harness, path);
        expect(later.providers[0]?.availability).toEqual({
          status: "available",
        });
      });
      expect(availability).toHaveBeenCalledTimes(1);

      invalidateEnvironmentProviderMachineAvailability();
      const afterInvalidate = await listProviders(harness, path);
      expect(afterInvalidate.providers[0]?.availability).toBeNull();
      await vi.waitFor(() => expect(availability).toHaveBeenCalledTimes(2));
    });
  });

  it("recomputes structural eligibility after a checkout is added", async () => {
    await withTestHarness(async (harness) => {
      let checks = 0;
      installTarget({
        requiresProjectCheckout: true,
        availability: () => {
          checks += 1;
          return { status: "available" };
        },
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host: sourceHost } = seedHostSession(harness.deps, {
        id: "host-source",
      });
      const { host: targetHost } = seedHostSession(harness.deps, {
        id: "host-target",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: sourceHost.id,
      });
      const path = `projectId=${project.id}&hostId=${targetHost.id}`;

      const before = await listProviders(harness, path);
      expect(before.providers).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(checks).toBe(0);

      createProjectSource(harness.db, harness.hub, {
        projectId: project.id,
        type: "local_path",
        hostId: targetHost.id,
        path: "/tmp/target-checkout",
      });

      const after = await listProviders(harness, path);
      expect(after.providers[0]?.availability).toBeNull();
      await vi.waitFor(() => expect(checks).toBe(1));
    });
  });

  it("reports a throwing availability hook as unavailable without failing the listing", async () => {
    await withTestHarness(async (harness) => {
      const availability = vi.fn(() => {
        throw new Error("credential service failed");
      });
      installTarget({
        availability,
        provision: () => ({ action: "wait", reason: "…" }),
      });
      const { host, project } = seedTargetFixture(
        harness,
        "host-provider-availability-error",
      );

      const first = await listProviders(harness, `projectId=${project.id}`);
      expect(first.providers[0]?.availability).toBeNull();
      await vi.waitFor(async () => {
        const later = await listProviders(
          harness,
          `projectId=${project.id}&hostId=${host.id}`,
        );
        expect(later.providers[0]?.availability).toEqual({
          status: "unavailable",
          message:
            'Plugin "sandbox" could not determine availability: credential service failed',
        });
      });
      expect(availability).toHaveBeenCalledTimes(1);
    });
  });
});

describe("core's worktree beside providers", () => {
  it("lists only registered providers and turns a worktree request into a worktree provider intent", async () => {
    await withTestHarness(async (harness) => {
      installTarget({ provision: () => ({ action: "wait", reason: "…" }) });
      expect(
        listEnvironmentProviders().map(
          (record) => `${record.pluginId}:${record.provider.id}`,
        ),
      ).toEqual([`${PLUGIN_ID}:${PROVIDER_ID}`]);
      installFakeGitWorktreeProvider();
      const environmentIntents = installEnvironmentIntentProbe();
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-core-worktree",
      );
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
      });

      const created = await createThreadFromRequest(harness.deps, {
        createdByUserId: getOwnerUserId(harness.db),
        environment: {
          type: "host",
          hostId: host.id,
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "named", name: "main" },
          },
        },
        input: textInput("Do the thing"),
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        model: "requested-model",
        startedOnBehalfOf: null,
      });

      expect(
        getThreadProvisionContext(harness.db, created.id)?.request
          .environmentIntent,
      ).toEqual({
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: host.id },
        inputs: { branch: { kind: "named", name: "main" } },
        selectionResolved: true,
      });
      expect(environmentIntents).toEqual([
        {
          kind: "provider",
          environmentProviderId: "git-worktree",
          machine: { type: "existing", hostId: host.id },
          inputs: { branch: { kind: "named", name: "main" } },
        },
      ]);
    });
  });
});

describe("a provider-produced environment over its life", () => {
  it("records the producing provider on the environment it creates", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-provenance",
      );
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
      });
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/environment-providers-fresh",
          },
        }),
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) =>
          candidate.command.type === "environment.attach" &&
          candidate.command.initiator?.threadId === created.id,
      );
      if (queued.command.type !== "environment.attach")
        throw new Error("Expected environment.attach command");
      await reportQueuedCommandSuccess(harness, queued, {
        path: queued.command.path,
        isGitRepo: true,
        isWorktree: true,
        branchName: "feature",
        defaultBranch: "main",
        transcript: [],
      });
      await vi.waitFor(() =>
        expect(getThread(harness.db, created.id)?.environmentId).not.toBeNull(),
      );
      const environmentId = getThread(harness.db, created.id)?.environmentId;
      const environment = getEnvironment(harness.db, environmentId ?? "");
      expect(environment).toMatchObject({
        environmentProviderId: PROVIDER_ID,
        environmentProviderSelection: {
          machine: { type: "existing", hostId: host.id },
          inputs: { image: "img", cpus: 2 },
        },
        environmentProviderInstanceKey: created.id,
        providerOwnsPath: true,
      });
      const listed = (await readJson(
        await harness.app.request(
          `/api/v1/environments?environmentProviderId=${PROVIDER_ID}&instanceKey=${created.id}`,
        ),
      )) as Array<{ id: string }>;
      expect(listed.map((row) => row.id)).toEqual([environmentId]);
    });
  });

  it("records that a provider only attached to a directory it does not own", async () => {
    await withTestHarness(async (harness) => {
      const { host, project } = seedTargetFixture(
        harness,
        "host-target-attached",
      );
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/environment-providers-attached",
            ownsPath: false,
          },
        }),
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });
      await vi.waitFor(() =>
        expect(getThread(harness.db, created.id)?.environmentId).not.toBeNull(),
      );
      const environment = getEnvironment(
        harness.db,
        getThread(harness.db, created.id)?.environmentId ?? "",
      );
      expect(environment?.providerOwnsPath).toBe(false);
      const response = (await readJson(
        await harness.app.request(`/api/v1/environments/${environment?.id}`),
      )) as { managed: boolean; workspaceProvisionType: string | null };
      expect(response).toMatchObject({
        managed: false,
        workspaceProvisionType: null,
      });
    });
  });

  it("records the base branch a provider says it branched from", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, session } = seedTargetFixture(
        harness,
        "host-target-merge-base",
      );
      registerTestHostRpcCapture(harness, {
        hostId: host.id,
        sessionId: session.id,
      });
      installTarget({
        inputs: CONTAINER_INPUTS,
        provision: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/environment-providers-merge-base",
            mergeBaseBranch: "origin/main",
          },
        }),
      });
      const created = await createTargetThread(harness, {
        projectId: project.id,
        inputs: { image: "img" },
      });
      const queued = await waitForQueuedCommand(
        harness,
        (candidate) =>
          candidate.command.type === "environment.attach" &&
          candidate.command.path === "/tmp/environment-providers-merge-base",
      );
      if (queued.command.type !== "environment.attach")
        throw new Error("Expected environment.attach command");
      await reportQueuedCommandSuccess(harness, queued, {
        path: queued.command.path,
        isGitRepo: true,
        isWorktree: true,
        branchName: "feature",
        defaultBranch: "main",
        transcript: [],
      });
      await vi.waitFor(() => {
        const environmentId = getThread(harness.db, created.id)?.environmentId;
        expect(getEnvironment(harness.db, environmentId ?? "")?.status).toBe(
          "ready",
        );
      });
      const environment = getEnvironment(
        harness.db,
        getThread(harness.db, created.id)?.environmentId ?? "",
      );
      expect(environment?.mergeBaseBranch).toBe("origin/main");
      expect(environment?.baseBranch).toBeNull();
    });
  });

  it("aborts create and asks the provider to remove by path key when stopped", async () => {
    await withTestHarness(async (harness) => {
      const cancelled: string[] = [];
      installTarget({
        provision: () => ({ action: "wait", reason: "Starting container…" }),
        remove: async ({ pathKey }) => {
          cancelled.push(pathKey);
          return { status: "removed" };
        },
      });
      const { project } = seedTargetFixture(harness, "host-target-cancel");
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() =>
        expect(scheduledEnvironmentProviderAskCount()).toBe(1),
      );
      const response = await harness.app.request(
        `/api/v1/threads/${created.id}/stop`,
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(cancelled).toEqual([created.id]));
      expect(scheduledEnvironmentProviderAskCount()).toBe(0);
      expect(getThread(harness.db, created.id)?.status).not.toBe("starting");
      expect(provisioningEvents(harness, created.id).at(-1)?.status).toBe(
        "cancelled",
      );
    });
  });

  it("never asks again about a thread deleted while it was waiting", async () => {
    await withTestHarness(async (harness) => {
      const asks: string[] = [];
      const cancelled: string[] = [];
      installTarget({
        provision: (context) => {
          asks.push(context.thread.id);
          return { action: "wait", reason: "Starting container…" };
        },
        remove: async ({ pathKey }) => {
          cancelled.push(pathKey);
          return { status: "removed" };
        },
      });
      const { project } = seedTargetFixture(harness, "host-target-deleted");
      const created = await createTargetThread(harness, {
        projectId: project.id,
      });
      await vi.waitFor(() => {
        expect(new Set(asks)).toEqual(new Set([created.id]));
        expect(scheduledEnvironmentProviderAskCount()).toBe(1);
      });
      const response = await harness.app.request(
        `/api/v1/threads/${created.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );
      expect(response.status).toBe(200);
      recheckEnvironmentProviderCreations(harness.deps, PLUGIN_ID);
      await vi.waitFor(() =>
        expect(scheduledEnvironmentProviderAskCount()).toBe(0),
      );
      expect(new Set(asks)).toEqual(new Set([created.id]));
      await vi.waitFor(() => expect(cancelled).toEqual([created.id]));
    });
  });

  it.each([
    { teardownStatus: "failed", teardownAttempt: 5, needsRecovery: true },
    { teardownStatus: "failed", teardownAttempt: 1, needsRecovery: false },
    { teardownStatus: "running", teardownAttempt: 1, needsRecovery: false },
  ] as const)(
    "handles $teardownStatus teardown attempt $teardownAttempt when sending to an unarchived thread",
    async ({ teardownStatus, teardownAttempt, needsRecovery }) => {
      await withTestHarness(async (harness) => {
        const provision = vi.fn(
          () => ({ action: "wait", reason: "Allocating" }) as const,
        );
        installTarget({ provision });
        const { environment, project } = seedTargetFixture(
          harness,
          "host-unarchive-teardown",
          { environmentProviderId: PROVIDER_ID },
        );
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        });
        const teardownMessage = `Needs recovery: Cleanup was interrupted. Inspect workspace ${environment.id} before recovery.`;
        harness.db
          .update(environments)
          .set({
            status: "error",
            teardownStatus,
            teardownAttempt,
            teardownMessage,
            retireAt: needsRecovery ? null : Date.now() + 60_000,
          })
          .where(eq(environments.id, environment.id))
          .run();
        harness.db
          .update(threads)
          .set({ archivedAt: Date.now() })
          .where(eq(threads.id, thread.id))
          .run();
        const unarchive = await harness.app.request(
          `/api/v1/threads/${thread.id}/unarchive`,
          { method: "POST" },
        );
        expect(unarchive.status, await unarchive.text()).toBe(200);
        const send = await harness.app.request(
          `/api/v1/threads/${thread.id}/send`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input: textInput("Continue the task"),
              mode: "auto",
              model: "gpt-5",
            }),
          },
        );
        expect(send.status, await send.text()).toBe(200);
        await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
        expect(getThread(harness.db, thread.id)?.status).toBe(
          needsRecovery ? "error" : "starting",
        );
        const errors = listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "system/error",
        );
        if (needsRecovery) {
          expect(errors).toEqual([
            expect.objectContaining({
              type: "system/error",
              environmentId: environment.id,
            }),
          ]);
          expect(JSON.parse(errors[0]?.data ?? "null")).toMatchObject({
            code: "thread_provisioning_failed",
            detail: expect.stringContaining(teardownMessage),
          });
          expect(scheduledEnvironmentProviderAskCount()).toBe(0);
        } else {
          expect(errors).toEqual([]);
          expect(scheduledEnvironmentProviderAskCount()).toBe(1);
        }
        expect(provision).not.toHaveBeenCalled();
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toEqual([]);
        expect(getEnvironment(harness.db, environment.id)).toMatchObject({
          teardownStatus,
          teardownAttempt,
          teardownMessage,
        });
      });
    },
  );

  it("fires thread.unarchived and dispatches provider unarchive when a thread comes back", async () => {
    await withTestHarness(async (harness) => {
      const unarchived: string[] = [];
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
        emitThreadUnarchived: (thread) => {
          unarchived.push(thread.id);
        },
        emitThreadParentChanged: () => {},
        emitThreadDeleted: () => {},
        emitThreadRead: () => {},
        emitMessageQueued: () => {},
        emitMessageDispatched: () => {},
        emitMessageCancelled: () => {},
        emitInteractionPending: () => {},
        emitTurnFailed: () => 0,
      });
      try {
        const { environment, host, project, session } = seedTargetFixture(
          harness,
          "host-target-unarchive",
        );
        registerTestHostRpcCapture(harness, {
          hostId: host.id,
          sessionId: session.id,
        });
        const thread = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
          status: "idle",
        });
        const providerThreadId = "provider-unarchive";
        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId,
          threadId: thread.id,
        });
        expect(
          (
            await harness.app.request(
              `/api/v1/threads/${thread.id}/archive-all`,
              {
                method: "POST",
              },
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await harness.app.request(
              `/api/v1/threads/${thread.id}/unarchive`,
              { method: "POST" },
            )
          ).status,
        ).toBe(200);
        expect(unarchived).toEqual([thread.id]);
        expect(
          listQueuedThreadCommands(harness, "thread.unarchive", thread.id),
        ).toEqual([
          expect.objectContaining({
            environmentId: environment.id,
            providerThreadId,
            providerId: thread.providerId,
            threadId: thread.id,
            type: "thread.unarchive",
          }),
        ]);
      } finally {
        setPluginThreadEventEmitter(undefined);
      }
    });
  });
});

it("resumes a provider launch and its original request after the in-memory context is lost", async () => {
  await withTestHarness(async (harness) => {
    const { host, project } = seedTargetFixture(harness, "host-restart", {
      environmentProviderId: PROVIDER_ID,
    });
    let ready = false;
    installTarget({
      locate: locateWorkspace,
      provision: () =>
        ready ? readyAt(host) : { action: "wait", reason: "Creating" },
    });
    const created = await createTargetThread(harness, {
      projectId: project.id,
    });
    await vi.waitFor(() =>
      expect(getPreparingEnvironment(harness.db, created.id)?.status).toBe(
        "creating",
      ),
    );
    const preparing = getPreparingEnvironment(harness.db, created.id);
    const attempt = preparing?.attempt;
    const environmentId = preparing?.id;
    expect(getThreadStartupContext(harness.db, created.id)).not.toBeNull();
    clearAllThreadProvisionSchedules();
    ready = true;
    await advanceThreadProvisioning(harness.deps, { threadId: created.id });
    await vi.waitFor(() =>
      expect(getThread(harness.db, created.id)?.environmentId).not.toBeNull(),
    );
    expect(getEnvironment(harness.db, environmentId!)?.attempt).toBe(attempt);
    expect(getThread(harness.db, created.id)?.status).not.toBe("error");
  });
});

it.each([
  {
    environmentProviderId: "project-checkout",
    personal: false,
    workspace: { type: "unmanaged" as const, path: WORKSPACE_PATH },
  },
  {
    environmentProviderId: "git-worktree",
    personal: false,
    workspace: {
      type: "managed-worktree" as const,
      baseBranch: { kind: "default" as const },
    },
  },
  {
    environmentProviderId: "personal-workspace",
    personal: true,
    workspace: { type: "personal" as const },
  },
])(
  "rejects a new $workspace.type request when $environmentProviderId is not registered",
  async ({ environmentProviderId, personal, workspace }) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-unavailable-default-provider",
      });
      seedPrimaryHost(harness.deps, host.id);
      let projectId = PERSONAL_PROJECT_ID;
      if (personal) {
        ensurePersonalProject(harness.db);
      } else {
        projectId = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: WORKSPACE_PATH,
        }).project.id;
      }
      setPluginEnvironmentProviderBridge(undefined);

      await expect(
        createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: { type: "host", hostId: host.id, workspace },
          input: textInput("Check workspace admission"),
          origin: "app",
          projectId,
          providerId: "codex",
          startedOnBehalfOf: null,
        }),
      ).rejects.toMatchObject({
        status: 400,
        body: {
          code: "invalid_request",
          message: `The "${environmentProviderId}" environment provider is not registered. Enable its plugin before starting a thread.`,
        },
      });
      expect(countThreads(harness.db, { projectId }).total).toBe(0);
    });
  },
);

it("keeps an existing request waiting when its provider is not registered", async () => {
  await withTestHarness(async (harness) => {
    const { host, project } = seedTargetFixture(
      harness,
      "host-register-later",
      { environmentProviderId: PROVIDER_ID },
    );
    let ready = false;
    const provision = () =>
      ready ? readyAt(host) : ({ action: "wait", reason: "Creating" } as const);
    installTarget({
      locate: locateWorkspace,
      provision,
    });
    const thread = await createTargetThread(harness, {
      projectId: project.id,
    });
    await vi.waitFor(() =>
      expect(getPreparingEnvironment(harness.db, thread.id)?.status).toBe(
        "creating",
      ),
    );
    const preparing = getPreparingEnvironment(harness.db, thread.id);
    const attempt = preparing?.attempt;
    const environmentId = preparing?.id;
    clearAllThreadProvisionSchedules();
    installTarget(null);
    await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
    expect(getPreparingEnvironment(harness.db, thread.id)).toMatchObject({
      attempt,
      status: "creating",
    });
    expect(getThreadStartupContext(harness.db, thread.id)).not.toBeNull();

    ready = true;
    installTarget({ provision });
    await vi.waitFor(() =>
      expect(getThread(harness.db, thread.id)?.environmentId).not.toBeNull(),
    );
    expect(getEnvironment(harness.db, environmentId!)?.attempt).toBe(attempt);
  });
});

it("stops an unattached provider creation and provisions its follow-up", async () => {
  await withTestHarness(async (harness) => {
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    installTarget({
      provision: () => ({ action: "wait", reason: "Allocating" }),
      remove,
    });
    const { project, host } = seedTargetFixture(
      harness,
      "host-stop-durable-startup",
    );
    const created = await createTargetThread(harness, {
      projectId: project.id,
    });
    await vi.waitFor(() =>
      expect(getPreparingEnvironment(harness.db, created.id)?.status).toBe(
        "creating",
      ),
    );
    const environmentId = getPreparingEnvironment(harness.db, created.id)!.id;
    await stopThreadForCurrentState(
      harness.deps,
      getThread(harness.db, created.id)!,
      null,
    );
    await vi.waitFor(() =>
      expect(getEnvironment(harness.db, environmentId)?.teardownStatus).toBe(
        "removed",
      ),
    );
    expect(remove).toHaveBeenCalledTimes(1);
    expect(getThread(harness.db, created.id)?.status).toBe("idle");
    installTarget({
      locate: locateWorkspace,
      provision: () => readyAt(host),
      remove,
    });
    const response = await harness.app.request(
      `/api/v1/threads/${created.id}/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          input: textInput("Continue after stopping setup"),
          mode: "auto",
        }),
      },
    );
    expect(response.status, await response.text()).toBe(200);
    const start = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.start" && command.threadId === created.id,
    );
    expect(start.command).toMatchObject({
      input: textInput("Continue after stopping setup"),
    });
    expect(getThread(harness.db, created.id)?.environmentId).not.toBe(
      environmentId,
    );
    await reportQueuedCommandError(harness, start, {
      errorCode: "test_cleanup",
      errorMessage: "Settle test start",
    });
  });
});
