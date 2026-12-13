import { createDeferredPromise } from "@bb/test-helpers";
import { it, expect, expectTypeOf, vi } from "vitest";
import {
  definePlugin,
  hooks,
  testFactory,
  type Hooks,
  type AppInjection,
} from "../../next.js";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "../index.js";

it("grants server decisions explicitly and shares one slot per plugin with V1", async () => {
  const { bb, harness } = createFakePluginHost();
  const submission = { pluginId: "other", data: { kind: "draft" } };
  const context = makeMessageDispatchHookContext({
    experimental_submission: submission,
  });
  let saved!: Hooks;
  await testFactory(
    definePlugin({
      inject: { gate: hooks },
      async apply(ctx) {
        expectTypeOf(ctx).not.toHaveProperty("hooks");
        expectTypeOf(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("hooks");
        expect(ctx).not.toHaveProperty("legacy");
        expectTypeOf<typeof hooks>().not.toMatchTypeOf<AppInjection>();
        saved = ctx.gate;
        ctx.gate.on("message.dispatch", (message) => {
          expectTypeOf(message).not.toHaveProperty("experimental_submission");
          expect(message).not.toHaveProperty("experimental_submission");
          expect(message.submission).toEqual(submission);
          expect(message.thread).toEqual(context.thread);
          return { action: "wait", reason: "Paused", recheckAt: 123 };
        });
        expect(() =>
          bb.experimental_hooks.on("message.dispatch", () => ({
            action: "proceed",
          })),
        ).toThrow(/already registered/);
        bb.experimental_hooks.on("thread.delete_finalize", () => ({
          action: "proceed",
        }));
        expect(() =>
          ctx.gate.on("thread.delete_finalize", () => ({ action: "wait" })),
        ).toThrow(/already registered/);
        await expect(ctx.gate.recheck("message.dispatch")).rejects.toThrow(
          /not active/,
        );
      },
    }),
  )(bb);
  expect(harness.registrations.hooks["message.dispatch"]!(context)).toEqual({
    action: "wait",
    reason: "Paused",
    recheckAt: 123,
  });
  expect(context.experimental_submission).toEqual(submission);
  expect(() =>
    saved.on("message.dispatch", () => ({ action: "proceed" })),
  ).toThrow(/closed/);
  await expect(
    Reflect.apply(saved.recheck, saved, ["thread.delete_finalize"]),
  ).rejects.toThrow(/message.dispatch/);
  expect(harness.recheckCount).toBe(0);
  await saved.recheck("message.dispatch");
  expect(harness.recheckCount).toBe(1);
  await harness.dispose();
  await expect(saved.recheck("message.dispatch")).rejects.toThrow();
  expect(harness.recheckCount).toBe(1);
});

it("does not expose a decision service to an ungranted server entry", async () => {
  const { bb, harness } = createFakePluginHost();
  await testFactory(
    definePlugin({
      apply(ctx) {
        expectTypeOf(ctx).not.toHaveProperty("hooks");
        expect(ctx).not.toHaveProperty("hooks");
      },
    }),
  )(bb);
  await harness.dispose();
});

it("never accepts an unknown checkpoint, an invalid callback or a decision that outlives its owner", async () => {
  const { bb, harness } = createFakePluginHost();
  const held = createDeferredPromise<void>();
  const called = vi.fn();
  await testFactory(
    definePlugin({
      inject: ["hooks"],
      apply(ctx) {
        expect(() =>
          Reflect.apply(ctx.hooks.on, ctx.hooks, ["thread.idle", called]),
        ).toThrow(/Unknown hook/);
        expect(() =>
          Reflect.apply(ctx.hooks.on, ctx.hooks, ["message.dispatch", null]),
        ).toThrow(/handler/);
        ctx.hooks.on("thread.delete_finalize", async (thread) => {
          expectTypeOf(thread).not.toHaveProperty("submission");
          called(thread.threadId, thread.projectId);
          await held.promise;
          return { action: "proceed" };
        });
      },
    }),
  )(bb);
  const ask = harness.registrations.hooks["thread.delete_finalize"]!;
  const thread = { threadId: "one", projectId: "project" };
  const pending = ask(thread);
  expect(called).toHaveBeenCalledExactlyOnceWith("one", "project");
  await harness.dispose();
  held.resolve();
  await expect(pending).rejects.toThrow();
  expect(() => ask(thread)).toThrow();
  expect(called).toHaveBeenCalledOnce();
});

it("drops failed activations without disturbing existing V1 slots", async () => {
  const { bb, harness } = createFakePluginHost();
  const keep = () => ({ action: "proceed" }) as const;
  bb.experimental_hooks.on("thread.delete_finalize", keep);
  let failed!: Hooks;
  await expect(
    testFactory(
      definePlugin({
        inject: ["hooks"],
        apply(ctx) {
          failed = ctx.hooks;
          ctx.hooks.on("message.dispatch", keep);
          throw Error("activation failed");
        },
      }),
    )(bb),
  ).rejects.toThrow("activation failed");
  expect(harness.registrations.hooks).toEqual({
    "message.dispatch": null,
    "thread.delete_finalize": keep,
  });
  expect(() => failed.on("message.dispatch", keep)).toThrow();
  await expect(failed.recheck("message.dispatch")).rejects.toThrow();
  expect(harness.recheckCount).toBe(0);
  await bb.experimental_hooks.recheck("thread.delete_finalize");
  expect(harness.recheckCount).toBe(1);
  await harness.dispose();
});
