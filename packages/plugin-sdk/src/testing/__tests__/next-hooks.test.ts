import { createDeferredPromise } from "@bb/test-helpers";
import { it, expect, expectTypeOf, vi } from "vitest";
import {
  definePlugin,
  testFactory,
  threads,
  defineService,
  type Context,
  type AppInjection,
} from "../../next.js";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "../index.js";
import * as v from "valibot";

const dispatch = "message/beforeDispatch";
const purge = "thread/beforePurge";
const before = { threadId: "one", projectId: "project" };
const proceed = () => ({ action: "proceed" }) as const;

it("routes decisions through on without granting thread commands, another checkpoint or a publisher", async () => {
  const { bb, harness } = createFakePluginHost();
  const submission = { pluginId: "other", data: { kind: "draft" } };
  const context = makeMessageDispatchHookContext({
    experimental_submission: submission,
  });
  let late!: () => void;
  await testFactory(
    definePlugin({
      inject: [dispatch],
      apply(ctx) {
        expectTypeOf(ctx).not.toHaveProperty("threads");
        expectTypeOf(ctx).not.toHaveProperty("hooks");
        expectTypeOf(ctx).not.toHaveProperty(dispatch);
        expectTypeOf<"@bb/message/beforeDispatch">().not.toMatchTypeOf<AppInjection>();
        for (const name of ["hooks", "threads", dispatch, "legacy"])
          expect(ctx).not.toHaveProperty(name);
        expect(() => Reflect.apply(ctx.on, ctx, [purge, proceed])).toThrow(
          /dependency/,
        );
        expect(() => Reflect.apply(ctx.on, ctx, [dispatch, null])).toThrow(
          /listener/,
        );
        ctx.on(dispatch, (message) => {
          expectTypeOf(message).not.toHaveProperty("experimental_submission");
          expect(message).not.toHaveProperty("experimental_submission");
          expect(message.submission).toEqual(submission);
          expect(message.thread).toEqual(context.thread);
          return { action: "wait", reason: "Paused", recheckAt: 123 };
        });
        late = () => ctx.on(dispatch, proceed);
        expect(() =>
          bb.experimental_hooks.on("message.dispatch", proceed),
        ).toThrow(/already registered/);
      },
    }),
  )(bb);
  expect(harness.registrations.hooks["message.dispatch"]!(context)).toEqual({
    action: "wait",
    reason: "Paused",
    recheckAt: 123,
  });
  expect(context.experimental_submission).toEqual(submission);
  expect(late).toThrow(/closed/);
  await harness.dispose();
});

it("accepts a queue command through a thread alias only for the live generation", async () => {
  const { bb, harness } = createFakePluginHost();
  let wake!: () => Promise<void>;
  await testFactory(
    definePlugin({
      inject: { work: threads },
      async apply(ctx) {
        expectTypeOf(ctx).not.toHaveProperty("threads");
        expect(() => Reflect.apply(ctx.on, ctx, [dispatch, proceed])).toThrow(
          /dependency/,
        );
        await expect(
          Reflect.apply(ctx.emit, ctx, [dispatch, {}]),
        ).rejects.toThrow(/owned service/);
        wake = () => ctx.work.queue.recheck();
        await expect(wake()).rejects.toThrow(/not active/);
      },
    }),
  )(bb);
  expect(harness.recheckCount).toBe(0);
  await wake();
  await harness.dispose();
  await expect(wake()).rejects.toThrow();
  expect(harness.recheckCount).toBe(1);
});

it("rejects unknown runtime grants and keeps event permissions separate from service aliases", async () => {
  const { bb, harness } = createFakePluginHost();
  const invalid = Reflect.apply(definePlugin, undefined, [
    { inject: ["message/beforeTYPO"], apply() {} },
  ]);
  await expect(testFactory(invalid)(bb)).rejects.toThrow(/event grant/);
  await testFactory(
    definePlugin({
      inject: {
        work: threads,
        "message/beforeDispatch": "@bb/message/beforeDispatch",
      },
      apply(ctx) {
        expect(ctx.work.queue.recheck).toBeTypeOf("function");
        ctx.on(dispatch, proceed);
      },
    }),
  )(bb);
  expect(harness.registrations.hooks["message.dispatch"]).toBeTypeOf(
    "function",
  );
  await harness.dispose();
});

it("reserves decision names against service shadowing", async () => {
  const { bb, harness } = createFakePluginHost();
  const fake = defineService(
    "owner:message",
    {},
    { events: { beforeDispatch: v.string() } },
  );
  await expect(
    testFactory(definePlugin({ inject: { message: fake }, apply() {} }))(bb),
  ).rejects.toThrow(/Reserved Context event/);
  await harness.dispose();
});

it("scopes decision listeners, releases once before invocation, and protects V1 slots", async () => {
  const { bb, harness } = createFakePluginHost();
  const controller = new AbortController();
  const called = vi.fn();
  await testFactory(
    definePlugin({
      inject: [purge, dispatch],
      apply(ctx) {
        bb.experimental_hooks.on("message.dispatch", proceed);
        expect(() => ctx.on(dispatch, proceed)).toThrow(/already registered/);
        const off = ctx.on(purge, proceed);
        const detached = harness.registrations.hooks["thread.delete_finalize"]!;
        expect(() => detached(before)).toThrow(/not active/);
        off();
        ctx.on(purge, proceed, { signal: controller.signal });
        off();
        expect(
          harness.registrations.hooks["thread.delete_finalize"],
        ).not.toBeNull();
        controller.abort();
        expect(
          harness.registrations.hooks["thread.delete_finalize"],
        ).toBeNull();
        ctx.once(purge, (thread) => {
          expectTypeOf(thread).not.toHaveProperty("submission");
          expect(
            harness.registrations.hooks["thread.delete_finalize"],
          ).toBeNull();
          called(thread);
          return { action: "wait" };
        });
      },
    }),
  )(bb);
  const ask = harness.registrations.hooks["thread.delete_finalize"]!;
  expect(ask(before)).toEqual({ action: "wait" });
  expect(() => ask(before)).toThrow(/Detached/);
  expect(called).toHaveBeenCalledExactlyOnceWith(before);
  await harness.dispose();
});

it("discards an in-flight decision from a retired owner", async () => {
  const { bb, harness } = createFakePluginHost();
  const held = createDeferredPromise<void>();
  const called = vi.fn();
  await testFactory(
    definePlugin({
      inject: [purge],
      apply(ctx) {
        ctx.on(purge, async (thread) => {
          called(thread);
          await held.promise;
          return { action: "proceed" };
        });
      },
    }),
  )(bb);
  const ask = harness.registrations.hooks["thread.delete_finalize"]!;
  const pending = ask(before);
  expect(called).toHaveBeenCalledExactlyOnceWith(before);
  await harness.dispose();
  held.resolve();
  await expect(pending).rejects.toThrow();
  expect(() => ask(before)).toThrow();
  expect(called).toHaveBeenCalledOnce();
});

it("drops failed activations without disturbing existing V1 slots", async () => {
  const { bb, harness } = createFakePluginHost();
  bb.experimental_hooks.on("thread.delete_finalize", proceed);
  let failed!: Context<readonly [typeof dispatch]>;
  await expect(
    testFactory(
      definePlugin({
        inject: [dispatch],
        apply(ctx) {
          failed = ctx;
          ctx.on(dispatch, proceed);
          throw Error("activation failed");
        },
      }),
    )(bb),
  ).rejects.toThrow("activation failed");
  expect(harness.registrations.hooks).toEqual({
    "message.dispatch": null,
    "thread.delete_finalize": proceed,
  });
  expect(() => failed.on(dispatch, proceed)).toThrow();
  await bb.experimental_hooks.recheck("thread.delete_finalize");
  expect(harness.recheckCount).toBe(1);
  await harness.dispose();
});
