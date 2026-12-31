import {
  Terminals,
  type MachineProviderCreateContext,
  type MachineProviderProgress,
} from "@get-bb/plugin";
import { join, resolve } from "node:path";
import { modalAllocations } from "./allocations.js";
import { sweepModalAllocations } from "./allocation-sweep.js";
import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { fakeService, makeThreadResponse } from "@get-bb/plugin/testing";
import { describe, expect, it, vi } from "vitest";
import type {
  ModalSandboxClient,
  ModalSandboxCreateRequest,
  ModalSandboxHandle,
} from "./providers/modal/client.js";
import { readModalMachineResource } from "./providers/modal/resource.js";
import type { ModalContext } from "./context.js";
import { modalLaunchOptionsSchema } from "./contract.js";
import { createModalSandboxPlugin } from "./server.js";
import { PROVIDER_ID } from "./provider-id.js";

const PLUGIN_ID = "environment-modal-sandbox";
const HOST_ID = "host_modal";
const SETTINGS = {
  tokenId: "tok-id",
  tokenSecret: "tok-secret",
};
const report: MachineProviderProgress = {
  step() {},
  log() {},
};
type Host = Awaited<ReturnType<BbPluginApi["sdk"]["hosts"]["list"]>>[number];

function host(status: Host["status"]): Host {
  return {
    id: HOST_ID,
    name: "Modal sandbox odal",
    type: "persistent",
    status,
    machineProviderId: null,
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: null,
    route: null,
    lastRejectedProtocolVersion: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

interface FakeSandboxState {
  id: string;
  name: string;
  appName: string;
  tags: Record<string, string>;
  connected: boolean;
  terminated: boolean;
}

function createBackend(
  options: {
    crashAfterTerminateOnce?: boolean;
    failSnapshotOnce?: boolean;
  } = {},
) {
  const creates: ModalSandboxCreateRequest[] = [];
  const states: FakeSandboxState[] = [];
  const deletedSnapshots: string[] = [];
  let nextSandbox = 0;
  let nextSnapshot = 0;
  let crashAfterTerminate = options.crashAfterTerminateOnce === true;
  let failSnapshot = options.failSnapshotOnce === true;

  function handle(state: FakeSandboxState): ModalSandboxHandle {
    return {
      sandboxId: state.id,
      async exec(command) {
        if (command[0] === "bootstrap-test") state.connected = true;
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
      async terminate() {
        state.terminated = true;
        state.connected = false;
        if (crashAfterTerminate) {
          crashAfterTerminate = false;
          throw new Error("server crashed after sandbox termination");
        }
      },
      async snapshotFilesystem() {
        if (failSnapshot) {
          failSnapshot = false;
          throw new Error("snapshot creation failed");
        }
        nextSnapshot += 1;
        return `image-${nextSnapshot}`;
      },
    };
  }

  const image = vi.fn(async () => "im-standard");
  const backend: ModalSandboxClient = {
    accountIdentity: async () => "modal-account",
    ensureModalImage: image,
    close() {},
    async observe({ sandboxId }) {
      return {
        running: states.some(
          (state) => state.id === sandboxId && !state.terminated,
        ),
        expiresAt: 24 * 60 * 60_000,
      };
    },
    async create(request) {
      creates.push(request);
      nextSandbox += 1;
      const state = {
        id: `sandbox-${nextSandbox}`,
        name: request.name,
        appName: request.appName,
        tags: request.tags,
        connected: false,
        terminated: false,
      } satisfies FakeSandboxState;
      states.push(state);
      return handle(state);
    },
    async fromId(sandboxId) {
      const state = states.find(
        (candidate) => candidate.id === sandboxId && !candidate.terminated,
      );
      return state === undefined ? null : handle(state);
    },
    async fromName(appName, name) {
      const state = states.find(
        (candidate) =>
          candidate.appName === appName &&
          candidate.name === name &&
          !candidate.terminated,
      );
      return state === undefined ? null : handle(state);
    },
    async *listByKey(key) {
      for (const state of states) {
        if (!state.terminated && state.tags.bbMachineKey === key)
          yield handle(state);
      }
    },
    async deleteSnapshot(imageId) {
      deletedSnapshots.push(imageId);
    },
  };
  return {
    backend,
    image,
    creates,
    states,
    deletedSnapshots,
    crashAfterNextTerminate() {
      crashAfterTerminate = true;
    },
  };
}

async function setup(
  settings: Record<string, string> = SETTINGS,
  options: {
    crashAfterTerminateOnce?: boolean;
    failSnapshotOnce?: boolean;
  } = {},
) {
  const backend = createBackend(options);
  const machineResource = vi.fn(
    async (_hostId: string): Promise<JsonValue | null> => null,
  );
  const fake = createFakePluginHost({
    pluginId: PLUGIN_ID,
    machineResource,
    settings,
    sdk: {
      hosts: {
        list: async () => [
          host(
            backend.states.some((state) => state.connected && !state.terminated)
              ? "connected"
              : "disconnected",
          ),
        ],
      },
    },
  });
  const bootstrap = vi.fn(
    async (request: {
      key: string;
      executor: {
        exec(request: {
          command: string[];
          timeoutMs: number;
          signal: AbortSignal;
          stdin?: string;
        }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
      };
      report: MachineProviderProgress;
      signal: AbortSignal;
    }) => {
      await request.executor.exec({
        command: ["bootstrap-test"],
        timeoutMs: 1000,
        signal: request.signal,
        stdin: "bootstrap-secret",
      });
      return { hostId: HOST_ID };
    },
  );
  Object.assign(fake.bb.experimental_machines, {
    bootstrap,
  });
  const plugin = createModalSandboxPlugin({
    clientFactory: (credentials) => ({
      ...backend.backend,
      accountIdentity: async () =>
        credentials.tokenId === SETTINGS.tokenId
          ? "modal-account"
          : "changed-account",
      create: (request) => backend.backend.create(request),
      fromId: (id) => backend.backend.fromId(id),
      fromName: (appName, name) => backend.backend.fromName(appName, name),
      listByKey: (key) => backend.backend.listByKey(key),
    }),
    now: () => Date.now(),
    sleep: async () => {},
  });
  let context: ModalContext | undefined;
  const terminals = fakeService(Terminals);
  await startPlugin(
    {
      ...plugin,
      apply(ctx) {
        context = ctx as ModalContext;
        return plugin.apply(ctx);
      },
    },
    { bb: fake.bb, services: [terminals] },
  );
  if (context === undefined) throw new Error("plugin not applied");
  const provider = fake.harness.registrations.machineProviders.get(PROVIDER_ID);
  if (provider === undefined)
    throw new Error("machine provider not registered");
  return {
    ...fake,
    context,
    machineResource,
    provider,
    backend,
    bootstrap,
    terminals,
  };
}

function createContext(
  key = "modal-machine-key",
  inputs: JsonValue = {},
): MachineProviderCreateContext {
  return {
    inputs,
    key,
    attempt: 1,
    report,
    signal: new AbortController().signal,
    checkpoint: vi.fn(async (_resource: JsonValue) => {}),
  };
}

describe("Modal machine provider", () => {
  it("reports setup-required without credentials", async () => {
    const harness = await setup({});
    await expect(harness.provider.availability?.()).resolves.toMatchObject({
      status: "setup-required",
    });
    await harness.harness.behavior.runService("account").done;
    expect(harness.harness.inspection.needsConfigurationMessages).toEqual([
      "Set tokenId and tokenSecret in the plugin's settings.",
    ]);
    expect(await harness.harness.callRpc("account.inspect", {})).toMatchObject({
      available: false,
    });
    expect(
      await harness.harness.behavior.runCli(["image", "show"]),
    ).toMatchObject({ exitCode: 0 });
  });

  it("creates once by key and recovers the same host", async () => {
    const harness = await setup();
    const log = vi.fn();
    const progress = { step: vi.fn(), log };
    const first = await harness.provider.create({
      ...createContext(),
      report: progress,
    });
    const second = await harness.provider.create(createContext());
    expect(first).toMatchObject({
      status: "created",
      name: "Modal sandbox tmodal",
    });
    expect(second).toEqual(first);
    expect(harness.backend.creates).toHaveLength(1);
    expect(harness.bootstrap).toHaveBeenCalledTimes(2);
    expect(harness.bootstrap).toHaveBeenLastCalledWith({
      key: "modal-machine-key",
      executor: { exec: expect.any(Function) },
      report,
      signal: expect.any(AbortSignal),
    });
    expect(log.mock.calls.flat().join("")).toContain(
      "Modal sandbox sandbox-1 uses image im-standard",
    );
    expect(log.mock.calls.flat().join("")).toMatch(
      /Modal daemon connected in \d+ ms/u,
    );
  });

  it("resolves configured preset and image names for validation and creation", async () => {
    const harness = await setup();
    const current = modalLaunchOptionsSchema.parse(
      await harness.harness.callRpc("launch.options", {}),
    );
    await harness.harness.callRpc("launch.options.set", {
      presets: [
        { name: "Small", cpu: 0.5, memoryMiB: 512 },
        { name: "Large", cpu: 4, memoryMiB: 8192 },
      ],
      images: [
        ...current.images,
        { name: "Ready", source: "image-id", imageId: "im-ready" },
      ],
    });
    await expect(
      harness.provider.validate?.({ inputs: { preset: "Missing" } }),
    ).resolves.toEqual({
      action: "refuse",
      message: 'The Modal sandbox preset "Missing" is not configured.',
    });
    await expect(
      harness.provider.create(
        createContext("configured-machine", {
          preset: "Large",
          image: "Ready",
        }),
      ),
    ).resolves.toMatchObject({ status: "created" });
    expect(harness.backend.image).not.toHaveBeenCalled();
    expect(harness.backend.creates[0]).toMatchObject({
      cpu: 4,
      memoryMiB: 8192,
      image: { type: "image", imageId: "im-ready" },
    });
  });

  it("passes a named Dockerfile image label into image preparation", async () => {
    const harness = await setup();
    const current = modalLaunchOptionsSchema.parse(
      await harness.harness.callRpc("launch.options", {}),
    );
    const defaultImage = current.images[0];
    if (defaultImage?.source !== "dockerfile") {
      throw new Error("Default image is not a Dockerfile");
    }
    await harness.harness.callRpc("launch.options.set", {
      presets: current.presets,
      images: [
        ...current.images,
        {
          name: "Image 2",
          source: "dockerfile",
          dockerfile: defaultImage.dockerfile,
        },
      ],
    });

    await expect(
      harness.provider.create(
        createContext("named-dockerfile", { image: "Image 2" }),
      ),
    ).resolves.toMatchObject({ status: "created" });
    expect(harness.backend.image).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: "Image 2" }),
    );
  });

  it("reuses vendor allocation after bootstrap fails and passes cancellation through", async () => {
    const harness = await setup();
    const controller = new AbortController();
    const context = { ...createContext(), signal: controller.signal };
    harness.bootstrap.mockRejectedValueOnce(new Error("connection timed out"));
    await expect(harness.provider.create(context)).resolves.toMatchObject({
      status: "failed",
    });
    expect(harness.backend.image).toHaveBeenCalledOnce();
    expect(harness.backend.states[0]?.terminated).toBe(false);
    await expect(harness.provider.create(context)).resolves.toMatchObject({
      status: "created",
    });
    expect(harness.backend.creates).toHaveLength(1);
    expect(harness.bootstrap).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: context.key,
        signal: expect.any(AbortSignal),
      }),
    );
    const { signal } = harness.bootstrap.mock.lastCall![0];
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  it("resumes without receiving a host identity from bootstrap", async () => {
    const harness = await setup();
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    const log = vi.fn();
    const context = {
      hostId: HOST_ID,
      resource: created.resource,
      report: { step: vi.fn(), log },
      signal: new AbortController().signal,
      async checkpoint() {},
    };
    const suspended = await harness.provider.suspend?.(context);
    if (suspended === undefined) throw new Error("suspend not registered");
    await expect(
      harness.provider.resume?.({ ...context, resource: suspended.resource }),
    ).resolves.toMatchObject({
      resource: { sandboxId: "sandbox-2", snapshotImageId: "image-1" },
    });
    expect(harness.backend.creates).toHaveLength(2);
    expect(log.mock.calls.flat().join("")).toContain(
      "Restored Modal sandbox sandbox-2 from image image-1",
    );
    expect(log.mock.calls.flat().join("")).toMatch(
      /Modal daemon connected in \d+ ms/u,
    );
  });

  it.each(["create", "lookup"])(
    "checkpoints a %s result despite cancellation so core can remove without bootstrap",
    async (phase) => {
      const test = await setup();
      if (phase === "lookup") {
        await test.provider.create(createContext());
        test.bootstrap.mockClear();
      }
      const controller = new AbortController();
      if (phase === "create") {
        const create = test.backend.backend.create;
        vi.spyOn(test.backend.backend, "create").mockImplementationOnce(
          async (request) => {
            const sandbox = await create(request);
            controller.abort(new Error("cancelled"));
            return sandbox;
          },
        );
      } else {
        const fromName = test.backend.backend.fromName;
        vi.spyOn(test.backend.backend, "fromName").mockImplementationOnce(
          async (appName, name) => {
            const sandbox = await fromName(appName, name);
            controller.abort(new Error("cancelled"));
            return sandbox;
          },
        );
      }
      const checkpoint = vi.fn(async (_resource: JsonValue) => {});
      await expect(
        test.provider.create({
          ...createContext(),
          signal: controller.signal,
          checkpoint,
        }),
      ).rejects.toThrow("cancelled");
      const resource = checkpoint.mock.calls[0]?.[0];
      expect(resource).toMatchObject({
        key: "modal-machine-key",
        sandboxId: "sandbox-1",
        snapshotImageId: null,
        pendingSnapshotImageIds: [],
      });
      expect(test.bootstrap).not.toHaveBeenCalled();
      expect(test.backend.states[0]?.terminated).toBe(false);
      if (resource == null) throw new Error("missing checkpoint");
      await test.provider.remove({
        hostId: HOST_ID,
        resource,
        report,
        signal: new AbortController().signal,
      });
      expect(test.backend.states[0]?.terminated).toBe(true);
    },
  );

  it("does not bootstrap or tear down when checkpoint persistence fails", async () => {
    const test = await setup();
    const checkpoint = vi.fn(async (_resource: JsonValue) => {
      throw new Error("checkpoint failed");
    });
    expect(
      await test.provider.create({ ...createContext(), checkpoint }),
    ).toMatchObject({ status: "failed" });
    expect(test.bootstrap).not.toHaveBeenCalled();
    expect(test.backend.states[0]?.terminated).toBe(false);
    expect(await test.provider.create(createContext())).toMatchObject({
      status: "created",
    });
    expect(test.backend.creates).toHaveLength(1);
  });

  it("cleans matching allocations across apps after checkpoint failure without touching unrelated compute", async () => {
    const test = await setup({ ...SETTINGS, appName: "original" });
    try {
      const context = createContext();
      context.checkpoint = async () => {
        throw new Error("checkpoint refused");
      };
      expect(await test.provider.create(context)).toMatchObject({
        status: "failed",
      });
      await test.harness.behavior.setSettings({ appName: "changed" });
      expect(await test.provider.create(context)).toMatchObject({
        status: "failed",
      });
      test.backend.states.push({
        id: "unrelated",
        name: context.key,
        appName: "other",
        tags: {},
        connected: false,
        terminated: false,
      });
      expect(await test.provider.reconcileCleanup(context)).toEqual({
        status: "removed",
      });
      expect(test.backend.states.map((state) => state.terminated)).toEqual([
        true,
        true,
        false,
      ]);
      expect(await test.provider.reconcileCleanup(context)).toEqual({
        status: "removed",
      });
      expect(test.backend.creates).toHaveLength(2);
      expect(test.bootstrap).not.toHaveBeenCalled();
    } finally {
      await test.harness.lifecycle.dispose();
    }
  });

  it.each(["enumeration", "termination", "still running"])(
    "keeps tagged cleanup retryable after %s failure",
    async (failure) => {
      const test = await setup(SETTINGS, {
        crashAfterTerminateOnce: failure === "termination",
      });
      try {
        const context = createContext();
        await test.provider.create(context);
        const list = test.backend.backend.listByKey;
        const lookup = vi.spyOn(test.backend.backend, "listByKey");
        if (failure === "enumeration")
          lookup.mockImplementationOnce(async function* (key) {
            yield* list(key);
            throw new Error("enumeration failed");
          });
        if (failure === "still running")
          lookup.mockImplementationOnce(async function* (key) {
            for await (const sandbox of list(key))
              yield { ...sandbox, terminate: async () => {} };
          });
        expect(await test.provider.reconcileCleanup(context)).toMatchObject({
          status: "failed",
        });
        expect(await test.provider.reconcileCleanup(context)).toEqual({
          status: "removed",
        });
        expect(await test.provider.reconcileCleanup(context)).toEqual({
          status: "removed",
        });
        expect(test.backend.states[0]?.terminated).toBe(true);
        expect(test.backend.creates).toHaveLength(1);
      } finally {
        await test.harness.lifecycle.dispose();
      }
    },
  );

  it("preserves resources across provider suspend, resume, and remove callbacks", async () => {
    const harness = await setup({
      ...SETTINGS,
      environmentVariables: "GH_TOKEN=image-secret-sentinel",
    });
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    const controller = new AbortController();
    const lifecycleContext = {
      hostId: HOST_ID,
      resource: created.resource,
      report,
      signal: controller.signal,
      async checkpoint() {},
    };
    expect(JSON.stringify(harness.backend.creates)).not.toContain(
      "image-secret-sentinel",
    );
    expect(harness.bootstrap.mock.calls[0]?.[0]).not.toHaveProperty(
      "contributedEnv",
    );
    const suspended = await harness.provider.suspend?.(lifecycleContext);
    expect(suspended?.resource).toMatchObject({
      sandboxId: null,
      snapshotImageId: "image-1",
    });
    if (suspended === undefined) throw new Error("suspend not registered");
    const resumed = await harness.provider.resume?.({
      ...lifecycleContext,
      resource: suspended.resource,
    });
    expect(harness.bootstrap).toHaveBeenLastCalledWith({
      key: "modal-machine-key",
      executor: { exec: expect.any(Function) },
      report,
      signal: expect.any(AbortSignal),
    });
    const { signal } = harness.bootstrap.mock.lastCall![0];
    controller.abort();
    expect(signal.aborted).toBe(true);
    lifecycleContext.signal = new AbortController().signal;
    expect(JSON.stringify(harness.backend.creates)).not.toContain(
      "contributedEnv",
    );
    expect(resumed?.resource).toMatchObject({
      sandboxId: "sandbox-2",
      snapshotImageId: "image-1",
    });
    if (resumed === undefined) throw new Error("resume not registered");
    await expect(
      harness.provider.remove({
        ...lifecycleContext,
        resource: resumed.resource,
      }),
    ).resolves.toEqual({ status: "removed" });
    expect(harness.backend.deletedSnapshots).toEqual(["image-1"]);
  });

  it("awaits the resume allocation checkpoint before bootstrap and recovers without allocating again", async () => {
    const harness = await setup();
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    const context = {
      hostId: HOST_ID,
      resource: created.resource,
      report,
      signal: new AbortController().signal,
      checkpoint: vi.fn(async (_resource: JsonValue) => {}),
    };
    const suspended = await harness.provider.suspend?.(context);
    if (suspended === undefined) throw new Error("suspend missing");
    let persisted: JsonValue | null = null;
    harness.bootstrap.mockClear();
    await expect(
      harness.provider.resume?.({
        ...context,
        resource: suspended.resource,
        checkpoint: async (resource) => {
          persisted = resource;
          throw new Error("crash after durable checkpoint");
        },
      }),
    ).rejects.toThrow("crash after durable checkpoint");
    expect(harness.bootstrap).not.toHaveBeenCalled();
    if (persisted === null) throw new Error("checkpoint missing");
    expect(persisted).toMatchObject({ sandboxId: "sandbox-2" });
    const resumed = await harness.provider.resume?.({
      ...context,
      resource: persisted,
    });
    expect(resumed?.resource).toMatchObject({ sandboxId: "sandbox-2" });
    expect(context.checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      harness.bootstrap.mock.invocationCallOrder[0]!,
    );
    expect(harness.bootstrap).toHaveBeenCalledOnce();
  });

  it("checkpoints a restorable snapshot before termination and recovers a crashed suspend", async () => {
    const harness = await setup(SETTINGS, { crashAfterTerminateOnce: true });
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    let checkpoint: JsonValue | null = null;
    await expect(
      harness.provider.suspend?.({
        hostId: HOST_ID,
        resource: created.resource,
        report,
        signal: new AbortController().signal,
        async checkpoint(resource) {
          checkpoint = resource;
        },
      }),
    ).rejects.toThrow("server crashed after sandbox termination");
    expect(checkpoint).toMatchObject({
      sandboxId: "sandbox-1",
      snapshotImageId: "image-1",
    });
    expect(harness.backend.states[0]?.terminated).toBe(true);
    if (checkpoint === null) throw new Error("checkpoint was not persisted");

    await expect(
      harness.provider.suspend?.({
        hostId: HOST_ID,
        resource: checkpoint,
        report,
        signal: new AbortController().signal,
        async checkpoint() {},
      }),
    ).resolves.toEqual({ resource: checkpoint });
  });

  it("reboots surviving compute when resume receives a resource without a snapshot", async () => {
    const harness = await setup(SETTINGS, { failSnapshotOnce: true });
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    const lifecycleContext = {
      hostId: HOST_ID,
      resource: created.resource,
      report,
      signal: new AbortController().signal,
      async checkpoint() {},
    };
    harness.backend.states[0]!.connected = false;

    await expect(harness.provider.suspend?.(lifecycleContext)).rejects.toThrow(
      "snapshot creation failed",
    );
    expect(harness.backend.states[0]).toMatchObject({
      connected: false,
      terminated: false,
    });
    await expect(
      harness.provider.resume?.(lifecycleContext),
    ).resolves.toMatchObject({
      resource: { sandboxId: "sandbox-1" },
    });
    expect(harness.backend.creates).toHaveLength(1);
    expect(harness.backend.states[0]).toMatchObject({
      connected: true,
      terminated: false,
    });
  });

  it("retains superseded snapshots until recovery or removal deletes them", async () => {
    const harness = await setup();
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    const lifecycleContext = {
      hostId: HOST_ID,
      resource: created.resource,
      report,
      signal: new AbortController().signal,
      async checkpoint() {},
    };
    const firstSuspension = await harness.provider.suspend?.(lifecycleContext);
    if (firstSuspension === undefined)
      throw new Error("suspend not registered");
    const firstResume = await harness.provider.resume?.({
      ...lifecycleContext,
      resource: firstSuspension.resource,
    });
    if (firstResume === undefined) throw new Error("resume not registered");
    harness.backend.crashAfterNextTerminate();
    let checkpoint: JsonValue | null = null;

    await expect(
      harness.provider.suspend?.({
        ...lifecycleContext,
        resource: firstResume.resource,
        async checkpoint(resource) {
          checkpoint = resource;
        },
      }),
    ).rejects.toThrow("server crashed after sandbox termination");
    expect(checkpoint).toMatchObject({
      snapshotImageId: "image-2",
      pendingSnapshotImageIds: ["image-1"],
    });
    if (checkpoint === null) throw new Error("checkpoint was not persisted");

    const recovered = await harness.provider.resume?.({
      ...lifecycleContext,
      resource: checkpoint,
    });
    expect(recovered?.resource).toMatchObject({
      snapshotImageId: "image-2",
      pendingSnapshotImageIds: [],
    });
    expect(harness.backend.deletedSnapshots).toEqual(["image-1"]);
    if (recovered === undefined) throw new Error("resume not registered");
    const recoveredResource = readModalMachineResource(recovered.resource);

    await expect(
      harness.provider.remove({
        ...lifecycleContext,
        resource: {
          ...recoveredResource,
          pendingSnapshotImageIds: ["image-pending-a", "image-pending-b"],
        },
      }),
    ).resolves.toEqual({ status: "removed" });
    expect(harness.backend.deletedSnapshots).toHaveLength(4);
    expect(harness.backend.deletedSnapshots).toEqual(
      expect.arrayContaining([
        "image-1",
        "image-2",
        "image-pending-a",
        "image-pending-b",
      ]),
    );
  });

  it("stops snapshot cleanup when persisting a deletion checkpoint fails", async () => {
    const harness = await setup();
    const created = await harness.provider.create(createContext());
    if (created.status !== "created") throw new Error(created.message);
    harness.backend.states[0]!.terminated = true;
    const resource = {
      ...readModalMachineResource(created.resource),
      snapshotImageId: "image-current",
      snapshotSandboxId: "sandbox-1",
      pendingSnapshotImageIds: ["image-old-1", "image-old-2"],
    };
    const checkpoint = vi.fn(async () => {
      throw new Error("checkpoint refused");
    });

    await expect(
      harness.provider.suspend?.({
        hostId: HOST_ID,
        resource,
        report,
        signal: new AbortController().signal,
        checkpoint,
      }),
    ).rejects.toThrow("checkpoint refused");
    expect(harness.backend.deletedSnapshots).toEqual(["image-old-1"]);
    expect(checkpoint).toHaveBeenCalledOnce();
  });
});

it("reconciles uncertain named allocations without creating or bootstrapping", async () => {
  const test = await setup();
  const request = { ...createContext(), resource: null };
  expect(await test.provider.reconcileCleanup(request)).toEqual({
    status: "removed",
  });
  test.backend.states.push({
    id: "uncertain",
    name: request.key,
    appName: "bb-sandboxes",
    tags: { bbMachineKey: request.key },
    connected: false,
    terminated: false,
  });
  expect(await test.provider.reconcileCleanup(request)).toEqual({
    status: "removed",
  });
  expect(test.backend.states[0]?.terminated).toBe(true);
  expect(await test.provider.reconcileCleanup(request)).toEqual({
    status: "removed",
  });
  expect(test.backend.creates).toHaveLength(0);
  expect(test.bootstrap).not.toHaveBeenCalled();
  await test.harness.lifecycle.dispose();
});

it("blocks observation and resume after the configured account identity changes", async () => {
  const harness = await setup();
  const created = await harness.provider.create(createContext());
  if (created.status !== "created") throw new Error("creation failed");
  harness.machineResource.mockImplementation(async (hostId) =>
    hostId === HOST_ID ? created.resource : null,
  );
  await harness.harness.setSettings({ tokenId: "different-account" });
  const context = {
    hostId: HOST_ID,
    resource: created.resource,
    signal: new AbortController().signal,
    report,
    checkpoint: async () => {},
  };
  await expect(
    harness.harness.callRpc("machine.inspect", { hostId: HOST_ID }),
  ).rejects.toThrow("pinned Modal account");
  await expect(harness.provider.resume?.(context)).rejects.toThrow(
    "pinned Modal account",
  );
  expect(harness.backend.creates).toHaveLength(1);
});

it("retries an image build failure inside one create call", async () => {
  const test = await setup();
  test.backend.image.mockRejectedValueOnce(new Error("image build failed"));
  expect(await test.provider.create(createContext())).toMatchObject({
    status: "created",
  });
  expect(test.backend.image).toHaveBeenCalledTimes(2);
  expect(test.backend.creates[0]?.image).toEqual({
    type: "image",
    imageId: "im-standard",
  });
});

it("does not allocate a sandbox when cancelled during standard image preparation", async () => {
  const test = await setup();
  const controller = new AbortController();
  test.backend.image.mockImplementationOnce(async () => {
    controller.abort(new Error("cancelled"));
    return "im-standard";
  });
  await expect(
    test.provider.create({ ...createContext(), signal: controller.signal }),
  ).rejects.toThrow("cancelled");
  expect(test.backend.creates).toHaveLength(0);
  expect(test.bootstrap).not.toHaveBeenCalled();
});

it("refuses an older snapshot when running compute disappears unexpectedly", async () => {
  const test = await setup();
  const created = await test.provider.create(createContext());
  if (created.status !== "created") throw new Error("creation failed");
  test.backend.states[0]!.terminated = true;
  const context = {
    hostId: HOST_ID,
    resource: {
      ...readModalMachineResource(created.resource),
      snapshotImageId: "older-save",
      snapshotSandboxId: "older-sandbox",
    },
    report,
    signal: new AbortController().signal,
    checkpoint: async () => {},
  };
  await expect(test.provider.resume?.(context)).rejects.toThrow(
    "potentially stale snapshot",
  );
  await expect(test.provider.suspend?.(context)).rejects.toThrow(
    "potentially stale snapshot",
  );
  expect(test.backend.creates).toHaveLength(1);
});

it("validates and persists a Dockerfile override used by new machines, then resets it", async () => {
  const test = await setup();
  const dockerfile =
    "# Custom tools\nFROM node:22-bookworm-slim\nRUN echo custom\nUSER node\n";
  await expect(
    test.harness.behavior.callRpc("image.set", {
      dockerfile: "FROM node:22\nCOPY . /app\n",
    }),
  ).rejects.toThrow("requires one FROM");
  expect(
    await test.harness.behavior.callRpc("image.definition", {}),
  ).toMatchObject({ customized: false });
  await test.harness.behavior.callRpc("image.set", { dockerfile });
  expect(test.backend.image).not.toHaveBeenCalled();
  expect(await test.harness.behavior.callRpc("image.definition", {})).toEqual({
    dockerfile,
    customized: true,
  });
  await test.provider.create(createContext());
  expect(test.backend.image).toHaveBeenCalledWith(
    expect.objectContaining({ dockerfile }),
  );
  await test.harness.behavior.runCli(["image", "reset"]);
  expect(
    await test.harness.behavior.callRpc("image.definition", {}),
  ).toMatchObject({ customized: false });
  await test.harness.behavior.callRpc("image.set", { dockerfile });
  expect(await test.harness.behavior.callRpc("image.reset", {})).toMatchObject({
    customized: false,
  });
});

it("reads CLI Dockerfiles on the invoking thread's host and leaves a saved override intact on invalid input", async () => {
  const test = await setup();
  const dockerfile = "FROM node:22\nRUN echo remote-file\n";
  test.harness.sdk.stub("threads.get", async () => ({
    environmentId: "env_remote",
  }));
  test.harness.sdk.stub("environments.get", async () => ({
    hostId: "host_remote",
  }));
  const read = vi.fn(async () => ({
    content: dockerfile,
    contentEncoding: "utf8",
    sizeBytes: dockerfile.length,
  }));
  test.harness.sdk.stub("files.read", read);
  const projectDir = resolve("/project");
  const context = { threadId: "thr_remote", cwd: projectDir };
  expect(
    await test.harness.behavior.runCli(
      ["image", "set", "--file", "Dockerfile", "--json"],
      context,
    ),
  ).toMatchObject({ exitCode: 0 });
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      hostId: "host_remote",
      path: join(projectDir, "Dockerfile"),
    }),
  );
  read.mockResolvedValue({
    content: "FROM node:22\nFROM alpine\n",
    contentEncoding: "utf8",
    sizeBytes: 29,
  });
  expect(
    await test.harness.behavior.runCli(
      ["image", "set", "--file", "Dockerfile"],
      context,
    ),
  ).toMatchObject({ exitCode: 1 });
  expect(
    await test.harness.behavior.callRpc("image.definition", {}),
  ).toMatchObject({ dockerfile });
});

it("builds without enrollment and runs a bounded debug sandbox with no runtime secrets", async () => {
  const test = await setup();
  const built = await test.harness.behavior.runCli([
    "image",
    "build",
    "--json",
  ]);
  expect(built.exitCode).toBe(0);
  expect(JSON.parse(built.stdout)).toMatchObject({ imageId: "im-standard" });
  expect(test.backend.creates).toHaveLength(0);
  expect(await test.harness.behavior.callRpc("image.build", {})).toMatchObject({
    imageId: "im-standard",
  });
  const result = await test.harness.behavior.callRpc("sandbox.run", {});
  expect(result).toMatchObject({ sandboxId: "sandbox-1" });
  expect(test.backend.creates[0]).toMatchObject({
    timeoutMs: 1_800_000,
    image: { type: "image", imageId: "im-standard" },
  });
  expect(test.bootstrap).not.toHaveBeenCalled();
});

it("preserves command argv, output and exit codes while preventing access to unrelated sandboxes", async () => {
  const test = await setup();
  await test.harness.behavior.callRpc("sandbox.run", {});
  const sandbox = await test.backend.backend.fromId("sandbox-1");
  if (!sandbox) throw new Error("missing test sandbox");
  const exec = vi.fn(async () => ({
    exitCode: 7,
    stdout: "out",
    stderr: "err",
  }));
  vi.spyOn(test.backend.backend, "fromId").mockResolvedValue({
    ...sandbox,
    exec,
  });
  expect(
    await test.harness.behavior.runCli([
      "sandbox",
      "exec",
      "sandbox-1",
      "--",
      "bash",
      "-lc",
      "exit 7",
      "--json",
    ]),
  ).toMatchObject({ exitCode: 7, stdout: "out", stderr: "err" });
  expect(exec).toHaveBeenCalledWith(
    ["bash", "-lc", "exit 7", "--json"],
    expect.objectContaining({ timeoutMs: 60_000, maxOutputBytes: 131_072 }),
  );
  expect(
    await test.harness.behavior.runCli([
      "sandbox",
      "exec",
      "sandbox-1",
      "--json",
      "--",
      "false",
    ]),
  ).toMatchObject({
    exitCode: 7,
    stdout: JSON.stringify({ exitCode: 7, stdout: "out", stderr: "err" }),
  });
  expect(
    await test.harness.behavior.runCli(["sandbox", "exec", "sandbox-1", "--"]),
  ).toMatchObject({ exitCode: 1 });
  await expect(
    test.harness.behavior.callRpc("sandbox.stop", { sandboxId: "unrelated" }),
  ).rejects.toThrow("Unknown debug sandbox");
  await test.harness.setSettings({ tokenId: "different-account" });
  await expect(
    test.harness.behavior.callRpc("sandbox.exec", {
      sandboxId: "sandbox-1",
      command: ["true"],
    }),
  ).rejects.toThrow("Restore the Modal account");
});

it("stops debug compute without snapshots and refuses commands after expiry", async () => {
  const test = await setup();
  await test.harness.behavior.callRpc("sandbox.run", {});
  expect(
    await test.harness.behavior.runCli(["sandbox", "stop", "sandbox-1"]),
  ).toMatchObject({ exitCode: 0 });
  expect(test.backend.states[0]?.terminated).toBe(true);
  expect(
    await test.harness.behavior.runCli([
      "sandbox",
      "exec",
      "sandbox-1",
      "--",
      "true",
    ]),
  ).toMatchObject({ exitCode: 1 });
  expect(
    await test.harness.behavior.runCli(["sandbox", "stop", "sandbox-1"]),
  ).toMatchObject({ exitCode: 0 });
});

it("cleans debug compute when recording its ownership fails", async () => {
  const test = await setup();
  vi.spyOn(test.bb.storage.kv, "set").mockRejectedValueOnce(
    new Error("storage unavailable"),
  );
  await expect(
    test.harness.behavior.callRpc("sandbox.run", {}),
  ).rejects.toThrow("storage unavailable");
  expect(test.backend.states[0]?.terminated).toBe(true);
});

it("does not allocate debug compute when the image fails to build", async () => {
  const test = await setup();
  test.backend.image.mockRejectedValueOnce(new Error("RUN command failed"));
  expect(await test.harness.behavior.runCli(["sandbox", "run"])).toMatchObject({
    exitCode: 1,
    stderr: "bb modal failed: RUN command failed",
  });
  expect(test.backend.creates).toHaveLength(0);
});

describe("modal CLI surface", () => {
  it("documents commands and requires a command after -- for sandbox exec", async () => {
    const test = await setup();

    const help = await test.harness.behavior.runCli(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("bb modal machine inspect");
    expect(help.stdout).toContain("bb modal sandbox exec");

    const commandHelp = await test.harness.behavior.runCli([
      "image",
      "set",
      "--help",
    ]);
    expect(commandHelp.exitCode).toBe(0);
    expect(commandHelp.stdout).toContain("bb modal image set --file <PATH>");

    expect(
      await test.harness.behavior.runCli(["sandbox", "exec", "sandbox-1"]),
    ).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining(
        "bb modal sandbox exec requires a command after --",
      ),
    });
  });

  it("reports a usage failure as a JSON envelope when the invocation carries --json", async () => {
    const test = await setup();

    const result = await test.harness.behavior.runCli([
      "image",
      "set",
      "--json",
    ]);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "missing_required",
        message: "missing required options: --file",
      },
    });
    expect(result.stderr).toContain("missing required options: --file");
  });
});

describe("plugin-owned idle timing", () => {
  it("bumps starting and active thread notifications and real terminal input, and reads current settings", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const test = await setup();
    try {
      vi.setSystemTime(0);
      const created = await test.provider.create(createContext("thread-1"));
      if (created.status !== "created") throw new Error(created.message);
      test.machineResource.mockResolvedValue(created.resource);
      const suspend = vi.fn(async () => ({
        ...host("disconnected"),
        lifecycle: {
          ...host("disconnected").lifecycle,
          phase: "suspended" as const,
        },
      }));
      test.harness.sdk.stub("hosts.experimental_suspend", suspend);
      test.harness.sdk.stub("hosts.list", () => [
        { ...host("connected"), machineProviderId: PROVIDER_ID },
      ]);
      const getHost = vi.fn(async () => ({
        ...host("connected"),
        machineProviderId: PROVIDER_ID,
        connectMachineId: null,
      }));
      test.harness.sdk.stub("hosts.get", getHost);
      const lookup = vi.fn(async () => ({ hostId: HOST_ID }));
      test.harness.sdk.stub("environments.get", lookup);
      vi.setSystemTime(9 * 60_000);
      await test.harness.emitThreadEvent("experimental_thread.events", {
        thread: makeThreadResponse({
          status: "starting",
          environmentId: null,
        }),
        sequence: 10,
      });
      expect(test.machineResource).toHaveBeenCalledWith(HOST_ID);
      expect(test.harness.sdk.callsTo("hosts.list")).toHaveLength(2);
      vi.setSystemTime(10 * 60_000);
      await test.harness.emitThreadEvent("experimental_thread.events", {
        thread: makeThreadResponse({
          status: "starting",
          environmentId: "env-modal",
        }),
        sequence: 11,
      });
      vi.setSystemTime(11 * 60_000);
      await test.harness.emitThreadEvent("experimental_thread.events", {
        thread: makeThreadResponse({
          status: "active",
          environmentId: "env-modal",
        }),
        sequence: 12,
      });
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(getHost).toHaveBeenCalledWith({
        hostId: HOST_ID,
        signal: expect.any(AbortSignal),
      });
      expect(test.harness.sdk.callsTo("hosts.list")).toHaveLength(2);
      expect(test.harness.sdk.callsTo("threads.events.list")).toHaveLength(0);
      vi.setSystemTime(20 * 60_000);
      await test.harness.emitThreadEvent("experimental_thread.events", {
        thread: makeThreadResponse({
          status: "idle",
          environmentId: "env-modal",
        }),
        sequence: 13,
      });
      expect(lookup).toHaveBeenCalledTimes(2);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
      await test.terminals.emit("typed", {
        terminal: {
          id: "terminal-modal",
          hostId: HOST_ID,
          environmentId: null,
          threadId: null,
          title: "Terminal",
          initialCwd: "/tmp",
          cols: 80,
          rows: 24,
          status: "running",
          exitCode: null,
          closeReason: null,
          createdAt: 0,
          updatedAt: Date.now(),
          lastUserInputAt: Date.now(),
        },
      });
      vi.setSystemTime(25 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
      await test.harness.setSettings({ idleMinutes: 2 });
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).toHaveBeenCalledWith({ hostId: HOST_ID });
      suspend.mockRejectedValueOnce(
        new Error("BB request timed out after 75 seconds"),
      );
      getHost.mockResolvedValueOnce({
        ...host("disconnected"),
        machineProviderId: PROVIDER_ID,
        connectMachineId: null,
        lifecycle: {
          ...host("disconnected").lifecycle,
          phase: "suspending",
        },
      });
      vi.setSystemTime(26 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(
        test.harness.logEntries.filter((entry) => entry.level === "warn"),
      ).toEqual([]);
      suspend.mockRejectedValueOnce(
        Object.assign(new Error("Thread provisioning is still running"), {
          code: "machine_busy",
        }),
      );
      vi.setSystemTime(27 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(
        test.harness.logEntries.filter((entry) => entry.level === "warn"),
      ).toEqual([]);
      expect(getHost).toHaveBeenCalledTimes(4);
      vi.setSystemTime(28 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).toHaveBeenCalledTimes(4);
      suspend.mockClear();
      await test.harness.setSettings({ idleMinutes: 0 });
      vi.setSystemTime(60 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await test.harness.lifecycle.dispose();
    }
  });

  it("counts the work of the thread a machine was made for as use of that machine", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const test = await setup();
    try {
      vi.setSystemTime(0);
      const created = await test.provider.create(createContext("machine-key"));
      if (created.status !== "created") throw new Error(created.message);
      test.machineResource.mockResolvedValue(created.resource);
      const suspend = vi.fn(async () => host("disconnected"));
      test.harness.sdk.stub("hosts.experimental_suspend", suspend);
      test.harness.sdk.stub("hosts.list", () => [
        {
          ...host("connected"),
          machineProviderId: PROVIDER_ID,
          ownerThreadId: "thread-owner",
        },
      ]);
      const owner = { status: "idle" as "active" | "idle" };
      test.harness.sdk.stub("threads.get", async () =>
        makeThreadResponse({
          id: "thread-owner",
          status: owner.status,
          environmentId: null,
        }),
      );
      vi.setSystemTime(14 * 60_000);
      await test.harness.emitThreadEvent("experimental_thread.events", {
        thread: makeThreadResponse({
          id: "thread-owner",
          status: "active",
          environmentId: null,
        }),
        sequence: 1,
      });
      vi.setSystemTime(20 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
      owner.status = "active";
      vi.setSystemTime(40 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
      owner.status = "idle";
      vi.setSystemTime(50 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).not.toHaveBeenCalled();
      vi.setSystemTime(56 * 60_000);
      await test.harness.runSchedule("pause-idle-machines");
      expect(suspend).toHaveBeenCalledWith({ hostId: HOST_ID });
    } finally {
      vi.useRealTimers();
      await test.harness.lifecycle.dispose();
    }
  });
});

describe("Modal allocation tracking", () => {
  it("tracks creates and resumes and removes confirmed terminated allocations", async () => {
    const h = await setup();
    const created = await h.provider.create(createContext());
    if (created.status !== "created")
      throw new Error("Expected created machine");
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([
      "allocations/sandbox/sandbox-1",
    ]);
    const context = {
      hostId: HOST_ID,
      resource: created.resource,
      report,
      signal: AbortSignal.timeout(10_000),
      checkpoint: vi.fn(async () => {}),
    };
    const paused = await h.provider.suspend!(context);
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([]);
    const pausedAgain = await h.provider.suspend!({
      ...context,
      resource: paused.resource,
    });
    expect(pausedAgain.resource).toEqual(paused.resource);
    const resumed = await h.provider.resume!({
      ...context,
      resource: paused.resource,
    });
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([
      "allocations/sandbox/sandbox-2",
    ]);
    const resumedAgain = await h.provider.resume!({
      ...context,
      resource: resumed.resource,
    });
    expect(resumedAgain.resource).toEqual(resumed.resource);
    expect(h.backend.states).toHaveLength(2);
    await h.provider.remove({ ...context, resource: resumed.resource });
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([]);
  });

  it("reconciles tracked running compute only for suspended owners and retains failed observations", async () => {
    const h = await setup();
    const created = await h.provider.create(createContext());
    if (created.status !== "created")
      throw new Error("Expected created machine");
    h.machineResource.mockResolvedValue(created.resource);
    const owner = {
      ...host("disconnected"),
      machineProviderId: PROVIDER_ID,
      lifecycle: {
        ...host("disconnected").lifecycle,
        phase: "suspended" as const,
      },
    };
    const reconcile = vi.fn(async () => owner);
    h.harness.sdk.stub("hosts.list", () => [owner]);
    h.harness.sdk.stub("hosts.experimental_reconcile", reconcile);
    const allocations = modalAllocations(h.bb, Date.now);
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now(),
    );
    expect(reconcile).toHaveBeenCalledExactlyOnceWith({ hostId: HOST_ID });
    Object.assign(owner.lifecycle, { phase: "active" });
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now(),
    );
    expect(reconcile).toHaveBeenCalledTimes(1);
    const lookup = vi
      .spyOn(h.backend.backend, "fromId")
      .mockRejectedValueOnce(new Error("Modal unavailable"));
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now(),
    );
    expect(await allocations.keys()).toHaveLength(1);
    lookup.mockRestore();
    h.backend.states[0]!.terminated = true;
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now() + 60_000,
    );
    expect(await allocations.keys()).toEqual([]);
  });

  it("runs allocation reconciliation even when idle pausing is disabled", async () => {
    const h = await setup();
    const created = await h.provider.create(createContext());
    if (created.status !== "created")
      throw new Error("Expected created machine");
    h.machineResource.mockResolvedValue(created.resource);
    const owner = {
      ...host("disconnected"),
      machineProviderId: PROVIDER_ID,
      lifecycle: {
        ...host("disconnected").lifecycle,
        phase: "suspended" as const,
      },
    };
    const reconcile = vi.fn(async () => owner);
    h.harness.sdk.stub("hosts.list", () => [owner]);
    h.harness.sdk.stub("hosts.experimental_reconcile", reconcile);
    await h.harness.setSettings({ idleMinutes: 0 });
    await h.harness.runSchedule("pause-idle-machines");
    expect(reconcile).toHaveBeenCalledExactlyOnceWith({ hostId: HOST_ID });
    expect(h.harness.sdk.callsTo("hosts.experimental_suspend")).toHaveLength(0);
  });

  it("continues sweeping other allocations when one lookup fails", async () => {
    const h = await setup();
    await h.provider.create(createContext("first"));
    await h.provider.create(createContext("second"));
    h.backend.states[1]!.terminated = true;
    const original = h.backend.backend.fromId;
    vi.spyOn(h.backend.backend, "fromId").mockImplementation(async (id) => {
      if (id === "sandbox-1") throw new Error("lookup unavailable");
      return original(id);
    });
    const allocations = modalAllocations(h.bb, Date.now);
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now(),
    );
    expect(await allocations.keys()).toEqual(["allocations/sandbox/sandbox-1"]);
  });

  it("persists per-allocation exponential backoff, caps it, and resumes cleanup after recovery", async () => {
    const h = await setup();
    await h.provider.create(createContext("first"));
    await h.provider.create(createContext("second"));
    h.backend.states[1]!.terminated = true;
    const original = h.backend.backend.fromId;
    let failing = true;
    const lookup = vi
      .spyOn(h.backend.backend, "fromId")
      .mockImplementation(async (id) => {
        if (id === "sandbox-1" && failing) throw new Error("unavailable");
        return original(id);
      });
    let now = Date.now();
    let allocations = modalAllocations(h.bb, () => now);
    await sweepModalAllocations(h.context, allocations, h.backend.backend, now);
    expect(await allocations.keys()).toEqual(["allocations/sandbox/sandbox-1"]);
    for (const delay of [
      60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
      3_600_000,
    ]) {
      const calls = lookup.mock.calls.length;
      allocations = modalAllocations(h.bb, () => now);
      await sweepModalAllocations(
        h.context,
        allocations,
        h.backend.backend,
        now + delay - 1,
      );
      expect(lookup).toHaveBeenCalledTimes(calls);
      now += delay;
      await sweepModalAllocations(
        h.context,
        allocations,
        h.backend.backend,
        now,
      );
      expect(lookup).toHaveBeenCalledTimes(calls + 1);
    }
    failing = false;
    h.backend.states[0]!.terminated = true;
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      now + 3_600_000,
    );
    expect(await allocations.keys()).toEqual([]);
  });

  it("rediscovers allocation after create loses its response and prunes it after termination", async () => {
    const h = await setup();
    const original = h.backend.backend.create;
    vi.spyOn(h.backend.backend, "create").mockImplementationOnce(
      async (request) => {
        await original(request);
        throw new Error("lost allocation response");
      },
    );
    const client = modalAllocations(h.bb, Date.now).wrap(h.backend.backend);
    await expect(
      client.create({
        appName: "bb-sandboxes",
        name: "lost-response",
        image: { type: "image", imageId: "im-test" },
        timeoutMs: 60_000,
        cpu: null,
        memoryMiB: null,
        tags: { bbMachineKey: "lost-response" },
      }),
    ).rejects.toThrow("lost allocation response");
    expect(await h.bb.storage.kv.list("allocations/pending/")).toHaveLength(1);
    const restarted = modalAllocations(h.bb, Date.now);
    await sweepModalAllocations(
      h.context,
      restarted,
      h.backend.backend,
      Date.now(),
    );
    expect(await restarted.keys()).toEqual(["allocations/sandbox/sandbox-1"]);
    h.backend.states[0]!.terminated = true;
    await sweepModalAllocations(
      h.context,
      restarted,
      h.backend.backend,
      Date.now(),
    );
    expect(await restarted.keys()).toEqual([]);
  });

  it("does not inspect another BB's untracked allocation or prune entries against another account", async () => {
    const h = await setup();
    const created = await h.provider.create(createContext());
    if (created.status !== "created")
      throw new Error("Expected created machine");
    await h.backend.backend.create({
      appName: "bb-sandboxes",
      name: "other-bb",
      image: { type: "image", imageId: "im-test" },
      timeoutMs: 60_000,
      cpu: null,
      memoryMiB: null,
      tags: { bbMachineKey: "other-bb" },
    });
    const allocations = modalAllocations(h.bb, Date.now);
    const lookup = vi.spyOn(h.backend.backend, "fromId");
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      Date.now(),
    );
    expect(lookup).toHaveBeenCalledExactlyOnceWith("sandbox-1");
    lookup.mockClear();
    await sweepModalAllocations(
      h.context,
      allocations,
      {
        ...h.backend.backend,
        accountIdentity: async () => "different-account",
      },
      Date.now(),
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(await allocations.keys()).toHaveLength(1);
  });

  it("retains pending creates until their lifetime expires and never treats a lookup error as absence", async () => {
    const h = await setup();
    const allocations = modalAllocations(h.bb, () => 0);
    const create = vi
      .spyOn(h.backend.backend, "create")
      .mockRejectedValue(new Error("allocation failed"));
    const client = allocations.wrap(h.backend.backend);
    await expect(
      client.create({
        appName: "bb-sandboxes",
        name: "pending",
        image: { type: "image", imageId: "im-test" },
        timeoutMs: 60_000,
        cpu: null,
        memoryMiB: null,
        tags: { bbMachineKey: "pending" },
      }),
    ).rejects.toThrow();
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      59_999,
    );
    expect(await allocations.keys()).toHaveLength(1);
    vi.spyOn(h.backend.backend, "fromName").mockRejectedValueOnce(
      new Error("lookup failed"),
    );
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      60_001,
    );
    expect(await allocations.keys()).toHaveLength(1);
    await sweepModalAllocations(
      h.context,
      allocations,
      h.backend.backend,
      120_001,
    );
    expect(await allocations.keys()).toEqual([]);
    create.mockRestore();
  });
});

it.each(["lookup", "delete"] as const)(
  "keeps successful termination successful when tracking %s fails",
  async (failure) => {
    const h = await setup();
    const tracker = modalAllocations(h.bb, Date.now);
    const client = tracker.wrap(h.backend.backend);
    const created = await h.provider.create(createContext());
    if (created.status !== "created")
      throw new Error("Expected created machine");
    const sandbox = await client.fromId("sandbox-1");
    if (sandbox === null) throw new Error("Expected sandbox");
    const spy =
      failure === "lookup"
        ? vi
            .spyOn(h.backend.backend, "fromId")
            .mockRejectedValueOnce(new Error("lookup unavailable"))
        : vi
            .spyOn(h.bb.storage.kv, "delete")
            .mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(sandbox.terminate()).resolves.toBeUndefined();
    expect(h.backend.states[0]?.terminated).toBe(true);
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([
      "allocations/sandbox/sandbox-1",
    ]);
    spy.mockRestore();
    await h.harness.runSchedule("pause-idle-machines");
    expect(await h.bb.storage.kv.list("allocations/")).toEqual([]);
  },
);
