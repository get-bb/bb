// @vitest-environment jsdom
import { Context } from "cordis";
import { it, expect, vi } from "vitest";
import * as v from "valibot";
import { makeTurnFailedEvent } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { defineAppPlugin, defineService, slots } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { decisions } from "bb-plugin-provider-retry/src/diagnostics.js";
import { diagnostics, readDecision } from "./retry.js";
import { setup } from "./fixture.js";

const changed = v.pipe(v.string(), v.minLength(1));
const events = defineService(
  "provider-retry:updates",
  {},
  {
    events: { changed },
    channels: { changed: "decision.changed" },
  },
);

it("runs the same native consumer on server and app, forwarding only validated decision notices", async () => {
  const { server, slot, host, report, dispose } = setup();
  const app = new Context();
  const controller = new AbortController();
  const remoteReport = vi.fn();
  const consumer = app.use(readDecision, remoteReport);
  const calls = vi.fn(async (id: string, method: string, input: unknown) => {
    expect(id).toBe("provider-retry");
    return host.harness.callRpc(method, input);
  });
  const forward = server.on("retry/changed", (key) =>
    host.bb.realtime.publish("decision.changed", v.parse(changed, key)),
  );
  try {
    await slot.replace(diagnostics);
    const entry = await loadPluginApp(
      defineAppPlugin({
        inject: { slots },
        remotes: { decisions, events },
        apply(ctx) {
          const release = app.provide("decisions", ctx.remote.decisions);
          controller.signal.addEventListener("abort", () => void release(), {
            once: true,
          });
          ctx.remote.events.$on("changed", (key) =>
            app.emit("retry/changed", key),
          );
          ctx.slots.register(settingsSection, {
            id: "diagnostics",
            component: () => null,
          });
        },
      }),
      {
        pluginId: "provider-retry",
        remote: { signal: controller.signal, call: calls },
      },
    );
    await consumer;
    expect(consumer.isReady).toBe(true);
    expect(app.get("kv")).toBeUndefined();
    expect(app.get("decisions")).not.toHaveProperty("getDecision");
    const view = renderSlot(entry.settingsSections[0]!, {});
    try {
      await server.parallel(
        "turn/failed",
        makeTurnFailedEvent({
          threadId: "thread",
          requestId: "req",
          errorInfo: null,
          rateLimits: null,
        }),
      );
      expect(host.harness.realtimeSignals).toEqual([
        expect.objectContaining({
          channel: "decision.changed",
          payload: "thread",
        }),
      ]);
      expect(remoteReport).not.toHaveBeenCalled();
      await view.emitRealtime("decision.changed", 123);
      await view.emitRealtime("unknown", "thread");
      const wire = host.harness.realtimeSignals[0]!;
      await view.emitRealtime(wire.channel, wire.payload);
      await vi.waitFor(() => expect(remoteReport).toHaveBeenCalledOnce());
      expect(report).toHaveBeenCalledOnce();
      expect(remoteReport.mock.calls).toEqual(report.mock.calls);
      expect(calls).toHaveBeenCalledExactlyOnceWith(
        "provider-retry",
        "decision.get",
        { threadId: "thread" },
        expect.anything(),
      );
      controller.abort();
      await consumer;
      expect(consumer.isReady).toBe(false);
      await view.emitRealtime(wire.channel, wire.payload);
      expect(calls).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
    }
  } finally {
    forward();
    controller.abort();
    await consumer.dispose();
    await dispose();
  }
});
