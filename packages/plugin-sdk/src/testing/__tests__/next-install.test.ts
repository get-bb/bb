import { expect, expectTypeOf, it, vi } from "vitest";
import * as v from "valibot";
import {
  definePlugin,
  defineService,
  remote,
  status,
  testFactory,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";

it("binds the installed identity without a grant and scopes configuration reports to their owner", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "renamed-entry" });
  let report!: (message: string) => void;
  const entry = definePlugin({
    inject: { health: status },
    apply(ctx) {
      expect(ctx.pluginId).toBe("renamed-entry");
      expect(Reflect.set(ctx, "pluginId", "other")).toBe(false);
      expect(ctx.pluginId).toBe("renamed-entry");
      expectTypeOf(ctx).not.toHaveProperty("status");
      expect(ctx).not.toHaveProperty("status");
      expect(ctx).not.toHaveProperty("legacy");
      report = ctx.health.needsConfiguration;
      report("");
      report("Missing region");
    },
  });
  expect(entry.inject).toEqual({ health: "@bb/status" });
  await testFactory(entry)(bb);
  expect(harness.inspection.needsConfigurationMessages).toEqual([
    "needs configuration",
    "Missing region",
  ]);
  await harness.lifecycle.dispose();
  expect(() => report("stale")).toThrow();
  expect(harness.inspection.needsConfigurationMessages).toHaveLength(2);
});

it("keeps install ordering and isolates failures, detached handlers and aborted listeners", async () => {
  const { bb, harness } = createFakePluginHost();
  const calls: string[] = [];
  const detached = vi.fn();
  const controller = new AbortController();
  const entry = definePlugin({
    apply(ctx) {
      expect(ctx.pluginId).toBe(bb.pluginId);
      expect(ctx).not.toHaveProperty("status");
      expectTypeOf(ctx).not.toHaveProperty("status");
      ctx.on("plugin/install", async () => {
        await Promise.resolve();
        calls.push("first");
        controller.abort();
      });
      ctx.on("plugin/install", detached)();
      ctx.once("plugin/install", detached, { signal: controller.signal });
      ctx.once("plugin/install", () => {
        calls.push("once");
        throw new Error("failed setup");
      });
      ctx.on("plugin/install", () => {
        calls.push("last");
      });
    },
  });
  await testFactory(entry)(bb);
  expect(calls).toEqual([]);
  await harness.lifecycle.install();
  expect(calls).toEqual(["first", "once", "last"]);
  await harness.lifecycle.install();
  expect(calls).toEqual(["first", "once", "last", "first", "last"]);
  expect(detached).not.toHaveBeenCalled();
  await harness.lifecycle.dispose();
});

it("does not allow grants or service events to shadow plugin metadata and install", async () => {
  const { bb, harness } = createFakePluginHost();
  const plugin = defineService(
    "other:plugin",
    { read: remote({ input: v.null(), output: v.string() }) },
    { events: { install: v.string() } },
  );
  await expect(
    testFactory(definePlugin({ inject: { pluginId: status }, apply() {} }))(bb),
  ).rejects.toThrow(/Reserved Context alias: pluginId/);
  await expect(
    testFactory(definePlugin({ remotes: { pluginId: plugin }, apply() {} }))(
      bb,
    ),
  ).rejects.toThrow(/Reserved Context alias: pluginId/);
  for (const entry of [
    definePlugin({ inject: [plugin], apply() {} }),
    definePlugin({ provides: { plugin }, apply() {} }),
  ]) {
    await expect(
      testFactory(entry, { "other:plugin": {} })(bb),
    ).rejects.toThrow(/Reserved Context event: plugin\/install/);
  }
  await harness.lifecycle.dispose();
});
