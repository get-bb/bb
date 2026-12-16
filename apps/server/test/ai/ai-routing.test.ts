import { createDeferredPromise } from "@bb/test-helpers";
import { ServiceGraph, readServiceEntry } from "@bb/plugin-runtime";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import type { ServiceClient } from "@get-bb/plugin";
import { AiServices } from "@get-bb/plugin/ai-services";
import { definePlugin } from "@get-bb/plugin/server";
import { expect, it, vi } from "vitest";
import { createAiServiceRegistry } from "../../src/services/ai/ai-service-registry.js";
import { runTextAiTask } from "../../src/services/ai/ai-routing.js";
import { generateCommitMessage } from "../../src/services/ai/commit-message.js";
import { generateThreadMetadataWithOutcome } from "../../src/services/threads/title-generation.js";
import {
  aiCoreConsumer,
  builtinAiServices,
} from "../../src/services/plugins/builtin-ai.js";
import {
  reservedServerRoots,
  serverServiceSource,
} from "../../src/services/plugins/server-service-artifact.js";
import { registerFakeAiService } from "../helpers/ai-services.js";
import { withTestHarness } from "../helpers/test-app.js";

it("routes SDK settings, voice, jobs and injected readers through the same committed AI provider", async () => {
  await withTestHarness({}, async ({ app, deps }) => {
    const { system } = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://localhost",
        runtime: "node",
        fetch: async (input, init) => app.fetch(new Request(input, init)),
      }),
    });
    const failure = vi.fn();
    const graph = new ServiceGraph(failure);
    const a = builtinAiServices(deps, failure);
    const alternate = createAiServiceRegistry();
    const b = {
      ...builtinAiServices({ ...deps, aiServices: alternate }, failure),
      pluginId: "@bb/alternate",
    };
    const started = createDeferredPromise<AbortSignal>();
    const models = [deps.aiServices, alternate].map((registry, index) => {
      const name = index === 0 ? "A" : "B";
      return registerFakeAiService(registry, {
        pluginId: "model-" + name,
        id: "writer",
        displayName: name,
        complete: async (prompt, { signal }) => {
          if (prompt === "pending") {
            started.resolve(signal);
            return new Promise<string>(() => {});
          }
          return "Title: " + name;
        },
        transcribe: async () => "Voice " + name,
      });
    });
    const [first, second] = models;
    let refuse = false;
    let reader: ServiceClient<typeof AiServices> | undefined;
    const plugin = definePlugin({
      inject: [AiServices],
      async apply(ctx) {
        if (
          refuse &&
          (await ctx.aiServices.list()).services[0]?.displayName === "B"
        )
          throw Error("reader rejected B");
        ctx.effect(() => {
          reader = ctx.aiServices;
        });
      },
    });
    const source = serverServiceSource(
      readServiceEntry(plugin.services, {
        pluginId: "reader",
        runtime: "server",
        coreNames: reservedServerRoots,
      }),
      async () => plugin,
    );
    const task = "thread-title";
    const prompt = "Write the title for this test request";
    async function compare(name: string) {
      const ai = reader!;
      const view = await system.aiServices();
      expect(view).toEqual(await ai.list());
      expect(view.services.map((row) => row.displayName)).toEqual([name]);
      expect(await system.testAiService({ task })).toMatchObject({
        ok: true,
        text: name,
        displayName: name,
      });
      expect(await ai.complete({ task, prompt })).toMatchObject({
        ok: true,
        value: name,
        service: { displayName: name },
      });
      const title = await generateThreadMetadataWithOutcome(deps, {
        threadId: "thread",
        input: [{ type: "text", text: prompt, mentions: [] }],
      });
      expect(title.metadata?.title).toBe(name);
      expect(
        await generateCommitMessage(deps, {
          diffDescription: "changes",
          shortstat: "a",
          files: "a",
          patch: "+1",
        }),
      ).toBe(name);
      expect(ai.available("voice")).toBe(true);
      expect((await system.config()).voiceTranscriptionEnabled).toBe(true);
      expect(
        await system.transcribeVoice({
          file: new File(["test"], "voice.webm"),
        }),
      ).toEqual({ text: "Voice " + name });
    }
    try {
      const start = vi.fn();
      const stop = vi.fn();
      const unrelated = definePlugin({
        apply(ctx) {
          ctx.effect(() => {
            start();
            return stop;
          });
        },
      });
      const peer = serverServiceSource(
        readServiceEntry(unrelated.services, {
          pluginId: "peer",
          runtime: "server",
          coreNames: reservedServerRoots,
        }),
        async () => unrelated,
      );
      await graph.install(a, aiCoreConsumer(deps.aiServices), source, peer);
      await graph.install(b);
      await compare("A");
      const retained = reader!;
      refuse = true;
      await expect(graph.select(AiServices.id, b.pluginId)).rejects.toThrow(
        "reader rejected B",
      );
      expect(reader).toBe(retained);
      expect(await system.testAiService({ task })).toMatchObject({ text: "A" });
      expect(await reader!.complete({ task, prompt })).toMatchObject({
        value: "A",
      });
      expect(first.completeCalls).toHaveLength(6);
      expect(second.completeCalls).toHaveLength(0);
      const work = runTextAiTask(deps, {
        task,
        label: "pending",
        prompt: "pending",
      });
      const signal = await started.promise;
      refuse = false;
      await graph.select(AiServices.id, b.pluginId);
      expect(signal.aborted).toBe(true);
      expect(await work).toMatchObject({ ok: false, reason: "cancelled" });
      expect(() => retained.available(task)).toThrow();
      expect(second.completeCalls).toHaveLength(0);
      await compare("B");
      expect(first.completeCalls).toHaveLength(7);
      expect(second.completeCalls).toHaveLength(4);
      expect(first.transcribeCalls).toHaveLength(1);
      expect(second.transcribeCalls).toHaveLength(1);
      await system.setAiServiceSelection({
        task: "voice",
        selection: { mode: "off" },
      });
      expect(reader!.available("voice")).toBe(false);
      expect((await system.config()).voiceTranscriptionEnabled).toBe(false);
      const selection = {
        mode: "service",
        pluginId: "model-B",
        serviceId: "writer",
      } as const;
      await system.setAiServiceSelection({ task, selection });
      expect((await reader!.list()).selections[task]).toEqual(selection);
      await graph.select(AiServices.id, a.pluginId);
      expect(await reader!.complete({ task, prompt })).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
      expect(await system.testAiService({ task })).toMatchObject({ ok: false });
      await reader!.select({ task, selection: { mode: "automatic" } });
      expect(await system.testAiService({ task })).toMatchObject({ text: "A" });
      expect(first.completeCalls).toHaveLength(8);
      expect(second.completeCalls).toHaveLength(4);
      expect(start).toHaveBeenCalledOnce();
      expect(stop).not.toHaveBeenCalled();
      expect(failure).not.toHaveBeenCalled();
    } finally {
      await graph.stop();
    }
    await expect(
      runTextAiTask(deps, { task, label: "stopped", prompt }),
    ).rejects.toThrow("stopped");
    expect(first.completeCalls).toHaveLength(8);
  });
});
