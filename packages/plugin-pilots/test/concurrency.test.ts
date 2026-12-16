import {
  ServiceGraph,
  readServiceEntry,
  type ServiceActivation,
} from "@bb/plugin-runtime";
import { defineService, describeServices } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
import { Background, type BackgroundWork } from "@get-bb/plugin/background";
import { bindBackground } from "@get-bb/plugin-sdk/internal/host-policy";
import { Cli } from "@get-bb/plugin/cli";
import { StorageKv } from "@get-bb/plugin/storage";
import { Hosts } from "@get-bb/plugin/hosts";
import { expect, it, vi } from "vitest";
import { source } from "./source.js";
import { Capacity, Limits } from "../concurrency/api.js";
import pilot from "../concurrency/server.js";

it("filters host state, preserves old clients, rechecks freed capacity and cancels the detector on withdrawal", async () => {
  let detector: ((signal: AbortSignal) => void | Promise<void>) | undefined;
  const failure = vi.fn();
  const graph = new ServiceGraph(failure);
  const active = {
    id: "active",
    name: "Active",
    status: "connected",
    lifecycle: { phase: "active" },
  };
  const paused = {
    ...active,
    id: "paused",
    lifecycle: { phase: "suspending" },
  };
  const offline = { ...active, id: "offline", status: "disconnected" };
  const roster = () => [paused, offline, active];
  const recheck = vi.fn(async () => null);
  const saved = vi.fn();
  const readings: string[] = [];
  const older = defineService("hosts", {
    list: Hosts.members.list,
    changed: Hosts.members.changed,
  });
  const oldThreads = defineService("threads", {
    listRunning: Threads.members.listRunning,
    recheckQueue: Threads.members.recheckQueue,
    beforeDispatch: Threads.members.beforeDispatch,
    idle: Threads.members.idle,
    failed: Threads.members.failed,
    archived: Threads.members.archived,
    deleted: Threads.members.deleted,
  });
  let oldRunning!: () => Promise<unknown>;
  let readOld!: () => Promise<unknown>;
  let scope!: ServiceActivation;
  let cancellation: AbortSignal | undefined;
  const first = definePlugin({
    inject: [older, oldThreads],
    apply(ctx) {
      readOld = ctx.hosts.list;
      oldRunning = ctx.threads.listRunning;
    },
  });
  const refreshed = vi.fn();
  const observer = definePlugin({
    inject: [Limits],
    apply(ctx) {
      ctx.on("concurrency-limit/limits/changed", () => {
        refreshed();
      });
    },
  });
  try {
    await graph.install(
      {
        ...readServiceEntry(
          describeServices({
            provides: [Threads, Cli, StorageKv, Hosts, Background],
          }),
          { pluginId: "core", runtime: "server", coreNames: new Set() },
        ),
        apply(ctx) {
          scope = ctx;
          ctx.provide(Threads.id, {
            retry: vi.fn(),
            listOwned: vi.fn(),
            metadata: vi.fn(),
            defaults: vi.fn(),
            spawnChild: vi.fn(),
            output: vi.fn(),
            send: vi.fn(),
            stop: vi.fn(),
            archive: vi.fn(),
            origin: vi.fn(),
            lifecycle: vi.fn(),
            latestRequestModel: vi.fn(),
            latestRequest: vi.fn(),
            listQueuedRetries: vi.fn(),
            queuedRetries: vi.fn(),
            sendQueued: vi.fn(),
            cancelQueued: vi.fn(),
            recheckQueue: recheck,
            listRunning: async () => [{ id: "other", hostId: active.id }],
          });
          ctx.provide(Background.id, {
            service(caller, name, work) {
              if (
                typeof work !== "function" ||
                name !== "capacity-detector" ||
                caller.committed
              )
                throw Error("Expected a staged detector");
              bindBackground(
                {
                  service(_name, job) {
                    detector = job.start;
                  },
                  schedule: vi.fn(),
                },
                caller.signal,
                () => !caller.committed,
              ).service(name, work as BackgroundWork);
            },
            schedule: vi.fn(),
          });
          ctx.provide(Cli.id, { register: () => {} });
          ctx.provide(Hosts.id, {
            list: async () =>
              roster().map(({ id, name, status }) => ({ id, name, status })),
            lifecycle: async () => roster(),
          });
          ctx.provide(StorageKv.id, {
            get: async () => undefined,
            set: async (_caller, key, data) => {
              saved(key, data);
            },
            delete: () => {},
            list: () => [],
          });
        },
      },
      {
        ...readServiceEntry(describeServices({ provides: [Capacity] }), {
          pluginId: "machine",
          runtime: "host",
          coreNames: new Set(),
        }),
        apply(ctx) {
          ctx.provide(Capacity.id, {
            getCapacity: async ({ signal }, hostId) => {
              readings.push(String(hostId));
              if (hostId === "active") return { availableParallelism: 1 };
              cancellation = signal;
              return new Promise((_resolve, reject) =>
                signal.addEventListener("abort", () => reject(signal.reason), {
                  once: true,
                }),
              );
            },
          });
        },
      },
      source("limits", pilot),
      source("observer", observer),
      source("original", first),
    );
    expect(readings).toEqual([]);
    if (!detector) throw Error("Missing detector");
    const task = detector(new AbortController().signal);
    await vi.waitFor(() => expect(recheck).toHaveBeenCalledOnce());
    expect(await oldRunning()).toEqual([{ id: "other", hostId: active.id }]);
    expect(await readOld()).toEqual(
      roster().map(({ id, name, status }) => ({ id, name, status })),
    );
    expect(readings).toEqual(["active"]);
    expect(saved).toHaveBeenCalledExactlyOnceWith("host-capacities", [
      { hostId: "active", availableParallelism: 1 },
    ]);
    expect(refreshed).toHaveBeenCalledOnce();
    const dispatch = scope.listeners(Threads.id, "beforeDispatch", "hook")[0]!;
    const context = {
      attempt: "start-turn",
      thread: { id: "thread", status: "idle" },
      host: { name: active.name, id: active.id },
    };
    expect(await dispatch(context)).toEqual({
      action: "wait",
      reason: "1 of 1 running on host Active",
    });
    expect(await dispatch({ ...context, attempt: "join-turn" })).toEqual({
      action: "proceed",
    });
    expect(
      await dispatch({
        ...context,
        thread: { ...context.thread, status: "starting" },
      }),
    ).toEqual({ action: "proceed" });
    for (const name of ["idle", "failed", "archived", "deleted"]) {
      await scope.listeners(Threads.id, name, "event")[0]!({
        threadId: "other",
      });
    }
    expect(recheck).toHaveBeenCalledTimes(5);
    const change = scope.listeners(Hosts.id, "changed", "event")[0]!;
    await change({ type: "updated", hostId: paused.id });
    expect(refreshed).toHaveBeenCalledOnce();
    paused.lifecycle.phase = "active";
    await change({ type: "connected", hostId: paused.id });
    await vi.waitFor(() => expect(readings).toEqual(["active", "paused"]));
    expect(cancellation?.aborted).toBe(false);
    await graph.remove("limits");
    await task;
    expect(cancellation?.aborted).toBe(true);
    expect(saved).toHaveBeenCalledOnce();
    expect(recheck).toHaveBeenCalledTimes(5);
    expect(dispatch.detached()).toBe(true);
    expect(scope.listeners(Hosts.id, "changed", "event")).toEqual([]);
    expect(scope.listeners(Threads.id, "beforeDispatch", "hook")).toEqual([]);
    expect(failure).not.toHaveBeenCalled();
  } finally {
    await graph.stop();
  }
});
