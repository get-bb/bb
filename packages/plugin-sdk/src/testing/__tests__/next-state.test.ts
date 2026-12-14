import { expect, it, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  definePlugin,
  defineService,
  state,
  observable,
  remote,
  testFactory,
  type Observable,
  type StreamSnapshot,
} from "../../next.js";
import { loadPluginApp } from "../app.js";
import { createFakePluginHost } from "../index.js";
const tally = defineService(
  "tally:main",
  {
    count: state({ input: v.null(), output: v.number() }),
    add: remote({
      input: v.object({ amount: v.number() }),
      output: v.number(),
    }),
  },
  { events: { milestone: v.number() } },
);
it("bridges a plain cell through the existing read and invalidation wire without fetching in apply", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tally" });
  const count = observable(0);
  await testFactory(
    definePlugin({
      provides: { tally },
      apply(ctx) {
        ctx.provide("tally", {
          count,
          async add({ amount }) {
            const next = count.getSnapshot() + amount;
            count.set(next);
            if (next >= 10) await ctx.emit("tally/milestone", next);
            return next;
          },
        });
      },
    }),
  )(bb);
  const controller = new AbortController(),
    call = vi.fn((_owner: string, method: string, input: unknown) =>
      harness.callRpc(method, input),
    );
  let view!: () => Observable<StreamSnapshot<number>>;
  let add!: (amount: number) => Promise<number>;
  let refresh!: (tags: readonly string[] | null) => void;
  await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: { tally },
      apply(ctx) {
        view = () => ctx.tally.count();
        add = (amount) => ctx.tally.add({ amount });
        expectTypeOf(ctx.tally.count()).toEqualTypeOf<
          Observable<StreamSnapshot<number>>
        >();
      },
    }),
    {
      pluginId: "tally",
      remote: {
        signal: controller.signal,
        call,
        onInvalidate(_pluginId, notify) {
          refresh = notify;
          return () => {};
        },
      },
    },
  );
  const first = view(),
    second = view();
  expect(call).not.toHaveBeenCalled();
  const stop = first.subscribe(() => {}),
    again = second.subscribe(() => {});
  await vi.waitFor(() =>
    expect(first.getSnapshot()).toEqual({ status: "ready", data: 0 }),
  );
  expect(second.getSnapshot()).toBe(first.getSnapshot());
  expect(view()).toBe(first);
  expect(call).toHaveBeenCalledOnce();
  expect(await add(10)).toBe(10);
  expect(harness.realtimeSignals[0]).toMatchObject({
    channel: "tally:main:milestone",
    payload: 10,
  });
  count.set(10);
  expect(harness.experimental_rpcInvalidations).toEqual([
    ["stream:main.count"],
  ]);
  refresh(harness.experimental_rpcInvalidations[0]!);
  await vi.waitFor(() =>
    expect(view().getSnapshot()).toEqual({ status: "ready", data: 10 }),
  );
  stop();
  expect(view()).toBe(first);
  again();
  expect(view()).not.toBe(first);
  controller.abort();
  await harness.dispose();
  count.set(11);
  expect(harness.experimental_rpcInvalidations).toHaveLength(1);
});
it("ties external watches to demand and refresh to a live publication", async () => {
  const source = defineService("repo:data", {
    files: state({
      input: v.object({ keys: v.array(v.string()) }),
      output: v.record(v.string(), v.number()),
      keyed: true,
    }),
  });
  const { bb, harness } = createFakePluginHost({ pluginId: "repo" });
  const start = vi.fn(),
    end = vi.fn();
  let update!: () => void;
  await testFactory(
    definePlugin({
      apply(ctx) {
        const published = ctx.provide(source, {
          files: {
            async read() {
              return {};
            },
            watch({ key, signal }) {
              start(key, signal);
              return end;
            },
          },
        });
        update = () => published.refresh("files", { keys: ["a"] });
      },
    }),
  )(bb);
  expect(start).not.toHaveBeenCalled();
  const release = harness.experimental_watchRpc("data.files", { key: "a" });
  await vi.waitFor(() =>
    expect(start).toHaveBeenCalledWith("a", expect.any(AbortSignal)),
  );
  expect(harness.experimental_rpcInvalidations).toHaveLength(1);
  update();
  expect(harness.experimental_rpcInvalidations).toHaveLength(2);
  release();
  expect(end).toHaveBeenCalledOnce();
  await harness.dispose();
  expect(update).toThrow();
});
