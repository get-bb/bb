import { expect, it, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  defineComponent,
  defineService,
  local,
  remote,
  testFactory,
  type Context,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
declare module "../../next.js" {
  interface Events {
    "local/notify"(value: string): Promise<void>;
    "local/check"(): Promise<void>;
    "local/update"(): Promise<void>;
    "local/select"(): Promise<string | undefined>;
    "local/handle"(): number | undefined;
    "local/render"(next: () => string): string;
  }
}
async function setup() {
  const { bb, harness } = createFakePluginHost();
  let context!: Context;
  await testFactory(
    defineComponent({
      apply(ctx) {
        context = ctx;
      },
    }),
  )(bb);
  return { ctx: context, dispose: () => harness.dispose() };
}

it("binds only requested service commands and named events, never a parent Context", async () => {
  const { bb, harness } = createFakePluginHost();
  const jobs = defineService("owner:jobs", {
    read: remote({ input: v.null(), output: v.string() }),
    hidden: local<() => Promise<string>>(),
  });
  const child = defineComponent({
    runtime: "shared",
    inject: { jobs },
    apply(ctx, report: (v: string) => void) {
      expectTypeOf(ctx).not.toHaveProperty("storage");
      expectTypeOf(ctx.jobs).not.toHaveProperty("hidden");
      expect(
        "storage" in ctx ||
          "remote" in ctx ||
          "emit" in ctx ||
          "hidden" in ctx.jobs,
      ).toBe(false);
      expect(() =>
        Reflect.apply(ctx.on, ctx, ["turn/failed", vi.fn()]),
      ).toThrow("Undeclared");
      report("ready");
    },
  });
  const report = vi.fn();
  await testFactory(
    defineComponent({
      inject: ["storage", jobs],
      apply(ctx) {
        const stop = ctx.use(child, report);
        stop();
        stop();
      },
    }),
    { "owner:jobs": { read: async () => "ok", hidden: async () => "hidden" } },
  )(bb);
  expect(report).toHaveBeenCalledExactlyOnceWith("ready");
  await harness.dispose();
});
it("cancels child calls and rejects late results without disposing the parent", async () => {
  const { bb, harness } = createFakePluginHost();
  const jobs = defineService("owner:jobs", {
    read: remote({ input: v.null(), output: v.string() }),
  });
  let read!: () => Promise<string>;
  const child = defineComponent({
    runtime: "shared",
    inject: [jobs],
    apply(ctx) {
      read = ctx.jobs.read;
    },
  });
  const calls: AbortSignal[] = [];
  await testFactory(
    defineComponent({
      inject: [jobs],
      async apply(ctx) {
        const stop = ctx.use(child);
        const result = read();
        stop();
        await expect(result).rejects.toMatchObject({ name: "AbortError" });
        await expect(read()).rejects.toMatchObject({ name: "AbortError" });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.aborted).toBe(true);
        expect(await ctx.jobs.read()).toBe("ok");
      },
    }),
    {
      "owner:jobs": {
        async read(_input: unknown, options?: { signal: AbortSignal }) {
          if (options) calls.push(options.signal);
          return "ok";
        },
      },
    },
  )(bb);
  await harness.dispose();
});

it("does not let service events shadow resource or lifecycle subscriptions", async () => {
  const { bb, harness } = createFakePluginHost();
  for (const name of ["changed", "failed"]) {
    const thread = defineService(
      "owner:thread",
      {},
      { events: { [name]: v.string() } },
    );
    const entry = defineComponent({ inject: [thread], apply() {} });
    await expect(
      testFactory(entry, { "owner:thread": {} })(bb),
    ).rejects.toThrow("Reserved Context event: thread/" + name);
  }
  await harness.dispose();
});

it("owns typed local dispatch, detaches once before reentry and stops on abort", async () => {
  const { ctx, dispose } = await setup();
  const seen: string[] = [];
  ctx.once("local/notify", async (value) => {
    seen.push(value);
    await ctx.emit("local/notify", "nested");
  });
  await ctx.emit("local/notify", "first");
  expect(seen).toEqual(["first"]);
  let finish!: () => void;
  const barrier = new Promise<void>((resolve) => {
    finish = resolve;
  });
  ctx.on("local/check", async () => {
    await barrier;
    seen.push("done");
  });
  ctx.on("local/check", async () => {
    seen.push("start");
    finish();
  });
  await ctx.parallel("local/check");
  expect(seen).toEqual(["first", "start", "done"]);
  ctx.on("local/select", async () => undefined);
  ctx.on("local/select", async () => "next");
  expect(await ctx.serial("local/select")).toBe("next");
  const stop = ctx.on("local/handle", () => 0);
  ctx.on("local/handle", () => 1);
  expect(ctx.bail("local/handle")).toBe(0);
  stop();
  expect(ctx.bail("local/handle")).toBe(1);
  ctx.on("local/render", (next) => "a(" + next() + ")");
  ctx.on("local/render", (next) => "b(" + next() + ")");
  expect(ctx.waterfall("local/render", () => "body")).toBe("a(b(body))");
  ctx.on("local/render", (next) => next() + next());
  expect(() => ctx.waterfall("local/render", () => "body")).toThrow("twice");
  await dispose();
  await expect(ctx.emit("local/notify", "late")).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("skips detached listeners, including during an async dispatch", async () => {
  const { ctx, dispose } = await setup();
  const seen: string[] = [];
  ctx.on("local/update", async () => {
    await Promise.resolve();
    remove();
    seen.push("first");
  });
  const remove = ctx.on("local/update", async () => {
    seen.push("removed");
  });
  ctx.on("local/update", async () => {
    seen.push("second");
    await dispose();
  });
  ctx.on("local/update", async () => {
    seen.push("aborted");
  });
  await ctx.emit("local/update");
  expect(seen).toEqual(["first", "second"]);
});

it("waits for every parallel listener and preserves failures in registration order", async () => {
  const { ctx, dispose } = await setup();
  const first = new Error("first"),
    second = new Error("second");
  ctx.on("local/check", async () => {
    await Promise.resolve();
    throw first;
  });
  ctx.on("local/check", async () => {
    throw second;
  });
  await expect(ctx.parallel("local/check")).rejects.toMatchObject({
    errors: [first, second],
  });
  await dispose();
});
