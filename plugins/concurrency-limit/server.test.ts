import type {
  BbPluginApi,
  MessageDispatchHookContext,
  PluginDispatchAttemptKind,
} from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeHostResponse,
  makeMessageDispatchHookContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import entry from "./server.js";
import { testFactory } from "@get-bb/plugin-sdk/next";
const plugin = testFactory(entry);

type RunningThread = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["listRunning"]>
>[number];
type HostResponse = ReturnType<typeof makeHostResponse>;
type SdkSubscription = Parameters<BbPluginApi["sdk"]["subscribe"]>[0];
type HostChangedSubscription = Extract<
  SdkSubscription,
  { event: "host:changed" }
>;

function isHostChangedSubscription(
  subscription: SdkSubscription,
): subscription is HostChangedSubscription {
  return subscription.event === "host:changed";
}

const PLUGIN_ID = "concurrency-limit";
function hostRecord(
  id: string,
  status: "connected" | "disconnected" = "connected",
  name = id,
): HostResponse {
  return makeHostResponse({ id, name, status });
}

function running(overrides: Partial<RunningThread> = {}): RunningThread {
  return { id: "thr_running", hostId: "host-a", ...overrides };
}

interface GateContextOverrides {
  hostId?: string | null;
  hostName?: string;
  thread?: Partial<MessageDispatchHookContext["thread"]>;
  attempt?: PluginDispatchAttemptKind;
}

function dispatchContext(overrides: GateContextOverrides = {}) {
  const hostId = overrides.hostId === undefined ? "host-a" : overrides.hostId;
  return makeMessageDispatchHookContext({
    thread: {
      id: "thr_1",
      status: "pending",
      ...overrides.thread,
    },
    attempt: overrides.attempt ?? "start-turn",
    host:
      hostId === null
        ? null
        : { id: hostId, name: overrides.hostName ?? hostId },
  });
}

interface SetupOptions {
  configuration?: {
    globalLimit: number | null;
    hostOverrides: Array<{ hostId: string; limit: number }>;
  };
  capacities?: Array<{ hostId: string; availableParallelism: number }>;
  hosts?: HostResponse[] | (() => HostResponse[]);
  running?: RunningThread[];
  detectedParallelism?: number;
  capacityUnavailable?: () => boolean;
  readMemory?: (
    hostId: string,
  ) =>
    | { totalBytes: number; availableBytes: number }
    | null
    | Promise<{ totalBytes: number; availableBytes: number } | null>;
  subscribe?: BbPluginApi["sdk"]["subscribe"];
}

async function setup(options: SetupOptions = {}) {
  const subscribe: BbPluginApi["sdk"]["subscribe"] = () => () => {};
  const fake = createFakePluginHost({
    pluginId: PLUGIN_ID,
    sdk: {
      subscribe: options.subscribe ?? subscribe,
      hosts: {
        list: async () =>
          typeof options.hosts === "function"
            ? options.hosts()
            : (options.hosts ?? []),
      },
      threads: { listRunning: async () => options.running ?? [] },
    },
    experimental_callHostRpc: (call) => {
      if (call.method === "getMemory") {
        if (options.readMemory === undefined) {
          throw new Error("memory unavailable");
        }
        return options.readMemory(call.hostId);
      }
      if (options.capacityUnavailable?.() === true) {
        throw new Error("host worker not ready");
      }
      return { availableParallelism: options.detectedParallelism ?? 8 };
    },
  });
  if (options.configuration !== undefined) {
    await fake.bb.storage.kv.set("configuration", options.configuration);
  }
  if (options.capacities !== undefined) {
    await fake.bb.storage.kv.set("host-capacities", options.capacities);
  }
  await plugin(fake.bb);
  const hook = fake.harness.registrations.hooks["message.dispatch"];
  if (hook === null) throw new Error("message.dispatch was not registered");
  return { ...fake, hook };
}

function hostChanges(): {
  emitHostChanges(
    hostId: string,
    changes: Parameters<HostChangedSubscription["callback"]>[0]["changes"],
  ): void;
  subscribe: BbPluginApi["sdk"]["subscribe"];
} {
  let callback: HostChangedSubscription["callback"] | null = null;
  return {
    emitHostChanges(hostId, changes) {
      callback?.({
        type: "changed",
        entity: "host",
        id: hostId,
        changes,
      });
    },
    subscribe(subscription) {
      if (isHostChangedSubscription(subscription)) {
        callback = subscription.callback;
      }
      return () => {
        if (isHostChangedSubscription(subscription)) callback = null;
      };
    },
  };
}

describe("configuration", () => {
  it("returns each host's detected automatic limit and retained offline capacity", async () => {
    const { harness } = await setup({
      hosts: [
        hostRecord("host-a", "connected", "Laptop"),
        hostRecord("host-b", "disconnected", "Studio"),
      ],
      capacities: [
        { hostId: "host-a", availableParallelism: 8 },
        { hostId: "host-b", availableParallelism: 16 },
      ],
    });

    await expect(harness.behavior.callRpc("getConfiguration")).resolves.toEqual(
      {
        globalLimit: null,
        hostOverrides: [],
        hosts: [
          {
            id: "host-a",
            name: "Laptop",
            status: "connected",
            availableParallelism: 8,
            automaticLimit: 8,
            effectiveLimit: 8,
            override: null,
          },
          {
            id: "host-b",
            name: "Studio",
            status: "disconnected",
            availableParallelism: 16,
            automaticLimit: 16,
            effectiveLimit: 16,
            override: null,
          },
        ],
      },
    );
  });

  it("reads memory only for connected hosts and keeps configuration reads off the host", async () => {
    const gib = 1024 ** 3;
    const { harness } = await setup({
      hosts: [
        hostRecord("host-a", "connected", "Laptop"),
        hostRecord("host-b", "disconnected", "Studio"),
        hostRecord("host-c", "connected", "Server"),
      ],
      capacities: [
        { hostId: "host-a", availableParallelism: 8 },
        { hostId: "host-b", availableParallelism: 16 },
        { hostId: "host-c", availableParallelism: 4 },
      ],
      readMemory: (hostId) => {
        if (hostId === "host-a") {
          return { totalBytes: 16 * gib, availableBytes: 1.5 * gib };
        }
        throw new Error("host-c is not answering");
      },
    });
    const memoryCalls = () =>
      harness.experimental_hostRpcCalls
        .filter((call) => call.method === "getMemory")
        .map((call) => call.hostId);

    await harness.behavior.callRpc("getConfiguration");
    await harness.behavior.callRpc("setConfiguration", {
      globalLimit: 2,
      hostOverrides: [],
    });
    expect(memoryCalls()).toEqual([]);

    await expect(harness.behavior.callRpc("getHostMemory")).resolves.toEqual({
      hosts: [
        {
          id: "host-a",
          memory: { totalBytes: 16 * gib, availableBytes: 1.5 * gib },
        },
        { id: "host-b", memory: null },
        { id: "host-c", memory: null },
      ],
    });
    expect(memoryCalls()).toEqual(["host-a", "host-c"]);
    expect(
      harness.experimental_hostRpcCalls
        .filter((call) => call.method === "getMemory")
        .map((call) => call.timeoutMs),
    ).toEqual([5_000, 5_000]);

    await expect(harness.behavior.runCli(["status"])).resolves.toMatchObject({
      exitCode: 0,
      stdout: [
        "Overall: 2",
        "Automatic host limit: one thread per available processor",
        "Laptop: auto, 8 (8 processors, 1.5 of 16 GB memory available, connected)",
        "Studio: auto, 16 (16 processors, disconnected)",
        "Server: auto, 4 (4 processors, connected)",
      ].join("\n"),
    });
    const json = await harness.behavior.runCli(["status", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      globalLimit: 2,
      hosts: [
        {
          id: "host-a",
          effectiveLimit: 8,
          memory: { totalBytes: 16 * gib, availableBytes: 1.5 * gib },
        },
        { id: "host-b", effectiveLimit: 16, memory: null },
        { id: "host-c", effectiveLimit: 4, memory: null },
      ],
    });
  });

  it("does not let a host that never answers hold the memory report", async () => {
    vi.useFakeTimers();
    try {
      const gib = 1024 ** 3;
      const { harness } = await setup({
        hosts: [hostRecord("host-a"), hostRecord("host-b")],
        readMemory: (hostId) =>
          hostId === "host-a"
            ? { totalBytes: 16 * gib, availableBytes: 4 * gib }
            : new Promise(() => {}),
      });

      const report = harness.behavior.callRpc("getHostMemory");
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(report).resolves.toEqual({
        hosts: [
          {
            id: "host-a",
            memory: { totalBytes: 16 * gib, availableBytes: 4 * gib },
          },
          { id: "host-b", memory: null },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the host command and limit changes off the host memory probe", async () => {
    const { harness } = await setup({
      hosts: [hostRecord("host-a", "connected", "Laptop")],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
      readMemory: () => ({ totalBytes: 8, availableBytes: 4 }),
    });

    await expect(
      harness.behavior.runCli(["host", "host-a", "2"]),
    ).resolves.toMatchObject({
      stdout: "Laptop: 2 (8 processors, connected)",
    });
    await harness.behavior.runCli(["host", "host-a", "--json"]);
    await harness.behavior.runCli(["global", "3"]);

    expect(
      harness.experimental_hostRpcCalls.filter(
        (call) => call.method === "getMemory",
      ),
    ).toHaveLength(0);
    expect(
      harness.realtimeSignals.map((signal) => signal.channel),
    ).not.toContain("host-memory-changed");
  });

  it("reads memory again after a failed read", async () => {
    let fail = true;
    const { harness } = await setup({
      hosts: [hostRecord("host-a")],
      readMemory: () => {
        if (fail) throw new Error("worker starting");
        return { totalBytes: 8, availableBytes: 4 };
      },
    });

    await expect(harness.behavior.callRpc("getHostMemory")).resolves.toEqual({
      hosts: [{ id: "host-a", memory: null }],
    });
    fail = false;
    await expect(harness.behavior.callRpc("getHostMemory")).resolves.toEqual({
      hosts: [{ id: "host-a", memory: { totalBytes: 8, availableBytes: 4 } }],
    });
  });

  it("shares one in-flight memory read per host", async () => {
    let release: (() => void) | null = null;
    const { harness } = await setup({
      hosts: [hostRecord("host-a")],
      readMemory: () =>
        new Promise((resolve) => {
          release = () => resolve({ totalBytes: 8, availableBytes: 4 });
        }),
    });

    const first = harness.behavior.callRpc("getHostMemory");
    const second = harness.behavior.callRpc("getHostMemory");
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();

    const expected = {
      hosts: [{ id: "host-a", memory: { totalBytes: 8, availableBytes: 4 } }],
    };
    await expect(first).resolves.toEqual(expected);
    await expect(second).resolves.toEqual(expected);
    expect(
      harness.experimental_hostRpcCalls.filter(
        (call) => call.method === "getMemory",
      ),
    ).toHaveLength(1);
  });

  it("rejects invalid and duplicate limits at the RPC boundary", async () => {
    const { harness } = await setup();

    await expect(
      harness.behavior.callRpc("setConfiguration", {
        globalLimit: 1.5,
        hostOverrides: [],
      }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("setConfiguration", {
        globalLimit: null,
        hostOverrides: [
          { hostId: "host-a", limit: 1 },
          { hostId: "host-a", limit: 2 },
        ],
      }),
    ).rejects.toThrow(/rpc input validation failed/u);
  });

  it("persists validated configuration and rechecks waiting dispatches", async () => {
    const { bb, harness } = await setup({ hosts: [hostRecord("host-a")] });

    await harness.behavior.callRpc("setConfiguration", {
      globalLimit: 3,
      hostOverrides: [{ hostId: "host-a", limit: 0 }],
    });

    await expect(bb.storage.kv.get("configuration")).resolves.toEqual({
      globalLimit: 3,
      hostOverrides: [{ hostId: "host-a", limit: 0 }],
    });
    expect(harness.recheckCount).toBe(1);
  });

  it("detects connected host capacity in the background", async () => {
    const { bb, harness } = await setup({
      hosts: [hostRecord("host-a")],
      detectedParallelism: 12,
    });
    const service = harness.behavior.runService("capacity-detector");

    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });
    await expect(bb.storage.kv.get("host-capacities")).resolves.toEqual([
      { hostId: "host-a", availableParallelism: 12 },
    ]);
    await expect(
      harness.behavior.callRpc("getConfiguration"),
    ).resolves.toMatchObject({
      hosts: [
        {
          id: "host-a",
          availableParallelism: 12,
          automaticLimit: 12,
          effectiveLimit: 12,
        },
      ],
    });

    service.controller.abort();
    await service.done;
  });

  it("detects a host when it connects after startup", async () => {
    const changes = hostChanges();
    let status: HostResponse["status"] = "disconnected";
    const { harness } = await setup({
      hosts: () => [hostRecord("host-a", status)],
      subscribe: changes.subscribe,
    });
    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
    });
    expect(harness.experimental_hostRpcCalls).toHaveLength(0);

    status = "connected";
    changes.emitHostChanges("host-a", ["host-connected"]);
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });

    service.controller.abort();
    await service.done;
  });

  it("skips a connected host until its lifecycle is active", async () => {
    const changes = hostChanges();
    let phase: HostResponse["lifecycle"]["phase"] = "removing";
    const { harness } = await setup({
      hosts: () => {
        const host = hostRecord("host-a");
        return [{ ...host, lifecycle: { ...host.lifecycle, phase } }];
      },
      subscribe: changes.subscribe,
    });
    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(harness.experimental_hostRpcCalls).toHaveLength(0);
    expect(
      harness.logEntries.filter((entry) => entry.level === "warn"),
    ).toEqual([]);

    phase = "active";
    changes.emitHostChanges("host-a", ["host-connected"]);
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });

    service.controller.abort();
    await service.done;
  });

  it("detects a host whose cancelled pause returns it to active", async () => {
    const changes = hostChanges();
    let phase: HostResponse["lifecycle"]["phase"] = "suspending";
    const { harness } = await setup({
      hosts: () => {
        const host = hostRecord("host-a");
        return [{ ...host, lifecycle: { ...host.lifecycle, phase } }];
      },
      subscribe: changes.subscribe,
    });
    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(harness.experimental_hostRpcCalls).toHaveLength(0);

    phase = "active";
    changes.emitHostChanges("host-a", ["host-disconnected"]);
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });

    service.controller.abort();
    await service.done;
  });

  it("asks for memory again once a reconnected host answers", async () => {
    const changes = hostChanges();
    let status: HostResponse["status"] = "disconnected";
    let workerReady = false;
    const { harness } = await setup({
      hosts: () => [hostRecord("host-a", status)],
      subscribe: changes.subscribe,
      capacityUnavailable: () => !workerReady,
    });
    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
    });
    const memorySignals = (): number =>
      harness.realtimeSignals.filter(
        (signal) => signal.channel === "host-memory-changed",
      ).length;

    status = "connected";
    changes.emitHostChanges("host-a", ["host-connected"]);
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });
    expect(memorySignals()).toBe(1);

    workerReady = true;
    await vi.waitFor(
      () => {
        expect(memorySignals()).toBe(2);
      },
      { timeout: 3_000 },
    );

    service.controller.abort();
    await service.done;
  });

  it("ignores host messages that only report a provider model catalog change", async () => {
    const changes = hostChanges();
    const { harness } = await setup({
      hosts: [hostRecord("host-a")],
      subscribe: changes.subscribe,
    });
    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
      expect(harness.realtimeSignals).toHaveLength(1);
    });
    const hostListCalls = harness.inspection.sdk.callsTo("hosts.list").length;

    changes.emitHostChanges("host-a", ["provider-model-catalog-changed"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(harness.realtimeSignals).toHaveLength(1);
    expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(
      hostListCalls,
    );

    changes.emitHostChanges("host-a", ["host-disconnected"]);
    expect(
      harness.realtimeSignals.slice(1).map((signal) => signal.channel),
    ).toEqual(["configuration-changed", "host-memory-changed"]);

    service.controller.abort();
    await service.done;
  });

  it("provides CLI parity for global and host overrides", async () => {
    const { harness } = await setup({
      hosts: [hostRecord("host-a", "connected", "Laptop")],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
    });

    await expect(
      harness.behavior.runCli(["global", "3"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "3",
    });
    await expect(
      harness.behavior.runCli(["host", "host-a", "0"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "Laptop: 0 (8 processors, connected)",
    });
    await expect(
      harness.behavior.runCli(["host", "host-a", "auto"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "Laptop: auto, 8 (8 processors, connected)",
    });
    await expect(
      harness.behavior.runCli(["global", "1.5"]),
    ).resolves.toMatchObject({ exitCode: 1 });
  });

  it("documents the limit range in help and reports errors as JSON", async () => {
    const { harness } = await setup({
      hosts: [hostRecord("host-a", "connected", "Laptop")],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
    });

    const help = (await harness.behavior.runCli(["host", "--help"])).stdout;
    expect(help).toContain("bb concurrency-limit host");
    expect(help).toContain("0 to 10000");

    const envelope = await harness.behavior.runCli([
      "host",
      "host-b",
      "--json",
    ]);
    expect(envelope.exitCode).toBe(1);
    expect(JSON.parse(envelope.stdout)).toEqual({
      ok: false,
      error: {
        code: "unknown_host",
        message: "Unknown host: host-b",
        hint: "Run `bb machine list` for the enrolled host ids.",
      },
    });
    expect(envelope.stderr).toContain("Unknown host: host-b");

    const badLimit = await harness.behavior.runCli(["host", "host-a", "many"]);
    expect(badLimit.exitCode).toBe(1);
    expect(badLimit.stderr).toContain(
      "Limit must be auto or a whole number from 0 to 10000",
    );
  });
});

describe("message.dispatch", () => {
  it("uses a conservative limit of one until a host is detected", async () => {
    const { hook } = await setup({ running: [running()] });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 of 1 running on host host-a",
    });
  });

  it("uses each host's detected automatic limit", async () => {
    const { hook } = await setup({
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
      running: [
        running({ id: "a" }),
        running({ id: "b" }),
        running({ id: "c" }),
        running({ id: "d" }),
        running({ id: "e" }),
        running({ id: "f" }),
        running({ id: "g" }),
        running({ id: "h" }),
      ],
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "8 of 8 running on host host-a",
    });
  });

  it("keeps host pools separate and honors explicit overrides", async () => {
    const { hook } = await setup({
      configuration: {
        globalLimit: null,
        hostOverrides: [{ hostId: "host-a", limit: 1 }],
      },
      running: [running({ hostId: "host-a" })],
    });

    await expect(hook(dispatchContext({ hostId: "host-a" }))).resolves.toEqual({
      action: "wait",
      reason: "1 of 1 running on host host-a",
    });
    await expect(hook(dispatchContext({ hostId: "host-b" }))).resolves.toEqual({
      action: "proceed",
    });
  });

  it("applies the overall limit before a host limit", async () => {
    const { hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
      running: [running()],
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 of 1 running on all hosts",
    });
  });

  it("treats zero as a pause rather than as unlimited", async () => {
    const global = await setup({
      configuration: { globalLimit: 0, hostOverrides: [] },
    });
    await expect(
      global.hook(dispatchContext({ hostId: null })),
    ).resolves.toEqual({
      action: "wait",
      reason: "0 of 0 running on all hosts",
    });

    const host = await setup({
      configuration: {
        globalLimit: null,
        hostOverrides: [{ hostId: "host-a", limit: 0 }],
      },
    });
    await expect(host.hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "0 of 0 running on host host-a",
    });
  });

  it("skips host enforcement when no host has been selected", async () => {
    const { harness, hook } = await setup({ running: [running()] });

    await expect(hook(dispatchContext({ hostId: null }))).resolves.toEqual({
      action: "proceed",
    });
    expect(harness.inspection.sdk.callsTo("threads.listRunning")).toHaveLength(
      0,
    );
  });

  it("does not re-admit running threads or join-turn attempts", async () => {
    const { hook } = await setup({
      configuration: { globalLimit: 0, hostOverrides: [] },
    });

    await expect(
      hook(dispatchContext({ thread: { status: "active" } })),
    ).resolves.toEqual({ action: "proceed" });
    await expect(
      hook(
        dispatchContext({
          attempt: "join-turn",
          thread: { status: "idle" },
        }),
      ),
    ).resolves.toEqual({ action: "proceed" });
  });
});

describe("capacity wake events", () => {
  it("rechecks queued work when a running thread stops occupying capacity", async () => {
    const { harness } = await setup();
    const thread = makeThreadResponse({ id: "thr_freed", status: "idle" });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: null,
    });
    await harness.behavior.emitThreadEvent("thread.failed", {
      thread,
      error: null,
    });
    await harness.behavior.emitThreadEvent("thread.archived", { thread });
    await harness.behavior.emitThreadEvent("thread.deleted", { thread });

    expect(harness.recheckCount).toBe(4);
  });
});
