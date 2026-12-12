import { describe, expect, it, vi } from "vitest";
import {
  defineAppPlugin,
  defineService,
  remote,
} from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import { settleLazyModules } from "@/test/lazy-modules";
import { definePluginApp } from "./plugin-app-definition";
import {
  createPluginFrontendReconcileState,
  reconcilePluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";

function candidate(pluginId: string, hash: string): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=${hash}`,
      cssUrl: null,
      jsBytes: 1_000,
      hash,
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      runtimeSlots: [],
      staticChunkUrls: [],
      lazyChunkUrls: [],
      lazyRuntimeSlots: [],
    },
  };
}

function deps(
  candidates: () => PluginFrontendCandidate[],
): PluginFrontendReconcileDeps {
  return {
    fetchCandidates: async () => ({
      candidates: candidates(),
      startingPluginIds: [],
    }),
    importModule: async () => ({ default: definePluginApp(() => {}) }),
    importRetryDelaysMs: [],
    applyCss: () => {},
    prefetchCss: () => {},
    prefetchModule: () => {},
    retainCss: () => () => {},
    resetCrashedSlots: () => {},
    setRegistrations: () => {},
    removeRegistrations: () => {},
    setLoadingPlugins: () => {},
    settlePluginLoad: () => {},
    beginSlotBatch: () => () => {},
    flushSlotBatch: () => {},
    warn: () => {},
    priorityPluginIds: () => [],
    restoredLazyParts: () => [],
    whenScreenPainted: () => Promise.resolve(),
  };
}

describe("live plugin frontend reconcile", () => {
  it("routes a remote namespace to its declared owner and aborts retained calls on removal", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("reader", "v1")];
    const runtime = deps(() => current);
    const data = defineService("other:records", {
      list: remote({ input: z.null(), output: z.string() }),
    });
    let list: (() => Promise<string>) | undefined;
    runtime.importModule = async () => ({
      default: defineAppPlugin({
        remotes: { data },
        apply(ctx) {
          list = ctx.remote.data.list;
        },
      }),
    });
    let pending: AbortSignal | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe("/api/v1/plugins/other/rpc/records.list");
        expect(init?.body).toBe("null");
        if (!pending) {
          pending = init?.signal ?? undefined;
          return Response.json({ ok: true, result: "ok" });
        }
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("cancelled")),
            { once: true },
          ),
        );
      });
    try {
      await reconcilePluginFrontends(state, runtime);
      if (!list) throw new Error("Service missing");
      expect(await settleLazyModules(list())).toBe("ok");
      const inFlight = expect(list()).rejects.toThrow();
      await settleLazyModules();
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
      current = [];
      await reconcilePluginFrontends(state, runtime);
      await inFlight;
      expect(pending?.aborted).toBe(true);
      await expect(list?.()).rejects.toMatchObject({ name: "AbortError" });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });
  it("reports pending work only when a plugin frontend loads, changes or leaves", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("first", "a"), candidate("second", "a")];
    const reconcileDeps = deps(() => current);
    const onChanges = vi.fn();

    await reconcilePluginFrontends(state, reconcileDeps, onChanges);
    expect(onChanges).toHaveBeenCalledTimes(1);

    onChanges.mockClear();
    await reconcilePluginFrontends(state, reconcileDeps, onChanges);
    expect(onChanges).not.toHaveBeenCalled();

    current = [candidate("first", "b"), candidate("second", "a")];
    await reconcilePluginFrontends(state, reconcileDeps, onChanges);
    expect(onChanges).toHaveBeenCalledTimes(1);

    onChanges.mockClear();
    current = [candidate("first", "b")];
    await reconcilePluginFrontends(state, reconcileDeps, onChanges);
    expect(onChanges).toHaveBeenCalledTimes(1);
  });
});
