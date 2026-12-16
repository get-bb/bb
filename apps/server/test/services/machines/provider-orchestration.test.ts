import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEnvironment,
  createHostId,
  environments,
  getHost,
  getEnvironment,
  getStoredProviderModelCatalog,
  hosts,
  archiveThread,
  replaceStoredProviderModelCatalog,
  setThreadStartupContext,
  updateHost,
} from "@bb/db";
import { createDeferredPromise } from "@bb/test-helpers";
import { eq } from "drizzle-orm";
import type { JsonValue } from "@bb/domain";
import {
  MachineProviders,
  MachineBootstrap,
  type MachineCreation,
  type MachineExecutor,
  type MachineProvider,
} from "@get-bb/plugin/machine-providers";
import { defineService, method } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import * as v from "valibot";
import type { PluginMachineProviderDeclaration } from "@get-bb/plugin-sdk";
import {
  waitForMachineMaintenance,
  askMachineLaunch,
  requestAutomaticMachineRemoval,
  requestMachineRemoval,
  requestMachineSuspension,
  submitMachine,
  sweepMachineLifecycles,
  sweepProviderMachine,
} from "../../../src/services/machines/provider-orchestration.js";
import {
  ensureProjectSourceOnHost,
  hasPendingProjectSourceSetupOnHost,
} from "../../../src/services/projects/project-source-setup.js";
import { setPluginMachineProviderBridge } from "../../../src/services/plugins/plugin-machine-provider-registry.js";
import {
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../../helpers/commands.js";
import { readJson } from "../../helpers/json.js";
import { installMachineProvider } from "../../helpers/machine-provider.js";
import {
  seedPrimaryHost,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import {
  MachineProvisioning,
  MachineOptions,
  MachinePower,
  MachineRemoval,
} from "@get-bb/plugin/machines";
import {
  installServiceEntry,
  installServiceReader,
} from "../../helpers/service-reader.js";
import { startTestServer, withTestHarness } from "../../helpers/test-app.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setPluginMachineProviderBridge(undefined);
});

const metadata = {
  id: "test-machine",
  displayName: "Test machine",
  description: "Provision a test machine.",
  icon: "Terminal",
};
const removed = async () => ({ status: "removed" as const });

it.each(["control", "service"])(
  "launches one keyed machine, keeps provider choices read-only and preserves lifecycle phases (%s)",
  exercisePower,
);
async function exercisePower(kind: string) {
  const server = await startTestServer();
  const launch = createDeferredPromise<void>();
  const awaken = createDeferredPromise<void>();
  try {
    const { host } = seedHostSession(server.deps, { id: "test-primary" });
    seedPrimaryHost(server.deps, host.id);
    const { project } = seedProjectWithSource(server.deps, { hostId: host.id });
    const owner = seedThread(server.deps, { projectId: project.id });
    const provider = "test-machine";
    const input = {
      inputs: null,
      key: "same-launch",
      wait: false,
      ownerThreadId: owner.id,
    };
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: choices } = await installServiceReader(
      server,
      "machine-options",
      MachineOptions,
      (c) => c.providers(),
    );
    const { client: power } = await installServiceReader(
      server,
      "machine-power",
      MachinePower,
      (c) => c.suspend(host.id),
    );
    const { client, refused, scoped } = await installServiceReader(
      server,
      "machine-creation",
      MachineProvisioning,
      (c) => c.create(provider, input),
    );
    const { client: removal } = await installServiceReader(
      server,
      "machine-removal",
      MachineRemoval,
      (c) => c.delete(host.id),
    );
    expect(refused).toContain("active plugin");
    expect(choices).not.toHaveProperty("create");
    expect(client).not.toHaveProperty("suspend");
    expect(power).not.toHaveProperty("delete");
    expect(removal).not.toHaveProperty("forceRemove");
    expect(removal).not.toHaveProperty("reconnect");
    const starts: string[] = [];
    const suspend = vi.fn(async () => ({ resource: { id: "machine" } }));
    const resume = vi.fn(async () => {
      await awaken.promise;
      return { resource: { id: "machine" } };
    });
    const remove = vi.fn(async () => ({ status: "removed" as const }));
    const definition: MachineProvider = {
      ...metadata,
      reconcileCleanup: removed,
      async create({ key }) {
        starts.push(key);
        await launch.promise;
        return { status: "created", name: "Virtual", resource: { key } };
      },
      suspend,
      resume,
      remove,
    };
    if (kind === "control") installMachineProvider(definition);
    else {
      setPluginMachineProviderBridge(server.pluginService.machineProviders);
      await installServiceEntry(
        server,
        "machine-offer",
        definePlugin({
          inject: [MachineProviders],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("machinesBootstrap");
            expect(ctx).not.toHaveProperty("machinesProvisioning");
            ctx.machinesProviders.register(definition);
          },
        }),
      );
    }
    const native = server.pluginService.getApi("machine-creation")!.sdk.hosts;
    const providers = await choices.providers();
    expect(providers).toEqual(await native.experimental_listProviders());
    expect(providers).toContainEqual(
      expect.objectContaining({ id: provider, supportsSuspend: true }),
    );
    await expect(
      client.create(provider, { ...input, ownerThreadId: "missing" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      client.create(provider, input, AbortSignal.abort()),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(client.create, null, [
        provider,
        { ...input, machineProviderId: "alternate" },
      ]),
    ).rejects.toThrow();
    expect(starts).toHaveLength(0);
    const first = await client.create(provider, input);
    expect(first).toMatchObject({
      ownerThreadId: owner.id,
      lifecycle: { phase: "creating" },
    });
    const connection = new AbortController();
    const ask = vi.spyOn(native, "experimental_create");
    const cancelled = scoped(connection.signal).create(provider, {
      ...input,
      wait: true,
    });
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    connection.abort();
    await expect(cancelled).rejects.toThrow();
    expect(getHost(server.db, first.id)?.phase).toBe("creating");
    ask.mockRestore();
    const second = await native.experimental_create({
      machineProviderId: provider,
      ...input,
    });
    expect(second.id).toBe(first.id);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    launch.resolve();
    const id = first.id;
    const active = await client.create(provider, { ...input, wait: true });
    expect(active).toMatchObject({ id, lifecycle: { phase: "active" } });
    expect(starts).toHaveLength(1);
    await expect(power.suspend(host.id)).rejects.toMatchObject({
      status: 400,
      code: "server_host_lifecycle_refused",
    });
    await expect(removal.delete(host.id)).rejects.toMatchObject({
      status: 400,
      code: "primary_host_removal_refused",
    });
    await expect(removal.retryCleanup(id)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      Reflect.apply(removal.delete, null, [id, { force: true }]),
    ).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
    await power.suspend(id);
    await waitForMachineMaintenance(server.deps, id);
    expect(getHost(server.db, id)?.phase).toBe("suspended");
    expect(suspend).toHaveBeenCalledTimes(1);
    await power.reconcile(id);
    await waitForMachineMaintenance(server.deps, id);
    expect(suspend).toHaveBeenCalledTimes(2);
    expect((await power.resume(id)).lifecycle.phase).toBe("resuming");
    awaken.resolve();
    await vi.waitFor(() =>
      expect(getHost(server.db, id)?.phase).toBe("active"),
    );
    expect(resume).toHaveBeenCalledTimes(1);
    expect(await removal.delete(id)).toEqual({
      ok: true,
      progress: "complete",
      warnings: [],
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(
      await native.get({ hostId: id, includeRemoved: true }),
    ).toMatchObject({ lifecycle: { phase: "destroyed" } });
    await server.pluginService.setEnabled("machine-power", false);
    expect(() => power.suspend(id)).toThrow();
  } finally {
    launch.resolve();
    awaken.resolve();
    vi.unstubAllGlobals();
    await server.close();
  }
}

it("accepts only the live launch object from the owning provider, once, and revokes its saved checkpoints", async () => {
  await withTestHarness(async (harness) => {
    const service = harness.pluginService;
    const pluginId = "machine-launcher";
    setPluginMachineProviderBridge(service.machineProviders);
    const exec = vi.fn(async () => ({ exitCode: 0 }));
    const executor: MachineExecutor = { exec };
    type Connect = (
      creation: MachineCreation,
      executor: MachineExecutor,
    ) => Promise<{ hostId: string }>;
    let other!: Connect;
    await installServiceEntry(
      harness,
      "separate-owner",
      definePlugin({
        inject: [MachineBootstrap],
        apply(ctx) {
          other = ctx.machinesBootstrap.connect;
        },
      }),
    );
    let late!: MachineCreation;
    let connect!: Connect;
    let reject = false;
    const launch = vi.fn();
    const rollback = vi.fn();
    const invalid = vi.fn();
    await installServiceEntry(
      harness,
      pluginId,
      definePlugin({
        inject: [MachineProviders, MachineBootstrap],
        apply(ctx) {
          const offers = ctx.machinesProviders;
          expect(offers).not.toHaveProperty("getResource");
          expect(ctx.machinesBootstrap).not.toHaveProperty("register");
          expect(() =>
            offers.register({
              ...metadata,
              create: invalid,
              remove: removed,
              reconcileCleanup: removed,
              suspend: async () => ({ resource: "bad" }),
            }),
          ).toThrow(/together/);
          offers.register({
            ...metadata,
            inputs: v.strictObject({ size: v.optional(v.number(), 1) }),
            availability: () => ({ status: "available" }),
            validate: ({ inputs }) =>
              inputs.size === 1
                ? { action: "accept" }
                : { action: "refuse", message: "Unsupported machine size" },
            async create(context) {
              const { key, attempt, inputs } = context;
              launch({ key, attempt, size: inputs.size });
              late = context;
              await context.checkpoint({ stage: "ready" });
              await expect(other(context, executor)).rejects.toThrow(/owned/);
              await expect(connect({ ...context }, executor)).rejects.toThrow(
                /owned/,
              );
              context.key = "different-key";
              const connected = await connect(context, executor);
              await expect(connect(context, executor)).rejects.toThrow(
                /unused/,
              );
              return {
                status: "created",
                name: "Scripted machine",
                resource: { linked: connected.hostId },
              };
            },
            remove: removed,
            reconcileCleanup: removed,
          });
          if (reject) {
            rollback();
            throw Error("broken update");
          }
          connect = ctx.machinesBootstrap.connect;
        },
      }),
    );
    const registered = service.machineProviders.getMachineProvider(
      metadata.id,
    )!;
    const api = service.getApi(pluginId)!.experimental_machines;
    const port = vi
      .spyOn(api, "bootstrap")
      .mockImplementation(
        async ({ report, key, signal, executor: received }) => {
          expect(getHostByKey()?.resource).toEqual({ stage: "ready" });
          expect(key).toBe("test-key");
          expect(signal.aborted).toBe(false);
          expect(received).toBe(executor);
          report.step("Linked to test fixture");
          return { hostId: "scripted" };
        },
      );
    const getHostByKey = () =>
      harness.db
        .select()
        .from(hosts)
        .where(eq(hosts.launchKey, "test-key"))
        .get();
    const request = { key: "test-key", machineProviderId: metadata.id };
    await expect(
      submitMachine(harness.deps, { ...request, inputs: { size: 4 } }),
    ).rejects.toThrow(/Unsupported machine size/);
    expect(getHostByKey()).toBeUndefined();
    reject = true;
    expect(await service.reload(pluginId)).toMatchObject({
      ok: false,
      error: expect.stringContaining("broken update"),
    });
    expect(rollback).toHaveBeenCalledOnce();
    expect(
      service.machineProviders.getMachineProvider(metadata.id)?.provider,
    ).toBe(registered.provider);
    const created = await submitMachine(harness.deps, {
      ...request,
      inputs: {},
    });
    await vi.waitFor(() =>
      expect(getHost(harness.db, created.id)).toMatchObject({
        phase: "active",
        resource: { linked: "scripted" },
      }),
    );
    expect(launch).toHaveBeenCalledExactlyOnceWith({
      key: "test-key",
      attempt: 1,
      size: 1,
    });
    expect(port).toHaveBeenCalledOnce();
    expect(exec).not.toHaveBeenCalled();
    expect(invalid).not.toHaveBeenCalled();
    await expect(late.checkpoint("late")).rejects.toThrow();
    expect(() => late.report.log("late")).toThrow();
    await expect(connect(late, executor)).rejects.toThrow(/unused/);
    reject = false;
    const stale = connect;
    expect(await service.reload(pluginId)).toMatchObject({ ok: true });
    await expect(async () => stale(late, executor)).rejects.toThrow();
    await expect(async () =>
      registered.provider.availability!(),
    ).rejects.toThrow();
    await service.setEnabled(pluginId, false);
    expect(
      service.machineProviders.getMachineProvider(metadata.id),
    ).toBeUndefined();
  });
});
it("discards a late bootstrap result and reconciles a canceled launch without a second allocation", async () => {
  await withTestHarness(async (harness) => {
    const service = harness.pluginService;
    const id = "canceled-launch";
    setPluginMachineProviderBridge(service.machineProviders);
    const linked = vi.fn();
    const started = createDeferredPromise<void>();
    const cleanup = vi.fn(removed);
    const exec = vi.fn(async () => ({ exitCode: 0 }));
    const remove = vi.fn(removed);
    await installServiceEntry(
      harness,
      id,
      definePlugin({
        inject: [MachineProviders, MachineBootstrap],
        apply(ctx) {
          ctx.machinesProviders.register({
            ...metadata,
            async create(operation) {
              const result = await ctx.machinesBootstrap.connect(operation, {
                exec,
              });
              linked(result);
              return { status: "created", name: "late", resource: "late" };
            },
            reconcileCleanup: cleanup,
            remove,
          });
        },
      }),
    );
    const port = vi
      .spyOn(service.getApi(id)!.experimental_machines, "bootstrap")
      .mockImplementation(async ({ signal }) => {
        started.resolve();
        await new Promise<void>((done) =>
          signal.addEventListener("abort", () => done(), { once: true }),
        );
        return { hostId: "late" };
      });
    const host = await submitMachine(harness.deps, {
      machineProviderId: metadata.id,
      key: "interrupted",
      inputs: null,
    });
    await started.promise;
    const response = await harness.app.request("/api/v1/hosts/" + host.id, {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(port).toHaveBeenCalledOnce();
    expect(linked).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "interrupted" }),
    );
    expect(getHost(harness.db, host.id)).toMatchObject({
      phase: "destroyed",
      teardownStatus: "removed",
    });
  });
});

it("rolls back both machine offers when a dependency update duplicates a new ID", async () => {
  await withTestHarness(async (harness) => {
    const service = harness.pluginService;
    const offers = service.machineProviders;
    const Link = defineService("allocation-source", {
      version: method({ output: v.string() }),
    });
    let conflict = false;
    const offer = (id: string): MachineProvider => ({
      ...metadata,
      id: conflict ? "shared-id" : id,
      async create() {
        return { status: "failed", message: "No allocation" };
      },
      reconcileCleanup: removed,
      remove: removed,
    });
    await installServiceEntry(
      harness,
      "left-source",
      definePlugin({
        inject: [MachineProviders],
        provides: [Link],
        apply(ctx) {
          ctx.provide(Link, { version: () => "one" });
          ctx.machinesProviders.register(offer("left-id"));
        },
      }),
    );
    await installServiceEntry(
      harness,
      "right-source",
      definePlugin({
        inject: [MachineProviders, Link],
        apply(ctx) {
          ctx.machinesProviders.register(offer("right-id"));
        },
      }),
    );
    const get = (id: string) => offers.getMachineProvider(id)?.provider;
    const first = get("left-id"),
      second = get("right-id");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    conflict = true;
    expect(await service.reload("left-source")).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        "Machine provider already claimed: shared-id",
      ),
    });
    expect(get("shared-id")).toBeUndefined();
    expect(get("left-id")).toBe(first);
    expect(get("right-id")).toBe(second);
    conflict = false;
    expect(await service.reload("left-source")).toMatchObject({ ok: true });
    expect(get("left-id")).not.toBe(first);
    expect(get("right-id")).not.toBe(second);
  });
});
describe("machine creation hosts", () => {
  it("recovers a persisted creating host with its original launch key", async () =>
    withTestHarness(async (harness) => {
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const calls: Array<{ attempt: number; key: string }> = [];
      installMachineProvider({
        create: async ({ attempt, key }) => {
          calls.push({ attempt, key });
          started.resolve();
          await release.promise;
          return {
            status: "created",
            name: "Recovered machine",
            resource: { allocation: "same" },
          };
        },
      });

      const submitted = await submitMachine(harness.deps, {
        key: "thread-machine",
        machineProviderId: "test-machine",
        inputs: null,
      });
      await started.promise;
      expect(submitted).toMatchObject({
        id: expect.stringMatching(/^host_/u),
        lifecycle: {
          phase: "creating",
          message: "Creating Test machine…",
        },
      });
      expect(getHost(harness.db, submitted.id)).toMatchObject({
        launchKey: "thread-machine",
        attempt: 1,
        phase: "creating",
      });

      release.resolve();
      await expect
        .poll(() => getHost(harness.db, submitted.id)?.phase)
        .toBe("active");
      expect(calls).toEqual([{ attempt: 1, key: "thread-machine" }]);
      expect(getHost(harness.db, submitted.id)).toMatchObject({
        name: "Recovered machine",
        inputs: null,
        resource: { allocation: "same" },
      });

      const restartedId = createHostId();
      const now = Date.now();
      harness.db
        .insert(hosts)
        .values({
          id: restartedId,
          name: "Test machine restart",
          type: "persistent",
          machineProviderId: "test-machine",
          machineOperationId: "test-machine-plugin:restart",
          launchKey: "restart-key",
          inputs: null,
          attempt: 1,
          phase: "creating",
          statusMessage: "Creating Test machine…",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      await sweepMachineLifecycles(harness.deps);
      expect(getHost(harness.db, restartedId)).toMatchObject({
        phase: "active",
        resource: { allocation: "same" },
      });
    }));

  it("uses one live row per launch key and reuses the key after destruction", async () =>
    withTestHarness(async (harness) => {
      const record = installMachineProvider();
      expect(
        askMachineLaunch(harness.deps, {
          lifetime: "standalone",
          key: "stable-key",
          record,
          inputs: null,
        }).action,
      ).toBe("wait");
      await expect
        .poll(
          () =>
            harness.db
              .select()
              .from(hosts)
              .all()
              .find((row) => row.launchKey === "stable-key")?.phase,
        )
        .toBe("active");
      const firstHost = harness.db
        .select()
        .from(hosts)
        .all()
        .find((row) => row.launchKey === "stable-key")!;
      expect(requestMachineRemoval(harness.deps, firstHost.id)).toBe(true);
      await sweepProviderMachine(harness.deps, firstHost.id);
      expect(getHost(harness.db, firstHost.id)?.phase).toBe("destroyed");

      askMachineLaunch(harness.deps, {
        lifetime: "standalone",
        key: "stable-key",
        record,
        inputs: null,
      });
      const rows = harness.db
        .select()
        .from(hosts)
        .all()
        .filter((row) => row.launchKey === "stable-key");
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.destroyedAt === null)).toMatchObject({
        attempt: 2,
        phase: "creating",
      });
    }));

  it("preserves failed creation output until the launch caller consumes it", async () =>
    withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(20_000);
      const cleanupStarted = createDeferredPromise<void>();
      const finishCleanup = createDeferredPromise<void>();
      const message =
        "Machine bootstrap command failed:\nbb-machine-install: 9: node: not found\nbb-machine-install: 9: curl: not found";
      const record = installMachineProvider({
        create: async ({ report }) => {
          report.step("Bootstrapping machine");
          report.log("bb-machine-install: 9: node: not found\n");
          report.log("bb-machine-install: 9: curl: not found\n");
          return { status: "failed", message };
        },
        reconcileCleanup: async () => {
          cleanupStarted.resolve();
          await finishCleanup.promise;
          return { status: "removed" };
        },
      });

      expect(
        askMachineLaunch(harness.deps, {
          lifetime: "standalone",
          key: "failed-bootstrap",
          record,
          inputs: null,
        }).action,
      ).toBe("wait");
      await expect
        .poll(
          () =>
            harness.db
              .select()
              .from(hosts)
              .all()
              .find((row) => row.launchKey === "failed-bootstrap")?.phase,
        )
        .toBe("removing");

      const rejected = askMachineLaunch(harness.deps, {
        lifetime: "standalone",
        key: "failed-bootstrap",
        record,
        inputs: null,
      });
      expect(rejected).toEqual({
        action: "reject",
        message,
        log: expect.stringContaining("curl: not found"),
      });
      await cleanupStarted.promise;
      const host = harness.db
        .select()
        .from(hosts)
        .all()
        .find((row) => row.launchKey === "failed-bootstrap");
      expect(host).toMatchObject({
        phase: "removing",
        statusMessage: message,
        teardownStatus: "running",
      });

      finishCleanup.resolve();
      await expect
        .poll(() => getHost(harness.db, host!.id)?.phase)
        .toBe("destroyed");
      expect(getHost(harness.db, host!.id)?.statusMessage).toBe(message);
    }));

  it("cancels by removing and reconciles without a checkpoint", async () =>
    withTestHarness(async (harness) => {
      const started = createDeferredPromise<void>();
      const reconcileCleanup = vi.fn(async () => ({
        status: "removed" as const,
      }));
      installMachineProvider({
        create: async ({ signal }) => {
          started.resolve();
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
          throw new Error("unreachable");
        },
        reconcileCleanup,
      });
      const host = await submitMachine(harness.deps, {
        key: "cancel-key",
        machineProviderId: "test-machine",
        inputs: null,
      });
      await started.promise;

      const response = await harness.app.request(`/api/v1/hosts/${host.id}`, {
        method: "DELETE",
      });
      expect(response.status).toBe(200);
      expect(reconcileCleanup).toHaveBeenCalledOnce();
      expect(getHost(harness.db, host.id)).toMatchObject({
        phase: "destroyed",
        teardownStatus: "removed",
      });
    }));

  it("removes a checkpoint and fences stale checkpoint ownership", async () =>
    withTestHarness(async (harness) => {
      const checkpointed = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      let lateCheckpoint:
        | ((value: Exclude<JsonValue, null>) => Promise<void>)
        | undefined;
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      installMachineProvider({
        create: async ({ checkpoint, signal }) => {
          lateCheckpoint = checkpoint;
          await checkpoint({ allocation: "one" });
          checkpointed.resolve();
          await release.promise;
          signal.throwIfAborted();
          return {
            status: "created",
            name: "Checkpointed machine",
            resource: { allocation: "one" },
          };
        },
        remove,
      });
      const host = await submitMachine(harness.deps, {
        key: "checkpoint-key",
        machineProviderId: "test-machine",
        inputs: null,
      });
      await checkpointed.promise;
      const operationId = getHost(harness.db, host.id)!.machineOperationId;
      updateHost(harness.db, harness.hub, host.id, {
        machineOperationId: "test-machine-plugin:replacement-owner",
      });
      await expect(lateCheckpoint?.({ allocation: "stale" })).rejects.toThrow(
        "no longer owns",
      );
      updateHost(harness.db, harness.hub, host.id, {
        machineOperationId: operationId,
      });
      expect(requestMachineRemoval(harness.deps, host.id)).toBe(true);
      release.resolve();
      await sweepProviderMachine(harness.deps, host.id);
      expect(remove).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: host.id,
          resource: { allocation: "one" },
        }),
      );
    }));
});

describe("machine retirement", () => {
  it.each([1, 2])(
    "retires each of %i machines only after every project and shared environment releases it",
    async (machineCount) =>
      withTestHarness(async (harness) => {
        const remove = vi.fn(async () => ({ status: "removed" as const }));
        installMachineProvider({ ephemeral: true, remove });
        const machineIds = Array.from({ length: machineCount }, () => {
          const id = createHostId();
          const now = Date.now();
          harness.db
            .insert(hosts)
            .values({
              id,
              name: id,
              type: "ephemeral",
              machineProviderId: "test-machine",
              phase: "active",
              resource: { allocation: id },
              createdAt: now,
              updatedAt: now,
            })
            .run();
          return id;
        });
        const projects = ["alpha", "beta"].map(
          (name) =>
            seedProjectWithSource(harness.deps, {
              hostId: machineIds[0],
              path: `/tmp/${name}`,
            }).project,
        );
        const allocations = machineIds.map((hostId) => ({
          hostId,
          environments: projects.flatMap((project) =>
            ["checkout", "worktree"].map((kind) => {
              const environment = createEnvironment(harness.db, harness.hub, {
                projectId: project.id,
                hostId,
                path: `/tmp/${hostId}/${project.id}/${kind}`,
                providerOwnsPath: false,
                status: "ready",
                environmentProvider: null,
              });
              return {
                environment,
                threads: Array.from({ length: 2 }, () =>
                  seedThread(harness.deps, {
                    projectId: project.id,
                    environmentId: environment.id,
                    status: "idle",
                  }),
                ),
              };
            }),
          ),
        }));
        for (const allocation of allocations) {
          updateHost(harness.db, harness.hub, allocation.hostId, {
            launchKey: allocation.environments[0].threads[0].id,
          });
          const owners = allocation.environments.flatMap(
            (entry) => entry.threads,
          );
          for (const [index, thread] of owners.entries()) {
            expect(
              requestAutomaticMachineRemoval(harness.deps, allocation.hostId),
            ).toBe(false);
            archiveThread(harness.db, harness.hub, thread.id);
            expect(
              requestAutomaticMachineRemoval(harness.deps, allocation.hostId),
            ).toBe(index === owners.length - 1);
          }
          await sweepProviderMachine(harness.deps, allocation.hostId);
          expect(getHost(harness.db, allocation.hostId)).toMatchObject({
            phase: "destroyed",
            teardownAttempt: 1,
            teardownStatus: "removed",
            resource: null,
          });
          for (const entry of allocation.environments) {
            expect(
              getEnvironment(harness.db, entry.environment.id)?.status,
            ).toBe("destroyed");
          }
          for (const other of allocations.slice(
            allocations.indexOf(allocation) + 1,
          )) {
            expect(getHost(harness.db, other.hostId)?.phase).toBe("active");
            for (const entry of other.environments) {
              expect(
                getEnvironment(harness.db, entry.environment.id)?.status,
              ).toBe("ready");
            }
          }
        }
        expect(remove).toHaveBeenCalledTimes(machineCount);
      }),
  );

  it("preserves explicit removal of a machine with an unattached pending start", async () =>
    withTestHarness(async (harness) => {
      const remove = vi.fn(async () => ({ status: "removed" as const }));
      installMachineProvider({ ephemeral: true, remove });
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status: "pending",
      });
      setThreadStartupContext(harness.db, {
        threadId: thread.id,
        startupContext: JSON.stringify({
          kind: "pending",
          environmentIntent: {
            type: "provider",
            machine: { type: "existing", hostId: host.id },
          },
        }),
      });
      updateHost(harness.db, harness.hub, host.id, {
        type: "ephemeral",
        machineProviderId: "test-machine",
        resource: {},
      });
      expect(requestAutomaticMachineRemoval(harness.deps, host.id)).toBe(false);
      expect(requestMachineRemoval(harness.deps, host.id)).toBe(true);
      await sweepProviderMachine(harness.deps, host.id);
      expect(remove).toHaveBeenCalledOnce();
      expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
    }));

  it("keeps a persistent machine with no threads", async () =>
    withTestHarness(async (harness) => {
      installMachineProvider();
      const { host } = seedHostSession(harness.deps);
      updateHost(harness.db, harness.hub, host.id, {
        machineProviderId: "test-machine",
        type: "persistent",
        phase: "active",
        resource: { allocation: "persistent" },
      });
      expect(requestAutomaticMachineRemoval(harness.deps, host.id)).toBe(false);
      expect(getHost(harness.db, host.id)?.phase).toBe("active");
    }));

  it("waits for in-flight cleanup before a second sweep completes", async () =>
    withTestHarness(async (harness) => {
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const remove = vi.fn(async () => {
        started.resolve();
        await release.promise;
        return { status: "removed" as const };
      });
      installMachineProvider({ remove });
      const { host } = seedHostSession(harness.deps);
      updateHost(harness.db, harness.hub, host.id, {
        machineProviderId: "test-machine",
        resource: { allocation: "cancelled" },
        phase: "active",
      });
      expect(requestMachineRemoval(harness.deps, host.id)).toBe(true);
      const first = sweepProviderMachine(harness.deps, host.id);
      await started.promise;
      let settled = false;
      const second = sweepProviderMachine(harness.deps, host.id).then(() => {
        settled = true;
      });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);
      } finally {
        release.resolve();
        await Promise.all([first, second]);
      }
      expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
      expect(remove).toHaveBeenCalledOnce();
    }));

  it("deletes the removed machine's stored provider model catalogs", async () =>
    withTestHarness(async (harness) => {
      installMachineProvider();
      const { host } = seedHostSession(harness.deps);
      updateHost(harness.db, harness.hub, host.id, {
        machineProviderId: "test-machine",
        resource: { allocation: "cancelled" },
        phase: "active",
      });
      const key = { hostId: host.id, providerId: "codex", scopeKey: "" };
      replaceStoredProviderModelCatalog(harness.db, {
        row: {
          ...key,
          fingerprint: "fingerprint",
          modelsJson: "[]",
          selectedOnlyModelsJson: "[]",
          fetchedAt: 1,
        },
        pruneWorkspaceRowsFetchedBefore: null,
      });

      expect(requestMachineRemoval(harness.deps, host.id)).toBe(true);
      await sweepProviderMachine(harness.deps, host.id);

      expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
      expect(getStoredProviderModelCatalog(harness.db, key)).toBeNull();
    }));

  it("announces the removed machine to plugins once", async () =>
    withTestHarness(async (harness) => {
      installMachineProvider();
      const { host } = seedHostSession(harness.deps);
      updateHost(harness.db, harness.hub, host.id, {
        machineProviderId: "test-machine",
        resource: { allocation: "cancelled" },
        phase: "active",
      });
      const announced = vi.spyOn(
        harness.pluginService.events,
        "emitHostDeleted",
      );

      expect(requestMachineRemoval(harness.deps, host.id)).toBe(true);
      await sweepProviderMachine(harness.deps, host.id);
      await sweepProviderMachine(harness.deps, host.id);

      expect(announced).toHaveBeenCalledOnce();
      expect(announced.mock.calls[0]?.[0]).toMatchObject({
        id: host.id,
        phase: "destroyed",
        destroyedAt: expect.any(Number),
      });
    }));

  it("retries failed teardown at removeRetryAt", async () =>
    withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(20_000);
      const remove = vi
        .fn()
        .mockResolvedValueOnce({ status: "failed" as const, message: "busy" })
        .mockResolvedValueOnce({ status: "removed" as const });
      installMachineProvider({ remove });
      const id = createHostId();
      harness.db
        .insert(hosts)
        .values({
          id,
          name: "Remove me",
          type: "ephemeral",
          machineProviderId: "test-machine",
          phase: "active",
          resource: { allocation: "one" },
          createdAt: 1,
          updatedAt: 1,
        })
        .run();

      await sweepMachineLifecycles(harness.deps);
      expect(getHost(harness.db, id)).toMatchObject({
        phase: "removing",
        removeRetryAt: 80_000,
        teardownStatus: "failed",
      });
      vi.setSystemTime(79_999);
      await sweepMachineLifecycles(harness.deps);
      expect(remove).toHaveBeenCalledOnce();
      vi.setSystemTime(80_000);
      await sweepMachineLifecycles(harness.deps);
      expect(remove).toHaveBeenCalledTimes(2);
      expect(getHost(harness.db, id)?.phase).toBe("destroyed");
    }));
});

describe("machine suspension", () => {
  it("requests removal during an in-flight sweep when the last ephemeral thread is archived", async () =>
    withTestHarness(async (harness) => {
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      installMachineProvider({
        suspend: async () => ({ resource: { id: "owned" } }),
        resume: async () => {
          started.resolve();
          await release.promise;
          return { resource: { id: "owned" } };
        },
      });
      const target = seedHostSession(harness.deps, { id: "sweeping-resume" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: target.host.id,
      });
      const environment = createEnvironment(harness.db, harness.hub, {
        projectId: project.id,
        hostId: target.host.id,
        path: "/tmp/sweeping-resume",
        providerOwnsPath: false,
        status: "ready",
        environmentProvider: null,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      updateHost(harness.db, harness.hub, target.host.id, {
        machineProviderId: "test-machine",
        type: "ephemeral",
        phase: "resuming",
        resource: { id: "owned" },
        suspendedAt: Date.now(),
      });
      harness.hub.unregisterDaemon(target.session.id);
      const first = sweepMachineLifecycles(harness.deps);
      await started.promise;
      try {
        archiveThread(harness.db, harness.hub, thread.id);
        await sweepMachineLifecycles(harness.deps);
        expect(getHost(harness.db, target.host.id)?.phase).toBe("removing");
      } finally {
        release.resolve();
        await first;
      }
      await sweepMachineLifecycles(harness.deps);
      expect(getHost(harness.db, target.host.id)?.phase).toBe("destroyed");
    }));

  it("returns the durable resuming phase from an explicit resume request", async () =>
    withTestHarness(async (harness) => {
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();
      const target = seedHostSession(harness.deps, { id: "explicit-resume" });
      installMachineProvider({
        suspend: async () => ({ resource: { id: "owned" } }),
        resume: async () => {
          started.resolve();
          await release.promise;
          return { resource: { id: "owned" } };
        },
      });
      updateHost(harness.db, harness.hub, target.host.id, {
        machineProviderId: "test-machine",
        phase: "suspended",
        resource: { id: "owned" },
        suspendedAt: Date.now(),
      });
      harness.hub.unregisterDaemon(target.session.id);
      const notifyHost = vi.spyOn(harness.hub, "notifyHost");

      const response = await harness.app.request(
        `/api/v1/hosts/${target.host.id}/resume`,
        { method: "POST" },
      );
      await started.promise;
      try {
        expect(response.status).toBe(202);
        expect(await readJson(response)).toMatchObject({
          lifecycle: { phase: "resuming" },
        });
        expect(getHost(harness.db, target.host.id)?.phase).toBe("resuming");
        expect(notifyHost).toHaveBeenCalledWith(target.host.id, [
          "host-disconnected",
        ]);
      } finally {
        release.resolve();
      }

      await expect
        .poll(() => getHost(harness.db, target.host.id)?.phase)
        .toBe("active");
    }));

  it("rejects each persisted provisioning state and suspends after all clear", async () =>
    withTestHarness(async (harness) => {
      const source = seedHostSession(harness.deps, { id: "setup-source" });
      const target = seedHostSession(harness.deps, { id: "setup-target" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: source.host.id,
      });
      const suspend = vi.fn(async () => ({ resource: { id: "owned" } }));
      installMachineProvider({
        suspend,
        resume: async () => ({ resource: { id: "owned" } }),
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status: "starting",
      });
      updateHost(harness.db, harness.hub, target.host.id, {
        machineProviderId: "test-machine",
        launchKey: thread.id,
        resource: { id: "owned" },
      });

      const expectBusy = async () => {
        const response = await harness.app.request(
          `/api/v1/hosts/${target.host.id}/suspend`,
          { method: "POST" },
        );
        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "machine_busy",
          message:
            "Wait for thread provisioning to finish before suspending this machine.",
        });
        expect(getHost(harness.db, target.host.id)?.phase).toBe("active");
        expect(suspend).not.toHaveBeenCalled();
      };

      await expectBusy();
      archiveThread(harness.db, harness.hub, thread.id);

      const environment = createEnvironment(harness.db, harness.hub, {
        projectId: project.id,
        hostId: target.host.id,
        path: "/tmp/provisioning-environment",
        providerOwnsPath: false,
        status: "provisioning",
        environmentProvider: null,
      });
      await expectBusy();
      harness.db
        .update(environments)
        .set({ status: "ready" })
        .where(eq(environments.id, environment.id))
        .run();

      const setup = ensureProjectSourceOnHost(harness.deps, {
        projectId: project.id,
        projectName: project.name,
        hostId: target.host.id,
        remoteUrl: "https://example.test/team/project.git",
      }).then(
        () => null,
        (error: unknown) => error,
      );
      const path = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone_default_path",
      );
      expect(
        hasPendingProjectSourceSetupOnHost(harness.db, target.host.id),
      ).toBe(true);
      await expectBusy();

      await reportQueuedCommandError(harness, path, {
        errorCode: "git_auth_failed",
        errorMessage: "Stop project setup",
      });
      expect(await setup).toBeInstanceOf(Error);
      expect(
        hasPendingProjectSourceSetupOnHost(harness.db, target.host.id),
      ).toBe(false);

      await requestMachineSuspension(harness.deps, target.host.id);
      expect(suspend).toHaveBeenCalledOnce();
      expect(getHost(harness.db, target.host.id)?.phase).toBe("suspended");
    }));
});

it.each(["null result", "null checkpoint", "missing name"])(
  "rejects a provider's %s and retains a cleanup path",
  async (invalid) =>
    withTestHarness(async (harness) => {
      const reconcileCleanup = vi.fn(async () => ({
        status: "removed" as const,
      }));
      const record = installMachineProvider({ reconcileCleanup });
      Reflect.set(
        record.provider,
        "create",
        async (
          context: Parameters<PluginMachineProviderDeclaration["create"]>[0],
        ) => {
          if (invalid === "null checkpoint")
            await Reflect.apply(context.checkpoint, undefined, [null]);
          if (invalid === "missing name")
            return { status: "created", resource: {} };
          return { status: "created", name: "Invalid machine", resource: null };
        },
      );
      const host = await submitMachine(harness.deps, {
        key: "invalid-resource",
        machineProviderId: record.provider.id,
        inputs: null,
      });
      await expect
        .poll(() => getHost(harness.db, host.id)?.phase)
        .toBe("removing");
      expect(getHost(harness.db, host.id)?.teardownStatus).toBe("failed");
      expect(getHost(harness.db, host.id)?.resource).toBeNull();
      requestMachineRemoval(harness.deps, host.id);
      await sweepProviderMachine(harness.deps, host.id);
      expect(reconcileCleanup).toHaveBeenCalledWith({
        key: "invalid-resource",
        report: expect.any(Object),
        signal: expect.any(AbortSignal),
      });
      expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
    }),
);
