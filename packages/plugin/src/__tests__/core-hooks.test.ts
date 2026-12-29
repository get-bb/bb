import { expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  startPlugin,
} from "../bb-only/testing/index.js";
import { Threads } from "../index.js";
import { definePlugin } from "../server.js";

const purge = { threadId: "one", projectId: "project" };
const proceed = () => ({ action: "proceed" }) as const;

it("shows a held message under the new names, in the one place that V1 uses too", async () => {
  const { bb, harness } = createFakePluginHost();
  const submission = { pluginId: "other", data: { kind: "draft" } };
  const message = makeMessageDispatchHookContext({
    experimental_submission: submission,
  });
  let late: (() => void) | undefined;
  await startPlugin(
    definePlugin({
      inject: [Threads],
      apply(ctx) {
        expect(() =>
          Reflect.apply(ctx.on, null, ["threads/beforeDispatch", null]),
        ).toThrow("needs a function");
        ctx.on("threads/beforeDispatch", (given) => {
          expect(given).not.toHaveProperty("experimental_submission");
          expect(given.submission).toEqual(submission);
          expect(given.thread).toEqual(message.thread);
          return { action: "wait", reason: "Paused", recheckAt: 123 };
        });
        late = () => void ctx.on("threads/beforeDispatch", proceed);
      },
    }),
    { bb },
  );
  expect(() => bb.experimental_hooks.on("message.dispatch", proceed)).toThrow(
    "already registered",
  );
  expect(harness.registrations.hooks["message.dispatch"]!(message)).toEqual({
    action: "wait",
    reason: "Paused",
    recheckAt: 123,
  });
  expect(message.experimental_submission).toEqual(submission);
  expect(late).toThrow("registration closed");
});

it("frees its place when it stops listening, and before a listener for once runs", async () => {
  const { bb, harness } = createFakePluginHost();
  const place = () => harness.registrations.hooks["thread.delete_finalize"];
  const caller = new AbortController();
  const asked = vi.fn();
  await startPlugin(
    definePlugin({
      inject: [Threads],
      apply(ctx) {
        const off = ctx.on("threads/beforePurge", proceed);
        const early = place()!;
        expect(() => early(purge)).toThrow("not active");
        off();
        ctx.on("threads/beforePurge", proceed, { signal: caller.signal });
        off();
        expect(place()).not.toBeNull();
        caller.abort();
        expect(place()).toBeNull();
        ctx.once("threads/beforePurge", (thread) => {
          expect(place()).toBeNull();
          asked(thread);
          return { action: "wait" };
        });
      },
    }),
    { bb },
  );
  const ask = place()!;
  expect(ask(purge)).toEqual({ action: "wait" });
  expect(() => ask(purge)).toThrow("Detached");
  expect(asked).toHaveBeenCalledExactlyOnceWith(purge);
});

it("drops an answer that comes after the plugin stopped", async () => {
  const { bb, harness } = createFakePluginHost();
  const asked = vi.fn();
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const plugin = await startPlugin(
    definePlugin({
      inject: [Threads],
      apply(ctx) {
        ctx.on("threads/beforePurge", async (thread) => {
          asked(thread);
          await held;
          return { action: "proceed" };
        });
      },
    }),
    { bb },
  );
  const ask = harness.registrations.hooks["thread.delete_finalize"]!;
  const pending = ask(purge);
  await plugin.stop();
  answer();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(() => ask(purge)).toThrow();
  expect(asked).toHaveBeenCalledOnce();
});

it("frees its place when apply fails, and leaves the place of a V1 hook alone", async () => {
  const { bb, harness } = createFakePluginHost();
  bb.experimental_hooks.on("thread.delete_finalize", proceed);
  let late: (() => void) | undefined;
  await expect(
    startPlugin(
      definePlugin({
        inject: [Threads],
        apply(ctx) {
          late = () => void ctx.on("threads/beforeDispatch", proceed);
          late();
          expect(() => ctx.on("threads/beforePurge", proceed)).toThrow(
            "already registered",
          );
          throw new Error("no setup");
        },
      }),
      { bb },
    ),
  ).rejects.toThrow("no setup");
  expect(harness.registrations.hooks).toEqual({
    "message.dispatch": null,
    "thread.delete_finalize": proceed,
  });
  expect(late).toThrow("after this version stopped");
});
