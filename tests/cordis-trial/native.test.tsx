// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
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
