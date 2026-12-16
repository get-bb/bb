import { ServiceGraph } from "@bb/plugin-runtime";
import { definePlugin } from "@get-bb/plugin/server";
import { Cli } from "@get-bb/plugin/cli";
import { Threads } from "@get-bb/plugin/threads";
import { StorageKv } from "@get-bb/plugin/storage";
import type { Provider, Listeners } from "@get-bb/plugin";
import { RetryRouting } from "@bb/plugin-pilots/retry-routing";
import { expect, it, vi } from "vitest";
import { accountRouting } from "../retry/account-routing.js";
import { source } from "./source.js";
import server from "../retry/server.js";
import { createWorkflows } from "../retry/workflows.js";

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function setup() {
  const failed = vi.fn();
  const graph = new ServiceGraph(failed, {
    settings: (entry) =>
      entry.manifest.settings
        ? {
            values: { maximumWait: "6 hours" },
            stage() {
              throw Error("Unused");
            },
          }
        : undefined,
    read: () => new Map(),
    write: () => {},
  });
  let threads!: Provider<typeof Threads>;
  const retry = vi.fn(async () => ({
    delivery: "queued" as const,
    ok: true as const,
    turnRequestId: "request",
    attempt: 2,
    queuedMessageId: "queued",
    sendAt: null,
  }));
  const latestRequestModel =
    vi.fn<
      (threadId: string, input: { requestId: string }) => Promise<string | null>
    >();
  const records = new Map<string, unknown>();
  const core = definePlugin({
    provides: [Threads, Cli, StorageKv],
    apply(ctx) {
      ctx.provide(Cli, { register: vi.fn() });
      ctx.provide(StorageKv, {
        get: async (key) => records.get(key),
        set: async (key, value) => {
          records.set(key, value);
        },
        list: vi.fn(),
        delete: vi.fn(),
      });
      threads = ctx.provide(Threads, {
        retry,
        listRunning: vi.fn(),
        recheckQueue: vi.fn(),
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
        latestRequestModel,
        latestRequest: vi.fn(),
        listQueuedRetries: vi.fn(),
        queuedRetries: vi.fn(),
        sendQueued: vi.fn(),
        cancelQueued: vi.fn(),
      });
    },
  });
  const consumer = createWorkflows();
  await graph.install(
    source("core", core),
    source("worker", consumer.service),
    source("retry", server),
  );
  const fail = (requestId = "request", category = "rate-limit") =>
    threads.emit("turnFailed", {
      threadId: "thread",
      requestId,
      attemptNumber: 1,
      errorInfo: { category, httpStatusCode: null },
      rateLimits: {
        kind: "subscription-window",
        status: "blocked",
        windows: [{ status: "blocked", resetsAtMs: Date.now() + 10000 }],
      },
    });
  const read = () => consumer.readDecision("thread");
  return { graph, retry, records, fail, read, failed, latestRequestModel };
}
type Availability = Listeners<
  typeof RetryRouting
>["provider-retry/routing/availability"];
function pool(id: string, read: Availability) {
  return source(
    id,
    definePlugin({
      inject: [RetryRouting],
      apply(ctx) {
        ctx.on("provider-retry/routing/availability", read);
      },
    }),
  );
}

it("queries in order, stops at the first routed answer and records only successful schedules", async () => {
  const { graph, retry, fail, read, failed } = await setup();
  const first = vi.fn<Availability>().mockResolvedValue({ kind: "not-routed" });
  const second = vi
    .fn<Availability>()
    .mockResolvedValue({ kind: "blocked", retryAt: Date.now() + 8 * 3600000 });
  const last = vi.fn<Availability>().mockResolvedValue({ kind: "ready" });
  const entered = gate<void>(),
    commit = gate<void>();
  try {
    await graph.install(pool("a", first), pool("b", second), pool("c", last));
    await fail("one");
    expect(first).toHaveBeenCalledExactlyOnceWith({
      threadId: "thread",
      requestId: "one",
    });
    expect(second).toHaveBeenCalledOnce();
    expect(last).not.toHaveBeenCalled();
    expect(await read()).toEqual({
      requestId: "one",
      decision: { kind: "decline", reason: "beyond-maximum-wait" },
    });
    expect(retry).not.toHaveBeenCalled();
    await graph.remove("b");
    retry.mockImplementationOnce(async () => {
      entered.resolve();
      await commit.promise;
      return {
        delivery: "queued",
        ok: true,
        turnRequestId: "two",
        attempt: 2,
        queuedMessageId: "row",
        sendAt: null,
      };
    });
    const pending = fail("two");
    await entered.promise;
    expect(await read()).toMatchObject({ requestId: "one" });
    commit.resolve();
    await pending;
    expect(last).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledExactlyOnceWith(
      "thread",
      expect.objectContaining({ turnRequestId: "two", reason: "Rate limited" }),
    );
    const saved = {
      requestId: "two",
      decision: { kind: "retry", reason: "Rate limited" },
    };
    expect(await read()).toEqual(saved);
    retry.mockRejectedValueOnce(Error("queue refused"));
    await expect(fail("three", "overloaded")).rejects.toThrow("queue refused");
    expect(retry).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledTimes(2);
    expect(await read()).toEqual(saved);
    await graph.remove("retry");
    expect(await read()).toBe("absent");
    expect(failed).not.toHaveBeenCalled();
  } finally {
    commit.resolve();
    await graph.stop();
  }
});

it("does not fall back to local reset data on invalid, timed out or retired routing answers", async () => {
  const { graph, fail, records, retry, read } = await setup();
  const entered = gate<void>(),
    held = gate<{ kind: "ready" }>();
  const stuck = gate<{ kind: "ready" }>();
  const timeout = new AbortController();
  const ask = vi
    .fn<Availability>()
    .mockResolvedValueOnce({ kind: "blocked", retryAt: -1 })
    .mockRejectedValueOnce(Error("not available"))
    .mockImplementationOnce(() => {
      timeout.abort();
      return stuck.promise;
    })
    .mockImplementationOnce(() => {
      entered.resolve();
      return held.promise;
    });
  const unavailable = async (requestId: string) => {
    expect(await read()).toEqual({
      requestId,
      decision: { kind: "decline", reason: "pool-unavailable" },
    });
    expect(records.get("decision:thread")).toMatchObject({
      availability: { kind: "unavailable", reason: "source-unavailable" },
    });
    expect(retry).not.toHaveBeenCalled();
  };
  try {
    await graph.install(pool("pool", ask));
    await fail("invalid");
    await unavailable("invalid");
    await fail("failed");
    await unavailable("failed");
    const timer = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(timeout.signal);
    try {
      await fail("timed-out");
      expect(timer).toHaveBeenCalledWith(5000);
    } finally {
      timer.mockRestore();
    }
    await unavailable("timed-out");
    stuck.resolve({ kind: "ready" });
    const pending = fail("retired");
    await entered.promise;
    await graph.remove("pool");
    held.resolve({ kind: "ready" });
    await pending;
    await unavailable("retired");
    await fail("without-pool");
    expect(retry).toHaveBeenCalledOnce();
    expect(await read()).toEqual({
      requestId: "without-pool",
      decision: { kind: "retry", reason: "Rate limited" },
    });
  } finally {
    stuck.resolve({ kind: "ready" });
    held.resolve({ kind: "ready" });
    await graph.stop();
  }
});

it("does not consult the hub after a stale request or pool withdrawal during model lookup", async () => {
  const { graph, retry, records, fail, read, latestRequestModel } =
    await setup();
  const entered = gate<void>(),
    held = gate<string>();
  const retryAvailability = vi.fn(async () => ({ kind: "ready" as const }));
  const routing = () => source("pool", accountRouting({ retryAvailability }));
  try {
    await graph.install(routing());
    records.set("retry-route:thread", "claude");
    latestRequestModel
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => {
        entered.resolve();
        return held.promise;
      })
      .mockResolvedValue("sample-opus");
    await fail("old");
    expect(latestRequestModel).toHaveBeenCalledExactlyOnceWith("thread", {
      requestId: "old",
    });
    expect(await read()).toMatchObject({
      decision: { kind: "decline", reason: "pool-unavailable" },
    });
    const pending = fail("withdrawn");
    await entered.promise;
    await graph.remove("pool");
    held.resolve("sample-sonnet");
    await pending;
    expect(await read()).toMatchObject({
      requestId: "withdrawn",
      decision: { kind: "decline", reason: "pool-unavailable" },
    });
    expect(retryAvailability).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    await graph.install(routing());
    await fail("current");
    expect(retryAvailability).toHaveBeenCalledExactlyOnceWith("claude", "opus");
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    held.resolve("sample-sonnet");
    await graph.stop();
  }
});
