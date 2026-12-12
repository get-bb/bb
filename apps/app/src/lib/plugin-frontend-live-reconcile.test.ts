import { describe, expect, it, vi } from "vitest";
import {
  defineComponent,
  type Observable,
  defineService,
  remote,
  state as serviceState,
  type StreamSnapshot,
} from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import { settleLazyModules } from "@/test/lazy-modules";
import { wsManager } from "./ws";
import { appQueryClient } from "./app-query-client";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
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
  it("publishes client models only after activation and tracks late owners, replacement and withdrawal", async () => {
    const state = createPluginFrontendReconcileState();
    const token = defineService<{ name: string }>("owner:model");
    let current = [candidate("reader", "a")];
    const runtime = deps(() => current);
    let service!: Observable<{ name: string } | undefined>;
    const changed = vi.fn();
    const reader = defineComponent({
      runtime: "app",
      apply(ctx) {
        service = ctx.service(token);
        ctx.effect("listen", () => service.subscribe(changed));
      },
    });
    let name = "first";
    const owner = defineComponent({
      runtime: "app",
      apply(ctx) {
        ctx.provide(defineService<{ name: string }>("owner:model"), {
          name,
        });
        ctx.effect("start", () => {
          if (service.getSnapshot()) throw new Error("Published too early");
          if (name === "failed") throw new Error("Activation failed");
          return () => {};
        });
      },
    });
    runtime.importModule = async (url) => ({
      default: url.includes("/reader/") ? reader : owner,
    });
    await reconcilePluginFrontends(state, runtime);
    expect(service.getSnapshot()).toBeUndefined();
    for (const value of ["first", "second", "failed", "third"]) {
      name = value;
      current = [candidate("reader", "a"), candidate("owner", name)];
      await reconcilePluginFrontends(state, runtime);
      expect(service.getSnapshot()?.name).toBe(
        name === "failed" ? undefined : name,
      );
    }
    expect(changed).toHaveBeenCalledTimes(5);
    current = [candidate("owner", "third")];
    await reconcilePluginFrontends(state, runtime);
    expect(service.getSnapshot()).toBeUndefined();
    current = [];
    await reconcilePluginFrontends(state, runtime);
    expect(changed).toHaveBeenCalledTimes(5);
  });
  it("observes app RPC through the existing cache and releases both realtime subscriptions on removal", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("viewer", "a")];
    const runtime = deps(() => current);
    const records = defineService("publisher:records", {
      latest: serviceState({ input: z.null(), output: z.number() }),
    });
    let latest!: Observable<StreamSnapshot<number>>;
    runtime.importModule = async () => ({
      default: defineComponent({
        runtime: "app",
        inject: [records],
        apply(ctx) {
          latest = ctx.records.latest();
        },
      }),
    });
    const subscribe = vi
      .spyOn(wsManager, "subscribe")
      .mockImplementation(() => {});
    const unsubscribe = vi
      .spyOn(wsManager, "unsubscribe")
      .mockImplementation(() => {});
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ok: true, result: 1 }))
      .mockResolvedValueOnce(Response.json({ ok: true, result: 2 }));
    try {
      await reconcilePluginFrontends(state, runtime);
      expect(fetchSpy).not.toHaveBeenCalled();
      latest.subscribe(vi.fn());
      await settleLazyModules();
      await vi.waitFor(() =>
        expect(latest.getSnapshot()).toEqual({ status: "ready", data: 1 }),
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/plugins/publisher/rpc/records.latest",
        expect.objectContaining({ body: "null" }),
      );
      expect(subscribe.mock.calls).toEqual([
        [{ kind: "plugin", pluginId: "publisher" }],
        [
          {
            kind: "plugin-read",
            pluginId: "publisher",
            method: "records.latest",
            read: { input: null },
          },
        ],
      ]);
      await invalidateTags(appQueryClient, pluginTagScope("publisher"), [
        "stream:records.latest",
      ]);
      await vi.waitFor(() =>
        expect(latest.getSnapshot()).toEqual({ status: "ready", data: 2 }),
      );
      current = [];
      await reconcilePluginFrontends(state, runtime);
      expect(unsubscribe.mock.calls).toEqual(
        [...subscribe.mock.calls].reverse(),
      );
      await invalidateTags(appQueryClient, pluginTagScope("publisher"), null);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      current = [];
      await reconcilePluginFrontends(state, runtime);
      appQueryClient.removeQueries({ queryKey: ["plugin-rpc", "publisher"] });
      subscribe.mockRestore();
      unsubscribe.mockRestore();
      fetchSpy.mockRestore();
    }
  });
  it("routes a remote namespace to its declared owner and aborts retained calls on removal", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("reader", "v1")];
    const runtime = deps(() => current);
    const data = defineService("other:records", {
      list: remote({ input: z.null(), output: z.string() }),
    });
    let list: (() => Promise<string>) | undefined;
    runtime.importModule = async () => ({
      default: defineComponent({
        runtime: "app",
        inject: [data],
        apply(ctx) {
          list = ctx.records.list;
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
