import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { defineRpcContract } from "../../rpc-contract.js";
import { defineComponent, testFactory, paths, legacy } from "../../next.js";
import { experimental_createHostEntryHarness as worker } from "../host.js";
import { createFakePluginHost } from "../index.js";

const contract = defineRpcContract({
  run: { input: z.string(), output: z.number() },
});
const signals = { progress: { payload: z.number() } };

it("owns effects and paths per generation but uses each live call's lease and cancellation", async () => {
  const trace: string[] = [];
  const entry = defineComponent({
    runtime: "host",
    contract,
    inject: { paths, raw: legacy },
    signals,
    apply(ctx) {
      trace.push(ctx.paths.dataDir);
      ctx.effect(() => () => {
        trace.push("last");
      });
      ctx.effect(() => async () => {
        trace.push(ctx.signal.aborted ? "aborted" : "live");
      });
      let count = 0;
      return {
        async run(input, call) {
          expect(call.raw.signal).toBe(call.signal);
          expect(call).not.toHaveProperty("legacy");
          const n = ++count;
          const lease = call.retainWorker();
          try {
            await call.emitSignal("progress", n);
            if (input === "wait" && !call.signal.aborted) {
              await new Promise<void>((resolve) =>
                call.signal.addEventListener("abort", () => resolve(), {
                  once: true,
                }),
              );
            }
            return ctx.signal.aborted ? -1 : call.signal.aborted ? 0 : n;
          } finally {
            await lease.dispose();
          }
        },
      };
    },
  });
  expect(entry.experimental_apiVersion).toBe(1);
  const harness = worker(entry, {
    experimental_paths: { dataDir: "data", tempDir: "temp" },
  });
  const controller = new AbortController();
  controller.abort();
  await expect(
    harness.experimental_call("run", "wait", { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(trace).toEqual([]);
  const pending = new AbortController();
  const first = harness.experimental_call("run", "wait", {
    signal: pending.signal,
  });
  await vi.waitFor(() =>
    expect(harness.experimental_getSignals()).toHaveLength(1),
  );
  expect(await harness.experimental_call("run", "go")).toBe(2);
  expect(harness.experimental_getRetainedWorkerLeaseCount()).toBe(1);
  pending.abort();
  expect(await first).toBe(0);
  expect(harness.experimental_getRetainedWorkerLeaseCount()).toBe(0);
  expect(trace).toEqual(["data"]);
  const last = harness.experimental_call("run", "wait");
  await vi.waitFor(() =>
    expect(harness.experimental_getSignals()).toHaveLength(3),
  );
  await harness.experimental_dispose();
  await entry.dispose?.();
  expect(await last).toBe(-1);
  expect(trace).toEqual(["data", "aborted", "last"]);
});

it("has no implicit paths or legacy on the worker or the invocation", async () => {
  const entry = defineComponent({
    runtime: "host",
    contract,
    apply(ctx) {
      expectTypeOf(ctx).not.toHaveProperty("paths");
      expect(ctx).not.toHaveProperty("paths");
      return {
        run(_input, call) {
          expectTypeOf(call).not.toHaveProperty("legacy");
          expect(call).not.toHaveProperty("legacy");
          return 1;
        },
      };
    },
  });
  const harness = worker(entry);
  expect(await harness.experimental_call("run", "a")).toBe(1);
  await harness.experimental_dispose();
});

it("rolls back failed activation once and never serves partially mounted handlers", async () => {
  const cleanup = vi.fn();
  const harness = worker(
    defineComponent({
      runtime: "host",
      contract,
      apply(ctx) {
        ctx.effect(() => cleanup);
        throw new Error("no setup");
      },
    }),
  );
  await expect(harness.experimental_call("run", "a")).rejects.toThrow(
    "no setup",
  );
  expect(cleanup).toHaveBeenCalledOnce();
  await expect(harness.experimental_call("run", "b")).rejects.toMatchObject({
    name: "AbortError",
  });
  await harness.experimental_dispose();
  expect(cleanup).toHaveBeenCalledOnce();
});

it("uses the legacy host bridge, forwards validated signals and cancels only the retired server's calls", async () => {
  const { bb, harness } = createFakePluginHost({
    experimental_callHostRpc: ({ input, signal }) => {
      if (input === "wait")
        return new Promise<never>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      return 7;
    },
  });
  const updates: string[] = [];
  let run!: (
    input: string,
    options: { hostId: string; signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<number>;
  await testFactory(
    defineComponent({
      apply(ctx) {
        const client = ctx.remote.host(contract, signals);
        expectTypeOf(client.run).returns.toEqualTypeOf<Promise<number>>();
        run = client.run;
        ctx.effect(() =>
          client.onSignal("progress", ({ hostId, payload }) => {
            updates.push(hostId + ":" + payload.toFixed());
          }),
        );
      },
    }),
  )(bb);
  expect(harness.experimental_hostRpcCalls).toHaveLength(0);
  const request = new AbortController();
  const first = run("wait", { hostId: "one", signal: request.signal });
  await vi.waitFor(() =>
    expect(harness.experimental_hostRpcCalls).toHaveLength(1),
  );
  request.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(await run("go", { hostId: "one", timeoutMs: 4500 })).toBe(7);
  expect(harness.experimental_hostRpcCalls[1]).toMatchObject({
    method: "run",
    input: "go",
    hostId: "one",
    timeoutMs: 4500,
  });
  await harness.experimental_emitHostSignal("one", "progress", 3);
  expect(updates).toEqual(["one:3"]);
  await expect(
    harness.experimental_emitHostSignal("one", "progress", "bad"),
  ).rejects.toThrow();
  const pending = run("wait", { hostId: "two" });
  await vi.waitFor(() =>
    expect(harness.experimental_hostRpcCalls).toHaveLength(3),
  );
  const cancelled = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await harness.dispose();
  await cancelled;
  await expect(run("late", { hostId: "one" })).rejects.toMatchObject({
    name: "AbortError",
  });
});
