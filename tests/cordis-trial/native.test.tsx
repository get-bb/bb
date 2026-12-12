// @vitest-environment jsdom
import { it, expect, expectTypeOf, vi } from "vitest";
import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makeTurnFailedEvent,
} from "@get-bb/plugin-sdk/testing";
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { appReader, diagnostics } from "./native-retry.js";
import { events, components } from "./native-scope.js";

it("binds only declared service names, not the ambient host or dispatch capability", () => {
  const scope = new AbortController();
  const hooks = events<{ notice(): void }>(scope.signal);
  const grants = {
    service: { read: () => "value" },
    control: { read: () => "other" },
  };
  const component = components<typeof grants, { notice(): void }>()({
    inject: ["service"],
    apply(ctx) {
      expect(ctx.service.read()).toBe("value");
      expectTypeOf(ctx).not.toHaveProperty("control");
      expectTypeOf(ctx).not.toHaveProperty("emit");
      expect("control" in ctx).toBe(false);
      expect("emit" in ctx).toBe(false);
    },
  });
  component.use(grants, hooks, undefined);
  expect(() => component.use(Object.create(grants), hooks, undefined)).toThrow(
    "Invalid injection",
  );
  scope.abort();
});

it("owns typed local dispatch, detaches once before reentry and stops on abort", async () => {
  const scope = new AbortController();
  const ctx = events<{
    check(): Promise<void>;
    notify(value: string): Promise<void>;
    select(): Promise<string | undefined>;
    handle(): number | undefined;
    render(next: () => string): string;
  }>(scope.signal);
  const seen: string[] = [];
  ctx.once("notify", async (value) => {
    seen.push(value);
    await ctx.emit("notify", "nested");
  });
  await ctx.emit("notify", "first");
  expect(seen).toEqual(["first"]);
  let finish!: () => void;
  const barrier = new Promise<void>((resolve) => {
    finish = resolve;
  });
  ctx.on("check", async () => {
    await barrier;
    seen.push("done");
  });
  ctx.on("check", async () => {
    seen.push("start");
    finish();
  });
  await ctx.parallel("check");
  expect(seen).toEqual(["first", "start", "done"]);
  ctx.on("select", async () => undefined);
  ctx.on("select", async () => "next");
  expect(await ctx.serial("select")).toBe("next");
  const stop = ctx.on("handle", () => 0);
  ctx.on("handle", () => 1);
  expect(ctx.bail("handle")).toBe(0);
  stop();
  expect(ctx.bail("handle")).toBe(1);
  ctx.on("render", (next) => "a(" + next() + ")");
  ctx.on("render", (next) => "b(" + next() + ")");
  expect(ctx.waterfall("render", () => "body")).toBe("a(b(body))");
  ctx.on("render", (next) => next() + next());
  expect(() => ctx.waterfall("render", () => "body")).toThrow("twice");
  scope.abort();
  await expect(ctx.emit("notify", "late")).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("skips detached listeners, including during an async dispatch", async () => {
  const lifetime = new AbortController();
  const ctx = events<{ update(): Promise<void> }>(lifetime.signal);
  const seen: string[] = [];
  ctx.on("update", async () => {
    await Promise.resolve();
    remove();
    seen.push("first");
  });
  const remove = ctx.on("update", async () => {
    seen.push("removed");
  });
  ctx.on("update", async () => {
    seen.push("second");
    lifetime.abort();
  });
  ctx.on("update", async () => {
    seen.push("aborted");
  });
  await ctx.emit("update");
  expect(seen).toEqual(["first", "second"]);
});

it("waits for every parallel listener and preserves failures in registration order", async () => {
  const lifetime = new AbortController();
  const ctx = events<{ check(): Promise<void> }>(lifetime.signal);
  const first = new Error("first"),
    second = new Error("second");
  ctx.on("check", async () => {
    await Promise.resolve();
    throw first;
  });
  ctx.on("check", async () => {
    throw second;
  });
  await expect(ctx.parallel("check")).rejects.toMatchObject({
    errors: [first, second],
  });
  lifetime.abort();
});

it("projects only validated service events into an app reader and stops when its effect unmounts", async () => {
  const pluginId = "provider-retry";
  const host = createFakePluginHost({ pluginId });
  const report = vi.fn();
  const lifetime = new AbortController();
  const call = vi.fn(async (_id: string, method: string, input: unknown) =>
    host.harness.callRpc(method, input),
  );
  try {
    await testFactory(diagnostics)(host.bb);
    expect(host.harness.registrations.rpcMethods).toEqual(["decision.get"]);
    const app = await loadPluginApp(appReader(report), {
      pluginId,
      remote: { signal: lifetime.signal, call },
    });
    const view = renderSlot(app.settingsSections[0]!, {});
    const scripts = await mountPluginContentScripts(app, { pluginId });
    try {
      const failure = makeTurnFailedEvent({
        threadId: "thread",
        requestId: "r",
        rateLimits: null,
        errorInfo: null,
      });
      expect(
        await host.harness.emitThreadEvent("turn.failed", failure),
      ).toMatchObject({ errors: [] });
      const [notice] = host.harness.realtimeSignals;
      expect(notice).toMatchObject({
        channel: "decision.changed",
        payload: "thread",
      });
      await view.emitRealtime("other", "thread");
      await view.emitRealtime("decision.changed", 23);
      await view.emitRealtime("decision.changed", "");
      await view.emitRealtime(notice!.channel, notice!.payload);
      await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
      expect(report.mock.calls[0]?.[0]).toMatchObject({
        requestId: "r",
        decision: { kind: "decline" },
      });
      expect(call).toHaveBeenCalledExactlyOnceWith(
        pluginId,
        "decision.get",
        { threadId: "thread" },
        expect.anything(),
      );
      await scripts.lifecycle.dispose();
      await view.emitRealtime(notice!.channel, notice!.payload);
      expect(call).toHaveBeenCalledOnce();
    } finally {
      await scripts.lifecycle.dispose();
      view.unmount();
    }
  } finally {
    lifetime.abort();
    await host.harness.dispose();
  }
});
