import { createDeferredPromise } from "@bb/test-helpers";
import { it, expect, vi, expectTypeOf } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import * as v from "valibot";
import {
  defineService,
  definePlugin,
  testFactory,
  remote,
  state,
  type Observable,
  type StreamSnapshot,
} from "../../next.js";
import {
  createClientRegistry,
  collectPluginAppRegistrations,
} from "../../internal/plugin-app-collector.js";
import {
  watchRpcStream,
  type RpcQueryHost,
} from "../../internal/rpc-query-host.js";
import { createFakePluginHost } from "../index.js";
import { loadPluginApp } from "../app.js";

const tasks = defineService("tasks:data", {
  count: state({
    input: v.object({ list: v.pipe(v.string(), v.minLength(1)) }),
    output: v.number(),
  }),
  clear: remote({ input: v.null(), output: v.boolean() }),
});

function fixture(call: RpcQueryHost["call"]) {
  const registry = createClientRegistry();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const unwatch = vi.fn();
  const release = vi.fn();
  const host: RpcQueryHost = {
    pluginId: null,
    queryClient,
    call,
    subscribe: vi.fn(() => release),
    watch: vi.fn(() => unwatch),
  };
  function mount(list = "all") {
    const controller = new AbortController();
    const signal = controller.signal;
    const generation = registry.stage(
      "reader",
      signal,
      (read, signal, publish) => watchRpcStream(host, read, signal, publish),
    );
    let count!: Observable<StreamSnapshot<number>>;
    const app = definePlugin({
      runtime: "app",
      inject: { tasks },
      apply(ctx) {
        const input = { list };
        const value = ctx.tasks.count(input);
        expectTypeOf(value).toEqualTypeOf<Observable<StreamSnapshot<number>>>();
        expectTypeOf(ctx.tasks.clear).not.toMatchTypeOf<
          typeof ctx.tasks.count
        >();
        expect(ctx).not.toHaveProperty("observe");
        count = value;
        input.list = "changed";
      },
    });
    collectPluginAppRegistrations(
      app,
      undefined,
      undefined,
      { signal, call },
      generation.binding,
    );
    generation.commit();
    return { count, controller };
  }
  return {
    mount,
    host,
    unwatch,
    release,
    invalidate: (tag = "stream:data.count") =>
      invalidateTags(queryClient, pluginTagScope("tasks"), [tag]),
  };
}

it("shares reads across generations and cancels the request after its final observer leaves", async () => {
  let pending: AbortSignal | undefined;
  const call = vi.fn<RpcQueryHost["call"]>((_id, _method, _input, signal) => {
    pending = signal;
    return new Promise((_, reject) =>
      signal?.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  });
  const { mount, host, release, unwatch } = fixture(call);
  const first = mount();
  const second = mount();
  expect(call).not.toHaveBeenCalled();
  const listener = vi.fn();
  const stop = first.count.subscribe(listener);
  const stopAgain = first.count.subscribe(listener);
  second.count.subscribe(listener);
  await vi.waitFor(() => expect(host.watch).toHaveBeenCalledTimes(2));
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "tasks",
    "data.count",
    { list: "all" },
    expect.any(AbortSignal),
  );
  stop();
  expect(unwatch).not.toHaveBeenCalled();
  stopAgain();
  expect(pending?.aborted).toBe(false);
  second.controller.abort();
  expect(release).toHaveBeenCalledTimes(2);
  expect(unwatch).toHaveBeenCalledTimes(2);
  expect(pending?.aborted).toBe(true);
  expect(listener).not.toHaveBeenCalled();
});

it("discards overlapping reads, validates every result and recovers after an invalid snapshot", async () => {
  let finish!: (value: number) => void;
  const delayed = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const call = vi
    .fn<RpcQueryHost["call"]>()
    .mockResolvedValueOnce(delayed)
    .mockResolvedValueOnce(2)
    .mockResolvedValueOnce("bad")
    .mockResolvedValue(3);
  const { mount, invalidate } = fixture(call);
  const { count, controller } = mount();
  const seen: StreamSnapshot<number>[] = [];
  count.subscribe(() => seen.push(count.getSnapshot()));
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
  const pending = invalidate();
  finish(1);
  await pending;
  await vi.waitFor(() => expect(seen).toEqual([{ status: "ready", data: 2 }]));
  expect(count.getSnapshot()).toBe(seen[0]);
  await invalidate("other");
  expect(call).toHaveBeenCalledTimes(2);
  await invalidate();
  await vi.waitFor(() =>
    expect(count.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "invalid_output" },
    }),
  );
  await invalidate();
  await vi.waitFor(() =>
    expect(count.getSnapshot()).toEqual({ status: "ready", data: 3 }),
  );
  controller.abort();
});

it("reconciles a snapshot taken before setup and folds a burst during the next read into one follow-up", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
  const updates = new Map<string, () => void>();
  await testFactory(
    definePlugin({
      apply(ctx) {
        ctx.provide(tasks, {
          count: {
            read: async () => 0,
            watch({ input, refresh }) {
              updates.set(input.list, refresh);
            },
          },
          clear: async () => true,
        });
      },
    }),
  )(bb);
  let finish!: (n: number) => void;
  const delayed = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const seen: StreamSnapshot<number>[] = [];
  const call = vi
    .fn<RpcQueryHost["call"]>()
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(delayed)
    .mockResolvedValue(2);
  const { mount, invalidate } = fixture(call);
  const { count, controller } = mount();
  count.subscribe(() => seen.push(count.getSnapshot()));
  await vi.waitFor(() => expect(seen).toEqual([{ status: "ready", data: 0 }]));
  const watch = (list: string) =>
    harness.experimental_watchRpc("data.count", { input: { list } });
  const take = () =>
    harness.experimental_rpcInvalidations
      .splice(0)
      .flat()
      .map((tag) => invalidate(tag!));
  watch("other");
  await vi.waitFor(() => expect(updates.has("other")).toBe(true));
  await Promise.all(take());
  expect(call).toHaveBeenCalledOnce();
  watch("all");
  await vi.waitFor(() => expect(updates.has("all")).toBe(true));
  const repair = take();
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  const notify = updates.get("all")!;
  notify();
  notify();
  await Promise.resolve();
  const first = take();
  notify();
  await Promise.resolve();
  const second = take();
  finish(1);
  await Promise.all([...repair, ...first, ...second]);
  expect(call).toHaveBeenCalledTimes(3);
  await vi.waitFor(() =>
    expect(seen).toEqual([
      { status: "ready", data: 0 },
      { status: "ready", data: 2 },
    ]),
  );
  controller.abort();
  await harness.dispose();
});

it("does not publish a superseded snapshot after slow async validation", async () => {
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const validating = vi.fn();
  const output = v.pipeAsync(
    v.number(),
    v.checkAsync(async (n) => {
      validating(n);
      if (n === 1) await slow;
      return true;
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const controller = new AbortController();
  const publish = vi.fn();
  await watchRpcStream(
    {
      pluginId: "tasks",
      queryClient,
      call: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2),
      subscribe: () => () => {},
    },
    {
      pluginId: "tasks",
      method: "count",
      schema: { input: v.null(), output, tags: () => ["counter"] },
      input: null,
    },
    controller.signal,
    publish,
  );
  await vi.waitFor(() => expect(validating).toHaveBeenCalledWith(1));
  await invalidateTags(queryClient, pluginTagScope("tasks"), ["counter"]);
  await vi.waitFor(() =>
    expect(publish).toHaveBeenCalledWith({ status: "ready", data: 2 }),
  );
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(publish).toHaveBeenCalledOnce();
  controller.abort();
});

it("rejects invalid stream input before subscribing or calling the host", async () => {
  const call = vi.fn();
  const { mount, host } = fixture(call);
  const { count, controller } = mount("");
  count.subscribe(vi.fn());
  await vi.waitFor(() =>
    expect(count.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "invalid_input" },
    }),
  );
  expect(call).not.toHaveBeenCalled();
  expect(host.watch).not.toHaveBeenCalled();
  controller.abort();
});

it("invalidates only published streams for the lifetime of their server owner", async () => {
  const host = createFakePluginHost({ pluginId: "tasks" });
  let refresh!: () => void;
  await testFactory(
    definePlugin({
      apply(ctx) {
        const owned = ctx.provide(tasks, {
          count: { read: async () => 1 },
          clear: async () => true,
        });
        refresh = () => owned.refresh("count");
        expect(() => Reflect.apply(owned.refresh, owned, ["clear"])).toThrow(
          /owned stream/,
        );
        refresh();
      },
    }),
  )(host.bb);
  expect(host.harness.experimental_rpcInvalidations).toEqual([
    ["stream:data.count"],
  ]);
  await host.harness.dispose();
  expect(refresh).toThrow();
});

it("binds relative state and events to each install and keeps its V1 refresh name", async () => {
  const layout = defineService(
    ":layout",
    {
      current: state({
        method: "listPreferences",
        legacyTag: "preferences",
        input: v.null(),
        output: v.number(),
      }),
      set: remote({
        method: "setPreference",
        input: v.number(),
        output: v.number(),
      }),
    },
    { events: { changed: v.number() }, channels: { changed: "preferences" } },
  );
  const server = definePlugin({
    provides: { layout },
    apply(ctx) {
      let current = 0;
      const publication = ctx.provide("layout", {
        current: { read: async () => current },
        async set(value) {
          current = value;
          await ctx.emit("layout/changed", value);
          publication.refresh("current");
          return value;
        },
      });
    },
  });
  async function install(pluginId: string) {
    const { bb, harness } = createFakePluginHost({ pluginId });
    const owner = new AbortController();
    await testFactory(server)(bb);
    let client!: {
      current(): Observable<StreamSnapshot<number>>;
      set(value: number): Promise<number>;
    };
    const app = definePlugin({
      runtime: "app",
      inject: [layout],
      apply(ctx) {
        client = ctx.layout;
        ctx.on("layout/changed", () => {});
      },
    });
    await loadPluginApp(app, {
      pluginId,
      remote: {
        signal: owner.signal,
        call(id, method, input) {
          expect(id).toBe(pluginId);
          return harness.callRpc(method, input);
        },
        onInvalidate(id, refresh) {
          expect(id).toBe(pluginId);
          return harness.experimental_onRpcInvalidation(() =>
            refresh(harness.experimental_rpcInvalidations.at(-1) ?? null),
          );
        },
      },
    });
    const source = client.current();
    const stop = source.subscribe(() => {});
    await vi.waitFor(() =>
      expect(source.getSnapshot()).toEqual({ status: "ready", data: 0 }),
    );
    return {
      client,
      source,
      harness,
      async close() {
        stop();
        owner.abort();
        await harness.dispose();
      },
    };
  }
  const a = await install("original"),
    b = await install("copy");
  try {
    await b.client.set(7);
    await vi.waitFor(() =>
      expect(b.source.getSnapshot()).toEqual({ status: "ready", data: 7 }),
    );
    expect(b.harness.experimental_rpcInvalidations).toEqual([["preferences"]]);
    expect(b.harness.realtimeSignals).toEqual([
      { channel: "preferences", payload: 7 },
    ]);
    expect(a.source.getSnapshot()).toEqual({ status: "ready", data: 0 });
    expect(a.harness.experimental_rpcInvalidations).toEqual([]);
    expect(layout.key).toBe(":layout");
    expect(() => definePlugin({ inject: [layout], apply() {} })).toThrow(
      /owner/,
    );
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

it("shares a V1 group across loaded views without widening exact reads or stale handles", async () => {
  const legacyGroup = { name: "runs", by: "threadId" } as const;
  const threadId = v.pipe(v.string(), v.trim());
  const reports = defineService(":reports", {
    active: state({
      legacyGroup,
      input: v.object({ threadId }),
      output: v.number(),
    }),
    detail: state({
      legacyGroup,
      input: v.object({ threadId, id: v.string() }),
      output: v.number(),
    }),
  });
  const { bb, harness } = createFakePluginHost({ pluginId: "installed" });
  let refresh!: (threadId: string) => void;
  let calls = 0;
  const read = async () => ++calls;
  await testFactory(
    definePlugin({
      provides: { reports },
      apply(ctx) {
        const live = ctx.provide("reports", {
          active: { read },
          detail: { read },
        });
        refresh = (threadId) => live.refresh("active", { threadId });
      },
    }),
  )(bb);
  const owner = new AbortController();
  const stores: Observable<StreamSnapshot<number>>[] = [];
  const off: (() => void)[] = [];
  await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: [reports],
      apply(ctx) {
        stores.push(
          ctx.reports.active({ threadId: "a" }),
          ctx.reports.detail({ threadId: " a ", id: "1" }),
          ctx.reports.detail({ threadId: "a", id: "2" }),
          ctx.reports.active({ threadId: "b" }),
        );
      },
    }),
    {
      pluginId: "installed",
      remote: {
        signal: owner.signal,
        call: (_id, method, input) => harness.callRpc(method, input),
        onInvalidate: (_id, fn) =>
          harness.experimental_onRpcInvalidation(() =>
            fn(harness.experimental_rpcInvalidations.at(-1) ?? null),
          ),
      },
    },
  );
  try {
    off.push(...stores.map((store) => store.subscribe(() => {})));
    await vi.waitFor(() =>
      expect(stores.every((s) => s.getSnapshot().status === "ready")).toBe(
        true,
      ),
    );
    const first = stores.map((s) => s.getSnapshot());
    expect(calls).toBe(4);
    refresh("a");
    expect(harness.experimental_rpcInvalidations).toEqual([["runs:a"]]);
    await vi.waitFor(() =>
      expect(
        stores.slice(0, 3).every((s, i) => s.getSnapshot() !== first[i]),
      ).toBe(true),
    );
    expect(stores[3]!.getSnapshot()).toBe(first[3]);
    expect(calls).toBe(7);
    off[1]!();
    bb.rpc.experimental_invalidate(["runs:a"]);
    await vi.waitFor(() => expect(calls).toBe(9));
    expect(() => refresh("")).toThrow(/group ID/);
  } finally {
    off.forEach((release) => release());
    owner.abort();
    await harness.dispose();
  }
  expect(() => refresh("b")).toThrow();
});

it("rejects unscoped, conflicting and reserved state groups", async () => {
  const { readTags } = await import("../../internal/read-tags.js");
  const input = v.object({ id: v.number() });
  const legacyGroup = { name: "rows", by: "id" } as const;
  // @ts-expect-error Group IDs are required strings, not numbers.
  state({ legacyGroup, input, output: v.string() });
  for (const name of ["", "  ", "stream", "read", "x:y"]) {
    const table = defineService(":table", {
      rows: state({
        legacyGroup: { name, by: "id" },
        input: v.object({ id: v.string() }),
        output: v.number(),
      }),
    });
    const { bb, harness } = createFakePluginHost({ pluginId: "example" });
    try {
      await expect(
        testFactory(
          definePlugin({
            provides: { table },
            apply(ctx) {
              ctx.provide("table", { rows: { read: async () => 1 } });
            },
          }),
        )(bb),
      ).rejects.toThrow(/Invalid legacy state group/);
    } finally {
      await harness.dispose();
    }
  }
  for (const scope of [
    { legacyTag: "other" },
    { keyed: true },
    { tagsForKey: () => [] },
  ]) {
    expect(() =>
      readTags("rows", { ...scope, legacyGroup }, { id: "a" }),
    ).toThrow(/Invalid legacy state group/);
  }
  for (const bad of [null, {}, [], { id: 1 }, { id: "" }])
    expect(() => readTags("rows", { legacyGroup }, bad)).toThrow(/group ID/);
});

it("rejects empty or reserved V1 snapshot names when publishing", async () => {
  for (const legacyTag of [" ", "stream:other", "read:other:1"]) {
    const { bb, harness } = createFakePluginHost({ pluginId: "sample" });
    const data = defineService("sample:data", {
      get: state({ input: v.null(), output: v.number(), legacyTag }),
    });
    try {
      await expect(
        testFactory(
          definePlugin({
            apply(ctx) {
              ctx.provide(data, { get: { read: async () => 1 } });
            },
          }),
        )(bb),
      ).rejects.toThrow(/Invalid legacy state tag/);
    } finally {
      await harness.dispose();
    }
  }
});

it("rejects foreign and duplicate client service publication", async () => {
  const model = defineService<{ name: string }>("owner:model");
  const entry = definePlugin({
    runtime: "app",
    apply(ctx) {
      ctx.provide(model, { name: "one" });
      ctx.provide(model, { name: "two" });
    },
  });
  await expect(loadPluginApp(entry, { pluginId: "other" })).rejects.toThrow(
    /owned/,
  );
  await expect(loadPluginApp(entry, { pluginId: "owner" })).rejects.toThrow(
    /Duplicate/,
  );
});

it("invalidates only the chosen input across independent clients while retaining method refresh", async () => {
  const calls = vi.fn().mockResolvedValue(42);
  const fx = fixture(calls);
  const a = fx.mount("alpha"),
    b = fx.mount("beta");
  a.count.subscribe(() => {});
  b.count.subscribe(() => {});
  await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
  const host = createFakePluginHost({ pluginId: "tasks" });
  await testFactory(
    definePlugin({
      apply(ctx) {
        ctx
          .provide(tasks, {
            count: { read: async () => 1 },
            clear: async () => true,
          })
          .refresh("count", { list: "beta" });
      },
    }),
  )(host.bb);
  const tag = host.harness.experimental_rpcInvalidations[0]?.[0];
  if (!tag) throw Error("Missing read tag");
  expect(tag).not.toContain("beta");
  await fx.invalidate(tag);
  expect(calls).toHaveBeenCalledTimes(3);
  expect(calls.mock.calls[2]?.[2]).toEqual({ list: "beta" });
  await fx.invalidate();
  expect(calls).toHaveBeenCalledTimes(5);
  a.controller.abort();
  b.controller.abort();
  await host.harness.dispose();
});
it("shares canonical read identity, watches distinct keys and unwinds a partially installed key list", async () => {
  const { readTags } = await import("../../internal/read-tags.js");
  expect(readTags("x", {}, { one: true, two: 2 })).toEqual(
    readTags("x", {}, { two: 2, one: true }),
  );
  expect(() => readTags("x", { keyed: true }, { keys: [] })).toThrow();
  const stop = vi.fn(),
    release = vi.fn(),
    watch = vi
      .fn(() => stop)
      .mockImplementationOnce(() => stop)
      .mockImplementationOnce(() => {
        throw new Error("bad watch");
      });
  const q = new QueryClient();
  const control = new AbortController();
  await expect(
    watchRpcStream(
      {
        pluginId: "test",
        queryClient: q,
        watch,
        subscribe: () => release,
        call: vi.fn(),
      },
      {
        pluginId: "test",
        method: "batch",
        input: { keys: ["one", "one", "two"] },
        keyed: true,
        schema: {
          input: v.object({ keys: v.array(v.string()) }),
          output: v.unknown(),
        },
      },
      control.signal,
      vi.fn(),
    ),
  ).rejects.toThrow("bad watch");
  expect(watch.mock.calls).toEqual([
    ["test", "batch", { key: "one" }],
    ["test", "batch", { key: "two" }],
  ]);
  expect(stop).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  q.clear();
});

it("shares per-key demand and refreshes overlapping batches across stable and Next viewers", async () => {
  const metrics = defineService("tasks:stats", {
    rows: state({
      method: "totals",
      keyed: true,
      tagsForKey: (key) => ["total:" + key],
      input: v.object({ keys: v.array(v.string()) }),
      output: v.record(v.string(), v.number()),
    }),
  });
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
  const started: string[] = [],
    stopped: string[] = [],
    calls: string[][] = [];
  let refresh!: (key: string) => void;
  await testFactory(
    definePlugin({
      apply(ctx) {
        const publication = ctx.provide(metrics, {
          rows: {
            async read({ keys }) {
              calls.push(keys);
              return Object.fromEntries(keys.map((key) => [key, calls.length]));
            },
            watch({ key }) {
              started.push(key);
              return () => {
                stopped.push(key);
              };
            },
          },
        });
        refresh = (key) => publication.refresh("rows", { keys: [key] });
      },
    }),
  )(bb);
  const old = harness.experimental_watchRpc("totals", { key: "b" });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const host: RpcQueryHost = {
    pluginId: "tasks",
    queryClient,
    call: (_id, method, input, signal) =>
      harness.callRpc(method, input, { signal }),
    subscribe: () => () => {},
    watch: (_id, method, read) => harness.experimental_watchRpc(method, read),
  };
  const owner = new AbortController();
  const generation = createClientRegistry().stage(
    "reader",
    owner.signal,
    (read, signal, publish) => watchRpcStream(host, read, signal, publish),
  );
  const batches = [["a", "b"], ["b", "c"], ["d"]];
  const stores: Observable<StreamSnapshot<Record<string, number>>>[] = [];
  collectPluginAppRegistrations(
    definePlugin({
      runtime: "app",
      inject: { metrics },
      apply(ctx) {
        for (const keys of batches) stores.push(ctx.metrics.rows({ keys }));
      },
    }),
    undefined,
    undefined,
    { signal: owner.signal, call: host.call },
    generation.binding,
  );
  generation.commit();
  const unsubscribe = stores.map((store) => store.subscribe(() => {}));
  try {
    await vi.waitFor(() =>
      expect(stores.map((s) => s.getSnapshot().status)).toEqual([
        "ready",
        "ready",
        "ready",
      ]),
    );
    expect([...started].sort()).toEqual(["a", "b", "c", "d"]);
    expect(calls).toHaveLength(3);
    const repairs = harness.experimental_rpcInvalidations.splice(0).flat();
    expect(new Set(repairs).size).toBe(4);
    expect(repairs.every((tag) => tag?.startsWith("read:totals:"))).toBe(true);
    refresh("b");
    expect(harness.experimental_rpcInvalidations).toEqual([["total:b"]]);
    await invalidateTags(
      queryClient,
      pluginTagScope("tasks"),
      harness.experimental_rpcInvalidations[0]!,
    );
    expect(
      calls
        .slice(3)
        .map((keys) => keys.join(""))
        .sort(),
    ).toEqual(["ab", "bc"]);
    bb.rpc.experimental_invalidate(["total:a"]);
    await invalidateTags(
      queryClient,
      pluginTagScope("tasks"),
      harness.experimental_rpcInvalidations[1]!,
    );
    expect(calls.slice(5)).toEqual([["a", "b"]]);
    unsubscribe[0]!();
    expect(stopped).toEqual(["a"]);
    owner.abort();
    expect([...stopped].sort()).toEqual(["a", "c", "d"]);
    old();
    expect([...stopped].sort()).toEqual(["a", "b", "c", "d"]);
  } finally {
    old();
    owner.abort();
    queryClient.clear();
    await harness.dispose();
  }
});

it("bounds RPC work and deliveries by input across observer fan-out and a refresh burst", async () => {
  const { readTag } = await import("../../internal/read-tags.js");
  const calls = vi.fn<RpcQueryHost["call"]>().mockResolvedValue(0);
  const { mount, host, invalidate, release, unwatch } = fixture(calls);
  const inputs = 8,
    readers = 16,
    listeners = 4;
  const tag = readTag("data.count", { list: "0" });
  const mounts = Array.from({ length: inputs * readers }, (_, i) =>
    mount(String(i % inputs)),
  );
  const seen = mounts.map(({ count }) =>
    Array.from({ length: listeners }, () => {
      const snapshots: StreamSnapshot<number>[] = [];
      count.subscribe(() => snapshots.push(count.getSnapshot()));
      return snapshots;
    }),
  );
  const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    await drain();
    expect(calls).toHaveBeenCalledTimes(inputs);
    expect(host.watch).toHaveBeenCalledTimes(mounts.length);
    expect(host.subscribe).toHaveBeenCalledTimes(mounts.length);
    const held = createDeferredPromise<number>();
    calls.mockResolvedValueOnce(held.promise).mockResolvedValue(2);
    const first = invalidate(tag);
    await drain();
    expect(calls).toHaveBeenCalledTimes(inputs + 1);
    const burst = Array.from({ length: 64 }, () => invalidate(tag));
    held.resolve(1);
    await Promise.all([first, ...burst]);
    await drain();
    expect(calls).toHaveBeenCalledTimes(inputs + 2);
    expect(calls.mock.calls.slice(inputs).map((call) => call[2])).toEqual([
      { list: "0" },
      { list: "0" },
    ]);
    for (const [i, viewers] of seen.entries()) {
      const expected = [{ status: "ready", data: 0 }];
      if (i % inputs === 0) expected.push({ status: "ready", data: 2 });
      for (const snapshots of viewers) expect(snapshots).toEqual(expected);
    }
  } finally {
    for (const { controller } of mounts) controller.abort();
  }
  expect(unwatch).toHaveBeenCalledTimes(mounts.length);
  expect(release).toHaveBeenCalledTimes(mounts.length);
  await invalidate(tag);
  expect(calls).toHaveBeenCalledTimes(inputs + 2);
});
