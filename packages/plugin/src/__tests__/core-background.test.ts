import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import { Background } from "../index.js";
import type { Client } from "../index.js";
import { definePlugin } from "../server.js";

type Jobs = Client<typeof Background>;
type Run = Parameters<Parameters<Jobs["service"]>[1]>[0];

async function withJobs(register: (jobs: Jobs) => void) {
  const { bb, harness } = createFakePluginHost();
  const { stop } = await startPlugin(
    definePlugin({
      inject: [Background],
      apply: (ctx) => register(ctx.background),
    }),
    { bb },
  );
  return { bb, harness, stop };
}

it("checks names, times and callbacks, and shares its names with V1", async () => {
  let late: (() => void) | undefined;
  const { bb } = await withJobs((jobs) => {
    expect(() => jobs.service("not valid", () => {})).toThrow(
      "invalid service name",
    );
    expect(() => jobs.schedule("tick", "not cron", () => {})).toThrow(
      "invalid cron",
    );
    expect(() => Reflect.apply(jobs.service, null, ["sleep", {}])).toThrow(
      "callback",
    );
    jobs.service("worker", () => {});
    jobs.schedule("tick", "0 * * * *", () => {});
    late = () => jobs.service("late", () => {});
  });
  expect(late).toThrow("registration closed");
  expect(() => bb.background.service("worker", { start() {} })).toThrow(
    "already registered",
  );
  expect(() => bb.background.schedule("tick", "0 * * * *", () => {})).toThrow(
    "already registered",
  );
});

describe("a service", () => {
  it("ends each attempt, and cleans up in reverse even after a failure", async () => {
    const runs: Run[] = [];
    const trace: string[] = [];
    const { harness } = await withJobs((jobs) =>
      jobs.service("worker", (run) => {
        runs.push(run);
        run.effect(() => () => void trace.push("first"));
        run.effect(() => async () => {
          await Promise.resolve();
          trace.push(run.signal.aborted ? "second" : "too early");
          throw new Error("broken cleanup");
        });
        if (runs.length === 1)
          throw Object.assign(new Error("configure"), {
            name: "NeedsConfigurationError",
          });
      }),
    );
    await harness.runService("worker").done;
    expect(harness.needsConfigurationMessages).toEqual(["configure"]);
    expect(trace).toEqual(["second", "first"]);
    await expect(harness.runService("worker").done).rejects.toMatchObject({
      name: "AggregateError",
      errors: [new Error("broken cleanup")],
    });
    expect(trace).toEqual(["second", "first", "second", "first"]);
    expect(runs[0]!.signal).not.toBe(runs[1]!.signal);
    for (const run of runs) {
      expect(run.signal.aborted).toBe(true);
      expect(() => run.effect(() => () => {})).toThrow();
    }
  });

  it("leaves no timer and no listener behind when it sleeps", async () => {
    vi.useFakeTimers();
    try {
      const { harness } = await withJobs((jobs) =>
        jobs.service("sweep", async (run) => {
          for (let index = 0; index < 12; index++) await run.sleep(10);
          expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
          expect(() => run.sleep(-1)).toThrow(RangeError);
          await run.sleep(60_000);
          expect(run.signal.aborted).toBe(true);
          await run.sleep();
          expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
        }),
      );
      const attempt = harness.runService("sweep");
      await vi.advanceTimersByTimeAsync(120);
      expect(vi.getTimerCount()).toBe(1);
      attempt.controller.abort();
      await attempt.done;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a schedule", () => {
  it("cleans up after each run, and ends the running one with the plugin", async () => {
    const signals: AbortSignal[] = [];
    const cleanup = vi.fn();
    const { harness, stop } = await withJobs((jobs) =>
      jobs.schedule("tick", "* * * * *", async (run) => {
        signals.push(run.signal);
        run.effect(() => cleanup);
        if (signals.length === 1) throw new Error("tick failed");
        await run.sleep();
      }),
    );
    await expect(harness.runSchedule("tick")).rejects.toThrow("tick failed");
    expect(signals[0]!.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(1);
    const running = harness.runSchedule("tick");
    expect(signals[1]!.aborted).toBe(false);
    await stop();
    await running;
    expect(signals[1]!.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(2);
    await expect(harness.runSchedule("tick")).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(signals).toHaveLength(2);
  });

  it("hears the end before the plugin's own cleanups run", async () => {
    const { bb, harness } = createFakePluginHost();
    let ended = false;
    const seen: boolean[] = [];
    const plugin = await startPlugin(
      definePlugin({
        inject: [Background],
        apply(ctx) {
          ctx.effect(() => () => void seen.push(ended));
          ctx.background.schedule("tick", "* * * * *", async (run) => {
            run.signal.addEventListener("abort", () => {
              ended = true;
            });
            await run.sleep();
          });
        },
      }),
      { bb },
    );
    const running = harness.runSchedule("tick");
    await plugin.stop();
    await running;
    expect(seen).toEqual([true]);
  });
});
