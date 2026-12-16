import { ServiceGraph, readServiceEntry } from "@bb/plugin-runtime";
import { describeServices, type ServiceClient } from "@get-bb/plugin";
import { AiServices } from "@get-bb/plugin/ai-services";
import { definePlugin } from "@get-bb/plugin/server";
import { createDeferredPromise } from "@bb/test-helpers";
import { expect, it, vi } from "vitest";
import { builtinAiServices } from "../../src/services/plugins/builtin-ai.js";
import {
  serverServiceSource,
  reservedServerRoots,
} from "../../src/services/plugins/server-service-artifact.js";
import { registerFakeAiService } from "../helpers/ai-services.js";
import { withTestHarness } from "../helpers/test-app.js";

it("validates server AI calls and keeps model execution out of drafts", async () => {
  await withTestHarness({}, async ({ deps }) => {
    const failure = vi.fn();
    const graph = new ServiceGraph(failure);
    const voice = registerFakeAiService(deps.aiServices, {
      id: "listener",
      complete: null,
      transcribe: async () => " heard ",
    });
    const started = createDeferredPromise<void>();
    const text = registerFakeAiService(deps.aiServices, {
      id: "writer",
      transcribe: null,
      complete: async (prompt, { signal }) => {
        if (prompt === "cancel") started.resolve();
        return new Promise<string>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      },
    });
    const task = "commit-message";
    const input = { task, prompt: "timeout" } as const;
    let ai: ServiceClient<typeof AiServices> | undefined;
    const consumer = definePlugin({
      inject: [AiServices],
      async apply(ctx) {
        await expect(ctx.aiServices.complete(input)).rejects.toThrow(
          "active caller",
        );
        await expect(
          ctx.aiServices.select({ task, selection: { mode: "off" } }),
        ).rejects.toThrow("active caller");
        ctx.effect(() => {
          ai = ctx.aiServices;
        });
      },
    });
    const origin = {
      pluginId: "reader",
      runtime: "server" as const,
      coreNames: reservedServerRoots,
    };
    expect(() =>
      readServiceEntry(describeServices({ provides: [AiServices] }), origin),
    ).toThrow("Reserved");
    const refreshed = vi.fn();
    try {
      await graph.install(
        builtinAiServices(deps, failure),
        serverServiceSource(
          readServiceEntry(consumer.services, origin),
          async () => consumer,
        ),
        {
          ...readServiceEntry(consumer.services, {
            ...origin,
            pluginId: "observer",
          }),
          apply(scope) {
            scope.on(AiServices.id, "list", refreshed);
          },
        },
      );
      const client = ai!;
      expect(text.completeCalls).toHaveLength(0);
      await expect(
        client.complete({ ...input, timeoutMs: -1 }),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.complete, undefined, [
          { ...input, pluginId: "spoof" },
        ]),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.select, undefined, [
          { task, selection: { mode: "off", pluginId: "spoof" } },
        ]),
      ).rejects.toThrow();
      expect(text.completeCalls).toHaveLength(0);
      await client.select({ task, selection: { mode: "automatic" } });
      expect(refreshed).toHaveBeenCalledOnce();
      const file = new File(["fixture"], "voice.webm");
      await expect(
        client.transcribe({ file: new File([], "empty") }),
      ).rejects.toThrow("empty");
      expect(voice.transcribeCalls).toHaveLength(0);
      expect(await client.transcribe({ file, prompt: " hint " })).toMatchObject(
        { ok: true, value: "heard" },
      );
      expect(voice.transcribeCalls[0]?.audio).toBe(file);
      expect(voice.transcribeCalls[0]?.options.hint).toBe("hint");
      expect(await client.complete({ ...input, timeoutMs: 20 })).toMatchObject({
        ok: false,
        reason: "timeout",
      });
      const controller = new AbortController();
      const pending = client.complete({
        ...input,
        prompt: "cancel",
        signal: controller.signal,
      });
      await started.promise;
      controller.abort();
      expect(await pending).toMatchObject({ ok: false, reason: "cancelled" });
      expect(text.completeCalls).toHaveLength(2);
      expect(
        text.completeCalls.every((call) => call.options.signal.aborted),
      ).toBe(true);
      await graph.remove("reader", "observer");
      deps.hub.notifySystem(["config-changed"]);
      expect(refreshed).toHaveBeenCalledOnce();
      expect(() => client.list()).toThrow();
      expect(failure).not.toHaveBeenCalled();
    } finally {
      await graph.stop();
    }
  });
});
