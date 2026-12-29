import { describe, expect, it, vi } from "vitest";
import {
  defineService,
  local,
  method,
  type Observable,
  type Snapshot,
  state as serviceState,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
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
  it("offers a UI service only once its plugin started, and withdraws it when a new version fails", async () => {
    const state = createPluginFrontendReconcileState();
    const Model = defineService(
      "owner/model",
      { name: local<() => string>() },
      { on: "app" },
    );
    let current = [candidate("reader", "a")];
    const runtime = deps(() => current);
    const seen: string[] = [];
    const reader = definePlugin({
      optional: [Model],
      apply(ctx) {
        ctx.inject([Model], ({ ownerModel }) => {
          const name = ownerModel.name();
          ctx.effect(() => {
            seen.push(name);
            return () => void seen.push("without " + name);
          });
        });
      },
    });
    let name = "first";
    const owner = definePlugin({
      provides: [Model],
      apply(ctx) {
        const version = name;
        ctx.provide(Model, { name: () => version });
        ctx.effect(() => {
          if (seen.at(-1) === version) throw new Error("Published too early");
          if (version === "failed") throw new Error("Start failed");
        });
      },
    });
    runtime.importModule = async (url) => ({
      default: url.includes("/reader/") ? reader : owner,
    });
    await reconcilePluginFrontends(state, runtime);
    expect(seen).toEqual([]);
    const expected: string[] = [];
    for (const value of ["first", "second", "failed", "third"]) {
      name = value;
      current = [candidate("reader", "a"), candidate("owner", value)];
      await reconcilePluginFrontends(state, runtime);
      if (value !== "failed") expected.push(value);
      expect(seen).toEqual(expected);
      expect(state.records.get("owner")?.status).toBe(
        value === "failed" ? "failed" : "loaded",
      );
      if (value !== "failed" && value !== "third")
        expected.push("without " + value);
    }
    current = [candidate("reader", "a")];
    await reconcilePluginFrontends(state, runtime);
    expect(seen).toEqual([...expected, "without third"]);
    current = [];
    await reconcilePluginFrontends(state, runtime);
    expect(seen).toEqual([...expected, "without third"]);
  });
  it("observes app RPC through the existing cache and releases both realtime subscriptions on removal", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("viewer", "a")];
    const runtime = deps(() => current);
    const Records = defineService("publisher", {
      latest: serviceState({ output: z.number() }),
    });
    let latest!: Observable<Snapshot<number>>;
    runtime.importModule = async () => ({
      default: definePlugin({
        inject: [Records],
        apply(ctx) {
          latest = ctx.publisher.latest();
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
        "/api/v1/plugins/publisher/rpc/svc.publisher.latest",
        expect.objectContaining({ body: "null" }),
      );
      expect(subscribe.mock.calls).toEqual([
        [{ kind: "plugin", pluginId: "publisher" }],
        [
          {
            kind: "plugin-read",
            pluginId: "publisher",
            method: "svc.publisher.latest",
            read: { input: null },
          },
        ],
      ]);
      await invalidateTags(appQueryClient, pluginTagScope("publisher"), [
        "stream:svc.publisher.latest",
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
  it("calls the plugin that owns the service, and cancels calls that a removed plugin still holds", async () => {
    const state = createPluginFrontendReconcileState();
    let current = [candidate("reader", "v1")];
    const runtime = deps(() => current);
    const Records = defineService("other", {
      list: method({ output: z.string() }),
    });
    let list: (() => Promise<string>) | undefined;
    runtime.importModule = async () => ({
      default: definePlugin({
        inject: [Records],
        apply(ctx) {
          list = () => ctx.other.list();
        },
      }),
    });
    let pending: AbortSignal | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe("/api/v1/plugins/other/rpc/svc.other.list");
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
