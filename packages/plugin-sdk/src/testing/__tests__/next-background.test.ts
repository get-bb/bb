import { getEventListeners } from "node:events";
import { it, vi, expect } from "vitest";
import {
  defineComponent,
  background,
  testFactory,
  type BackgroundRun,
  type Background,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";

async function setup(register: (jobs: Background) => void) {
  const { bb, harness } = createFakePluginHost();
  const entry = defineComponent({
    inject: { jobs: background },
    apply(ctx) {
      expect(ctx).not.toHaveProperty("background");
      register(ctx.jobs);
    },
  });
  expect(entry.inject).toEqual({ jobs: "@bb/background" });
  await testFactory(entry)(bb);
  return { bb, harness };
}

it("shares registration policy and duplicate detection with stable plugins", async () => {
  let late: () => void = () => {};
  const { bb, harness } = await setup((jobs) => {
    expect(() => jobs.service("not valid", () => {})).toThrow(
      /invalid service name/,
    );
    expect(() => jobs.schedule("tick", "not cron", () => {})).toThrow(
      /invalid cron/,
    );
    expect(() => Reflect.apply(jobs.service, jobs, ["sleep", {}])).toThrow(
      /callback/,
    );
    jobs.service("worker", () => {});
    jobs.schedule("tick", "0 * * * *", () => {});
    late = () => jobs.service("late", () => {});
  });
  expect(late).toThrow(/registration closed/);
  expect(() => bb.background.service("worker", { start() {} })).toThrow(
    /already registered/,
  );
  expect(() => bb.background.schedule("tick", "0 * * * *", () => {})).toThrow(
    /already registered/,
  );
  await harness.dispose();
});

it("aborts each finished attempt, awaits LIFO cleanup, and preserves configuration failures", async () => {
  const runs: BackgroundRun[] = [];
  const trace: string[] = [];
  const { harness } = await setup((jobs) =>
    jobs.service("worker", (run) => {
      runs.push(run);
      run.effect(() => () => {
        trace.push("first");
      });
      run.effect(() => async () => {
        await Promise.resolve();
        trace.push(run.signal.aborted ? "second" : "leaked");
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
  expect(runs[0]?.signal).not.toBe(runs[1]?.signal);
  for (const run of runs) {
    expect(run.signal.aborted).toBe(true);
    expect(() => run.effect(() => () => {})).toThrow();
  }
  await harness.dispose();
  expect(trace).toEqual(["second", "first", "second", "first"]);
});

it("removes completed sweep listeners and clears timers when an attempt is cancelled", async () => {
  vi.useFakeTimers();
  try {
    const { harness } = await setup((jobs) =>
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
    await harness.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("still cancels a fake activation disposed before apply finishes", async () => {
  const { bb, harness } = createFakePluginHost();
  let cancelled = false;
  const entry = defineComponent({
    inject: ["background"],
    async apply(ctx) {
      await new Promise<void>((resolve) =>
        ctx.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      cancelled = ctx.signal.aborted;
    },
  });
  const pending = testFactory(entry)(bb);
  await harness.dispose();
  await pending;
  expect(cancelled).toBe(true);
});

it("signals cron cancellation before activation effects dispose", async () => {
  const { bb, harness } = createFakePluginHost();
  let aborted = false;
  const seen: boolean[] = [];
  await testFactory(
    defineComponent({
      inject: ["background"],
      apply(ctx) {
        ctx.effect(() => () => {
          seen.push(aborted);
        });
        ctx.background.schedule("tick", "* * * * *", async (run) => {
          run.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
            },
            { once: true },
          );
          await run.sleep();
        });
      },
    }),
  )(bb);
  const pending = harness.runSchedule("tick");
  await harness.dispose();
  await pending;
  expect(seen).toEqual([true]);
});

it("scopes each cron invocation and cancels pending work on disposal", async () => {
  const signals: AbortSignal[] = [];
  const cleanup = vi.fn<() => void>();
  const { harness } = await setup((jobs) =>
    jobs.schedule("tick", "* * * * *", async (run) => {
      signals.push(run.signal);
      run.effect(() => cleanup);
      if (signals.length === 1) throw new Error("tick failed");
      await run.sleep();
    }),
  );
  await expect(harness.runSchedule("tick")).rejects.toThrow("tick failed");
  expect(signals[0]?.aborted).toBe(true);
  expect(cleanup).toHaveBeenCalledTimes(1);
  const pending = harness.runSchedule("tick");
  expect(signals[1]?.aborted).toBe(false);
  await harness.dispose();
  await pending;
  expect(signals[1]?.aborted).toBe(true);
  expect(cleanup).toHaveBeenCalledTimes(2);
  await expect(harness.runSchedule("tick")).rejects.toThrow();
});
