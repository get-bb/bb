import { it, expect, vi, expectTypeOf } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import * as v from "valibot";
import {
  defineService,
  definePlugin,
  testFactory,
  remote,
  stream,
  defineAppPlugin,
  defineClientService,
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
  count: stream({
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
    const app = defineAppPlugin({
      remotes: { tasks },
      apply(ctx) {
        const input = { list };
        const value = ctx.observe(ctx.remote.tasks.count, input);
        expectTypeOf(value).toEqualTypeOf<Observable<StreamSnapshot<number>>>();
        expectTypeOf(ctx.remote.tasks.clear).not.toMatchTypeOf<
          typeof ctx.remote.tasks.count
        >();
        expect(() =>
          Reflect.apply(ctx.observe, ctx, [ctx.remote.tasks.clear]),
        ).toThrow(/stream/);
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
        refresh = () => ctx.invalidate(tasks, "count");
        expect(refresh).toThrow(/owned stream/);
        ctx.provide(tasks, {
          async count() {
            return 1;
          },
          async clear() {
            return true;
          },
        });
        expect(() =>
          Reflect.apply(ctx.invalidate, ctx, [tasks, "clear"]),
        ).toThrow(/owned stream/);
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

it("rejects foreign and duplicate client service publication", async () => {
  const model = defineClientService<{ name: string }>("owner:model");
  const entry = defineAppPlugin({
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
